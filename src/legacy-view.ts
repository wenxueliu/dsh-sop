/**
 * Read-only adaptation of final-design records to the browser's existing task
 * vocabulary. The authority stays the RunRecord and TemplateRecord; these
 * functions only shape JSON for the current views until their native node,
 * invocation, and artifact surfaces replace the old task rows.
 * @module dsh-sop/legacy-view
 */

import { stringify as stringifyYaml } from 'yaml'
import type { NodeDefinition, TemplateDefaults, TemplateRecord, TemplateVersion } from './model.ts'
import type { StagedPreview } from './service.ts'
import type { DraftTarget } from './template-authoring.ts'

/** Resolve one exact node definition version for display. */
export type DefinitionLookup = (id: string, version: number) => Promise<NodeDefinition | undefined>

const TASK_STATUS: Record<string, string> = {
  waiting: 'pending', ready: 'pending', running: 'in_progress', awaiting_gate: 'awaiting_human',
  settled: 'done', cancelled: 'skipped',
}

const RUN_STATUS: Record<string, string> = {
  running: 'running', awaiting_human: 'running', succeeded: 'succeeded', failed: 'failed',
  aborted: 'aborted', interrupted: 'interrupted',
}

function retryOf(retry?: { max_attempts?: number | undefined; backoff_ms?: number | undefined; max_backoff_ms?: number | undefined }): Record<string, unknown> | undefined {
  if (retry === undefined) return undefined
  return {
    ...retry.max_attempts === undefined ? {} : { maxAttempts: retry.max_attempts },
    ...retry.backoff_ms === undefined ? {} : { backoffMs: retry.backoff_ms },
    ...retry.max_backoff_ms === undefined ? {} : { maxBackoffMs: retry.max_backoff_ms },
  }
}

function defaultsOf(defaults: TemplateDefaults | undefined): Record<string, unknown> | undefined {
  if (defaults === undefined) return undefined
  return {
    ...defaults.provider === undefined ? {} : { provider: defaults.provider },
    ...defaults.agent === undefined ? {} : { agent: defaults.agent },
    ...defaults.model === undefined ? {} : { model: defaults.model },
    ...defaults.reasoning_effort === undefined ? {} : { reasoningEffort: defaults.reasoning_effort },
    ...defaults.max_tokens === undefined ? {} : { maxTokens: defaults.max_tokens },
    ...defaults.agent_preset === undefined ? {} : { agentPreset: defaults.agent_preset },
    ...defaults.retry === undefined ? {} : { retry: retryOf(defaults.retry) },
    ...defaults.repair_budget === undefined ? {} : { repairBudget: defaults.repair_budget },
    ...defaults.check_parallelism === undefined ? {} : { checkParallelism: defaults.check_parallelism },
    ...defaults.check_timeout_ms === undefined ? {} : { checkTimeoutMs: defaults.check_timeout_ms },
  }
}

function checksOf(definition: NodeDefinition | undefined): unknown[] | undefined {
  if (definition?.spec.kind !== 'check') return undefined
  return definition.spec.checks.map(check => check.kind === 'script'
    ? {
      kind: 'script',
      run: check.run,
      ...check.workdir === undefined ? {} : { workdir: check.workdir },
      ...check.timeout_ms === undefined ? {} : { timeoutMs: check.timeout_ms },
      onFail: { target: check.failure_route ?? '' },
    }
    : {
      kind: 'model',
      rubric: check.rubric,
      causes: check.causes.map(cause => ({
        id: cause.id,
        when: cause.when,
        target: cause.failure_route ?? check.failure_route ?? null,
      })),
      ...check.agent === undefined ? {} : { agent: check.agent },
      ...check.model === undefined ? {} : { model: check.model },
      ...check.reasoning_effort === undefined ? {} : { reasoningEffort: check.reasoning_effort },
      ...check.max_tokens === undefined ? {} : { maxTokens: check.max_tokens },
      ...check.agent_preset === undefined ? {} : { agentPreset: check.agent_preset },
    })
}

/** One template version's authoring YAML document. */
export function templateVersionDocument(record: TemplateRecord, version: TemplateVersion): string {
  return stringifyYaml({
    template_id: record.template_id,
    name: record.name,
    ...record.description === undefined ? {} : { description: record.description },
    ...version.defaults === undefined ? {} : { defaults: version.defaults },
    graph: version.graph,
  }, { lineWidth: 0 })
}

/**
 * Convert one template record to the browser's template card, plus the raw
 * documents.
 *
 * The authored `graph` and the exact `definitions` it references are the
 * template page's primary data. `tasks` is derived from that same graph and
 * kept for the run-side views and old clients; a node whose definition is
 * missing stays in the graph and is only marked missing by the UI.
 */
export async function legacyTemplateCard(record: TemplateRecord, lookup: DefinitionLookup): Promise<Record<string, unknown>> {
  const versions: Record<string, unknown>[] = []
  const documents: Record<number, string> = {}
  for (const version of record.versions) {
    documents[version.version] = templateVersionDocument(record, version)
    const byTarget = new Map<string, string[]>()
    for (const edge of version.graph.edges) {
      const list = byTarget.get(edge.to) ?? []
      list.push(edge.from)
      byTarget.set(edge.to, list)
    }
    // Run-page / legacy-client compatibility only: the template page reads
    // `graph` + `definitions`, while RunsView and TaskView still take tasks.
    const tasks: Record<string, unknown>[] = []
    const definitions = new Map<string, NodeDefinition>()
    for (const node of version.graph.nodes) {
      const definition = await lookup(node.definition.id, node.definition.version)
      if (definition !== undefined) definitions.set(`${definition.id}@${String(definition.version)}`, definition)
      const spec = definition?.spec
      const doText = spec?.kind === 'agent' ? spec.do : spec === undefined ? `definition ${node.definition.id}@${String(node.definition.version)}` : undefined
      const subSop = spec?.kind === 'template'
        ? { templateId: spec.template_id, ...spec.version === undefined ? {} : { version: spec.version } }
        : spec?.kind === 'foreach'
          ? { templateId: spec.template_id, ...spec.version === undefined ? {} : { version: spec.version } }
          : undefined
      const checks = checksOf(definition)
      const config = node.config
      tasks.push({
        id: node.id,
        ...doText === undefined ? {} : { do: doText },
        ...subSop === undefined ? {} : { subSop },
        dependsOn: byTarget.get(node.id) ?? [],
        ...config?.agent === undefined ? {} : { agent: config.agent },
        ...config?.model === undefined ? {} : { model: config.model },
        ...config?.reasoning_effort === undefined ? {} : { reasoningEffort: config.reasoning_effort },
        ...config?.max_tokens === undefined ? {} : { maxTokens: config.max_tokens },
        ...config?.agent_preset === undefined ? {} : { agentPreset: config.agent_preset },
        ...spec?.kind === 'agent' && spec.output !== undefined ? { output: spec.output } : {},
        ...config?.retry === undefined ? {} : { retry: retryOf(config.retry) },
        ...config?.human === true ? { human: true } : {},
        ...checks === undefined ? {} : { checks },
        ...checks === undefined ? {} : { maxReturns: config?.repair_budget ?? version.defaults?.repair_budget ?? 0 },
      })
    }
    versions.push({
      version: version.version,
      tasks,
      graph: version.graph,
      definitions: [...definitions.values()],
      createdAt: version.created_at,
      ...version.defaults === undefined ? {} : { defaults: defaultsOf(version.defaults) },
    })
  }
  return {
    id: record.template_id,
    name: record.name,
    ...record.description === undefined ? {} : { description: record.description },
    ...record.file === undefined ? {} : { file: record.file },
    currentVersion: record.current_version,
    versions,
    ...record.archived === true ? { archived: true } : {},
    documents,
  }
}

function invocationViews(run: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(run.invocations) ? run.invocations as Record<string, unknown>[] : []).map(invocation => {
    const target = invocation.target as Record<string, unknown> | undefined
    const definition = target !== null && typeof target === 'object' && 'definition' in target
      ? target.definition as { id?: string; version?: number }
      : undefined
    const template = target !== null && typeof target === 'object' && 'template' in target
      ? target.template as { template_id?: string; version?: number }
      : undefined
    return {
      invocationId: invocation.invocation_id,
      parentNodeId: invocation.parent_node_id,
      attemptId: invocation.attempt_id,
      ...definition === undefined ? {} : { target: { definition } },
      ...template === undefined ? {} : { target: { template: { templateId: template.template_id, ...template.version === undefined ? {} : { version: template.version } } } },
      status: invocation.status,
      startedAt: invocation.started_at,
      ...invocation.ended_at === undefined ? {} : { endedAt: invocation.ended_at },
      ...invocation.error === undefined ? {} : { error: invocation.error },
      ...invocation.output === undefined ? {} : { output: invocation.output },
      ...invocation.nodes === undefined ? {} : { nodes: invocation.nodes },
    }
  })
}

function artifactViews(run: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(run.artifacts) ? run.artifacts as Record<string, unknown>[] : []).map(artifact => ({
    revisionId: artifact.revision_id,
    nodeId: artifact.node_id,
    attemptId: artifact.attempt_id,
    path: artifact.path,
    ...artifact.sha256 === undefined ? {} : { sha256: artifact.sha256 },
    publishedAt: artifact.published_at,
    ...artifact.supersedes === undefined ? {} : { supersedes: artifact.supersedes },
  }))
}

function notificationViews(run: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(run.notifications) ? run.notifications as Record<string, unknown>[] : []).map(event => ({
    eventId: event.event_id,
    kind: event.kind,
    runId: event.run_id,
    ...event.node_id === undefined ? {} : { nodeId: event.node_id },
    ...event.owner_id === undefined ? {} : { ownerId: event.owner_id },
    payload: event.payload,
    createdAt: event.created_at,
    dedupKey: event.dedup_key,
  }))
}

/** Convert a final run view to the browser's indexed run row. */
export function legacyRunCard(view: Record<string, unknown>): Record<string, unknown> {
  const nodes = Array.isArray(view.nodes) ? view.nodes as Record<string, unknown>[] : []
  const graph = view.graph as { nodes?: { id: string; config?: { human?: boolean } }[]; edges?: { from: string; to: string }[] } | undefined
  const human = new Map<string, boolean>()
  for (const node of graph?.nodes ?? []) if (node.config?.human === true) human.set(node.id, true)
  const deps = new Map<string, string[]>()
  for (const edge of graph?.edges ?? []) {
    const list = deps.get(edge.to) ?? []
    list.push(edge.from)
    deps.set(edge.to, list)
  }
  const invocations = invocationViews(view)
  const artifacts = artifactViews(view)
  const notifications = notificationViews(view)
  const tasks = nodes.map(node => {
    const attempts = Array.isArray(node.attempts) ? node.attempts as Record<string, unknown>[] : []
    const lastFailure = [...attempts].reverse().map(attempt => attempt.failure as Record<string, unknown> | undefined).find(failure => failure !== undefined)
    const verdicts = Array.isArray(node.verdicts) ? node.verdicts as Record<string, unknown>[] : undefined
    const state = typeof node.state === 'string' ? node.state : 'waiting'
    const outcome = typeof node.outcome === 'string' ? node.outcome : undefined
    let status = TASK_STATUS[state] ?? 'pending'
    if (state === 'waiting' && node.waitingFor === 'gate') status = 'awaiting_human'
    if (state === 'settled') {
      status = outcome === 'success' ? 'done'
        : outcome === 'not_selected' ? 'skipped'
          : outcome === 'failure' || outcome === 'blocked' ? 'failed' : 'done'
    }
    return {
      id: node.id,
      status,
      title: node.id,
      dependsOn: deps.get(node.id as string) ?? [],
      ...typeof node.outputText === 'string' ? { output: node.outputText } : {},
      ...node.outputs === undefined ? {} : { outputs: node.outputs },
      ...typeof node.failureRoute === 'string' ? { failureRoute: node.failureRoute } : {},
      ...typeof node.repairsSpent === 'number' ? { repairsSpent: node.repairsSpent } : {},
      ...invocations.filter(invocation => invocation.parentNodeId === node.id).length === 0 ? {} : {
        invocations: invocations.filter(invocation => invocation.parentNodeId === node.id),
      },
      ...artifacts.filter(artifact => artifact.nodeId === node.id).length === 0 ? {} : {
        artifacts: artifacts.filter(artifact => artifact.nodeId === node.id),
      },
      ...typeof node.owner === 'string' ? { owner: node.owner } : {},
      ...typeof node.sessionId === 'string' ? { childSessionId: node.sessionId } : {},
      ...attempts.length > 0 ? { attempts: attempts.length } : {},
      ...attempts.some(attempt => typeof attempt.sessionId === 'string')
        ? { attemptSessions: attempts.map(attempt => attempt.sessionId).filter((id): id is string => typeof id === 'string') }
        : {},
      ...lastFailure === undefined ? {} : {
        failure: {
          kind: lastFailure.kind, severity: lastFailure.severity, retryable: lastFailure.retryable,
          message: lastFailure.message, attempt: attempts.length, observedAt: lastFailure.observed_at,
        },
      },
      ...node.restored === true ? { restored: true } : {},
      ...typeof node.kind === 'string' && node.kind === 'check' ? { check: true } : {},
      ...typeof node.repairsSpent === 'number' ? { returns: node.repairsSpent } : {},
      ...verdicts === undefined ? {} : {
        verdicts: verdicts.map((verdict, index) => ({
          index,
          kind: verdict.kind,
          pass: verdict.pass,
          ...verdict.cause === undefined ? {} : { cause: verdict.cause },
          ...verdict.target === undefined ? {} : { target: verdict.target },
          ...verdict.reason === undefined ? {} : { reason: verdict.reason },
          ...verdict.mechanical === undefined ? {} : { mechanical: verdict.mechanical },
          ...verdict.exit_code === undefined ? {} : { exitCode: verdict.exit_code },
          ...verdict.stderr_tail === undefined ? {} : { stderrTail: verdict.stderr_tail },
          ...verdict.evidence !== undefined && typeof verdict.evidence === 'object'
            ? (() => {
              const [entry] = Object.entries(verdict.evidence as Record<string, string>)
              return entry === undefined ? {} : { evidence: { task: entry[0], quote: entry[1] } }
            })()
            : {},
        })),
      },
      ...typeof node.instance === 'string' ? { instance: node.instance } : {},
      ...human.get(node.id as string) === true ? { human: true } : {},
      ...attempts.length > 1 ? { round: attempts.length } : {},
      ...typeof node.state === 'string' && node.state === 'awaiting_gate' ? { status: 'awaiting_human' } : {},
    }
  })
  const gates = Array.isArray(view.gates) ? view.gates as Record<string, unknown>[] : []
  const instances = nodes
    .filter(node => typeof node.instance === 'string')
    .map(node => ({ path: node.instance, templateId: view.templateId, templateName: view.templateName, templateVersion: view.templateVersion }))
  const dedupedInstances = [...new Map(instances.map(instance => [instance.path, instance])).values()]
  return {
    runId: view.runId,
    sessionId: view.sessionId,
    templateId: view.templateId,
    templateName: view.templateName ?? view.templateId,
    templateVersion: view.templateVersion,
    status: RUN_STATUS[String(view.status)] ?? view.status,
    startedAt: view.startedAt,
    ...view.endedAt === undefined ? {} : { endedAt: view.endedAt },
    ...view.params === undefined ? {} : { params: view.params },
    ...view.resumedFrom === undefined ? {} : { resumedFrom: view.resumedFrom },
    ...invocations.length === 0 ? {} : { invocations },
    ...artifacts.length === 0 ? {} : { artifacts },
    ...notifications.length === 0 ? {} : { notifications },
    ...dedupedInstances.length === 0 ? {} : { instances: dedupedInstances },
    tasks,
    ...gates.length === 0 ? {} : {
      gates: gates.map(gate => ({
        taskId: gate.nodeId, round: 1, targets: [gate.nodeId],
        ...gate.presented === true ? { presented: true } : {},
      })),
    },
  }
}

/**
 * Convert a staged draft to the browser's preview card.
 *
 * The preview carries the draft graph and its resolved definitions (with
 * `nodeDefinitions` overlaid before lookup) for the template page, plus the
 * graph-derived tasks for the run-side views and old clients.
 */
export async function legacyPreviewCard(sessionId: string, staged: StagedPreview, lookup: DefinitionLookup): Promise<Record<string, unknown>> {
  const draft = staged.draft
  const target: DraftTarget = staged.target
  const previewRecord: TemplateRecord = {
    template_id: target.templateId ?? 'preview',
    name: draft.name,
    ...draft.description === undefined ? {} : { description: draft.description },
    current_version: target.version,
    versions: [{
      version: target.version,
      created_at: Date.now(),
      graph: draft.graph,
      ...draft.defaults === undefined ? {} : { defaults: draft.defaults },
    }],
  }
  const overlay = new Map((draft.nodeDefinitions ?? []).map(definition => [`${definition.id}@${String(definition.version)}`, definition]))
  const card = await legacyTemplateCard(previewRecord, async (id, version) => overlay.get(`${id}@${String(version)}`) ?? lookup(id, version))
  const version = (card.versions as Record<string, unknown>[])[0]
  return {
    previewId: sessionId,
    stagedAt: Date.now(),
    draft: {
      name: draft.name,
      ...draft.description === undefined ? {} : { description: draft.description },
      tasks: version?.tasks ?? [],
      graph: draft.graph,
      definitions: version?.definitions ?? [],
      documents: { [target.version]: templateVersionDocument({
        template_id: previewRecord.template_id,
        name: previewRecord.name,
        ...previewRecord.description === undefined ? {} : { description: previewRecord.description },
        current_version: previewRecord.current_version,
        versions: previewRecord.versions,
      }, previewRecord.versions[0]!) },
    },
    target: {
      version: target.version,
      ...target.templateId === undefined ? {} : { templateId: target.templateId },
      ...target.currentVersion === undefined ? {} : { currentVersion: target.currentVersion },
    },
  }
}
