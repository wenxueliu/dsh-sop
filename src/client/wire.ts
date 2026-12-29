/**
 * Wire-side mirrors of everything the browser half reads: the `sop`
 * Session projection, the read-only Host catalog, and one template's versions.
 *
 * Every shape is owned by the Host; this module narrows the JSON that reaches
 * the browser and exposes only the fields the views render, dropping malformed
 * rows instead of failing the whole payload.
 * @module dsh-sop/client/wire
 */

/** Task lifecycle, as recorded. */
export type TaskStatus = 'pending' | 'in_progress' | 'awaiting_human' | 'done' | 'failed' | 'skipped'
/**
 * Run state carried by the projection; the view-only `interrupted` and
 * `awaiting_human` never cross the wire — `gates` is what says a run is waiting.
 */
export type RunStatus = 'running' | 'succeeded' | 'failed' | 'aborted' | 'interrupted'

/** The classified envelope behind one failed attempt, as the Host records it. */
export interface FailureView {
  kind: 'HARD' | 'SILENT' | 'CASCADE' | 'LOOP'
  severity: 'LOW' | 'MEDIUM' | 'HIGH'
  retryable: boolean
  message: string
  /** Which attempt failed, 1-based; 0 for a skip. */
  attempt: number
  observedAt: number
  /** The task id whose failure caused this one, on `CASCADE` and `LOOP`. */
  causedBy?: string[]
}

/** A template reference, as the browser reads it. */
export interface SubSopView {
  templateId: string
  /** Pinned version; absent means "whatever the template served when the run started". */
  version?: number
}

/** One spliced template version in a run. */
export interface RunInstanceView {
  path: string
  templateId: string
  templateName: string
  templateVersion: number
}

/** The latest result of one check, as a run records it. */
export interface VerdictView {
  index: number
  kind: 'model' | 'script'
  pass: boolean
  cause?: string
  /** Where a failure was sent; null means a person had to decide. */
  target?: string | null
  reason?: string
  evidence?: { task: string; quote: string }
  exitCode?: number
  stderrTail?: string
  /** Set when the check could not deliver a verdict at all. */
  mechanical?: string
  round?: number
}

/** One internal capability invocation made inside a node Attempt. */
export interface InvocationView {
  invocationId: string
  parentNodeId: string
  attemptId: string
  target: { definition: { id: string; version: number } } | { template: { templateId: string; version?: number } }
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'waiting_human'
  startedAt: number
  endedAt?: number
  error?: string
  output?: string
  nodes?: Record<string, Record<string, unknown>>
}

/** One artifact revision published by an accepted Attempt. */
export interface ArtifactRevisionView {
  revisionId: string
  nodeId: string
  attemptId: string
  path: string
  sha256?: string
  publishedAt: number
  supersedes?: string
}

/** One Coordinator notification-outbox event. */
export interface NotificationView {
  eventId: string
  kind: string
  runId: string
  nodeId?: string
  ownerId?: string
  payload: unknown
  createdAt: number
  dedupKey: string
}

/** One task of a projected run. */
export interface TaskView {
  id: string
  status: TaskStatus
  /** Display name; absent for runs recorded before titles were written. */
  title?: string
  /** Task ids this task waits for; empty for a row recorded before edges were written. */
  dependsOn: string[]
  /** Subagent provider this task ran on, when the template overrode the run default. */
  agent?: string
  /** Model this task's child was started with, when it set one. */
  model?: string
  /** Agent preset this task's child was started with, when it selected one. */
  agentPreset?: string
  childSessionId?: string
  output?: string
  error?: string
  startedAt?: number
  endedAt?: number
  /** Attempts used so far, this one included. */
  attempts?: number
  /** The latest failed attempt's classified envelope. */
  failure?: FailureView
  /** Set when a resumed run adopted this task's output instead of running it. */
  restored?: boolean
  /** The rework round this task is on; absent reads as round 1. */
  round?: number
  /** Whether the template declared a human gate on this task. */
  human?: boolean
  /** Whether this task is a check node: it judges rather than produces. */
  check?: boolean
  /** Automatic returns this check node has made. */
  returns?: number
  /** The latest result of each check the node declared, by declaration index. */
  verdicts?: VerdictView[]
  /** Who the run made accountable for this task when it started. */
  owner?: string
  /** Instance path the task was spliced under; absent for the root template's own tasks. */
  instance?: string
}

/** One gate holding a run, as the wire view reports it. */
export interface GateView {
  taskId: string
  title?: string
  round: number
  /** Where the work may be sent back to: the task itself and its ancestors. */
  targets: string[]
  /** Whether a decision card is already in front of the person. */
  presented?: boolean
}

/** One projected run. */
export interface RunView {
  runId: string
  templateId: string
  templateVersion: number
  status: RunStatus
  startedAt: number
  endedAt?: number
  /** The earlier run this one continues, when it was started by resume. */
  resumedFrom?: string
  tasks: TaskView[]
  /** Every gate holding the run, in task order; absent when none is open. */
  gates?: GateView[]
  /** Template versions spliced into this run, one per instance path. */
  instances?: RunInstanceView[]
}

/** The projection's wire view. */
export interface SopView {
  runs: RunView[]
}

/** One task of a template version: the authored graph, without run state. */
export interface TaskDefinitionView {
  id: string
  /** The work the child agent must perform; absent on a reference task. */
  do?: string
  /** Present when the task splices another template version in at run start. */
  subSop?: SubSopView
  dependsOn: string[]
  /** Subagent provider override; absent uses the template default, then the plugin default. */
  agent?: string
  /** Model override for this task's child Session. */
  model?: string
  /** Adapter-owned reasoning effort. */
  reasoningEffort?: string
  /** Per-request output-token cap. */
  maxTokens?: number
  /** Agent preset id for this task's child composition. */
  agentPreset?: string
  /** Expected artifact, passed to the child as guidance. */
  output?: string
  /** Retry policy for this task; overrides the version's shared policy. */
  retry?: RetryPolicyView
  /** Whether this task opens a human gate in front of its dependents. */
  human?: boolean
  /** Verifiers this node runs instead of a `do`, when it is a check node. */
  checks?: CheckView[]
  /** Automatic returns a check node may make before a person must decide. */
  maxReturns?: number
}

/** One declared failure cause on a model check. */
export interface CheckCauseView {
  id: string
  when: string
  /** Where the work goes back to; null means a person must decide. */
  target?: string | null
}

/** A verifier that judges artifacts in its own fresh child Session. */
export interface ModelCheckView {
  kind: 'model'
  rubric: string
  causes: CheckCauseView[]
  agent?: string
  model?: string
  reasoningEffort?: string
  maxTokens?: number
  agentPreset?: string
}

/** A verifier that runs a command and judges by its exit status. */
export interface ScriptCheckView {
  kind: 'script'
  run: string
  workdir?: string
  timeoutMs?: number
  onFail: { target: string; reason?: string }
}

/** One verifier inside a check node. */
export type CheckView = ModelCheckView | ScriptCheckView

/** A retry policy, as the browser reads it. */
export interface RetryPolicyView {
  maxAttempts?: number
  backoffMs?: number
  maxBackoffMs?: number
}

/** A template version's shared runtime defaults, as the browser reads them. */
export interface TaskDefaultsView {
  provider?: string
  /** Subagent execution backend for verifier children and capability calls. */
  agent?: string
  model?: string
  reasoningEffort?: string
  maxTokens?: number
  agentPreset?: string
  /** Retry policy every task without its own inherits. */
  retry?: RetryPolicyView
  /** Automatic repair invocations one check group may spend before its Gate. */
  repairBudget?: number
  /** Parallel verifiers inside one check node. */
  checkParallelism?: number
  /** Deadline for one verifier, capped by the host. */
  checkTimeoutMs?: number
}

/** One exact node-definition reference. */
export interface DefinitionRefView {
  id: string
  version: number
}

/** One target of a node's failure route. */
export type FailureTargetView =
  | { kind: 'node'; node: string }
  | { kind: 'definition'; definition: DefinitionRefView }
  | { kind: 'template'; templateId: string; version?: number }

/** One named failure route and its targets. */
export interface FailureRouteView {
  id: string
  targets: FailureTargetView[]
}

/** One failure cause declared by a model verifier. */
export interface CheckCauseDefinitionView {
  id: string
  when: string
  failureRoute?: string
}

/** One verifier in a check node definition. */
export interface CheckDefinitionView {
  id: string
  kind: 'model' | 'script'
  rubric?: string
  causes?: CheckCauseDefinitionView[]
  failureRoute?: string
  run?: string
  workdir?: string
  timeoutMs?: number
  agent?: string
  model?: string
  reasoningEffort?: string
  maxTokens?: number
  agentPreset?: string
}

/** The implementation behavior of one node definition. */
export interface NodeSpecView {
  kind: 'agent' | 'check' | 'template' | 'foreach'
  do?: string
  output?: string
  acceptance?: string
  checks?: CheckDefinitionView[]
  failureRoutes?: FailureRouteView[]
  templateId?: string
  version?: number
  from?: string
}

/** One immutable node definition version, as the browser displays it. */
export interface NodeDefinitionView {
  id: string
  version: number
  inputs?: string[]
  outputs?: string[]
  routes?: string[]
  dependencies?: DefinitionRefView[]
  spec: NodeSpecView
}

/** Per-instance runtime overrides authored on a graph node. */
export interface TemplateNodeConfigView {
  provider?: string
  agent?: string
  model?: string
  reasoningEffort?: string
  maxTokens?: number
  agentPreset?: string
  retry?: RetryPolicyView
  human?: boolean
  repairBudget?: number
  checkParallelism?: number
  checkTimeoutMs?: number
  failureRoutes?: FailureRouteView[]
}

/** One node instance in an authored graph. */
export interface TemplateGraphNodeView {
  id: string
  definition: DefinitionRefView
  config?: TemplateNodeConfigView
}

/** One settlement outcome an edge can activate on. */
export type TemplateEdgeOutcomeView = 'success' | 'failure' | 'not_selected' | 'blocked'

/** What makes an edge active after its source settles. */
export interface TemplateEdgeActivationView {
  outcomes?: TemplateEdgeOutcomeView[]
  routes?: string[]
}

/** One output-to-input port binding carried by an active edge. */
export interface TemplateEdgeBindingView {
  output: string
  input: string
}

/** One authored edge between two graph nodes. */
export interface TemplateGraphEdgeView {
  from: string
  to: string
  activation?: TemplateEdgeActivationView
  bindings?: TemplateEdgeBindingView[]
}

/** The `sop-graph/v2` graph wrapped by one template version. */
export interface TemplateGraphView {
  protocol: string
  kind: string
  nodes: TemplateGraphNodeView[]
  edges: TemplateGraphEdgeView[]
}

/** One immutable template version. */
export interface TemplateVersionView {
  version: number
  /**
   * Graph-derived task rows, kept for the run-side views and old payloads.
   * Empty for a graph-only payload; the template page must not rely on it while
   * `graph` is readable.
   */
  tasks: TaskDefinitionView[]
  /** The authored graph nodes and edges: the template page's primary data. */
  graph?: TemplateGraphView
  /** The node definitions referenced by this version, with their behavior. */
  definitions?: NodeDefinitionView[]
  /** Defaults this version's tasks inherit for unset runtime fields. */
  defaults?: TaskDefaultsView
  /** Epoch milliseconds the version was committed, when the Host reports it. */
  createdAt?: number
}

/** One template with every version ever created. */
export interface TemplateSummaryView {
  id: string
  name: string
  description?: string
  /** Absolute path of the template's YAML file, when the Host reports it. */
  file?: string
  currentVersion: number
  versions: TemplateVersionView[]
  /** Whether the template is retired: it refuses new runs until unarchived. */
  archived?: boolean
  /** The editable final-design authoring YAML per version. */
  documents?: Record<number, string>
}

/** One task's resolved child configuration, as a run recorded it. */
export interface TaskConfigView {
  provider: string
  model?: string
  reasoningEffort?: string
  maxTokens?: number
  agentPreset?: string
}

/** One catalog row of the host-wide run index. */
export interface IndexedTaskView {
  id: string
  status: TaskStatus
  title?: string
  dependsOn: string[]
  agent?: string
  model?: string
  agentPreset?: string
  output?: string
  error?: string
  /** Child session that ran this task, once its activation published. */
  childSessionId?: string
  /** Epoch milliseconds the task started; absent for rows written before v4. */
  startedAt?: number
  /** Epoch milliseconds the task reached a terminal state. */
  endedAt?: number
  /** Attempts used so far, this one included; absent for rows written before v6. */
  attempts?: number
  /** The child Session of every attempt, oldest first. */
  attemptSessions?: string[]
  /** The latest failed attempt's classified envelope. */
  failure?: FailureView
  /** Set when a resumed run adopted this task's output instead of executing it. */
  restored?: boolean
  /** The rework round this task is on; absent reads as round 1. */
  round?: number
  /** Whether the template declared a human gate on this task. */
  human?: boolean
  /** Whether this task is a check node: it judges rather than produces. */
  check?: boolean
  /** Automatic returns this check node has made. */
  returns?: number
  /** The latest result of each check the node declared, by declaration index. */
  verdicts?: VerdictView[]
  /** Who the run made accountable for this task when it started. */
  owner?: string
  /** Instance path the task was spliced under; absent for the root template's own tasks. */
  instance?: string
  /** The failure route selected by a check or failure settlement. */
  failureRoute?: string
  /** The settled node outputs, as the final Coordinator record carries them. */
  outputs?: unknown
  /** Automatic repair invocations this check group spent. */
  repairsSpent?: number
  /** Capability invocations made by this node's Attempts. */
  invocations?: InvocationView[]
  /** Artifact revisions this node published. */
  artifacts?: ArtifactRevisionView[]
}

/** One run of the host-wide catalog. */
export interface IndexedRunView {
  runId: string
  sessionId: string
  templateId: string
  templateName: string
  templateVersion: number
  status: RunStatus
  startedAt: number
  endedAt?: number
  params?: unknown
  /** Resolved per-task configuration, keyed by task id; absent in older rows. */
  config?: Record<string, TaskConfigView>
  /** Resolved retry policy, keyed by task id; absent when no task authored one. */
  retry?: Record<string, RetryPolicyView>
  /** The Session parenting every task, for a run of more than one task. */
  containerSessionId?: string
  /** The terminal run this one continues; absent unless it was started by resume. */
  resumedFrom?: string
  /** Template versions spliced into this run; absent for a hand-written graph. */
  instances?: RunInstanceView[]
  /** Capability invocations made inside this run's node Attempts. */
  invocations?: InvocationView[]
  /** Artifact revisions published by this run. */
  artifacts?: ArtifactRevisionView[]
  /** Coordinator outbox events for this run. */
  notifications?: NotificationView[]
  tasks: IndexedTaskView[]
}

/** One template detail payload: the template plus its runs. */
export interface TemplateDetailView {
  template: TemplateSummaryView
  runs: IndexedRunView[]
  /** The plugin's own defaults: the bottom layer of the configuration cascade. */
  defaults: {
    defaultProvider: string
    /** The host's ceiling on a template's retry policy. */
    maxTaskAttempts: number
    /** The host's cap on a single backoff, in milliseconds. */
    maxRetryBackoffMs: number
    /** Whether the host can hand the template file to its native editor. */
    canOpenFile: boolean
  }
}

/** One run detail payload: the run the catalog recorded. */
export interface RunDetailView {
  run: IndexedRunView
}

/** The draft one Session's blocking confirmation is showing. */
export interface StagedPreviewView {
  previewId: string
  /** Epoch milliseconds the draft was staged. */
  stagedAt: number
  draft: {
    name: string
    description?: string
    tasks: TaskDefinitionView[]
    graph?: TemplateGraphView
    definitions?: NodeDefinitionView[]
  }
  target: {
    /** Version the draft would be committed as. */
    version: number
    /** Template the draft appends to; absent for a new template. */
    templateId?: string
    /** Version the catalog currently serves; absent for a new template. */
    currentVersion?: number
  }
}

/**
 * Narrow an owner: a trimmed non-empty string, or nothing.
 *
 * Blank is absent rather than an empty name. The domain schema already refuses it
 * on the way in, so this only guards the wire — but a view that drew an empty
 * label would look like a failed load instead of an unowned node.
 * @param value - the raw field.
 * @returns the owner, or `undefined` when it is absent or blank.
 */
function ownerText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : undefined
  return text === undefined || text === '' ? undefined : text
}

const TASK_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'awaiting_human', 'done', 'failed', 'skipped'])
const RUN_STATUSES: ReadonlySet<string> = new Set(['running', 'succeeded', 'failed', 'aborted', 'interrupted'])
const FAILURE_KINDS: ReadonlySet<string> = new Set(['HARD', 'SILENT', 'CASCADE', 'LOOP'])
const FAILURE_SEVERITIES: ReadonlySet<string> = new Set(['LOW', 'MEDIUM', 'HIGH'])

/**
 * Run state as the views draw it: the recorded states plus the two the client
 * derives — `interrupted` for a run no process owns, `awaiting_human` for one
 * that is holding at a gate.
 *
 * Both are facts about the process rather than the log, so neither crosses the
 * wire; a recorded run parked at a gate still says `running` in its own record.
 */
export type RunDisplayStatus = RunStatus | 'interrupted' | 'awaiting_human'

/** The minimum a task must expose for the derived run state to be readable. */
export interface GatingTask {
  id: string
  status: TaskStatus
  title?: string | undefined
  dependsOn: readonly string[]
  round?: number | undefined
}

/**
 * The gates a run is holding, derived from its tasks.
 *
 * The projection derives the same thing on the Host; this is the catalog's copy
 * of the rule, so the SOPs page can say "waiting for you" about a run it
 * only knows from a `running` row. A gate exists exactly while its task reads
 * `awaiting_human`, which is why nothing extra has to be carried across.
 * @param tasks - the run's tasks.
 * @returns one entry per gated task, in task order.
 */
export function gatesOf(tasks: readonly GatingTask[]): GateView[] {
  const gated = tasks.filter(task => task.status === 'awaiting_human')
  if (gated.length === 0) return []
  const byId = new Map(tasks.map(task => [task.id, task]))
  return gated.map(task => ({
    taskId: task.id,
    ...task.title === undefined ? {} : { title: task.title },
    round: task.round ?? 1,
    // The person may act on the gated task itself or on anything it was built
    // from; `dependsOn` is the only edge a recorded run carries.
    targets: ancestryOf(task.id, byId),
  }))
}

/**
 * A task followed by its ancestors, nearest first.
 * @param taskId - the gated task.
 * @param byId - every task of the run.
 * @returns candidate send-back targets.
 */
function ancestryOf(taskId: string, byId: ReadonlyMap<string, GatingTask>): string[] {
  const order: string[] = [taskId]
  const seen = new Set([taskId])
  for (let index = 0; index < order.length; index += 1) {
    for (const dependency of byId.get(order[index] ?? '')?.dependsOn ?? []) {
      if (seen.has(dependency)) continue
      seen.add(dependency)
      order.push(dependency)
    }
  }
  return order
}

/**
 * The state a run should be shown in.
 *
 * A gate outranks liveness on purpose: a parked run has nothing executing, and
 * one a restart dropped is rebuilt the moment someone decides, so calling it
 * "interrupted" would describe work that stopped as work that broke and hide the
 * decision it is asking for. `pending` does not count as working here — a task
 * blocked by a gate is exactly what "waiting" means.
 * @param status - the recorded run status.
 * @param tasks - the run's tasks.
 * @returns the status to draw.
 */
export function displayRunStatus(status: RunStatus, tasks: readonly GatingTask[]): RunDisplayStatus {
  if (status !== 'running') return status
  const waiting = tasks.some(task => task.status === 'awaiting_human')
  const working = tasks.some(task => task.status === 'in_progress')
  return waiting && !working ? 'awaiting_human' : status
}

/**
 * Read the projection value delivered by `useProjection('sop')`.
 * @param value - the projection value, `undefined` until the Session's first frame.
 * @returns the runs, or `undefined` when the value is absent or not the expected view.
 */
export function readSopView(value: unknown): SopView | undefined {
  if (!isRecord(value) || !Array.isArray(value.runs)) return undefined
  const runs: RunView[] = []
  for (const item of value.runs) {
    const run = readRun(item)
    if (run !== undefined) runs.push(run)
  }
  return { runs }
}

/**
 * Narrow one spliced template version.
 * @param value - the raw `instances` entry.
 * @returns the instance, or `undefined` when it lacks a path or template.
 */
function readInstance(value: unknown): RunInstanceView | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  const templateId = text(value.templateId)
  const templateVersion = count(value.templateVersion)
  if (path === undefined || templateId === undefined || templateVersion === undefined) return undefined
  return {
    path,
    templateId,
    templateName: text(value.templateName) ?? templateId,
    templateVersion,
  }
}

/**
 * Narrow a run's spliced versions.
 * @param value - the raw `instances` array.
 * @returns the usable entries; empty when the run is a hand-written graph.
 */
function readInstances(value: unknown): RunInstanceView[] {
  if (!Array.isArray(value)) return []
  const instances: RunInstanceView[] = []
  for (const entry of value) {
    const instance = readInstance(entry)
    if (instance !== undefined) instances.push(instance)
  }
  return instances
}

function readRun(value: unknown): RunView | undefined {
  if (!isRecord(value)) return undefined
  const runId = text(value.runId)
  const templateId = text(value.templateId)
  const templateVersion = count(value.templateVersion)
  const status = text(value.status)
  const startedAt = count(value.startedAt)
  if (runId === undefined || templateId === undefined || templateVersion === undefined
    || status === undefined || startedAt === undefined || !RUN_STATUSES.has(status)) return undefined
  const endedAt = count(value.endedAt)
  const resumedFrom = text(value.resumedFrom)
  const tasks: TaskView[] = []
  if (Array.isArray(value.tasks)) {
    for (const item of value.tasks) {
      const task = readTask(item)
      if (task !== undefined) tasks.push(task)
    }
  }
  const gates = readGates(value.gates)
  const instances = readInstances(value.instances)
  return {
    runId,
    templateId,
    templateVersion,
    status: status as RunStatus,
    startedAt,
    ...endedAt === undefined ? {} : { endedAt },
    ...resumedFrom === undefined ? {} : { resumedFrom },
    tasks,
    ...gates.length === 0 ? {} : { gates },
    ...instances.length === 0 ? {} : { instances },
  }
}

/**
 * Narrow the gates holding a run.
 * @param value - the raw `gates` array.
 * @returns the gates with a usable task and round; empty when there are none.
 */
function readGates(value: unknown): GateView[] {
  if (!Array.isArray(value)) return []
  const gates: GateView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const taskId = text(entry.taskId)
    const round = count(entry.round)
    if (taskId === undefined || round === undefined) continue
    const title = text(entry.title)
    gates.push({
      taskId,
      round,
      targets: strings(entry.targets),
      ...title === undefined ? {} : { title },
      // Only ever `true`: the field means "a card is showing", and an absent one
      // means "it is not", so nothing has to be spelled out for the common case.
      ...entry.presented === true ? { presented: true } : {},
    })
  }
  return gates
}

/**
 * Narrow one classified failure envelope.
 * @param value - the raw `failure` object.
 * @returns the envelope, or `undefined` when it is not one the Host could have written.
 */
function readFailure(value: unknown): FailureView | undefined {
  if (!isRecord(value)) return undefined
  const kind = text(value.kind)
  const severity = text(value.severity)
  const message = text(value.message)
  const attempt = count(value.attempt)
  const observedAt = count(value.observedAt)
  if (kind === undefined || !FAILURE_KINDS.has(kind)) return undefined
  if (severity === undefined || !FAILURE_SEVERITIES.has(severity)) return undefined
  if (message === undefined || attempt === undefined || observedAt === undefined) return undefined
  const causedBy = strings(value.causedBy)
  return {
    kind: kind as FailureView['kind'],
    severity: severity as FailureView['severity'],
    retryable: value.retryable === true,
    message,
    attempt,
    observedAt,
    ...causedBy.length === 0 ? {} : { causedBy },
  }
}

/**
 * Narrow one check verdict.
 * @param value - one entry of a task's `verdicts`.
 * @returns the verdict, or `undefined` when it is unusable.
 */
function readVerdict(value: unknown): VerdictView | undefined {
  if (!isRecord(value)) return undefined
  const index = count(value.index)
  const kind = text(value.kind)
  const round = count(value.round)
  if (index === undefined || (kind !== 'model' && kind !== 'script') || typeof value.pass !== 'boolean') return undefined
  const cause = text(value.cause)
  const target = value.target === null || value.target === undefined ? undefined : text(value.target)
  const reason = text(value.reason)
  const exitCode = count(value.exitCode)
  const stderrTail = text(value.stderrTail)
  const mechanical = text(value.mechanical)
  const evidence = readEvidence(value.evidence)
  return {
    index,
    kind,
    pass: value.pass,
    ...cause === undefined ? {} : { cause },
    ...target === undefined ? {} : { target },
    ...reason === undefined ? {} : { reason },
    ...evidence === undefined ? {} : { evidence },
    ...exitCode === undefined ? {} : { exitCode },
    ...stderrTail === undefined ? {} : { stderrTail },
    ...mechanical === undefined ? {} : { mechanical },
    ...round === undefined ? {} : { round },
  }
}

/**
 * Narrow a verdict's evidence pair.
 * @param value - the raw `evidence` field.
 * @returns the pair, or `undefined` when either half is missing.
 */
function readEvidence(value: unknown): { task: string; quote: string } | undefined {
  if (!isRecord(value)) return undefined
  const task = text(value.task)
  const quote = text(value.quote)
  return task === undefined || quote === undefined ? undefined : { task, quote }
}

/**
 * Narrow a task's recorded verdict list.
 * @param value - the raw `verdicts` array.
 * @returns the verdicts, or `undefined` when none is usable.
 */
function readVerdicts(value: unknown): VerdictView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const verdicts: VerdictView[] = []
  for (const entry of value) {
    const verdict = readVerdict(entry)
    if (verdict !== undefined) verdicts.push(verdict)
  }
  return verdicts.length === 0 ? undefined : verdicts
}

/**
 * Narrow a task's or template's check list.
 * @param value - the raw `checks` array.
 * @returns the checks, or `undefined` when none is usable.
 */
function readChecks(value: unknown): CheckView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const checks: CheckView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const kind = text(entry.kind)
    if (kind === 'script') {
      const run = text(entry.run)
      const onFail = isRecord(entry.onFail) ? entry.onFail : undefined
      const target = onFail === undefined ? undefined : text(onFail.target)
      if (run === undefined || target === undefined) continue
      const reason = onFail === undefined ? undefined : text(onFail.reason)
      const workdir = text(entry.workdir)
      const timeoutMs = count(entry.timeoutMs)
      checks.push({
        kind: 'script',
        run,
        onFail: { target, ...reason === undefined ? {} : { reason } },
        ...workdir === undefined ? {} : { workdir },
        ...timeoutMs === undefined ? {} : { timeoutMs },
      })
      continue
    }
    if (kind !== 'model') continue
    const rubric = text(entry.rubric)
    const causes = readCauses(entry.causes)
    if (rubric === undefined || causes === undefined) continue
    const agent = text(entry.agent)
    const model = text(entry.model)
    const reasoningEffort = text(entry.reasoningEffort)
    const maxTokens = count(entry.maxTokens)
    const agentPreset = text(entry.agentPreset)
    checks.push({
      kind: 'model',
      rubric,
      causes,
      ...agent === undefined ? {} : { agent },
      ...model === undefined ? {} : { model },
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
      ...maxTokens === undefined ? {} : { maxTokens },
      ...agentPreset === undefined ? {} : { agentPreset },
    })
  }
  return checks.length === 0 ? undefined : checks
}

/**
 * Narrow a model check's declared causes.
 * @param value - the raw `causes` array.
 * @returns the causes, or `undefined` when none is usable.
 */
function readCauses(value: unknown): CheckCauseView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const causes: CheckCauseView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = text(entry.id)
    const when = text(entry.when)
    if (id === undefined || when === undefined) continue
    const target = entry.target === null || entry.target === undefined ? undefined : text(entry.target)
    causes.push({ id, when, ...target === undefined ? {} : { target } })
  }
  return causes.length === 0 ? undefined : causes
}

function readTask(value: unknown): TaskView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const status = text(value.status)
  if (id === undefined || status === undefined || !TASK_STATUSES.has(status)) return undefined
  const title = text(value.title)
  const agent = text(value.agent)
  const childSessionId = text(value.childSessionId)
  const output = text(value.output)
  const error = text(value.error)
  const startedAt = count(value.startedAt)
  const endedAt = count(value.endedAt)
  const attempts = count(value.attempts)
  const failure = readFailure(value.failure)
  const round = count(value.round)
  const owner = ownerText(value.owner)
  const instance = text(value.instance)
  const returns = count(value.returns)
  const verdicts = readVerdicts(value.verdicts)
  return {
    id,
    status: status as TaskStatus,
    dependsOn: strings(value.depends_on),
    ...title === undefined ? {} : { title },
    ...agent === undefined ? {} : { agent },
    ...childSessionId === undefined ? {} : { childSessionId },
    ...output === undefined ? {} : { output },
    ...error === undefined ? {} : { error },
    ...startedAt === undefined ? {} : { startedAt },
    ...endedAt === undefined ? {} : { endedAt },
    ...attempts === undefined ? {} : { attempts },
    ...failure === undefined ? {} : { failure },
    ...value.restored === true ? { restored: true } : {},
    ...round === undefined ? {} : { round },
    ...value.human === true ? { human: true } : {},
    ...value.check === true ? { check: true } : {},
    ...returns === undefined ? {} : { returns },
    ...verdicts === undefined ? {} : { verdicts },
    ...owner === undefined ? {} : { owner },
    ...instance === undefined ? {} : { instance },
  }
}

function readInvocationTarget(value: unknown): InvocationView['target'] | undefined {
  if (!isRecord(value)) return undefined
  if (isRecord(value.definition)) {
    const id = text(value.definition.id)
    const version = count(value.definition.version)
    if (id !== undefined && version !== undefined) return { definition: { id, version } }
  }
  if (isRecord(value.template)) {
    const templateId = text(value.template.templateId) ?? text(value.template.template_id)
    const version = count(value.template.version)
    if (templateId !== undefined) return { template: { templateId, ...version === undefined ? {} : { version } } }
  }
  return undefined
}

function readInvocations(value: unknown): InvocationView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const invocations: InvocationView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const invocationId = text(entry.invocationId)
    const parentNodeId = text(entry.parentNodeId)
    const attemptId = text(entry.attemptId)
    const status = text(entry.status)
    const startedAt = count(entry.startedAt)
    const target = readInvocationTarget(entry.target)
    if (invocationId === undefined || parentNodeId === undefined || attemptId === undefined
      || status === undefined || startedAt === undefined || target === undefined) continue
    const endedAt = count(entry.endedAt)
    const error = text(entry.error)
    const output = text(entry.output)
    invocations.push({
      invocationId, parentNodeId, attemptId, target,
      status: status as InvocationView['status'], startedAt,
      ...endedAt === undefined ? {} : { endedAt },
      ...error === undefined ? {} : { error },
      ...output === undefined ? {} : { output },
      ...isRecord(entry.nodes) ? { nodes: entry.nodes as Record<string, Record<string, unknown>> } : {},
    })
  }
  return invocations.length === 0 ? undefined : invocations
}

function readArtifacts(value: unknown): ArtifactRevisionView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const artifacts: ArtifactRevisionView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const revisionId = text(entry.revisionId)
    const nodeId = text(entry.nodeId)
    const attemptId = text(entry.attemptId)
    const path = text(entry.path)
    const publishedAt = count(entry.publishedAt)
    if (revisionId === undefined || nodeId === undefined || attemptId === undefined || text(entry.path) === undefined || publishedAt === undefined) continue
    const sha256 = text(entry.sha256)
    const supersedes = text(entry.supersedes)
    artifacts.push({
      revisionId, nodeId, attemptId, path: path as string, publishedAt,
      ...sha256 === undefined ? {} : { sha256 },
      ...supersedes === undefined ? {} : { supersedes },
    })
  }
  return artifacts.length === 0 ? undefined : artifacts
}

function readNotifications(value: unknown): NotificationView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const events: NotificationView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const eventId = text(entry.eventId)
    const kind = text(entry.kind)
    const runId = text(entry.runId)
    const createdAt = count(entry.createdAt)
    const dedupKey = text(entry.dedupKey)
    if (eventId === undefined || kind === undefined || runId === undefined || createdAt === undefined || dedupKey === undefined) continue
    const nodeId = text(entry.nodeId)
    const ownerId = text(entry.ownerId)
    events.push({
      eventId, kind, runId, payload: entry.payload, createdAt, dedupKey,
      ...nodeId === undefined ? {} : { nodeId },
      ...ownerId === undefined ? {} : { ownerId },
    })
  }
  return events.length === 0 ? undefined : events
}

/**
 * Narrow a catalog task row.
 * @param value - one entry of a run's `tasks`.
 * @returns the task, or `undefined` when it lacks a usable id or status.
 */
function readIndexedTask(value: unknown): IndexedTaskView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const status = text(value.status)
  if (id === undefined || status === undefined || !TASK_STATUSES.has(status)) return undefined
  const title = text(value.title)
  const agent = text(value.agent)
  const model = text(value.model)
  const agentPreset = text(value.agentPreset)
  const output = text(value.output)
  const error = text(value.error)
  const childSessionId = text(value.childSessionId)
  const startedAt = count(value.startedAt)
  const endedAt = count(value.endedAt)
  const attempts = count(value.attempts)
  const attemptSessions = strings(value.attemptSessions)
  const failure = readFailure(value.failure)
  const round = count(value.round)
  const owner = ownerText(value.owner)
  const instance = text(value.instance)
  const returns = count(value.returns)
  const verdicts = readVerdicts(value.verdicts)
  const failureRoute = text(value.failureRoute)
  const repairsSpent = count(value.repairsSpent)
  const invocations = readInvocations(value.invocations)
  const artifacts = readArtifacts(value.artifacts)
  return {
    id,
    status: status as TaskStatus,
    dependsOn: strings(value.depends_on),
    ...title === undefined ? {} : { title },
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...agentPreset === undefined ? {} : { agentPreset },
    ...output === undefined ? {} : { output },
    ...error === undefined ? {} : { error },
    ...childSessionId === undefined ? {} : { childSessionId },
    ...startedAt === undefined ? {} : { startedAt },
    ...endedAt === undefined ? {} : { endedAt },
    ...attempts === undefined ? {} : { attempts },
    ...attemptSessions.length === 0 ? {} : { attemptSessions },
    ...failure === undefined ? {} : { failure },
    ...value.restored === true ? { restored: true } : {},
    ...round === undefined ? {} : { round },
    ...value.human === true ? { human: true } : {},
    ...value.check === true ? { check: true } : {},
    ...returns === undefined ? {} : { returns },
    ...verdicts === undefined ? {} : { verdicts },
    ...owner === undefined ? {} : { owner },
    ...instance === undefined ? {} : { instance },
    ...failureRoute === undefined ? {} : { failureRoute },
    ...value.outputs === undefined ? {} : { outputs: value.outputs },
    ...repairsSpent === undefined ? {} : { repairsSpent },
    ...invocations === undefined ? {} : { invocations },
    ...artifacts === undefined ? {} : { artifacts },
  }
}

/**
 * Narrow one catalog run row. Every field is re-checked because the views index
 * into the result; one malformed row drops only itself.
 * @param value - one entry of a catalog payload.
 * @returns the row, or `undefined` when it is not a usable run.
 */
export function readIndexedRun(value: unknown): IndexedRunView | undefined {
  if (!isRecord(value)) return undefined
  const runId = text(value.runId)
  const sessionId = text(value.sessionId)
  const templateId = text(value.templateId)
  const templateVersion = count(value.templateVersion)
  const startedAt = count(value.startedAt)
  const status = text(value.status)
  if (runId === undefined || sessionId === undefined || templateId === undefined) return undefined
  if (templateVersion === undefined || startedAt === undefined || status === undefined) return undefined
  if (!RUN_STATUSES.has(status)) return undefined
  const tasks: IndexedTaskView[] = []
  for (const task of Array.isArray(value.tasks) ? value.tasks : []) {
    const parsed = readIndexedTask(task)
    if (parsed !== undefined) tasks.push(parsed)
  }
  const templateName = text(value.templateName)
  const endedAt = count(value.endedAt)
  const config = readTaskConfigMap(value.config)
  const retry = readRetryMap(value.retry)
  const containerSessionId = text(value.containerSessionId)
  const resumedFrom = text(value.resumedFrom)
  const instances = readInstances(value.instances)
  const invocations = readInvocations(value.invocations)
  const artifacts = readArtifacts(value.artifacts)
  const notifications = readNotifications(value.notifications)
  return {
    runId,
    sessionId,
    templateId,
    templateName: templateName ?? templateId,
    templateVersion,
    status: status as RunStatus,
    startedAt,
    ...endedAt === undefined ? {} : { endedAt },
    ...value.params === undefined ? {} : { params: value.params },
    ...config === undefined ? {} : { config },
    ...retry === undefined ? {} : { retry },
    ...containerSessionId === undefined ? {} : { containerSessionId },
    ...resumedFrom === undefined ? {} : { resumedFrom },
    ...instances.length === 0 ? {} : { instances },
    ...invocations === undefined ? {} : { invocations },
    ...artifacts === undefined ? {} : { artifacts },
    ...notifications === undefined ? {} : { notifications },
    tasks,
  }
}

/**
 * Narrow a run's resolved per-task configuration.
 * @param value - the raw `config` object.
 * @returns the entries with a usable provider, or `undefined` when none is usable.
 */
function readTaskConfigMap(value: unknown): Record<string, TaskConfigView> | undefined {
  if (!isRecord(value)) return undefined
  const config: Record<string, TaskConfigView> = {}
  for (const [taskId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue
    const provider = text(entry.provider)
    if (provider === undefined) continue
    const model = text(entry.model)
    const reasoningEffort = text(entry.reasoningEffort)
    const maxTokens = count(entry.maxTokens)
    const agentPreset = text(entry.agentPreset)
    config[taskId] = {
      provider,
      ...model === undefined ? {} : { model },
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
      ...maxTokens === undefined ? {} : { maxTokens },
      ...agentPreset === undefined ? {} : { agentPreset },
    }
  }
  return Object.keys(config).length === 0 ? undefined : config
}

/**
 * Narrow a run's resolved retry policies.
 * @param value - the raw `retry` object.
 * @returns the entries with a usable attempt count, or `undefined` when there are none.
 */
function readRetryMap(value: unknown): Record<string, RetryPolicyView> | undefined {
  if (!isRecord(value)) return undefined
  const retry: Record<string, RetryPolicyView> = {}
  for (const [taskId, entry] of Object.entries(value)) {
    const policy = readRetryPolicy(entry)
    if (policy === undefined) continue
    retry[taskId] = policy
  }
  return Object.keys(retry).length === 0 ? undefined : retry
}

/**
 * Narrow the `/api/dsh-sop/runs` payload.
 * @param value - parsed JSON from the Host route.
 * @returns the catalog rows, or `undefined` when the payload is not a catalog.
 */
export function readRunCatalog(value: unknown): IndexedRunView[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.runs)) return undefined
  const runs: IndexedRunView[] = []
  for (const entry of value.runs) {
    const run = readIndexedRun(entry)
    if (run !== undefined) runs.push(run)
  }
  return runs
}

/**
 * Narrow a template reference.
 * @param value - the raw `subSop` object.
 * @returns the reference, or `undefined` when it names no template.
 */
function readSubSop(value: unknown): SubSopView | undefined {
  if (!isRecord(value)) return undefined
  const templateId = text(value.templateId)
  if (templateId === undefined) return undefined
  const version = count(value.version)
  return { templateId, ...version === undefined ? {} : { version } }
}

/**
 * Narrow one authored task: an instruction, a template reference, or both (which
 * the Host would have refused, so the parser keeps the instruction).
 * @param value - one task of a template version or a staged draft.
 * @returns the task, or `undefined` when it has no id or no work at all.
 */
export function readTaskDefinition(value: unknown): TaskDefinitionView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  if (id === undefined) return undefined
  const instruction = text(value.do)
  const subSop = readSubSop(value.subSop)
  const checks = readChecks(value.checks)
  const maxReturns = count(value.maxReturns)
  if (instruction === undefined && subSop === undefined && checks === undefined) return undefined
  const agent = text(value.agent)
  const model = text(value.model)
  const reasoningEffort = text(value.reasoningEffort)
  const maxTokens = count(value.maxTokens)
  const agentPreset = text(value.agentPreset)
  const output = text(value.output)
  const retry = readRetryPolicy(value.retry)
  return {
    id,
    ...instruction === undefined ? {} : { do: instruction },
    ...subSop === undefined ? {} : { subSop },
    dependsOn: strings(value.depends_on),
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...agentPreset === undefined ? {} : { agentPreset },
    ...output === undefined ? {} : { output },
    ...retry === undefined ? {} : { retry },
    ...value.human === true ? { human: true } : {},
    ...checks === undefined ? {} : { checks },
    ...maxReturns === undefined ? {} : { maxReturns },
  }
}

/**
 * Narrow one exact node-definition reference.
 * @param value - the raw `{ id, version }`.
 * @returns the reference, or `undefined` when either field is unusable.
 */
function readDefinitionRef(value: unknown): DefinitionRefView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const version = count(value.version)
  return id === undefined || version === undefined ? undefined : { id, version }
}

/**
 * Narrow a retry policy authored in the model's snake_case shape.
 * @param value - the raw `retry` object.
 * @returns the policy, or `undefined` when it sets no field.
 */
function readModelRetryPolicy(value: unknown): RetryPolicyView | undefined {
  if (!isRecord(value)) return undefined
  const maxAttempts = count(value.max_attempts) ?? count(value.maxAttempts)
  const backoffMs = count(value.backoff_ms) ?? count(value.backoffMs)
  const maxBackoffMs = count(value.max_backoff_ms) ?? count(value.maxBackoffMs)
  if (maxAttempts === undefined && backoffMs === undefined && maxBackoffMs === undefined) return undefined
  return {
    ...maxAttempts === undefined ? {} : { maxAttempts },
    ...backoffMs === undefined ? {} : { backoffMs },
    ...maxBackoffMs === undefined ? {} : { maxBackoffMs },
  }
}

/**
 * Narrow one failure target.
 * @param value - `{ node }`, `{ definition }`, or `{ template }`.
 * @returns the target, or `undefined` when it names nothing.
 */
function readFailureTarget(value: unknown): FailureTargetView | undefined {
  if (!isRecord(value)) return undefined
  const node = text(value.node)
  if (node !== undefined) return { kind: 'node', node }
  const definition = readDefinitionRef(value.definition)
  if (definition !== undefined) return { kind: 'definition', definition }
  if (isRecord(value.template)) {
    const templateId = text(value.template.template_id) ?? text(value.template.templateId)
    const version = count(value.template.version)
    if (templateId !== undefined) {
      return { kind: 'template', templateId, ...version === undefined ? {} : { version } }
    }
  }
  return undefined
}

/**
 * Narrow a node's failure routes.
 * @param value - the raw `failure_routes` array.
 * @returns the routes, or `undefined` when none are usable.
 */
function readFailureRoutes(value: unknown): FailureRouteView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const routes: FailureRouteView[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = text(entry.id)
    const targets = Array.isArray(entry.targets)
      ? entry.targets.flatMap(target => {
        const parsed = readFailureTarget(target)
        return parsed === undefined ? [] : [parsed]
      })
      : []
    if (id === undefined || targets.length === 0) continue
    routes.push({ id, targets })
  }
  return routes.length === 0 ? undefined : routes
}

/**
 * Narrow one node's per-instance config.
 * @param value - the raw `config` object.
 * @returns the config fields that are present, or `undefined` when empty.
 */
function readNodeConfig(value: unknown): TemplateNodeConfigView | undefined {
  if (!isRecord(value)) return undefined
  const provider = text(value.provider)
  const agent = text(value.agent)
  const model = text(value.model)
  const reasoningEffort = text(value.reasoning_effort) ?? text(value.reasoningEffort)
  const maxTokens = count(value.max_tokens) ?? count(value.maxTokens)
  const agentPreset = text(value.agent_preset) ?? text(value.agentPreset)
  const retry = readModelRetryPolicy(value.retry)
  const repairBudget = count(value.repair_budget) ?? count(value.repairBudget)
  const checkParallelism = count(value.check_parallelism) ?? count(value.checkParallelism)
  const checkTimeoutMs = count(value.check_timeout_ms) ?? count(value.checkTimeoutMs)
  const failureRoutes = readFailureRoutes(value.failure_routes ?? value.failureRoutes)
  const config: TemplateNodeConfigView = {
    ...provider === undefined ? {} : { provider },
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...agentPreset === undefined ? {} : { agentPreset },
    ...retry === undefined ? {} : { retry },
    ...value.human === true ? { human: true } : {},
    ...repairBudget === undefined ? {} : { repairBudget },
    ...checkParallelism === undefined ? {} : { checkParallelism },
    ...checkTimeoutMs === undefined ? {} : { checkTimeoutMs },
    ...failureRoutes === undefined ? {} : { failureRoutes },
  }
  return Object.keys(config).length === 0 ? undefined : config
}

/**
 * Narrow one verifier definition.
 * @param value - a `spec.checks` entry.
 * @returns the verifier, or `undefined` when its kind is unknown.
 */
function readCheckDefinition(value: unknown): CheckDefinitionView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const kind = text(value.kind)
  if (id === undefined || (kind !== 'model' && kind !== 'script')) return undefined
  const causes = Array.isArray(value.causes)
    ? value.causes.flatMap(cause => {
      if (!isRecord(cause)) return []
      const causeId = text(cause.id)
      const when = text(cause.when)
      if (causeId === undefined || when === undefined) return []
      const failureRoute = text(cause.failure_route) ?? text(cause.failureRoute)
      return [{ id: causeId, when, ...failureRoute === undefined ? {} : { failureRoute } }]
    })
    : undefined
  const failureRoute = text(value.failure_route) ?? text(value.failureRoute)
  const rubric = text(value.rubric)
  const run = text(value.run)
  const workdir = text(value.workdir)
  const timeoutMs = count(value.timeout_ms) ?? count(value.timeoutMs)
  const agent = text(value.agent)
  const model = text(value.model)
  const reasoningEffort = text(value.reasoning_effort) ?? text(value.reasoningEffort)
  const maxTokens = count(value.max_tokens) ?? count(value.maxTokens)
  const agentPreset = text(value.agent_preset) ?? text(value.agentPreset)
  return {
    id,
    kind,
    ...rubric === undefined ? {} : { rubric },
    ...causes === undefined || causes.length === 0 ? {} : { causes },
    ...failureRoute === undefined ? {} : { failureRoute },
    ...run === undefined ? {} : { run },
    ...workdir === undefined ? {} : { workdir },
    ...timeoutMs === undefined ? {} : { timeoutMs },
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...agentPreset === undefined ? {} : { agentPreset },
  }
}

/**
 * Narrow one node definition's behavior.
 * @param value - the raw `spec` object.
 * @returns the spec, or `undefined` when its kind is unknown.
 */
function readNodeSpec(value: unknown): NodeSpecView | undefined {
  if (!isRecord(value)) return undefined
  const kind = text(value.kind)
  if (kind !== 'agent' && kind !== 'check' && kind !== 'template' && kind !== 'foreach') return undefined
  const doText = text(value.do)
  const output = text(value.output)
  const acceptance = text(value.acceptance)
  const checks = Array.isArray(value.checks)
    ? value.checks.flatMap(check => {
      const parsed = readCheckDefinition(check)
      return parsed === undefined ? [] : [parsed]
    })
    : []
  const failureRoutes = readFailureRoutes(value.failure_routes ?? value.failureRoutes)
  const templateId = text(value.template_id) ?? text(value.templateId)
  const version = count(value.version)
  const from = text(value.from)
  return {
    kind,
    ...doText === undefined ? {} : { do: doText },
    ...output === undefined ? {} : { output },
    ...acceptance === undefined ? {} : { acceptance },
    ...checks.length === 0 ? {} : { checks },
    ...failureRoutes === undefined ? {} : { failureRoutes },
    ...templateId === undefined ? {} : { templateId },
    ...version === undefined ? {} : { version },
    ...from === undefined ? {} : { from },
  }
}

/**
 * Narrow one node definition version.
 * @param value - an entry of a version's `definitions` array.
 * @returns the definition, or `undefined` when its identity or spec is unusable.
 */
function readNodeDefinition(value: unknown): NodeDefinitionView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const version = count(value.version)
  const spec = readNodeSpec(value.spec)
  if (id === undefined || version === undefined || spec === undefined) return undefined
  const inputs = strings(value.inputs)
  const outputs = strings(value.outputs)
  const routes = strings(value.routes)
  const dependencies = Array.isArray(value.dependencies)
    ? value.dependencies.flatMap(dependency => {
      const parsed = readDefinitionRef(dependency)
      return parsed === undefined ? [] : [parsed]
    })
    : []
  return {
    id,
    version,
    ...inputs.length === 0 ? {} : { inputs },
    ...outputs.length === 0 ? {} : { outputs },
    ...routes.length === 0 ? {} : { routes },
    ...dependencies.length === 0 ? {} : { dependencies },
    spec,
  }
}

/**
 * Narrow a version's referenced node definitions.
 * @param value - the raw `definitions` array.
 * @returns every readable definition, or `undefined` when none is usable.
 */
export function readNodeDefinitions(value: unknown): NodeDefinitionView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const definitions: NodeDefinitionView[] = []
  for (const entry of value) {
    const parsed = readNodeDefinition(entry)
    if (parsed !== undefined) definitions.push(parsed)
  }
  return definitions.length === 0 ? undefined : definitions
}

/**
 * Narrow one authored graph.
 *
 * Nodes and edges are checked independently: a malformed node drops only
 * itself, and a malformed edge rule (activation outcome, binding) drops only
 * that field. A graph with no readable node is not a readable graph.
 * @param value - the raw `sop-graph/v2` document.
 * @returns the graph, or `undefined` when it has no readable nodes.
 */
export function readTemplateGraph(value: unknown): TemplateGraphView | undefined {
  if (!isRecord(value) || !Array.isArray(value.nodes)) return undefined
  const nodes: TemplateGraphNodeView[] = []
  for (const entry of value.nodes) {
    if (!isRecord(entry)) continue
    const id = text(entry.id)
    const definition = readDefinitionRef(entry.definition)
    if (id === undefined || definition === undefined) continue
    const config = readNodeConfig(entry.config)
    nodes.push({ id, definition, ...config === undefined ? {} : { config } })
  }
  if (nodes.length === 0) return undefined
  const edges: TemplateGraphEdgeView[] = []
  for (const entry of Array.isArray(value.edges) ? value.edges : []) {
    if (!isRecord(entry)) continue
    const from = text(entry.from)
    const to = text(entry.to)
    if (from === undefined || to === undefined) continue
    const activation = readEdgeActivation(entry.activation)
    const bindings = Array.isArray(entry.bindings)
      ? entry.bindings.flatMap(binding => {
        if (!isRecord(binding)) return []
        const output = text(binding.output)
        const input = text(binding.input)
        return output === undefined || input === undefined ? [] : [{ output, input }]
      })
      : []
    edges.push({
      from,
      to,
      ...activation === undefined ? {} : { activation },
      ...bindings.length === 0 ? {} : { bindings },
    })
  }
  return {
    protocol: text(value.protocol) ?? 'sop-graph/v2',
    kind: text(value.kind) ?? 'graph',
    nodes,
    edges,
  }
}

const EDGE_OUTCOMES: ReadonlySet<string> = new Set(['success', 'failure', 'not_selected', 'blocked'])

/**
 * Narrow an edge's activation rule.
 * @param value - the raw `activation` object.
 * @returns the rule with only declared outcomes/routes, or `undefined` when empty.
 */
function readEdgeActivation(value: unknown): TemplateEdgeActivationView | undefined {
  if (!isRecord(value)) return undefined
  const outcomes = Array.isArray(value.outcomes)
    ? strings(value.outcomes).filter(outcome => EDGE_OUTCOMES.has(outcome)) as TemplateEdgeOutcomeView[]
    : []
  const routes = strings(value.routes)
  if (outcomes.length === 0 && routes.length === 0) return undefined
  return {
    ...outcomes.length === 0 ? {} : { outcomes },
    ...routes.length === 0 ? {} : { routes },
  }
}

/**
 * Narrow one template version.
 *
 * A version is readable when it offers a readable graph (`nodes` non-empty) or
 * a readable task list, so a graph-only payload keeps its tasks empty and an
 * old task-only payload still reads.
 * @param value - one entry of a template's `versions`.
 * @returns the version, or `undefined` when it has neither graph nor tasks.
 */
function readTemplateVersion(value: unknown): TemplateVersionView | undefined {
  if (!isRecord(value)) return undefined
  const version = count(value.version)
  if (version === undefined) return undefined
  const graph = readTemplateGraph(value.graph)
  const tasks: TaskDefinitionView[] = []
  for (const entry of Array.isArray(value.tasks) ? value.tasks : []) {
    const task = readTaskDefinition(entry)
    if (task !== undefined) tasks.push(task)
  }
  if (graph === undefined && tasks.length === 0) return undefined
  const createdAt = count(value.createdAt)
  const defaults = readDefaults(value.defaults)
  const definitions = readNodeDefinitions(value.definitions)
  return {
    version,
    tasks,
    ...graph === undefined ? {} : { graph },
    ...definitions === undefined ? {} : { definitions },
    ...defaults === undefined ? {} : { defaults },
    ...createdAt === undefined ? {} : { createdAt },
  }
}

/**
 * Narrow a version's shared runtime defaults.
 * @param value - the raw `defaults` object.
 * @returns the defaults with only usable fields, or `undefined` when it declares none.
 */
function readDefaults(value: unknown): TaskDefaultsView | undefined {
  if (!isRecord(value)) return undefined
  const provider = text(value.provider)
  const agent = text(value.agent)
  const model = text(value.model)
  const reasoningEffort = text(value.reasoningEffort) ?? text(value.reasoning_effort)
  const maxTokens = count(value.maxTokens) ?? count(value.max_tokens)
  const agentPreset = text(value.agentPreset) ?? text(value.agent_preset)
  const retry = readModelRetryPolicy(value.retry)
  const repairBudget = count(value.repairBudget) ?? count(value.repair_budget)
  const checkParallelism = count(value.checkParallelism) ?? count(value.check_parallelism)
  const checkTimeoutMs = count(value.checkTimeoutMs) ?? count(value.check_timeout_ms)
  if (provider === undefined && agent === undefined && model === undefined && reasoningEffort === undefined
    && maxTokens === undefined && agentPreset === undefined && retry === undefined
    && repairBudget === undefined && checkParallelism === undefined && checkTimeoutMs === undefined) return undefined
  return {
    ...provider === undefined ? {} : { provider },
    ...agent === undefined ? {} : { agent },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...agentPreset === undefined ? {} : { agentPreset },
    ...retry === undefined ? {} : { retry },
    ...repairBudget === undefined ? {} : { repairBudget },
    ...checkParallelism === undefined ? {} : { checkParallelism },
    ...checkTimeoutMs === undefined ? {} : { checkTimeoutMs },
  }
}

/**
 * Narrow one retry policy.
 * @param value - the raw `retry` object.
 * @returns the policy with only usable fields, or `undefined` when it sets none.
 */
function readRetryPolicy(value: unknown): RetryPolicyView | undefined {
  if (!isRecord(value)) return undefined
  const maxAttempts = count(value.maxAttempts)
  const backoffMs = count(value.backoffMs)
  const maxBackoffMs = count(value.maxBackoffMs)
  if (maxAttempts === undefined && backoffMs === undefined && maxBackoffMs === undefined) return undefined
  return {
    ...maxAttempts === undefined ? {} : { maxAttempts },
    ...backoffMs === undefined ? {} : { backoffMs },
    ...maxBackoffMs === undefined ? {} : { maxBackoffMs },
  }
}

/**
 * Narrow one template.
 * @param value - one entry of a template payload.
 * @returns the template, or `undefined` when it has no usable version.
 */
export function readTemplate(value: unknown): TemplateSummaryView | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const name = text(value.name)
  const currentVersion = count(value.currentVersion)
  if (id === undefined || name === undefined || currentVersion === undefined) return undefined
  const versions: TemplateVersionView[] = []
  for (const entry of Array.isArray(value.versions) ? value.versions : []) {
    const version = readTemplateVersion(entry)
    if (version !== undefined) versions.push(version)
  }
  if (versions.length === 0) return undefined
  const description = text(value.description)
  const file = text(value.file)
  const documents: Record<number, string> = {}
  if (isRecord(value.documents)) {
    for (const [key, document] of Object.entries(value.documents)) {
      const version = count(key)
      if (version !== undefined && typeof document === 'string') documents[version] = document
    }
  }
  return {
    id,
    name,
    currentVersion,
    versions,
    ...description === undefined ? {} : { description },
    ...file === undefined ? {} : { file },
    ...value.archived === true ? { archived: true } : {},
    ...Object.keys(documents).length === 0 ? {} : { documents },
  }
}

/**
 * Narrow the `/api/dsh-sop/templates` payload.
 * @param value - parsed JSON from the Host route.
 * @returns the templates, or `undefined` when the payload is not a catalog.
 */
export function readTemplateCatalog(value: unknown): TemplateSummaryView[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.templates)) return undefined
  const templates: TemplateSummaryView[] = []
  for (const entry of value.templates) {
    const template = readTemplate(entry)
    if (template !== undefined) templates.push(template)
  }
  return templates
}

/**
 * Narrow one template detail payload.
 * @param value - parsed JSON from the Host route.
 * @returns the detail, or `undefined` when the payload is malformed.
 */
export function readTemplateDetail(value: unknown): TemplateDetailView | undefined {
  if (!isRecord(value)) return undefined
  const template = readTemplate(value.template)
  if (template === undefined) return undefined
  const runs: IndexedRunView[] = []
  for (const entry of Array.isArray(value.runs) ? value.runs : []) {
    const run = readIndexedRun(entry)
    if (run !== undefined) runs.push(run)
  }
  const defaults = isRecord(value.defaults) ? value.defaults : {}
  const defaultProvider = text(defaults['defaultProvider'])
  const maxTaskAttempts = count(defaults['maxTaskAttempts'])
  const maxRetryBackoffMs = count(defaults['maxRetryBackoffMs'])
  return {
    template,
    runs,
    // A Host that speaks an older payload cannot name its default; `spawn` is the
    // plugin's own documented default, so the view stays useful either way. The
    // retry ceiling falls back to the plugin's schema defaults (5 attempts, 30s),
    // and a Host without the opener falls back to showing the path as text.
    defaults: {
      defaultProvider: defaultProvider ?? 'spawn',
      maxTaskAttempts: maxTaskAttempts ?? 5,
      maxRetryBackoffMs: maxRetryBackoffMs ?? 30_000,
      canOpenFile: defaults['canOpenFile'] === true,
    },
  }
}

/**
 * Narrow one run detail payload.
 * @param value - parsed JSON from the Host route.
 * @returns the detail, or `undefined` when the run itself is malformed.
 */
export function readRunDetail(value: unknown): RunDetailView | undefined {
  if (!isRecord(value)) return undefined
  const run = readIndexedRun(value.run)
  return run === undefined ? undefined : { run }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    const item = text(entry)
    if (item !== undefined) out.push(item)
  }
  return out
}
