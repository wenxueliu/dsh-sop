/**
 * The SOP runtime coordinator.
 *
 * It prepares immutable run records from template versions, launches the run
 * engine over an authoritative host store, resumes terminal runs as new runs,
 * and settles gates. Node work and verifier sessions are delegated to the node
 * execution layer; this module never treats Session chat or page projections as
 * authority.
 * @module dsh-sop/runtime
 */

import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import { SessionId } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-subagent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SopError } from './errors.ts'
import { NodeDefinitionStore, dependencyClosureProblems } from './definitions.ts'
import { expandTemplateReferences } from './expansion.ts'
import type { ExpandedInstance, ExpandedTemplateSource, TemplateExpansionLookup } from './expansion.ts'
import { RunEngine, createRunRecord } from './engine.ts'
import type { EngineDeps, ForeachExpansion, ForeachExpansionRequest, RunInit } from './engine.ts'
import { validateGraph, graphHash as hashGraph, definitionKey } from './graph.ts'
import type { GraphViolation } from './graph.ts'
import type {
  GateRecord,
  NodeDefinition,
  NodeInstance,
  NotificationEvent,
  RunRecord,
  SopGraph,
  TemplateDefaults,
  TemplateRecord,
} from './model.ts'
import { NodeExecutor, resolveNodeRuntime } from './node-execution.ts'
import type { CapabilityRequest, CapabilityResult } from './engine.ts'
import { RunStore } from './run-store.ts'
import { TemplateCatalog } from './template-catalog.ts'
import { buildTemplateVersion } from './template-authoring.ts'
import type { DraftTarget, TemplateDraftInput } from './template-authoring.ts'
import { currentUserName, checkOwners } from './owners.ts'

/** Runtime limits and host defaults. */
export interface RuntimeOptions {
  runsDir: string
  defaultProvider: string
  maxConcurrentTasks: number
  maxExpandedTasks: number
  maxNestedDepth: number
  taskTimeoutMs: number
  maxTaskAttempts: number
  maxRetryBackoffMs: number
  repairBudget: number
  maxParallelChecks: number
  maxCheckTimeoutMs: number
  allowScriptChecks: boolean
  /** One additional outbox observer, such as the service's handler registry. */
  onNotification?: ((event: NotificationEvent) => void) | undefined
}

/** What a start request carries. */
export interface StartRunInput {
  templateId: string
  templateVersion?: number | undefined
  params?: JsonValue | undefined
  owners?: Record<string, string> | undefined
}

/** What a resume request carries. */
export interface ResumeRunInput {
  runId: string
  params?: JsonValue | undefined
  owners?: Record<string, string> | undefined
}

/** A prepared, pinned template version. */
interface ResolvedTemplate {
  record: TemplateRecord
  version: number
  graph: SopGraph
  definitions: Map<string, NodeDefinition>
  templateName: string
  defaults?: TemplateDefaults | undefined
}

/** The collaborators bound to one live run. */
interface LiveState {
  record: RunRecord
  depth: number
  executor: NodeExecutor
  workspace: string
  runDir: string
  ownerAgent: Agent | undefined
}

/** One live engine and the collaborators bound to its run. */
interface LiveRun {
  engine: RunEngine
  state: LiveState
  completion: Promise<void> | undefined
}

/** The public run view shape used by the service; kept here so all transports agree. */
export interface RuntimeRunView {
  runId: string
  templateId: string
  templateVersion: number
  status: 'running' | 'awaiting_human' | 'succeeded' | 'failed' | 'aborted' | 'interrupted'
  startedAt: number
  endedAt?: number | undefined
  params?: JsonValue | undefined
  resumedFrom?: string | undefined
  tasks?: unknown[] | undefined
}

/** Normalize a record into the product view the service, tools, and pages read. */
export function runViewOf(record: RunRecord, live: boolean): Record<string, unknown> {
  const interrupted = record.status === 'aborted' && record.interrupted === true
  return {
    runId: record.run_id,
    sessionId: record.session_id,
    templateId: record.template_id,
    templateName: record.template_name ?? record.template_id,
    templateVersion: record.template_version,
    status: interrupted ? 'interrupted' : record.status,
    startedAt: record.started_at,
    ...record.ended_at === undefined ? {} : { endedAt: record.ended_at },
    ...record.params === undefined ? {} : { params: record.params },
    ...record.resumed_from === undefined ? {} : { resumedFrom: record.resumed_from },
    ...record.workspace === undefined ? {} : { workspace: record.workspace },
    live,
    nodes: record.nodes.map(node => ({
      id: node.node_id,
      kind: node.check === true ? 'check' : node.boundary === 'foreach' ? 'foreach' : 'work',
      state: node.state,
      ...node.outcome === undefined ? {} : { outcome: node.outcome },
      ...node.route === undefined ? {} : { route: node.route },
      ...node.failure_route === undefined ? {} : { failureRoute: node.failure_route },
      ...node.outputs === undefined ? {} : { outputs: node.outputs },
      ...node.output_text === undefined ? {} : { outputText: node.output_text },
      owner: node.owner_id,
      ...node.current_session_id === undefined ? {} : { sessionId: node.current_session_id },
      attempts: node.attempts.map(attempt => ({
        attemptId: attempt.attempt_id,
        number: attempt.number,
        status: attempt.status,
        ...attempt.session_id === undefined ? {} : { sessionId: attempt.session_id },
        ...attempt.report_path === undefined ? {} : { reportPath: attempt.report_path },
        ...attempt.failure === undefined ? {} : { failure: attempt.failure },
      })),
      ...node.verdicts === undefined ? {} : { verdicts: node.verdicts },
      ...node.repairs_spent === undefined ? {} : { repairsSpent: node.repairs_spent },
      ...node.waiting_for === undefined ? {} : { waitingFor: node.waiting_for },
      ...node.inputs === undefined ? {} : { inputs: node.inputs },
      ...node.restored === true ? { restored: true } : {},
      ...node.instance === undefined ? {} : { instance: node.instance },
    })),
    edges: record.edges.map(edge => ({
      from: edge.from,
      to: edge.to,
      state: edge.state,
      ...edge.bindings === undefined ? {} : { bindings: edge.bindings },
      resolvedAt: edge.resolved_at,
    })),
    gates: record.gates.filter(gate => gate.status === 'open').map(gate => ({
      gateId: gate.gate_id,
      nodeId: gate.node_id,
      attemptId: gate.attempt_id,
      status: gate.status,
      presented: gate.presented === true,
    })),
    invocations: record.invocations,
    artifacts: record.artifacts,
    notifications: record.notifications,
    ...record.graph_hash === undefined ? {} : { graphHash: record.graph_hash },
    graph: record.graph,
  }
}

/**
 * The runtime coordinator over templates, definitions, and authoritative runs.
 */
export class SopRuntime {
  private readonly live = new Map<string, LiveRun>()
  private readonly createChain = { current: Promise.resolve() as Promise<unknown> }

  /**
   * @param ctx - host context.
   * @param catalog - template catalog.
   * @param definitions - node definition catalog.
   * @param store - authoritative run store.
   * @param options - resolved host limits and defaults.
   */
  constructor(
    private readonly ctx: Context,
    readonly catalog: TemplateCatalog,
    readonly definitions: NodeDefinitionStore,
    readonly store: RunStore,
    private readonly options: RuntimeOptions,
  ) {}

  /** The resolved definition map of one template version. */
  private async resolveGraphDefinitions(graph: SopGraph, overlay?: readonly NodeDefinition[]): Promise<{
    ok: true
    definitions: Map<string, NodeDefinition>
    problems: string[]
  } | { ok: false; problems: string[] }> {
    const definitions = new Map<string, NodeDefinition>()
    const problems: string[] = []
    const overlayMap = new Map((overlay ?? []).map(definition => [definitionKey(definition.id, definition.version), definition]))
    for (const node of graph.nodes) {
      const key = definitionKey(node.definition.id, node.definition.version)
      let definition = overlayMap.get(key)
      if (definition === undefined) {
        const resolved = await this.definitions.resolve(node.definition.id, node.definition.version)
        if (resolved.status === 'available') definition = resolved.definition
        else if (resolved.status === 'missing') {
          problems.push(`nodes[${node.id}].definition: ${key} is missing from the node definition catalog`)
          continue
        } else {
          problems.push(`nodes[${node.id}].definition: ${key} is invalid: ${resolved.problems.join('; ')}`)
          continue
        }
      }
      const closure = await dependencyClosureProblems(definition, (id, version) => this.definitions.resolve(id, version))
      if (closure.length > 0) problems.push(...closure)
      definitions.set(node.id, definition)
    }
    return problems.length > 0 ? { ok: false, problems } : { ok: true, definitions, problems: [] }
  }

  /** Resolve one template version and its node definitions. */
  async resolveTemplateVersion(templateId: string, version: number | undefined, options: { allowArchived?: boolean } = {}): Promise<ResolvedTemplate> {
    const entry = await this.catalog.get(templateId)
    if (entry === undefined) {
      throw new SopError(`unknown sop template "${templateId}"`, 'SOP_TEMPLATE_NOT_FOUND')
    }
    if (entry.record.archived === true && options.allowArchived !== true) {
      throw new SopError(`sop template "${templateId}" is archived`, 'SOP_TEMPLATE_ARCHIVED')
    }
    const chosen = version ?? entry.record.current_version
    const templateVersion = entry.record.versions.find(candidate => candidate.version === chosen)
    if (templateVersion === undefined) {
      throw new SopError(`sop template "${templateId}" has no version ${String(chosen)}`, 'SOP_TEMPLATE_NOT_FOUND')
    }
    const resolved = await this.resolveGraphDefinitions(templateVersion.graph)
    if (!resolved.ok) {
      throw new SopError(resolved.problems.join('; '), 'SOP_TEMPLATE_INVALID', { violations: resolved.problems })
    }
    return {
      record: entry.record,
      version: chosen,
      graph: templateVersion.graph,
      definitions: resolved.definitions,
      templateName: entry.record.name,
      ...templateVersion.defaults === undefined ? {} : { defaults: templateVersion.defaults },
    }
  }

  /** The expansion lookup for referenced template versions. */
  private templateLookup(): TemplateExpansionLookup {
    return async (templateId, version) => {
      try {
        const resolved = await this.resolveTemplateVersion(templateId, version)
        const source: ExpandedTemplateSource = {
          templateId,
          templateVersion: resolved.version,
          templateName: resolved.templateName,
          graph: resolved.graph,
          definitions: resolved.definitions,
        }
        return { ok: true, source }
      } catch (error: unknown) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  }

  /** Expand one template's static references into the flat run graph. */
  async expandTemplate(templateId: string, version?: number): Promise<{
    graph: SopGraph
    definitions: Map<string, NodeDefinition>
    instances: ExpandedInstance[]
    resolved: ResolvedTemplate
  }> {
    const resolved = await this.resolveTemplateVersion(templateId, version)
    const expanded = await expandTemplateReferences(
      { graph: resolved.graph, definitions: resolved.definitions },
      this.templateLookup(),
      { maxNodes: this.options.maxExpandedTasks, maxDepth: this.options.maxNestedDepth },
    )
    if (!expanded.ok) {
      throw new SopError(expanded.errors.join('; '), 'SOP_REFERENCE_INVALID', { violations: expanded.errors })
    }
    return { graph: expanded.graph, definitions: expanded.definitions, instances: expanded.instances, resolved }
  }

  /** Validate one expanded graph against its definitions and host limits. */
  async validateExpandedGraph(graph: SopGraph, definitions: Map<string, NodeDefinition>): Promise<GraphViolation[]> {
    const byRef = new Map([...definitions.values()].map(definition => [definitionKey(definition.id, definition.version), definition]))
    return validateGraph(graph, {
      resolveDefinition: async (id, version) => {
        const definition = byRef.get(definitionKey(id, version))
        return definition === undefined ? { status: 'missing' } : { status: 'available', definition }
      },
      resolveTemplate: async (id, version) => {
        try {
          await this.resolveTemplateVersion(id, version)
          return { status: 'available' }
        } catch (error: unknown) {
          return { status: error instanceof SopError && error.code === 'SOP_TEMPLATE_ARCHIVED' ? 'archived' : 'missing' }
        }
      },
      maxNodes: this.options.maxExpandedTasks,
    })
  }

  /** Fill run defaults with the owning Agent's model route and the plugin backend. */
  private snapshotDefaults(
    templateDefaults: TemplateDefaults | undefined,
    fallback?: TemplateDefaults | undefined,
  ): TemplateDefaults {
    const provider = templateDefaults?.provider ?? fallback?.provider
    const agent = templateDefaults?.agent ?? fallback?.agent ?? this.options.defaultProvider
    const model = templateDefaults?.model ?? fallback?.model
    const reasoningEffort = templateDefaults?.reasoning_effort ?? fallback?.reasoning_effort
    const maxTokens = templateDefaults?.max_tokens ?? fallback?.max_tokens
    const agentPreset = templateDefaults?.agent_preset ?? fallback?.agent_preset
    return {
      ...provider === undefined ? {} : { provider },
      agent,
      ...model === undefined ? {} : { model },
      ...reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort },
      ...maxTokens === undefined ? {} : { max_tokens: maxTokens },
      ...agentPreset === undefined ? {} : { agent_preset: agentPreset },
      ...templateDefaults?.retry === undefined ? {} : { retry: templateDefaults.retry },
      ...templateDefaults?.repair_budget === undefined ? {} : { repair_budget: templateDefaults.repair_budget },
      ...templateDefaults?.check_parallelism === undefined ? {} : { check_parallelism: templateDefaults.check_parallelism },
      ...templateDefaults?.check_timeout_ms === undefined ? {} : { check_timeout_ms: templateDefaults.check_timeout_ms },
    }
  }

  /** Fallback route fields from the calling Agent, when it has them. */
  private fallbackFromAgent(agent: Agent | undefined): TemplateDefaults | undefined {
    if (agent === undefined) return undefined
    const options = agent.options
    const agentPreset = agent.session.header.agentPreset
    return {
      ...options.provider === undefined ? {} : { provider: options.provider },
      ...options.model === undefined ? {} : { model: options.model },
      ...options.reasoningEffort === undefined ? {} : { reasoning_effort: String(options.reasoningEffort) },
      ...options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens },
      ...agentPreset === undefined ? {} : { agent_preset: agentPreset },
      agent: this.options.defaultProvider,
    }
  }

  /** Validate a run's definitions against the host's provider capabilities. */
  private async capabilityViolations(graph: SopGraph, definitions: Map<string, NodeDefinition>, defaults: TemplateDefaults): Promise<string[]> {
    const violations: string[] = []
    const llmProviders = new Set((this.ctx.llm.listProviders() as Array<{ id: string }>).map(provider => provider.id))
    for (const node of graph.nodes) {
      const definition = definitions.get(node.id)
      if (definition === undefined) continue
      if (definition.spec.kind === 'template' || definition.spec.kind === 'foreach') continue
      const runtime = resolveNodeRuntime(defaults, node.config, undefined)
      if (runtime.provider !== undefined && !llmProviders.has(runtime.provider)) {
        violations.push(`nodes[${node.id}]: LLM provider "${runtime.provider}" is not registered on this host`)
      }
      const backend = runtime.agent ?? this.options.defaultProvider
      if (definition.spec.kind === 'check') {
        for (const check of definition.spec.checks) {
          const requestedBackend = check.kind === 'model' ? (check.agent ?? backend) : backend
          if (requestedBackend !== undefined && this.ctx.subagents.getProvider(requestedBackend) === undefined) {
            violations.push(`nodes[${node.id}]: subagent backend "${requestedBackend}" is not registered on this host`)
          }
          if (check.kind === 'script' && !this.options.allowScriptChecks) {
            violations.push(`nodes[${node.id}].checks[${check.id}]: script checks are disabled by this host configuration`)
          }
          if (check.kind === 'model') {
            const requestedProvider = check.provider
            if (requestedProvider !== undefined && !llmProviders.has(requestedProvider)) {
              violations.push(`nodes[${node.id}].checks[${check.id}]: LLM provider "${requestedProvider}" is not registered on this host`)
            }
          }
        }
      }
    }
    return violations
  }

  /**
   * Inspect one authoring draft without writing anything.
   * @param input - parsed draft input.
   * @returns every structural, resolution, reference, and capability violation, plus warnings.
   */
  async inspectTemplate(input: TemplateDraftInput): Promise<{ violations: string[]; warnings: string[]; target?: DraftTarget | undefined }> {
    const existing = input.templateId === undefined ? undefined : await this.catalog.get(input.templateId)
    const violations: string[] = []
    const warnings: string[] = []
    if (input.templateId !== undefined && existing === undefined) {
      violations.push(`template_id: unknown template "${input.templateId}"`)
    }
    if (existing?.record.archived === true) {
      violations.push(`template_id: "${input.templateId ?? ''}" is archived; unarchive it before appending a version`)
    }
    if (input.nodeDefinitions !== undefined) {
      const seen = new Map<string, NodeDefinition>()
      for (const definition of input.nodeDefinitions) {
        const key = definitionKey(definition.id, definition.version)
        const first = seen.get(key)
        if (first !== undefined && JSON.stringify(first) !== JSON.stringify(definition)) {
          violations.push(`node_definitions: ${key} appears twice with different content`)
        }
        seen.set(key, definition)
        const stored = await this.definitions.resolve(definition.id, definition.version)
        if (stored.status === 'available' && JSON.stringify(stored.definition) !== JSON.stringify(definition)) {
          violations.push(`node_definitions: ${key} already exists with different content; publish a new version`)
        }
        if (stored.status === 'invalid') {
          violations.push(`node_definitions: ${key} already exists but is invalid: ${stored.problems.join('; ')}`)
        }
      }
      const closureDefs = async (id: string, version: number) => {
        const over = input.nodeDefinitions?.find(definition => definition.id === id && definition.version === version)
        if (over !== undefined) return { status: 'available' as const, definition: over }
        return this.definitions.resolve(id, version)
      }
      for (const definition of input.nodeDefinitions) {
        for (const problem of await dependencyClosureProblems(definition, closureDefs)) violations.push(problem)
      }
    }
    const overlay = input.nodeDefinitions
    const resolved = await this.resolveGraphDefinitions(input.graph, overlay)
    if (!resolved.ok) violations.push(...resolved.problems)
    if (resolved.ok) {
      const structure = await validateGraph(input.graph, {
        resolveDefinition: async (id, version) => {
          const over = overlay?.find(definition => definition.id === id && definition.version === version)
          if (over !== undefined) return { status: 'available', definition: over }
          return this.definitions.resolve(id, version)
        },
        resolveTemplate: async (id, version) => {
          try {
            await this.resolveTemplateVersion(id, version, { allowArchived: true })
            return { status: 'available' }
          } catch {
            return { status: 'missing' }
          }
        },
        maxNodes: this.options.maxExpandedTasks,
      })
      violations.push(...structure.map(item => item.message))
    }
    if (resolved.ok) {
      const expanded = await expandTemplateReferences(
        { graph: input.graph, definitions: resolved.definitions },
        this.templateLookup(),
        { maxNodes: this.options.maxExpandedTasks, maxDepth: this.options.maxNestedDepth },
      )
      if (!expanded.ok) {
        violations.push(...expanded.errors)
      } else {
        const expandedStructure = await this.validateExpandedGraph(expanded.graph, expanded.definitions)
        violations.push(...expandedStructure.map(item => item.message))
        const defaults = this.snapshotDefaults(input.defaults, { agent: this.options.defaultProvider })
        const capability = await this.capabilityViolations(expanded.graph, expanded.definitions, defaults)
        violations.push(...capability)
      }
    }
    const target: DraftTarget = existing === undefined
      ? { version: 1 }
      : {
        templateId: existing.record.template_id,
        version: Math.max(...existing.record.versions.map(version => version.version)) + 1,
        currentVersion: existing.record.current_version,
      }
    return {
      violations: [...new Set(violations)],
      warnings,
      target,
    }
  }

  /**
   * Create a new template (or append a version) after re-validating the draft.
   * @param input - the parsed draft.
   * @returns the stored template record.
   */
  async createTemplate(input: TemplateDraftInput): Promise<TemplateRecord> {
    return this.serialized(async () => {
      const inspection = await this.inspectTemplate(input)
      if (inspection.violations.length > 0) {
        throw new SopError(inspection.violations.join('; '), 'SOP_TEMPLATE_INVALID', { violations: inspection.violations })
      }
      if (input.nodeDefinitions !== undefined) {
        for (const definition of input.nodeDefinitions) {
          try {
            await this.definitions.put(definition)
          } catch (error: unknown) {
            throw new SopError(error instanceof Error ? error.message : String(error), 'SOP_TEMPLATE_INVALID', {
              violations: [error instanceof Error ? error.message : String(error)],
            })
          }
        }
      }
      const existing = input.templateId === undefined ? undefined : await this.catalog.get(input.templateId)
      const record: TemplateRecord = existing === undefined
        ? {
          template_id: input.templateId ?? `tpl-${randomUUID().replaceAll('-', '').slice(0, 12)}`,
          name: input.name,
          ...input.description === undefined ? {} : { description: input.description },
          current_version: 1,
          updated_at: Date.now(),
          versions: [buildTemplateVersion(input, 1, Date.now())],
        }
        : {
          ...existing.record,
          name: input.name,
          ...input.description === undefined
            ? existing.record.description === undefined ? {} : { description: existing.record.description }
            : { description: input.description },
          current_version: Math.max(...existing.record.versions.map(version => version.version)) + 1,
          updated_at: Date.now(),
          versions: [
            ...existing.record.versions,
            buildTemplateVersion(input, Math.max(...existing.record.versions.map(version => version.version)) + 1, Date.now()),
          ],
        }
      return this.catalog.save(record)
    })
  }

  /** Serialize catalog writes so version numbers cannot race. */
  private serialized<T>(job: () => Promise<T>): Promise<T> {
    const next = this.createChain.current.then(job, job)
    this.createChain.current = next.then(() => undefined, () => undefined)
    return next
  }

  /** Build and store a new run record from a prepared template version. */
  private async prepareRunRecord(
    agent: Agent,
    input: StartRunInput,
    options: { resumedFrom?: string | undefined; graphSnapshot?: { graph: SopGraph; definitions: Map<string, NodeDefinition>; templateName: string; templateVersion: number; defaults?: TemplateDefaults | undefined } | undefined; owners?: Record<string, string> | undefined; params?: JsonValue | undefined; referenceIds?: readonly string[] | undefined },
  ): Promise<{ record: RunRecord; definitions: Map<string, NodeDefinition> }> {
    const snapshot = options.graphSnapshot
    const expanded = snapshot === undefined
      ? await this.expandTemplate(input.templateId, input.templateVersion)
      : { graph: snapshot.graph, definitions: snapshot.definitions, instances: [] as ExpandedInstance[], resolved: undefined }
    const templateName = snapshot?.templateName ?? expanded.resolved?.templateName ?? input.templateId
    const templateVersion = snapshot?.templateVersion ?? expanded.resolved?.version ?? 1
    const rawDefaults = snapshot?.defaults ?? expanded.resolved?.defaults
    const defaults = this.snapshotDefaults(rawDefaults, this.fallbackFromAgent(agent))
    const structure = await this.validateExpandedGraph(expanded.graph, expanded.definitions)
    if (structure.length > 0) {
      throw new SopError(structure.map(item => item.message).join('; '), 'SOP_TEMPLATE_INVALID', {
        violations: structure.map(item => item.message),
      })
    }
    const capability = await this.capabilityViolations(expanded.graph, expanded.definitions, defaults)
    if (capability.length > 0) {
      throw new SopError(capability.join('; '), 'SOP_PROVIDER_UNAVAILABLE', { violations: capability })
    }
    // Resolve owners over every expanded node. An exact node key wins; a
    // template reference path may assign the descendants its splice contributed.
    const referenceIds = new Set<string>([...(options.referenceIds ?? []), ...expanded.instances.map(instance => instance.reference)])
    const known = new Set<string>([...expanded.graph.nodes.map(node => node.id), ...referenceIds])
    if (!snapshot) {
      // Root template's own node ids stay accepted, including a reference node
      // whose own key names its expanded descendants.
      const root = await this.resolveTemplateVersion(input.templateId, input.templateVersion)
      for (const node of root.graph.nodes) known.add(node.id)
    }
    const checked = checkOwners([...known], input.owners, currentUserName())
    if (!checked.ok) {
      throw new SopError(checked.violations.join('; '), 'SOP_OWNER_INVALID', { violations: checked.violations })
    }
    const ownerKeys = Object.keys(input.owners ?? {}).filter(key => referenceIds.has(key))
    const owners: Record<string, string> = {}
    for (const node of expanded.graph.nodes) {
      const explicit = input.owners?.[node.id]
      const inheritedKey = ownerKeys
        .filter(key => node.id.startsWith(`${key}.`))
        .sort((left, right) => right.length - left.length)[0]
      const inheritedOwner = inheritedKey === undefined ? undefined : input.owners?.[inheritedKey]
      owners[node.id] = explicit ?? inheritedOwner ?? checked.owners[node.id] ?? currentUserName()
    }
    const runId = `run-${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const workspace = agent.session.header.cwd ?? process.cwd()
    const init: RunInit = {
      runId,
      sessionId: agent.session.id,
      templateId: input.templateId,
      templateName,
      templateVersion,
      workspace,
      graph: expanded.graph,
      definitions: expanded.definitions,
      defaults,
      params: options.params ?? input.params,
      owners,
      defaultOwner: currentUserName(),
      now: Date.now(),
      ...options.resumedFrom === undefined ? {} : { resumedFrom: options.resumedFrom },
      graphHash: hashGraph(expanded.graph, expanded.definitions, defaults),
    }
    const record = createRunRecord(init)
    const scoped = [...expanded.instances].sort((left, right) => right.path.length - left.path.length)
    for (const node of record.nodes) {
      const instance = scoped.find(item => node.node_id.startsWith(`${item.path}.`))
      if (instance !== undefined) node.instance = instance.path
    }
    return { record, definitions: expanded.definitions }
  }

  /** Create the NodeExecutor and engine collaborators for one run. */
  private buildLive(
    record: RunRecord,
    definitions: Map<string, NodeDefinition>,
    ownerAgent: Agent | undefined,
    depth = 0,
  ): LiveRun {
    const runDir = join(this.options.runsDir, record.run_id)
    const workspace = record.workspace ?? process.cwd()
    const state: LiveState = { record, depth, executor: undefined as unknown as NodeExecutor, workspace, runDir, ownerAgent }
    let engineRef: RunEngine | undefined
    const executor = new NodeExecutor({
      ctx: this.ctx,
      runId: record.run_id,
      runDir,
      workspace,
      defaults: record.defaults,
      defaultProvider: this.options.defaultProvider,
      defaultLlmProvider: record.defaults?.provider,
      defaultModel: record.defaults?.model,
      timeoutMs: this.options.taskTimeoutMs,
      allowScriptChecks: this.options.allowScriptChecks,
      maxCheckTimeoutMs: this.options.maxCheckTimeoutMs,
      maxParallelChecks: this.options.maxParallelChecks,
      artifactsFor: nodeId => {
        const artifacts = new Map<string, string>()
        for (const node of state.record.nodes) {
          if (node.node_id === nodeId) continue
          if (node.outcome !== 'success') continue
          if (node.output_text !== undefined) artifacts.set(node.node_id, node.output_text)
          else if (node.outputs !== undefined) artifacts.set(node.node_id, JSON.stringify(node.outputs))
        }
        return artifacts
      },
      onQuestionWait: (nodeId, waiting) => {
        void engineRef?.setQuestionWaiting(nodeId, waiting).catch(() => undefined)
      },
      onSession: () => undefined,
    })
    state.executor = executor
    const deps: EngineDeps = {
      runner: executor,
      invokeCapability: request => this.invokeCapabilityFor(state, request),
      persist: async snapshot => {
        state.record = snapshot
        if (depth === 0) {
          await this.store.put(snapshot)
          this.recordRun(state.ownerAgent, snapshot)
        }
      },
      concurrency: this.options.maxConcurrentTasks,
      retryCeiling: { maxAttempts: this.options.maxTaskAttempts, maxBackoffMs: this.options.maxRetryBackoffMs },
      repairBudget: this.options.repairBudget,
      newId: prefix => `${prefix}-${randomUUID().replaceAll('-', '').slice(0, 10)}`,
      expandForeach: request => this.expandForeach(request, this.definitionsForRecord(request.run)),
      onNotification: event => {
        this.options.onNotification?.(event)
        if (event.kind === 'gate.opened' && event.node_id !== undefined) {
          void this.presentGate(event.run_id, event.node_id, event.payload).catch(() => undefined)
        }
      },
    }
    const engine = new RunEngine(record, definitions, deps)
    engineRef = engine
    return { engine, state, completion: undefined }
  }

  /** Start a new run asynchronously and return its initial record. */
  async startRun(agent: Agent, input: StartRunInput): Promise<RunRecord> {
    const prepared = await this.prepareRunRecord(agent, input, {})
    return this.launch(agent, prepared.record, prepared.definitions)
  }

  /** Launch a prepared record: persist first, then drive the engine in the background. */
  private async launch(agent: Agent, record: RunRecord, definitions: Map<string, NodeDefinition>): Promise<RunRecord> {
    await mkdir(join(this.options.runsDir, record.run_id), { recursive: true })
    const live = this.buildLive(record, definitions, agent)
    await this.store.put(record)
    this.live.set(record.run_id, live)
    live.completion = live.engine.run()
      .then(async () => {
        const current = live.engine.state
        if (live.engine.isTerminal()) {
          await live.state.executor.disposeAll().catch(() => undefined)
          this.live.delete(record.run_id)
        }
        return current
      })
      .then(() => undefined, error => {
        this.ctx.logger.warn(`dsh-sop: run ${record.run_id} driver failed: ${error instanceof Error ? error.message : String(error)}`)
        this.live.delete(record.run_id)
      })
    return live.engine.state
  }

  /** Resume a terminal run as a new run that inherits completed outputs. */
  async resumeRun(agent: Agent, input: ResumeRunInput): Promise<RunRecord> {
    const predecessor = this.getRunRecord(input.runId)
    if (predecessor === undefined) throw new SopError(`unknown sop run "${input.runId}"`, 'SOP_RUN_NOT_FOUND')
    if (predecessor.status === 'running' || predecessor.status === 'awaiting_human') {
      throw new SopError(`run "${input.runId}" is still live and cannot be resumed`, 'SOP_RUN_NOT_RESUMABLE')
    }
    if (predecessor.status === 'succeeded') {
      throw new SopError(`run "${input.runId}" succeeded; start a new run instead of resuming it`, 'SOP_RUN_NOT_RESUMABLE')
    }
    const live = this.live.get(input.runId)
    if (live !== undefined && !live.engine.isTerminal()) {
      throw new SopError(`run "${input.runId}" is still live and cannot be resumed`, 'SOP_RUN_NOT_RESUMABLE')
    }
    const templateEntry = await this.catalog.get(predecessor.template_id)
    if (templateEntry?.record.archived === true) {
      throw new SopError(`sop template "${predecessor.template_id}" is archived`, 'SOP_TEMPLATE_ARCHIVED')
    }
    const predecessorParams = predecessor.params ?? null
    const requestedParams = input.params ?? predecessor.params ?? null
    if (JSON.stringify(predecessorParams) !== JSON.stringify(requestedParams)) {
      throw new SopError('resume requires the predecessor run\'s exact params', 'SOP_RUN_NOT_RESUMABLE')
    }
    const definitions = this.definitionsForRecord(predecessor)
    const templateVersion = predecessor.template_version
    const templateVersionRecord = templateEntry?.record.versions.find(version => version.version === templateVersion)
    const snapshot = {
      graph: predecessor.graph,
      definitions,
      templateName: templateEntry?.record.name ?? predecessor.template_name ?? predecessor.template_id,
      templateVersion,
      defaults: predecessor.defaults ?? templateVersionRecord?.defaults,
    }
    const owners = input.owners ?? predecessor.owners
    const prepared = await this.prepareRunRecord(agent, {
      templateId: predecessor.template_id,
      templateVersion,
      params: requestedParams as JsonValue,
      owners,
    }, {
      resumedFrom: predecessor.run_id,
      graphSnapshot: snapshot,
      params: requestedParams as JsonValue,
      referenceIds: [...new Set(predecessor.nodes.flatMap(node => {
        if (node.instance === undefined) return []
        const parts = node.instance.split('.')
        return parts.map((_, index) => parts.slice(0, index + 1).join('.'))
      }))],
    })
    // Carry each node's scope and per-item entry into the new run before
    // deciding which nodes are inherited versus re-executed.
    for (const inherited of predecessor.nodes) {
      const target = prepared.record.nodes.find(node => node.node_id === inherited.node_id)
      if (target === undefined) continue
      if (inherited.instance !== undefined) target.instance = inherited.instance
      if (inherited.entry !== undefined) target.entry = inherited.entry
      if (inherited.inputs !== undefined) target.inputs = inherited.inputs
      if (inherited.check === true) target.check = true
      if (inherited.boundary !== undefined) target.boundary = inherited.boundary
      target.owner_id = prepared.record.owners?.[inherited.node_id] ?? inherited.owner_id
    }
    // Inherit every node the predecessor completed successfully; other nodes
    // start fresh in the new run and inherited nodes get no new Attempt.
    for (const inherited of predecessor.nodes) {
      if (inherited.outcome !== 'success' || inherited.state !== 'settled') continue
      const target = prepared.record.nodes.find(node => node.node_id === inherited.node_id)
      if (target === undefined) continue
      target.state = 'settled'
      target.outcome = 'success'
      target.route = inherited.route
      target.outputs = inherited.outputs
      target.output_text = inherited.output_text
      target.settlement_id = `stl-${randomUUID().replaceAll('-', '').slice(0, 10)}`
      target.settled_at = Date.now()
      target.verdicts = inherited.verdicts
      target.repairs_spent = inherited.repairs_spent
      target.attempts = []
      target.restored = true
      target.sessions = inherited.sessions
      target.current_session_id = inherited.current_session_id
    }
    for (const inherited of predecessor.nodes) {
      if (inherited.boundary !== 'foreach') continue
      const target = prepared.record.nodes.find(node => node.node_id === inherited.node_id)
      if (target === undefined) continue
      if (inherited.expanded === true) {
        target.expanded = true
        target.foreach_items = inherited.foreach_items
      }
    }
    prepared.record.artifacts = predecessor.artifacts
      .filter(artifact => predecessor.nodes.some(node => node.node_id === artifact.node_id && node.outcome === 'success'))
      .map(artifact => ({ ...artifact, revision_id: `art-${randomUUID().replaceAll('-', '').slice(0, 10)}` }))
    return this.launch(agent, prepared.record, prepared.definitions)
  }

  /** Rebuild a definition map from a recorded run. */
  definitionsForRecord(record: RunRecord): Map<string, NodeDefinition> {
    const byRef = new Map((record.definitions ?? []).map(definition => [definitionKey(definition.id, definition.version), definition]))
    const result = new Map<string, NodeDefinition>()
    for (const node of record.nodes) {
      const definition = byRef.get(definitionKey(node.definition.id, node.definition.version))
      if (definition !== undefined) result.set(node.node_id, definition)
    }
    return result
  }

  /** Append one authoritative run snapshot to its owning Session's projection log. */
  private recordRun(agent: Agent | undefined, record: RunRecord): void {
    if (agent === undefined) return
    try {
      appendPluginRecord(agent.session, 'plugin:dsh-sop/run-state', { version: 1, run: record })
    } catch (error: unknown) {
      this.ctx.logger.warn(`dsh-sop: cannot append run projection for ${record.run_id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Append a deletion marker to whichever owner Session this process can reach. */
  private recordRunDeleted(agent: Agent | undefined, runId: string): void {
    if (agent === undefined) return
    try {
      appendPluginRecord(agent.session, 'plugin:dsh-sop/run-deleted', { version: 1, runId })
    } catch (error: unknown) {
      this.ctx.logger.warn(`dsh-sop: cannot append run deletion for ${runId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The owner Agent of a stored run when its Session is still live. */
  private ownerAgentOf(record: RunRecord): Agent | undefined {
    try {
      return this.ctx.agents.get(record.session_id as never)
    } catch {
      return undefined
    }
  }

  /** Whether this process currently holds a live engine for a run. */
  isLive(runId: string): boolean {
    return this.live.has(runId)
  }

  /** The authoritative record of a run, preferring the live engine. */
  getRunRecord(runId: string): RunRecord | undefined {
    const live = this.live.get(runId)
    return live === undefined ? this.store.get(runId) : structuredClone(live.engine.state)
  }

  /** All recorded runs, newest first. */
  listRunRecords(): RunRecord[] {
    const merged = new Map<string, RunRecord>()
    for (const record of this.store.list()) merged.set(record.run_id, record)
    for (const live of this.live.values()) merged.set(live.engine.state.run_id, structuredClone(live.engine.state))
    return [...merged.values()].sort((left, right) => right.started_at - left.started_at)
  }

  /** Abort one run, whether live or recorded in this process's store. */
  async abortRun(runId: string): Promise<RunRecord> {
    const live = this.live.get(runId)
    if (live !== undefined) {
      await live.engine.abort()
      await live.state.executor.disposeAll().catch(() => undefined)
      this.live.delete(runId)
      return structuredClone(live.engine.state)
    }
    const record = this.store.get(runId)
    if (record === undefined) throw new SopError(`unknown sop run "${runId}"`, 'SOP_RUN_NOT_FOUND')
    const now = Date.now()
    const aborted: RunRecord = {
      ...record,
      status: 'aborted',
      ended_at: record.ended_at ?? now,
      nodes: record.nodes.map(node => node.state === 'settled' || node.state === 'cancelled'
        ? node
        : {
          ...node,
          state: 'cancelled' as const,
          waiting_for: undefined,
          attempts: node.attempts.map(attempt => attempt.status === 'running'
            ? { ...attempt, status: 'cancelled' as const, ended_at: now }
            : attempt),
        }),
      gates: record.gates.map(gate => gate.status === 'open'
        ? { ...gate, status: 'superseded' as const, decided_at: now }
        : gate),
    }
    await this.store.put(aborted)
    this.recordRun(this.ownerAgentOf(aborted), aborted)
    return aborted
  }

  /** Delete one run record and archive the node Sessions it used through the host registry. */
  async deleteRun(runId: string): Promise<number> {
    const live = this.live.get(runId)
    const record = live === undefined ? this.store.get(runId) : structuredClone(live.engine.state)
    let owner = live?.state.ownerAgent
    if (live !== undefined) {
      await live.engine.abort().catch(() => undefined)
      await live.state.executor.disposeAll().catch(() => undefined)
      this.live.delete(runId)
    }
    if (owner === undefined) owner = record === undefined ? undefined : this.ownerAgentOf(record)
    let archived = 0
    if (record !== undefined) {
      const sessions = new Set<string>()
      for (const node of record.nodes) {
        if (node.current_session_id !== undefined) sessions.add(node.current_session_id)
        for (const id of node.sessions ?? []) sessions.add(id)
        for (const attempt of node.attempts) if (attempt.session_id !== undefined) sessions.add(attempt.session_id)
      }
      const registry = this.ctx.get('workspaceRegistry') as {
        archiveSession?: (id: SessionId, options?: { stopActivity?: boolean }) => Promise<unknown>
      } | undefined
      for (const id of sessions) {
        try {
          await registry?.archiveSession?.(SessionId(id), { stopActivity: true })
          if (registry?.archiveSession !== undefined) archived += 1
        } catch (error: unknown) {
          this.ctx.logger.warn(`dsh-sop: archiving node Session ${id} of ${runId} failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    await this.store.delete(runId)
    this.recordRunDeleted(owner, runId)
    return archived
  }

  /** The live engine of a run, recreating one for a persistent awaiting-human record. */
  private async engineFor(runId: string): Promise<{ live: LiveRun; created: boolean }> {
    const existing = this.live.get(runId)
    if (existing !== undefined) return { live: existing, created: false }
    const record = this.store.get(runId)
    if (record === undefined) throw new SopError(`unknown sop run "${runId}"`, 'SOP_RUN_NOT_FOUND')
    const ownerAgent = this.ctx.agents.get(record.session_id as never)
    const definitions = this.definitionsForRecord(record)
    if (definitions.size === 0 && record.nodes.length > 0) {
      throw new SopError(`run "${runId}" has no recorded definitions to re-enter`, 'SOP_RUN_CONFLICT')
    }
    const live = this.buildLive(record, definitions, ownerAgent)
    this.live.set(runId, live)
    return { live, created: true }
  }

  /**
   * Show the owner a decision card for one open gate, when the host offers the
   * user-questions seam. A dismissed or unanswerable card leaves the gate open
   * and its persisted record is the source of truth.
   */
  private async presentGate(runId: string, nodeId: string, payload: JsonValue): Promise<void> {
    const live = this.live.get(runId)
    const questions = this.ctx.get('userQuestions') as { ask: (request: unknown) => Promise<{ answers: { id: string; selected: string[]; custom?: string }[] }> } | undefined
    if (live === undefined || questions === undefined || live.state.ownerAgent === undefined) return
    const record = live.engine.state
    const gate = record.gates.find(item => item.status === 'open' && item.node_id === nodeId)
    if (gate === undefined || gate.presented === true) return
    await live.engine.markGatePresented(gate.gate_id)
    const approveLabel = 'Approve and continue'
    const returnLabel = 'Return for changes'
    const decisionId = 'sop-node-gate-decision'
    const reasonId = 'sop-node-gate-reason'
    let answer
    try {
      answer = await questions.ask({
        questions: [
          {
            id: decisionId,
            header: 'Sop gate',
            question: `Node “${nodeId}” is waiting for its owner. Approve its result and release the nodes after it, or return it for a new Attempt of this same node?`,
            detail: gate.reason ?? JSON.stringify(payload ?? {}),
            options: [
              { label: approveLabel, description: 'Accept the node result and continue the run.' },
              { label: returnLabel, description: 'Create a new Attempt of this node with your reason; no upstream node is redone.' },
            ],
          },
          {
            id: reasonId,
            header: 'Reason',
            question: 'If you are returning the work, what should change?',
            options: [{ label: 'No change needed', description: 'Only used when you approve.' }],
          },
        ],
        agent: live.state.ownerAgent,
      })
    } catch {
      return
    }
    const decision = answer.answers.find(item => item.id === decisionId)
    const reason = answer.answers.find(item => item.id === reasonId)
    if (decision === undefined) return
    if (decision.selected.includes(approveLabel) && decision.custom === undefined) {
      await this.decideGate(runId, nodeId, 'approve')
      return
    }
    if (decision.selected.includes(returnLabel) || decision.custom !== undefined) {
      const feedback = (reason?.custom ?? decision.custom ?? '').trim()
      if (feedback === '') return
      await this.decideGate(runId, nodeId, 'return', feedback)
    }
  }

  /**
   * Settle one open gate. Approval accepts the node's proposal; a return creates
   * a new Attempt on that same node only.
   * @param runId - owning run.
   * @param nodeId - the gated node id, omittable when exactly one gate is open.
   * @param action - approve or return.
   * @param feedback - owner reason for a return.
   */
  async decideGate(
    runId: string,
    nodeId: string | undefined,
    action: 'approve' | 'return',
    feedback?: string,
  ): Promise<RunRecord> {
    const { live, created } = await this.engineFor(runId)
    const record = live.engine.state
    const open = record.gates.filter(gate => gate.status === 'open' && (nodeId === undefined || gate.node_id === nodeId))
    if (open.length === 0) throw new SopError(`run "${runId}" has no open gate${nodeId === undefined ? '' : ` on node "${nodeId}"`}`, 'SOP_GATE_NOT_OPEN')
    if (open.length > 1) throw new SopError(`run "${runId}" has more than one open gate; name the node`, 'SOP_GATE_NOT_OPEN')
    const gate = open[0] as GateRecord
    if (action === 'return') {
      if (feedback === undefined || feedback.trim() === '') {
        throw new SopError('a gate return needs the owner feedback', 'SOP_GATE_TARGET_INVALID')
      }
    }
    await live.engine.decideGate(gate.gate_id, { action, ...feedback === undefined ? {} : { feedback } })
    if (live.engine.isTerminal()) {
      await live.state.executor.disposeAll().catch(() => undefined)
      this.live.delete(runId)
    } else if (created) {
      // The lazily rebuilt engine may continue running after a decision; keep
      // its background driver moving to quiescence.
      live.completion = live.engine.drive().then(() => undefined, () => undefined)
    }
    return structuredClone(live.engine.state)
  }

  /** Close every live run engine on service shutdown, aborting unsettled runs. */
  async dispose(): Promise<void> {
    const live = [...this.live.values()]
    for (const item of live) await item.engine.abort().catch(() => undefined)
    await Promise.allSettled(live.map(item => item.state.executor.disposeAll().catch(() => undefined)))
    this.live.clear()
  }

  /** Parse the source work node's JSON item list into normalized foreach items. */
  private foreachItemsFrom(source: { output_text?: string | undefined; outputs?: Record<string, JsonValue> | undefined }): { ok: true; items: Array<{ id: string; input: JsonValue }> } | { ok: false; error: string } {
    const candidates: unknown[] = []
    if (source.output_text !== undefined) candidates.push(source.output_text)
    for (const value of Object.values(source.outputs ?? {})) candidates.push(value)
    let list: unknown[] | undefined
    let parsedAny = false
    for (const candidate of candidates) {
      let value: unknown = candidate
      if (typeof candidate === 'string') {
        const text = candidate.trim()
        const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/u)
        try { value = JSON.parse(fenced?.[1] ?? text) } catch { continue }
      }
      parsedAny = true
      if (Array.isArray(value)) { list = value; break }
      if (value !== null && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items)) {
        list = (value as { items: unknown[] }).items
        break
      }
    }
    if (list === undefined) {
      return { ok: false, error: parsedAny ? 'the foreach source output is not a JSON array of items' : 'the foreach source has no JSON output to read items from' }
    }
    const items: Array<{ id: string; input: JsonValue }> = []
    const seen = new Set<string>()
    for (const [index, raw] of list.entries()) {
      if (raw === null || typeof raw !== 'object') return { ok: false, error: `foreach items[${String(index)}] must be an object with a string id` }
      const record = raw as { id?: unknown; input?: unknown }
      if (typeof record.id !== 'string' || record.id.trim() === '') return { ok: false, error: `foreach items[${String(index)}].id must be a non-empty string` }
      const id = record.id.trim()
      if (id.length > 40 || /[\s./\\]/u.test(id)) return { ok: false, error: `foreach items[${String(index)}].id "${id}" is not a short identifier without dots or spaces` }
      if (seen.has(id)) return { ok: false, error: `foreach items[${String(index)}].id "${id}" is duplicated` }
      seen.add(id)
      items.push({ id, input: (record.input ?? null) as JsonValue })
    }
    return { ok: true, items }
  }

  /** Expand a foreach boundary into its formal per-item nodes and edges. */
  private async expandForeach(
    request: ForeachExpansionRequest,
    _pin: ReadonlyMap<string, NodeDefinition>,
  ): Promise<{ ok: true; expansion: ForeachExpansion } | { ok: false; error: string }> {
    const spec = request.definition.spec
    if (spec.kind !== 'foreach') return { ok: false, error: 'the boundary definition is not a foreach' }
    const parsedItems = this.foreachItemsFrom(request.source)
    if (!parsedItems.ok) return { ok: false, error: parsedItems.error }
    const items = parsedItems.items
    let resolved: ResolvedTemplate
    try {
      resolved = await this.resolveTemplateVersion(spec.template_id, spec.version)
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    const expanded = await expandTemplateReferences(
      { graph: resolved.graph, definitions: resolved.definitions },
      this.templateLookup(),
      { maxNodes: this.options.maxExpandedTasks, maxDepth: this.options.maxNestedDepth },
    )
    if (!expanded.ok) return { ok: false, error: expanded.errors.join('; ') }
    const total = request.run.nodes.length + items.length * expanded.graph.nodes.length
    if (total > this.options.maxExpandedTasks) {
      return { ok: false, error: `foreach would expand to ${String(total)} node instances, above the host limit of ${String(this.options.maxExpandedTasks)}` }
    }
    const nodeId = request.boundary.node_id
    const nodes: NodeInstance[] = []
    const edges: Array<import('./model.ts').GraphEdge> = []
    const definitions = new Map<string, NodeDefinition>()
    for (const item of items) {
      const prefix = `${nodeId}.${item.id}.`
      const incoming = new Set(expanded.graph.edges.map(edge => `${edge.to}`))
      for (const graphNode of expanded.graph.nodes) {
        const definition = expanded.definitions.get(graphNode.id)
        if (definition === undefined) return { ok: false, error: `foreach child node "${graphNode.id}" has no definition` }
        const entry = !incoming.has(graphNode.id)
        const instance: NodeInstance = {
          node_id: prefix + graphNode.id,
          definition: graphNode.definition,
          ...graphNode.config === undefined ? {} : { config: graphNode.config },
          owner_id: request.boundary.owner_id,
          state: entry ? 'ready' : 'waiting',
          attempts: [],
          instance: `${nodeId}.${item.id}`,
          ...entry ? { entry: item.input, inputs: { ...request.boundary.inputs, entry: item.input } } : {},
          ...definition.spec.kind === 'check' ? { check: true } : {},
          ...definition.spec.kind === 'foreach' ? { boundary: 'foreach' as const } : {},
        }
        nodes.push(instance)
        definitions.set(instance.node_id, definition)
      }
      for (const edge of expanded.graph.edges) {
        edges.push({ ...edge, from: prefix + edge.from, to: prefix + edge.to })
      }
    }
    return { ok: true, expansion: { nodes, definitions, edges, items: items.map(item => item.id) } }
  }

  /**
   * Perform one internal capability invocation inside the current attempt.
   * @param state - the live run closure.
   * @param request - target, context bundle, and cancellation signal.
   */
  private async invokeCapabilityFor(
    state: LiveState,
    request: CapabilityRequest,
  ): Promise<CapabilityResult> {
    if (state.depth >= this.options.maxNestedDepth) {
      return { status: 'failed', error: `capability nesting exceeds the host ceiling of ${String(this.options.maxNestedDepth)}` }
    }
    if (request.signal.aborted) return { status: 'cancelled' }
    if ('node' in request.target) {
      return { status: 'failed', error: `capability target node "${request.target.node}" was not resolved to a definition` }
    }
    if ('definition' in request.target) {
      let definition: NodeDefinition | undefined
      for (const candidate of state.record.definitions ?? []) {
        if (candidate.id === request.target.definition.id && candidate.version === request.target.definition.version) definition = candidate
      }
      if (definition === undefined) {
        const resolved = await this.definitions.resolve(request.target.definition.id, request.target.definition.version)
        if (resolved.status === 'available') definition = resolved.definition
      }
      if (definition === undefined) {
        return { status: 'failed', error: `capability ${request.target.definition.id}@${String(request.target.definition.version)} is missing` }
      }
      if (definition.spec.kind === 'agent') return this.invokeAgentCapability(state, definition, request)
      if (definition.spec.kind === 'check') return this.invokeCheckCapability(state, definition, request)
      return { status: 'failed', error: `definition ${definition.id}@${String(definition.version)} is a ${definition.spec.kind} node, not callable as a standalone capability` }
    }
    const templateId = request.target.template.template_id
    return this.invokeTemplateCapability(state, templateId, request.target.template.version, request)
  }

  /** Invoke a work node definition's instruction in an internal child Session. */
  private async invokeAgentCapability(
    state: LiveState,
    definition: NodeDefinition,
    request: CapabilityRequest,
  ): Promise<CapabilityResult> {
    if (definition.spec.kind !== 'agent') return { status: 'failed', error: 'not a work definition' }
    const parentNode = state.record.nodes.find(node => node.node_id === request.parent_node_id)
    const parentAgent = state.executor.agentFor(request.parent_node_id)
      ?? (parentNode?.current_session_id === undefined ? undefined : state.executor.agentFor(request.parent_node_id))
      ?? state.ownerAgent
    if (parentAgent === undefined) return { status: 'failed', error: 'no live parent Session is available for the capability invocation' }
    const backend = state.record.defaults?.agent ?? this.options.defaultProvider
    const bundle = typeof request.context === 'object' && request.context !== null && !Array.isArray(request.context)
      ? request.context as Record<string, JsonValue>
      : {}
    const input: Record<string, JsonValue> = {
      ...typeof bundle.inputs === 'object' && bundle.inputs !== null && !Array.isArray(bundle.inputs)
        ? bundle.inputs as Record<string, JsonValue>
        : {},
      ...bundle.params === undefined || bundle.params === null ? {} : { params: bundle.params },
      ...typeof bundle.upstream === 'object' && bundle.upstream !== null && !Array.isArray(bundle.upstream)
        ? { upstream: bundle.upstream }
        : {},
      ...bundle.feedback === undefined || bundle.feedback === null ? {} : { rework: { feedback: bundle.feedback } },
    }
    let activation
    try {
      activation = await this.ctx.subagents.startActivation({
        provider: this.ctx.subagents.getProvider(backend) === undefined ? this.options.defaultProvider : backend,
        label: `sop ${state.record.run_id} capability ${definition.id}@${String(definition.version)}`,
        delivery: 'caller',
        parent: parentAgent,
        prompt: [{
          type: 'text',
          text: JSON.stringify({
            capability: { definition: { id: definition.id, version: definition.version } },
            do: definition.spec.do,
            ...definition.spec.output === undefined ? {} : { output: definition.spec.output },
            input,
            context: request.context,
            answer: 'Complete the capability work and reply with its result.',
          }),
        }],
        signal: request.signal,
      })
    } catch (error: unknown) {
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
    try {
      const result = await activation.result
      if (result.stopReason !== 'completed') {
        return { status: 'cancelled', error: result.diagnostic ?? `capability stopped with ${result.stopReason}` }
      }
      const output = result.output.filter(block => block.type === 'text').map(block => block.text).join('')
      return { status: 'succeeded', output }
    } finally {
      await activation.dispose().catch(() => undefined)
    }
  }

  /** Invoke a check node definition's verifier group over the supplied context. */
  private async invokeCheckCapability(
    state: LiveState,
    definition: NodeDefinition,
    request: CapabilityRequest,
  ): Promise<CapabilityResult> {
    if (definition.spec.kind !== 'check') return { status: 'failed', error: 'not a check definition' }
    const parentNode = state.record.nodes.find(node => node.node_id === request.parent_node_id)
    const syntheticNode = `capability-${definition.id.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`
    const node: NodeInstance = {
      node_id: syntheticNode,
      definition: { id: definition.id, version: definition.version },
      owner_id: parentNode?.owner_id ?? currentUserName(),
      state: 'running',
      attempts: [],
      check: true,
    }
    const result = await state.executor.runAttempt({
      run_id: state.record.run_id,
      node_id: syntheticNode,
      attempt_id: request.attempt_id,
      attempt_number: 1,
      definition,
      node,
      inputs: { context: JSON.stringify(request.context) },
      phase: 'attempt',
      signal: request.signal,
    })
    if (result.status === 'failed') return { status: 'failed', error: result.message ?? result.failure?.message }
    if (result.status === 'cancelled') return { status: 'cancelled' }
    const passed = (result.verdicts ?? []).every(verdict => verdict.pass && verdict.mechanical === undefined)
    return {
      status: passed ? 'succeeded' : 'failed',
      output: JSON.stringify(result.verdicts ?? []),
      ...passed ? {} : { error: 'the check capability rejected the context' },
    }
  }

  /** Invoke another template version as an internal SOP inside the current Attempt. */
  private async invokeTemplateCapability(
    state: LiveState,
    templateId: string,
    version: number | undefined,
    request: CapabilityRequest,
  ): Promise<CapabilityResult> {
    let resolved: ResolvedTemplate
    try {
      resolved = await this.resolveTemplateVersion(templateId, version)
    } catch (error: unknown) {
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
    const expanded = await expandTemplateReferences(
      { graph: resolved.graph, definitions: resolved.definitions },
      this.templateLookup(),
      { maxNodes: this.options.maxExpandedTasks, maxDepth: this.options.maxNestedDepth },
    )
    if (!expanded.ok) return { status: 'failed', error: expanded.errors.join('; ') }
    const invocationId = randomUUID().replaceAll('-', '').slice(0, 10)
    const nestedRunId = `${state.record.run_id}-inv-${invocationId}`
    const nestedDir = join(this.runDirOf(state.record), 'invocations', invocationId)
    await mkdir(nestedDir, { recursive: true })
    const parentOwner = state.record.nodes.find(node => node.node_id === request.parent_node_id)?.owner_id ?? currentUserName()
    const defaults = this.snapshotDefaults(resolved.record.versions.find(item => item.version === resolved.version)?.defaults, state.record.defaults)
    const record = createRunRecord({
      runId: nestedRunId,
      sessionId: state.record.session_id,
      templateId,
      templateName: resolved.templateName,
      templateVersion: resolved.version,
      workspace: state.workspace,
      graph: expanded.graph,
      definitions: expanded.definitions,
      defaults,
      params: request.context,
      defaultOwner: parentOwner,
      now: Date.now(),
      graphHash: hashGraph(expanded.graph, expanded.definitions, defaults),
    })
    const nestedState: LiveState = {
      record,
      depth: state.depth + 1,
      executor: undefined as unknown as NodeExecutor,
      workspace: state.workspace,
      runDir: nestedDir,
      ownerAgent: state.ownerAgent,
    }
    const nestedExecutor = new NodeExecutor({
      ctx: this.ctx,
      runId: nestedRunId,
      runDir: nestedDir,
      workspace: state.workspace,
      defaults,
      defaultProvider: this.options.defaultProvider,
      defaultLlmProvider: defaults.provider,
      defaultModel: defaults.model,
      timeoutMs: this.options.taskTimeoutMs,
      allowScriptChecks: this.options.allowScriptChecks,
      maxCheckTimeoutMs: this.options.maxCheckTimeoutMs,
      maxParallelChecks: this.options.maxParallelChecks,
      artifactsFor: nodeId => {
        const artifacts = new Map<string, string>()
        for (const node of nestedState.record.nodes) {
          if (node.node_id === nodeId || node.outcome !== 'success') continue
          if (node.output_text !== undefined) artifacts.set(node.node_id, node.output_text)
          else if (node.outputs !== undefined) artifacts.set(node.node_id, JSON.stringify(node.outputs))
        }
        return artifacts
      },
      onQuestionWait: (nodeId, waiting) => {
        void nestedEngine.setQuestionWaiting(nodeId, waiting).catch(() => undefined)
      },
    })
    nestedState.executor = nestedExecutor
    const nestedDeps: EngineDeps = {
      runner: nestedExecutor,
      invokeCapability: req => this.invokeCapabilityFor(nestedState, req),
      persist: async snapshot => { nestedState.record = snapshot },
      concurrency: this.options.maxConcurrentTasks,
      retryCeiling: { maxAttempts: this.options.maxTaskAttempts, maxBackoffMs: this.options.maxRetryBackoffMs },
      repairBudget: this.options.repairBudget,
      newId: prefix => `${prefix}-${randomUUID().replaceAll('-', '').slice(0, 10)}`,
      expandForeach: request => this.expandForeach(request, this.definitionsForRecord(request.run)),
    }
    const nestedEngine = new RunEngine(record, expanded.definitions, nestedDeps)
    const abortListener = (): void => { void nestedEngine.abort() }
    request.signal.addEventListener('abort', abortListener, { once: true })
    try {
      const final = await nestedEngine.run()
      const nodes = Object.fromEntries(final.nodes.map(node => [node.node_id, {
        state: node.state,
        ...node.outcome === undefined ? {} : { outcome: node.outcome },
        ...node.outputs === undefined ? {} : { outputs: node.outputs },
        ...node.output_text === undefined ? {} : { outputText: node.output_text },
      }]))
      if (final.status === 'awaiting_human') {
        return { status: 'failed', error: 'the capability SOP needs a human decision; it must be handled through the parent node\'s Gate', nodes }
      }
      if (final.status === 'succeeded') {
        return {
          status: 'succeeded',
          nodes,
          output: JSON.stringify(Object.fromEntries(final.nodes
            .filter(node => node.outcome === 'success')
            .map(node => [node.node_id, node.outputs ?? node.output_text ?? '']))),
        }
      }
      if (final.status === 'aborted') return { status: 'cancelled', nodes }
      return { status: 'failed', nodes, error: `the capability SOP ended ${final.status}` }
    } finally {
      request.signal.removeEventListener('abort', abortListener)
      await nestedExecutor.disposeAll().catch(() => undefined)
    }
  }

  /** The run directory of one record. */
  private runDirOf(record: RunRecord): string {
    return join(this.options.runsDir, record.run_id)
  }
}
