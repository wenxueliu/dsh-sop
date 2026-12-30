/**
 * Execution of one node Attempt: the work-node main Session, its Node Report,
 * the check node's verifier group, and the verifier seams.
 *
 * A work node is a persistent ordinary main Session. The Coordinator sends one
 * task message per Attempt and waits for the node to write its status file; the
 * Session's final chat text is never the result. A check node keeps a main
 * Session for its owner interactions while the coordinator runs its verifiers
 * in parallel child Sessions or through the host shell.
 * @module dsh-sop/node-execution
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subagent'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SessionId as brandSessionId } from '@deepseek-ai/dsh-session'
import type { AttemptContext, AttemptResult, DeliverableRef, NodeRunner } from './engine.ts'
import type {
  CheckDefinition,
  CheckNodeSpec,
  NodeConfig,
  NodeDefinition,
  NodeInstance,
  TemplateDefaults,
  Verdict,
} from './model.ts'
import { readNodeReport, reportPath, attemptDirectory } from './node-report.ts'

/** The message source that marks an orchestrator task message inside a node Session. */
declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'sop-task': {
      kind: 'sop-task'
      runId: string
      nodeId: string
      attemptId: string
      taskKind: 'task' | 'retry' | 'gate-return' | 'repair'
    }
  }
}

/** Runtime configuration resolved for one node instance. */
export interface ResolvedNodeRuntime {
  provider?: string | undefined
  agent?: string | undefined
  model?: string | undefined
  reasoningEffort?: string | undefined
  maxTokens?: number | undefined
  agentPreset?: string | undefined
}

/** Merge template defaults and instance config for one node. */
export function resolveNodeRuntime(
  defaults: TemplateDefaults | undefined,
  config: NodeConfig | undefined,
  defaultProvider: string | undefined,
): ResolvedNodeRuntime {
  const provider = config?.provider ?? defaults?.provider ?? defaultProvider
  const agent = config?.agent ?? defaults?.agent
  const model = config?.model ?? defaults?.model
  const reasoningEffort = config?.reasoning_effort ?? defaults?.reasoning_effort
  const maxTokens = config?.max_tokens ?? defaults?.max_tokens
  const agentPreset = config?.agent_preset ?? defaults?.agent_preset
  return {
    ...provider === undefined ? {} : { provider },
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...agentPreset === undefined ? {} : { agentPreset },
  }
}

/** What the node runner needs from the host. */
export interface NodeExecutionOptions {
  ctx: Context
  runId: string
  runDir: string
  workspace: string
  defaults?: TemplateDefaults | undefined
  /** The plugin's configured default subagent/agent backend. */
  defaultProvider: string
  /** Fallback LLM provider and model when no template/node names them. */
  defaultLlmProvider?: string | undefined
  defaultModel?: string | undefined
  timeoutMs: number
  allowScriptChecks: boolean
  maxCheckTimeoutMs: number
  maxParallelChecks: number
  /** The check node's view of the artifacts it may cite, keyed by upstream node id. */
  artifactsFor?: (nodeId: string) => ReadonlyMap<string, string>
  /** Called when a node waits for/returns from an ask_user_question card. */
  onQuestionWait?: (nodeId: string, waiting: boolean) => void
  /** Session ids the node runner created or reused, for cleanup at run end. */
  onSession?: (nodeId: string, sessionId: string) => void
}

/** One opened session handle owned by the run. */
interface SessionEntry {
  agent: Agent
  handle: AgentHandle
  sessionId: string
}

/** One shell run outcome, as the script check reads it. */
interface ShellRunOutcome {
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
  timeoutMs: number
  stderr: { text: string }
  sandbox?: { denied: boolean } | undefined
}

/** The narrow shell service seam. */
interface ShellService {
  resolve(request: { command: string; workdir?: string; timeoutMs?: number; signal?: AbortSignal }): unknown
  execute(spec: unknown): Promise<{ result(): Promise<ShellRunOutcome> }>
}

/** Race a promise against an AbortSignal. */
async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | 'aborted'> {
  if (signal.aborted) return 'aborted'
  const aborted = new Promise<'aborted'>(resolve => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true })
  })
  return Promise.race([promise, aborted])
}

/** Hash one report file's bytes. */
async function hashFile(path: string): Promise<string | undefined> {
  try {
    const bytes = await readFile(path)
    return createHash('sha256').update(bytes).digest('hex')
  } catch {
    return undefined
  }
}

/** Collapse whitespace for evidence matching. */
function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Validate a model check's answer against its declared causes and visible artifacts. */
function validateModelAnswer(
  raw: unknown,
  check: Extract<CheckDefinition, { kind: 'model' }>,
  artifacts: ReadonlyMap<string, string>,
): { pass: true } | { pass: false; cause: string; failureRoute?: string; reason: string; evidence?: Record<string, string> } | { invalid: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { invalid: 'the verdict must be a JSON object' }
  const object = raw as Record<string, unknown>
  const unknown = Object.keys(object).find(key => !['pass', 'cause', 'evidence', 'reason'].includes(key))
  if (unknown !== undefined) return { invalid: `the verdict has an unknown field "${unknown}"` }
  if (typeof object.pass !== 'boolean') return { invalid: 'the verdict needs a boolean "pass"' }
  if (object.pass) {
    if (object.cause !== undefined) return { invalid: 'a passing verdict cannot carry a cause' }
    return { pass: true }
  }
  if (typeof object.cause !== 'string' || object.cause.trim() === '') return { invalid: 'a failing verdict needs a "cause" id' }
  const cause = check.causes.find(entry => entry.id === object.cause)
  if (cause === undefined) return { invalid: `cause "${object.cause}" is not declared on this check` }
  if (typeof object.reason !== 'string' || object.reason.trim() === '') return { invalid: 'a failing verdict needs a "reason"' }
  if (object.evidence !== null && typeof object.evidence === 'object' && !Array.isArray(object.evidence)) {
    const evidence = object.evidence as Record<string, unknown>
    const task = typeof evidence.task === 'string' ? evidence.task.trim() : ''
    const quote = typeof evidence.quote === 'string' ? collapse(evidence.quote) : ''
    if (task === '' || quote === '') return { invalid: 'evidence needs "task" and "quote"' }
    const artifact = artifacts.get(task)
    if (artifact === undefined) return { invalid: `evidence cites "${task}", which this check was not given` }
    if (quote.length < 8) return { invalid: 'the evidence quote is shorter than 8 characters' }
    if (!collapse(artifact).includes(quote)) return { invalid: `the quote does not occur in "${task}"` }
    const failureRoute = cause.failure_route ?? check.failure_route
    return {
      pass: false,
      cause: cause.id,
      reason: object.reason.trim(),
      ...failureRoute === undefined ? {} : { failureRoute },
      evidence: { task, quote },
    }
  }
  return { invalid: 'a failing verdict needs "evidence": { "task", "quote" }' }
}

/** Encode one model check prompt. */
function renderCheckPrompt(
  nodeId: string,
  check: Extract<CheckDefinition, { kind: 'model' }>,
  artifacts: ReadonlyMap<string, string>,
  params: JsonValue | undefined,
): string {
  return JSON.stringify({
    task: nodeId,
    check: {
      id: check.id,
      rubric: check.rubric,
      causes: check.causes.map(cause => ({ id: cause.id, when: cause.when })),
    },
    input: {
      ...params === undefined ? {} : { params },
      artifacts: Object.fromEntries(artifacts),
    },
    answer: {
      format: 'Reply with exactly one JSON object and nothing else.',
      shape: {
        pass: 'boolean',
        cause: 'string — required when pass is false; exactly one id from check.causes',
        reason: 'string — required when pass is false',
        evidence: '{ task: string, quote: string } — required when pass is false; the quote must occur in that artifact',
      },
    },
  })
}

/** Run async work over items with bounded parallelism. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await fn(items[index] as T, index)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * Owns the persistent node Sessions of one run and its verifier seams.
 */
export class NodeExecutor implements NodeRunner {
  private readonly sessions = new Map<string, SessionEntry>()
  private readonly sessionForNode = new Map<string, string>()

  /**
   * @param options - host services, run identity, workspace, and limits.
   */
  constructor(private readonly options: NodeExecutionOptions) {}

  /** Release live Sessions once a run is terminal; persisted Sessions stay resumable. */
  async disposeAll(): Promise<void> {
    if (this.options.ctx.get('sessionPersistence') === undefined) return
    for (const entry of this.sessions.values()) {
      await entry.handle.dispose().catch(() => undefined)
    }
    this.sessions.clear()
  }

  /** The live main Session agent of a node, when this run still owns it. */
  agentFor(nodeId: string): Agent | undefined {
    const sessionId = this.sessionForNode.get(nodeId)
    return sessionId === undefined ? undefined : this.sessions.get(sessionId)?.agent
  }

  /** The live main Session of a node, if one is already owned. */
  async ensureMainSession(
    node: NodeInstance,
    definition: NodeDefinition,
    runtime: ResolvedNodeRuntime,
    systemPrompt: string,
  ): Promise<SessionEntry> {
    void definition
    const existingId = node.current_session_id
    if (existingId !== undefined) {
      const live = this.sessions.get(existingId)
      if (live !== undefined) return live
      const resumed = await this.resumeMainSession(existingId, runtime)
      if (resumed !== undefined) {
        this.sessionForNode.set(node.node_id, existingId)
        return resumed
      }
    }
    const sessionId = brandSessionId(globalThis.crypto.randomUUID())
    const ctx = this.options.ctx
    const model = runtime.model ?? this.options.defaultModel
    const agentOptions: AgentOptions = {
      provider: this.llmProvider(runtime.provider ?? this.options.defaultLlmProvider),
      ...model === undefined ? {} : { model },
      ...runtime.reasoningEffort === undefined ? {} : { reasoningEffort: runtime.reasoningEffort as never },
      ...runtime.maxTokens === undefined ? {} : { maxTokens: runtime.maxTokens },
    }
    const handle = await ctx.agents.create({
      sessionId,
      meta: {
        cwd: this.options.workspace,
        ...runtime.agentPreset === undefined ? {} : { agentPreset: runtime.agentPreset },
      },
      agentOptions,
      setup: async agentCtx => {
        this.installSystemPrompt(agentCtx, systemPrompt)
        if (runtime.agentPreset !== undefined) {
          const presets = agentCtx.get('agentPresets') as {
            mount?: (context: unknown, id: string) => Promise<void>
          } | undefined
          if (presets?.mount === undefined) {
            throw new Error(`node session preset "${runtime.agentPreset}" requires the host agent-presets service`)
          }
          await presets.mount(agentCtx, runtime.agentPreset)
        }
      },
    })
    const entry: SessionEntry = { agent: handle.agent, handle, sessionId }
    this.sessions.set(sessionId, entry)
    this.sessionForNode.set(node.node_id, sessionId)
    this.options.onSession?.(node.node_id, sessionId)
    return entry
  }

  /** Install a main Session prompt section on the agent's scoped context. */
  private installSystemPrompt(agentCtx: Context, text: string): void {
    const systemPrompt = agentCtx.get('systemPrompt') as {
      section?: (section: { name: string; order: number; text: string }) => unknown
    } | undefined
    systemPrompt?.section?.({ name: 'sop:node', order: 900, text })
  }

  /** Resume a persisted node main Session when the host offers persistence. */
  private async resumeMainSession(sessionId: string, runtime: ResolvedNodeRuntime): Promise<SessionEntry | undefined> {
    const ctx = this.options.ctx
    if (ctx.get('sessionPersistence') === undefined) return undefined
    try {
      const model = runtime.model ?? this.options.defaultModel
      const handle = await ctx.agents.resume({
        resumeSessionId: brandSessionId(sessionId),
        agentOptions: {
          provider: this.llmProvider(runtime.provider ?? this.options.defaultLlmProvider),
          ...model === undefined ? {} : { model },
          ...runtime.reasoningEffort === undefined ? {} : { reasoningEffort: runtime.reasoningEffort as never },
          ...runtime.maxTokens === undefined ? {} : { maxTokens: runtime.maxTokens },
        },
      })
      const entry: SessionEntry = { agent: handle.agent, handle, sessionId }
      this.sessions.set(sessionId, entry)
      return entry
    } catch {
      return undefined
    }
  }

  /** Pick a registered LLM route, falling back to the host's first route. */
  private llmProvider(requested: string | undefined): string {
    const providers = (this.options.ctx.llm.listProviders() as Array<{ id: string }>).map(provider => provider.id)
    if (requested !== undefined && providers.includes(requested)) return requested
    if (providers.includes(this.options.defaultProvider)) return this.options.defaultProvider
    const first = providers[0]
    if (first !== undefined) return first
    throw new Error(`no LLM provider is registered${requested === undefined ? '' : ` (requested "${requested}")`}`)
  }

  /** Pick a registered subagent backend for a verifier/capability child. */
  private backend(requested: string | undefined): string {
    const subagents = this.options.ctx.subagents
    for (const candidate of [requested, this.options.defaultProvider]) {
      if (candidate !== undefined && subagents.getProvider(candidate) !== undefined) return candidate
    }
    return requested ?? this.options.defaultProvider
  }

  /** Run one Attempt of any executable node kind. */
  async runAttempt(context: AttemptContext): Promise<AttemptResult> {
    if (context.definition.spec.kind === 'agent') return this.runWorkAttempt(context)
    if (context.definition.spec.kind === 'check') return this.runCheckAttempt(context)
    return {
      status: 'failed',
      message: `node definition ${context.definition.id}@${String(context.definition.version)} is a ${context.definition.spec.kind} graph-shaping node and must be expanded before execution`,
    }
  }

  /** Rerun a check node's verifiers after a repair invocation. */
  async recheck(context: AttemptContext): Promise<AttemptResult> {
    if (context.definition.spec.kind !== 'check') return { status: 'failed', message: 'only a check node can be rechecked' }
    return this.runCheckAttempt(context)
  }

  /** Execute one work-node attempt through its persistent main Session. */
  private async runWorkAttempt(context: AttemptContext): Promise<AttemptResult> {
    if (context.definition.spec.kind !== 'agent') return { status: 'failed', message: 'not a work node' }
    const runtime = resolveNodeRuntime(this.options.defaults, context.node.config, this.options.defaultProvider)
    const statusFile = reportPath(this.options.runDir, context.node_id, context.attempt_id)
    await mkdir(attemptDirectory(this.options.runDir, context.node_id, context.attempt_id), { recursive: true })
    const systemPrompt = [
      `You are the node session for SOP node "${context.node_id}" of run "${context.run_id}" (attempt ${String(context.attempt_number)}).`,
      `Owner: ${context.node.owner_id}.`,
      'Use the host ask_user_question tool when you need a decision or missing context; the card belongs to your own Session and the person can answer there.',
      'When your work is done, write the Node Report atomically to the statusFile path given in the task message, using the exact runId/nodeId/attemptId/sessionId it names. Include any deliverables as { path, sha256 } and write their files first.',
      'Do not modify shared run state, other nodes or other owners\' files. Do not approve a gate on the owner\'s behalf.',
      'After you write the report the owner may keep chatting with you; later chat does not change the submitted report. A new Attempt starts only from a new orchestrator task message.',
      ...context.definition.spec.output === undefined ? [] : [`Expected artifact: ${context.definition.spec.output}`],
      ...context.definition.spec.acceptance === undefined ? [] : [`Acceptance note: ${context.definition.spec.acceptance}`],
    ].join('\n')
    const entry = await this.ensureMainSession(context.node, context.definition, runtime, systemPrompt)
    const deadline = new DeadlineGuard(this.options.timeoutMs)
    const aborted = new AbortController()
    const cancelListener = (): void => { aborted.abort(context.signal.reason) }
    context.signal.addEventListener('abort', cancelListener, { once: true })
    if (context.signal.aborted) aborted.abort(context.signal.reason)
    const deadlineListener = (): void => { aborted.abort(new Error('node attempt timed out')) }
    deadline.signal.addEventListener('abort', deadlineListener, { once: true })
    let timedOut = false
    const onDeadline = (): void => { timedOut = true }
    deadline.signal.addEventListener('abort', onDeadline, { once: true })
    const asked = new Set<string>()
    const stopEvents = this.options.ctx.on('session/event', (session, event) => {
      const target = entry.agent.session
      if (session.id !== target.id) return
      if (event.type === 'tool/call' && event.data.name === 'ask_user_question') {
        asked.add(event.data.callId)
        deadline.pause()
        this.options.onQuestionWait?.(context.node_id, true)
        return
      }
      if (event.type === 'tool/result' && asked.delete(event.data.message.toolCallId)) {
        deadline.resume()
        if (asked.size === 0) this.options.onQuestionWait?.(context.node_id, false)
      }
    })
    const taskMessage = {
      protocol: {
        runId: context.run_id,
        nodeId: context.node_id,
        attemptId: context.attempt_id,
        definition: { id: context.definition.id, version: context.definition.version },
        inputs: context.inputs,
        ...context.node.entry === undefined ? {} : { entry: context.node.entry },
        ...context.definition.inputs === undefined ? {} : { inputPorts: context.definition.inputs },
        ...context.definition.outputs === undefined ? {} : { outputPorts: context.definition.outputs },
        ...context.definition.routes === undefined ? {} : { routes: context.definition.routes },
      },
      do: context.definition.spec.do,
      input: {
        ...context.inputs,
        ...context.params === undefined ? {} : { params: context.params },
        ...context.upstream === undefined || Object.keys(context.upstream).length === 0 ? {} : { upstream: context.upstream },
        ...context.node.entry === undefined ? {} : { entry: context.node.entry },
        ...context.feedback === undefined ? {} : { rework: { feedback: context.feedback } },
      },
      ...context.definition.spec.output === undefined ? {} : { output: context.definition.spec.output },
      ...context.definition.spec.acceptance === undefined ? {} : { acceptance: context.definition.spec.acceptance },
      attemptId: context.attempt_id,
      attemptNumber: context.attempt_number,
      statusFile,
      sessionId: entry.sessionId,
      ownerId: context.node.owner_id,
      ...context.feedback === undefined ? {} : { rework: { feedback: context.feedback } },
      ...context.previous_verdicts === undefined ? {} : { previousVerdicts: context.previous_verdicts },
    }
    const prompt = `${context.feedback === undefined ? 'Task for this Attempt' : 'Rework this Attempt with the owner feedback below'}. Write your final Node Report to:\n${statusFile}\n\n${JSON.stringify(taskMessage, null, 2)}`
    try {
      entry.agent.send(createUserMessage({
        content: [{ type: 'text', text: prompt }],
        source: {
          kind: 'sop-task',
          runId: context.run_id,
          nodeId: context.node_id,
          attemptId: context.attempt_id,
          taskKind: context.feedback !== undefined ? 'gate-return' : context.attempt_number > 1 ? 'retry' : 'task',
        },
      }), 'next-turn', true)
      const outcome = await raceAbort(entry.agent.whenIdle(), aborted.signal)
      if (outcome === 'aborted') {
        entry.agent.cancel({ kind: 'user' })
        await entry.agent.whenIdle().catch(() => undefined)
        if (context.signal.aborted) return { status: 'cancelled', message: 'run cancelled while the node was running' }
        return {
          status: 'failed',
          message: timedOut ? 'node attempt timed out' : 'node attempt was aborted',
          failure: {
            kind: 'HARD',
            severity: 'HIGH',
            retryable: true,
            message: timedOut ? 'node attempt timed out' : 'node attempt was aborted',
            observed_at: Date.now(),
          },
        }
      }
      const read = await readNodeReport(statusFile, {
        runId: context.run_id,
        nodeId: context.node_id,
        attemptId: context.attempt_id,
        sessionId: entry.sessionId,
      }, this.options.workspace)
      const reportHash = await hashFile(statusFile)
      if (!read.ok) {
        return {
          status: 'failed',
          session_id: entry.sessionId,
          report_path: statusFile,
          ...reportHash === undefined ? {} : { report_hash: reportHash },
          message: read.reason,
          failure: {
            kind: 'HARD',
            severity: 'HIGH',
            retryable: true,
            message: read.reason,
            observed_at: Date.now(),
          },
        }
      }
      const report = read.validated.report
      const deliverables: DeliverableRef[] = read.validated.deliverables.map(item => ({ path: item.path, sha256: item.sha256 }))
      if (report.status === 'cancelled') {
        return { status: 'cancelled', session_id: entry.sessionId, report_path: statusFile, ...reportHash === undefined ? {} : { report_hash: reportHash } }
      }
      if (report.status === 'failed' || report.status === 'blocked' || report.result.outcome === 'failure') {
        const message = report.failure?.message ?? report.summary ?? `node reported ${report.status}`
        return {
          status: 'failed',
          session_id: entry.sessionId,
          report_path: statusFile,
          ...reportHash === undefined ? {} : { report_hash: reportHash },
          message,
          deliverables,
          failure: {
            kind: 'HARD',
            severity: 'HIGH',
            retryable: report.failure?.retryable ?? true,
            message,
            observed_at: Date.now(),
          },
        }
      }
      const outputText = report.output?.text ?? report.summary ?? ''
      const outputs = report.result.outputs
      if (report.unresolved !== undefined && report.unresolved.length > 0) {
        return {
          status: 'completed',
          session_id: entry.sessionId,
          report_path: statusFile,
          ...reportHash === undefined ? {} : { report_hash: reportHash },
          unresolved: report.unresolved,
          ...report.result.route === undefined ? {} : { route: report.result.route },
          ...outputText === '' ? {} : { output_text: outputText },
          ...outputs === undefined ? {} : { outputs },
          ...deliverables.length === 0 ? {} : { deliverables },
        }
      }
      if (outputText.trim() === '' && deliverables.length === 0 && (outputs === undefined || Object.keys(outputs).length === 0)) {
        const message = 'node report carries no output, deliverable, or declared port value'
        return {
          status: 'failed',
          session_id: entry.sessionId,
          report_path: statusFile,
          ...reportHash === undefined ? {} : { report_hash: reportHash },
          message,
          failure: { kind: 'SILENT', severity: 'MEDIUM', retryable: true, message, observed_at: Date.now() },
        }
      }
      return {
        status: 'completed',
        session_id: entry.sessionId,
        report_path: statusFile,
        ...reportHash === undefined ? {} : { report_hash: reportHash },
        ...outputs === undefined ? {} : { outputs },
        ...outputText === '' ? {} : { output_text: outputText },
        ...report.result.route === undefined ? {} : { route: report.result.route },
        deliverables,
      }
    } finally {
      stopEvents()
      deadline.dispose()
      if (asked.size > 0) this.options.onQuestionWait?.(context.node_id, false)
    }
  }

  /** Run one check-node attempt: all declared verifiers as one group. */
  private async runCheckAttempt(context: AttemptContext): Promise<AttemptResult> {
    if (context.definition.spec.kind !== 'check') return { status: 'failed', message: 'not a check node' }
    const runtime = resolveNodeRuntime(this.options.defaults, context.node.config, this.options.defaultProvider)
    await mkdir(attemptDirectory(this.options.runDir, context.node_id, context.attempt_id), { recursive: true })
    const systemPrompt = [
      `You are the check node session for SOP node "${context.node_id}" of run "${context.run_id}" (attempt ${String(context.attempt_number)}).`,
      `Owner: ${context.node.owner_id}. The coordinator runs this node's verifier group; you can converse with the owner in this Session.`,
      'Verdicts and repair invocations belong to the Coordinator; do not write a success settlement on the owner\'s behalf.',
    ].join('\n')
    let sessionId: string | undefined
    let entry: SessionEntry | undefined
    try {
      entry = await this.ensureMainSession(context.node, context.definition, runtime, systemPrompt)
      sessionId = entry.sessionId
    } catch (error: unknown) {
      return {
        status: 'failed',
        message: `check node session could not start: ${error instanceof Error ? error.message : String(error)}`,
        failure: {
          kind: 'HARD', severity: 'HIGH', retryable: false,
          message: `check node session could not start: ${error instanceof Error ? error.message : String(error)}`,
          observed_at: Date.now(),
        },
      }
    }
    const artifacts = new Map(this.options.artifactsFor?.(context.node_id) ?? [])
    for (const [key, value] of Object.entries(context.inputs)) {
      if (typeof value === 'string') artifacts.set(key, value)
      else artifacts.set(key, JSON.stringify(value))
    }
    const spec: CheckNodeSpec = context.definition.spec
    const limit = Math.max(1, Math.min(
      this.options.maxParallelChecks,
      context.node.config?.check_parallelism ?? (this.options.defaults?.check_parallelism ?? this.options.maxParallelChecks),
    ))
    const verdicts = await mapLimit([...spec.checks], limit, async check => this.runVerifier(check, context, runtime, entry, artifacts))
    const pass = verdicts.every(verdict => verdict.pass && verdict.mechanical === undefined)
    const passRoute = context.definition.routes?.[0]
    return {
      status: 'completed',
      session_id: sessionId,
      verdicts,
      ...pass && passRoute !== undefined ? { route: passRoute } : {},
      ...pass ? { output_text: `${String(verdicts.length)} check${verdicts.length === 1 ? '' : 's'} passed` } : { output_text: `${String(verdicts.filter(verdict => !verdict.pass && verdict.mechanical === undefined).length)} check(s) failed` },
    }
  }

  /** Run one declared verifier. */
  private async runVerifier(
    check: CheckDefinition,
    context: AttemptContext,
    nodeRuntime: ResolvedNodeRuntime,
    entry: SessionEntry,
    artifacts: ReadonlyMap<string, string>,
  ): Promise<Verdict> {
    if (check.kind === 'script') return this.runScriptVerifier(check, context)
    return this.runModelVerifier(check, context, nodeRuntime, entry, artifacts)
  }

  /** Run one script verifier through the host shell. */
  private async runScriptVerifier(
    check: Extract<CheckDefinition, { kind: 'script' }>,
    context: AttemptContext,
  ): Promise<Verdict> {
    if (!this.options.allowScriptChecks) {
      return { check_id: check.id, kind: 'script', pass: false, mechanical: 'script checks are disabled by this host configuration' }
    }
    const shell = this.options.ctx.get('shell') as ShellService | undefined
    if (shell === undefined) return { check_id: check.id, kind: 'script', pass: false, mechanical: 'this host has no shell executor' }
    const workdir = check.workdir ?? this.options.workspace
    try {
      const spec = shell.resolve({
        command: check.run,
        workdir,
        timeoutMs: Math.min(check.timeout_ms ?? this.options.maxCheckTimeoutMs, this.options.maxCheckTimeoutMs),
        signal: context.signal,
      })
      const outcome = await (await shell.execute(spec)).result()
      if (outcome.aborted) return { check_id: check.id, kind: 'script', pass: false, mechanical: 'the command was aborted' }
      if (outcome.timedOut) return { check_id: check.id, kind: 'script', pass: false, mechanical: `the command timed out after ${String(outcome.timeoutMs)}ms` }
      if (outcome.sandbox?.denied === true) return { check_id: check.id, kind: 'script', pass: false, mechanical: 'the sandbox denied a file operation' }
      if (outcome.exitCode === 0) return { check_id: check.id, kind: 'script', pass: true }
      const stderrTail = outcome.stderr.text.slice(-2000)
      return {
        check_id: check.id,
        kind: 'script',
        pass: false,
        ...check.failure_route === undefined ? {} : { failure_route: check.failure_route },
        reason: `the command exited with ${outcome.exitCode === null ? 'a signal' : String(outcome.exitCode)}`,
        ...outcome.exitCode === null ? {} : { exit_code: outcome.exitCode },
        ...stderrTail === '' ? {} : { stderr_tail: stderrTail },
      }
    } catch (error: unknown) {
      return { check_id: check.id, kind: 'script', pass: false, mechanical: `the command could not run: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** Run one model verifier in a fresh child Session. */
  private async runModelVerifier(
    check: Extract<CheckDefinition, { kind: 'model' }>,
    context: AttemptContext,
    nodeRuntime: ResolvedNodeRuntime,
    entry: SessionEntry,
    artifacts: ReadonlyMap<string, string>,
  ): Promise<Verdict> {
    const provider = this.backend(check.agent ?? nodeRuntime.agent)
    const subagentProvider = this.options.ctx.subagents.getProvider(provider)
    if (subagentProvider === undefined) {
      return { check_id: check.id, kind: 'model', pass: false, mechanical: `no subagent provider "${provider}" is registered` }
    }
    const requestedProvider = check.provider
    const llmProvider = requestedProvider === undefined ? undefined : this.llmProvider(requestedProvider)
    const overrides = llmProvider !== undefined || check.model !== undefined || check.reasoning_effort !== undefined || check.max_tokens !== undefined
    if (overrides && !subagentProvider.capabilities.agentOptions) {
      return { check_id: check.id, kind: 'model', pass: false, mechanical: `subagent provider "${provider}" cannot override provider options` }
    }
    if (check.agent_preset !== undefined && !subagentProvider.capabilities.agentPreset) {
      return { check_id: check.id, kind: 'model', pass: false, mechanical: `subagent provider "${provider}" cannot select an agent preset` }
    }
    const prompt = renderCheckPrompt(context.node_id, check, artifacts, context.params)
    let activation
    try {
      activation = await this.options.ctx.subagents.startActivation({
        provider,
        label: `sop ${context.run_id} check ${context.node_id}/${check.id}${context.attempt_number > 1 ? ` #${String(context.attempt_number)}` : ''}`,
        delivery: 'caller',
        parent: entry.agent,
        prompt: [{ type: 'text', text: prompt }],
        signal: context.signal,
        ...check.agent_preset === undefined ? {} : { agentPreset: check.agent_preset },
        ...overrides ? {
          agentOptions: {
            ...llmProvider === undefined ? {} : { provider: llmProvider },
            ...check.model === undefined ? {} : { model: check.model },
            ...check.reasoning_effort === undefined ? {} : { reasoningEffort: check.reasoning_effort as never },
            ...check.max_tokens === undefined ? {} : { maxTokens: check.max_tokens },
          },
        } : {},
      })
    } catch (error: unknown) {
      return { check_id: check.id, kind: 'model', pass: false, mechanical: `the verifier could not start: ${error instanceof Error ? error.message : String(error)}` }
    }
    try {
      const result = await activation.result
      if (result.stopReason !== 'completed') {
        return { check_id: check.id, kind: 'model', pass: false, mechanical: result.diagnostic ?? `verifier stopped with ${result.stopReason}` }
      }
      const text = result.output.filter(block => block.type === 'text').map(block => block.text).join('').trim()
      const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(text)
      const candidate = fenced?.[1]?.trim() ?? text
      let raw: unknown
      try {
        raw = JSON.parse(candidate)
      } catch {
        return { check_id: check.id, kind: 'model', pass: false, mechanical: 'the check produced no parseable verdict object' }
      }
      const verified = validateModelAnswer(raw, check, artifacts)
      if ('invalid' in verified) return { check_id: check.id, kind: 'model', pass: false, mechanical: verified.invalid }
      if (verified.pass) return { check_id: check.id, kind: 'model', pass: true }
      return {
        check_id: check.id,
        kind: 'model',
        pass: false,
        cause: verified.cause,
        ...verified.failureRoute === undefined ? {} : { failure_route: verified.failureRoute },
        reason: verified.reason,
        ...verified.evidence === undefined ? {} : { evidence: verified.evidence },
      }
    } finally {
      await activation.dispose().catch(() => undefined)
    }
  }
}

/**
 * A pausable deadline used while a node session works; waiting on an
 * ask_user_question card does not spend model timeout budget.
 */
class DeadlineGuard {
  private readonly controller = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined
  private remaining: number
  private runningSince: number | undefined
  private paused = 0

  constructor(ms: number) {
    this.remaining = ms
    this.arm()
  }

  get signal(): AbortSignal {
    return this.controller.signal
  }

  pause(): void {
    this.paused += 1
    if (this.paused !== 1) return
    this.disarm()
  }

  resume(): void {
    if (this.paused === 0) return
    this.paused -= 1
    if (this.paused === 0) this.arm()
  }

  dispose(): void {
    this.paused += 1
    this.disarm()
  }

  private arm(): void {
    if (this.timer !== undefined || this.paused > 0) return
    this.runningSince = Date.now()
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.runningSince = undefined
      this.controller.abort(new Error('node attempt timed out'))
    }, Math.max(0, this.remaining))
  }

  private disarm(): void {
    if (this.timer === undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.runningSince !== undefined) {
      this.remaining = Math.max(0, this.remaining - (Date.now() - this.runningSince))
      this.runningSince = undefined
    }
  }
}
