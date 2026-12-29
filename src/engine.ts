/**
 * The run engine: one static execution graph, Node Instances, Attempts,
 * Settlements, Edge Resolutions, Gates, checks, repair invocations, and the
 * dynamic fan-out expansions that live inside this same run.
 *
 * The engine owns the authoritative `RunRecord`. It never runs a node's model
 * work itself; a supplied runner performs one Attempt, and a supplied
 * capability callback performs one internal repair or SOP invocation. The
 * engine persists before it advances control flow, resolves an edge exactly
 * once, and settles a node exactly once.
 * @module dsh-sop/engine
 */

import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  AttemptRecord,
  EdgeResolution,
  FailureRoute,
  FailureTarget,
  GraphEdge,
  InvocationRecord,
  NodeConfig,
  NodeDefinition,
  NodeInstance,
  RunRecord,
  SettlementOutcome,
  SopGraph,
  TemplateDefaults,
  Verdict,
} from './model.ts'
import { definitionKey, topologicalLevels } from './graph.ts'

/** One classified attempt failure, in the run record's vocabulary. */
export interface AttemptFailure {
  kind: 'HARD' | 'SILENT' | 'CASCADE' | 'LOOP'
  severity: 'LOW' | 'MEDIUM' | 'HIGH'
  retryable: boolean
  message: string
  observed_at: number
}

/** One deliverable a node report published. */
export interface DeliverableRef {
  path: string
  sha256?: string | undefined
}

/** What one Node Attempt produced. */
export type AttemptResult =
  | {
    status: 'completed'
    outputs?: Record<string, JsonValue> | undefined
    output_text?: string | undefined
    route?: string | undefined
    /** Check node results; absent for a work node. */
    verdicts?: Verdict[] | undefined
    deliverables?: DeliverableRef[] | undefined
    /** Unresolved questions the node left for its Owner; opens an attention Gate. */
    unresolved?: string[] | undefined
    /** The Node Session this attempt used; the engine records it for the node. */
    session_id?: string | undefined
    report_path?: string | undefined
    report_hash?: string | undefined
  }
  | {
    status: 'failed'
    failure?: AttemptFailure | undefined
    message?: string | undefined
    deliverables?: DeliverableRef[] | undefined
    session_id?: string | undefined
    report_path?: string | undefined
    report_hash?: string | undefined
  }
  | { status: 'cancelled'; message?: string | undefined; session_id?: string | undefined; report_path?: string | undefined; report_hash?: string | undefined }

/** The input the engine gives a node runner for one Attempt. */
export interface AttemptContext {
  run_id: string
  node_id: string
  attempt_id: string
  attempt_number: number
  definition: NodeDefinition
  node: NodeInstance
  inputs: Record<string, JsonValue>
  /** Run-level parameters, available to the node as `input.params`. */
  params?: JsonValue | undefined
  /** Settled upstream outputs keyed by predecessor node id, as `input.upstream`. */
  upstream?: Record<string, JsonValue> | undefined
  feedback?: string | undefined
  previous_verdicts?: Verdict[] | undefined
  /** `attempt` starts the work; `reevaluate` reruns checks after a repair. */
  phase: 'attempt' | 'reevaluate'
  signal: AbortSignal
}

/** The node execution seam the service implements. */
export interface NodeRunner {
  runAttempt(context: AttemptContext): Promise<AttemptResult>
  /** Run the checks again inside the same node attempt after a repair. */
  recheck?(context: AttemptContext, verdicts: readonly Verdict[]): Promise<AttemptResult>
}

/** One internal capability invocation. */
export interface CapabilityRequest {
  run_id: string
  parent_node_id: string
  attempt_id: string
  target: FailureTarget
  /** Explicit context bundle: node inputs, verdicts, failure route, and feedback. */
  context: JsonValue
  signal: AbortSignal
}

/** What a capability invocation returned. */
export interface CapabilityResult {
  status: 'succeeded' | 'failed' | 'cancelled'
  output?: string | undefined
  error?: string | undefined
  session_id?: string | undefined
  /** Nested node states of a template invocation, for the run view. */
  nodes?: Record<string, Record<string, unknown>> | undefined
}

/** One request to expand a foreach boundary from its settled source output. */
export interface ForeachExpansionRequest {
  run: RunRecord
  boundary: NodeInstance
  definition: NodeDefinition
  source: NodeInstance
}

/** The formal per-item nodes one foreach expansion contributes to the run. */
export interface ForeachExpansion {
  nodes: NodeInstance[]
  definitions: ReadonlyMap<string, NodeDefinition>
  edges: GraphEdge[]
  items: string[]
}

/** The engine's collaborators. */
export interface EngineDeps {
  runner: NodeRunner
  invokeCapability(request: CapabilityRequest): Promise<CapabilityResult>
  persist(run: RunRecord): Promise<void> | void
  concurrency: number
  now?: () => number
  newId?: (prefix: string) => string
  /** Host ceiling for automatic check repairs. */
  repairBudget?: number
  retryCeiling?: { maxAttempts: number; maxBackoffMs: number }
  onNotification?: (event: RunRecord['notifications'][number]) => void
  /** Expand a foreach boundary once into its formal per-item node instances. */
  expandForeach?: (request: ForeachExpansionRequest) => Promise<{ ok: true; expansion: ForeachExpansion } | { ok: false; error: string }>
}

/** Input used to build the initial authoritative run record. */
export interface RunInit {
  runId: string
  sessionId: string
  templateId: string
  templateName?: string | undefined
  templateVersion: number
  workspace?: string | undefined
  graph: SopGraph
  definitions: ReadonlyMap<string, NodeDefinition>
  defaults?: TemplateDefaults | undefined
  params?: JsonValue | undefined
  owners?: Record<string, string> | undefined
  defaultOwner: string
  resumedFrom?: string | undefined
  graphHash?: string | undefined
  now: number
}

/** Merge defaults, node config, and the host ceiling into one retry policy. */
export function resolveRetryPolicy(
  defaults: TemplateDefaults | undefined,
  config: NodeConfig | undefined,
  ceiling: { maxAttempts: number; maxBackoffMs: number },
): { maxAttempts: number; backoffMs: number; maxBackoffMs: number } {
  const source = config?.retry ?? defaults?.retry
  const maxAttempts = Math.min(source?.max_attempts ?? 1, ceiling.maxAttempts)
  const maxBackoffMs = Math.min(source?.max_backoff_ms ?? 0, ceiling.maxBackoffMs)
  return {
    maxAttempts: Math.max(1, maxAttempts),
    backoffMs: Math.max(0, Math.min(source?.backoff_ms ?? 0, maxBackoffMs)),
    maxBackoffMs: Math.max(0, maxBackoffMs),
  }
}

/** Build the initial run record from a resolved graph. */
export function createRunRecord(init: RunInit): RunRecord {
  const incoming = new Map<string, string[]>()
  for (const node of init.graph.nodes) incoming.set(node.id, [])
  for (const edge of init.graph.edges) incoming.get(edge.to)?.push(edge.from)
  const nodes: NodeInstance[] = init.graph.nodes.map(node => {
    const definition = init.definitions.get(node.id)
    const isCheck = definition?.spec.kind === 'check'
    return {
      node_id: node.id,
      definition: node.definition,
      ...node.config === undefined ? {} : { config: node.config },
      owner_id: init.owners?.[node.id] ?? init.defaultOwner,
      state: (incoming.get(node.id)?.length ?? 0) === 0 ? 'ready' : 'waiting',
      attempts: [],
      ...isCheck ? { check: true } : {},
      ...definition?.spec.kind === 'foreach' ? { boundary: 'foreach' as const } : {},
    }
  })
  return {
    run_id: init.runId,
    session_id: init.sessionId,
    template_id: init.templateId,
    ...init.templateName === undefined ? {} : { template_name: init.templateName },
    template_version: init.templateVersion,
    ...init.workspace === undefined ? {} : { workspace: init.workspace },
    status: 'running',
    started_at: init.now,
    ...init.params === undefined ? {} : { params: init.params },
    ...init.owners === undefined ? {} : { owners: init.owners },
    ...init.resumedFrom === undefined ? {} : { resumed_from: init.resumedFrom },
    graph: init.graph,
    definitions: [...init.definitions.values()],
    ...init.defaults === undefined ? {} : { defaults: init.defaults },
    ...init.graphHash === undefined ? {} : { graph_hash: init.graphHash },
    nodes,
    edges: [],
    gates: [],
    invocations: [],
    artifacts: [],
    notifications: [],
  }
}

/** Whether an edge activates on a settlement outcome and selected route. */
export function edgeActivates(edge: GraphEdge, outcome: SettlementOutcome, route: string | undefined, failureRoute: string | undefined): boolean {
  const outcomes = edge.activation?.outcomes ?? ['success']
  if (!outcomes.includes(outcome)) return false
  const routes = edge.activation?.routes
  if (routes === undefined) return true
  if (outcome === 'success') return route !== undefined && routes.includes(route)
  if (outcome === 'failure') return failureRoute !== undefined && routes.includes(failureRoute)
  return false
}

/** One edge's state after its source settled. */
export function resolutionState(edge: GraphEdge, node: NodeInstance): 'active' | 'passive' | 'blocking' {
  const outcome = node.outcome
  if (outcome === undefined) return 'passive'
  if (edgeActivates(edge, outcome, node.route, node.failure_route)) return 'active'
  if (outcome === 'failure' || outcome === 'blocked') return 'blocking'
  return 'passive'
}

/** The failure route currently declared for a node, with an instance override. */
export function failureRoutesOf(node: NodeInstance, definition: NodeDefinition | undefined): FailureRoute[] {
  if (definition?.spec.kind !== 'check') return []
  return node.config?.failure_routes ?? definition.spec.failure_routes
}

/** The definition route list of one node. */
function routesOf(definition: NodeDefinition): readonly string[] {
  return definition.routes ?? []
}

/** A node's failure route targets of a given route id. */
function targetsOfRoute(node: NodeInstance, definition: NodeDefinition | undefined, routeId: string | undefined): FailureTarget[] {
  if (routeId === undefined) return []
  return failureRoutesOf(node, definition).find(route => route.id === routeId)?.targets ?? []
}

/**
 * The run engine.
 */
export class RunEngine {
  readonly state: RunRecord
  private readonly definitions: Map<string, NodeDefinition>
  private readonly deps: EngineDeps
  private readonly controller = new AbortController()
  private readonly now: () => number
  private readonly newId: (prefix: string) => string
  private readonly active = new Set<Promise<void>>()
  private queue: Promise<void> = Promise.resolve()
  private abortRequested = false
  private terminalNotified = false
  private disposed = false

  /**
   * @param state - the initial authoritative run record.
   * @param definitions - resolved definitions keyed by graph node id.
   * @param deps - collaborators.
   */
  constructor(state: RunRecord, definitions: ReadonlyMap<string, NodeDefinition>, deps: EngineDeps) {
    this.state = state
    this.definitions = new Map(definitions)
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.newId = deps.newId ?? (prefix => `${prefix}-${Math.random().toString(36).slice(2, 10)}`)
  }

  /** The signal that cancels active node attempts. */
  get signal(): AbortSignal {
    return this.controller.signal
  }

  /** Look up one node. */
  node(nodeId: string): NodeInstance {
    const found = this.state.nodes.find(node => node.node_id === nodeId)
    if (found === undefined) throw new Error(`engine: unknown node "${nodeId}"`)
    return found
  }

  /** The definition of one node, as the run pinned it. */
  definition(nodeId: string): NodeDefinition | undefined {
    return this.definitions.get(nodeId)
  }

  /** Drive the graph until it is terminal or holds on a person. */
  async run(): Promise<RunRecord> {
    return this.drive()
  }

  /** Re-drive after an external event (for example a gate decision). */
  async drive(): Promise<RunRecord> {
    await this.enqueue(() => this.driveLoop())
    return this.state
  }

  /**
   * Record that a node is waiting for, or has returned from, an in-node
   * ask_user_question card. The node stays in its current Attempt and the run
   * reports itself as waiting for a person while the question is open.
   * @param nodeId - the node holding the question.
   * @param waiting - whether the card is still open.
   */
  async setQuestionWaiting(nodeId: string, waiting: boolean): Promise<void> {
    const node = this.node(nodeId)
    if (node.state !== 'running') return
    node.waiting_for = waiting ? 'question' : undefined
    this.syncStatus()
    await this.touch()
  }

  /** Resolve outgoing edges of nodes a resumed run inherited as settled. */
  private async replaySettled(): Promise<void> {
    for (const node of this.state.nodes) {
      if (node.state !== 'settled' || node.outcome === undefined) continue
      const outgoing = this.state.graph.edges.filter(edge => edge.from === node.node_id)
      for (const edge of outgoing) {
        if (!this.state.edges.some(resolution => resolution.from === edge.from && resolution.to === edge.to)) {
          await this.resolveOutgoing(node)
          break
        }
      }
      for (const edge of outgoing) {
        await this.resolveTarget(edge.to)
      }
    }
  }

  /** Whether the run has reached a terminal state. */
  isTerminal(): boolean {
    return this.state.status === 'succeeded' || this.state.status === 'failed' || this.state.status === 'aborted'
  }

  /**
   * Cancel the run: stop scheduling, cancel active attempts and gates, and
   * settle the run as aborted. Already-settled nodes stay as they are.
   */
  async abort(): Promise<RunRecord> {
    this.abortRequested = true
    this.controller.abort(new Error('run aborted'))
    await this.enqueue(async () => {
      for (const node of this.state.nodes) {
        if (node.state === 'settled' || node.state === 'cancelled') continue
        if (node.state === 'awaiting_gate') {
          const gate = this.state.gates.find(item => item.node_id === node.node_id && item.status === 'open')
          if (gate !== undefined) {
            gate.status = 'superseded'
            gate.decided_at = this.now()
          }
          node.waiting_for = undefined
        }
        if (node.state === 'running') {
          const active = node.attempts.find(attempt => attempt.status === 'running')
          if (active !== undefined) {
            active.status = 'cancelled'
            active.ended_at = this.now()
          }
        }
        node.state = 'cancelled'
      }
      this.state.status = 'aborted'
      this.state.ended_at = this.state.ended_at ?? this.now()
      await this.touch()
    })
    return this.state
  }

  /**
   * Make a node's next Attempt ready after an external change (used by the
   * service after a dynamic fan-out inserts nodes).
   */
  async wake(): Promise<RunRecord> {
    return this.drive()
  }

  /** Insert runtime-expanded nodes and edges, then keep their definition in the run. */
  addExpansion(
    nodes: NodeInstance[],
    definitions: ReadonlyMap<string, NodeDefinition>,
    edges: GraphEdge[],
  ): void {
    const existing = new Set(this.state.nodes.map(node => node.node_id))
    for (const node of nodes) {
      if (existing.has(node.node_id)) continue
      this.state.nodes.push(node)
      existing.add(node.node_id)
      if (!this.state.graph.nodes.some(graphNode => graphNode.id === node.node_id)) {
        this.state.graph.nodes.push({
          id: node.node_id,
          definition: node.definition,
          ...node.config === undefined ? {} : { config: node.config },
        })
      }
      const definition = definitions.get(node.node_id)
      if (definition !== undefined) this.definitions.set(node.node_id, definition)
    }
    const knownEdges = new Map(this.state.graph.edges.map(edge => [`${edge.from}->${edge.to}`, edge]))
    for (const edge of edges) {
      const key = `${edge.from}->${edge.to}`
      if (knownEdges.has(key)) continue
      knownEdges.set(key, edge)
      this.state.graph.edges.push(edge)
    }
    // A newly inserted node with no resolved incoming edge is ready; one with
    // incoming edges waits until those edges resolve.
    const incoming = new Map<string, GraphEdge[]>()
    for (const edge of this.state.graph.edges) {
      const list = incoming.get(edge.to) ?? []
      list.push(edge)
      incoming.set(edge.to, list)
    }
    for (const node of nodes) {
      const nodeEdges = incoming.get(node.node_id) ?? []
      if (nodeEdges.length === 0) node.state = 'ready'
    }
    // Definition snapshot grows with the dynamic graph.
    const pinned = new Set((this.state.definitions ?? []).map(definition => definitionKey(definition.id, definition.version)))
    for (const definition of definitions.values()) {
      const key = definitionKey(definition.id, definition.version)
      if (pinned.has(key)) continue
      pinned.add(key)
      this.state.definitions = [...this.state.definitions ?? [], definition]
    }
  }

  /**
   * Decide an open gate. Approval accepts the node's proposed result: a work
   * node settles success; a check node settles its proposed failure route. A
   * return creates a new Attempt on the same node with the owner's feedback.
   * @param gateId - the gate record id.
   * @param decision - approve or return, with the return reason.
   */
  async decideGate(
    gateId: string,
    decision: { action: 'approve' | 'return'; feedback?: string | undefined },
  ): Promise<RunRecord> {
    await this.enqueue(async () => {
      const gate = this.state.gates.find(item => item.gate_id === gateId)
      if (gate === undefined) throw new Error(`engine: unknown gate "${gateId}"`)
      if (gate.status !== 'open') throw new Error(`engine: gate "${gateId}" is ${gate.status}, not open`)
      const node = this.node(gate.node_id)
      if (node.state !== 'awaiting_gate') throw new Error(`engine: node "${node.node_id}" is not awaiting a gate`)
      gate.status = decision.action === 'approve' ? 'approved' : 'returned'
      gate.decided_at = this.now()
      if (decision.action === 'return') gate.reason = decision.feedback ?? ''
      node.waiting_for = undefined
      if (decision.action === 'approve') {
        await this.acceptGate(node, gate)
        await this.driveLoop()
      } else {
        node.state = 'ready'
        node.feedback = decision.feedback ?? ''
        node.proposed_outputs = undefined
        node.proposed_output_text = undefined
        node.proposed_route = undefined
        node.proposed_failure_route = undefined
        this.syncStatus()
        await this.touch()
        await this.driveLoop()
      }
    })
    return this.state
  }

  /** Record that a decision card is already in front of the owner. */
  async markGatePresented(gateId: string): Promise<void> {
    await this.enqueue(async () => {
      const gate = this.state.gates.find(item => item.gate_id === gateId)
      if (gate === undefined || gate.status !== 'open' || gate.presented === true) return
      gate.presented = true
      await this.touch()
    })
  }

  /** Approve a gate by accepting the node's proposed result. */
  private async acceptGate(node: NodeInstance, gate: NonNullable<RunInstanceGate>): Promise<void> {
    const definition = this.definitions.get(node.node_id)
    const proposedOutcome = gate.status === 'approved' && node.outcome === undefined
      ? (definition?.spec.kind === 'check' && node.proposed_failure_route !== undefined ? 'failure' : definition?.spec.kind === 'check' && node.verdicts?.some(verdict => !verdict.pass) ? 'failure' : 'success')
      : undefined
    const outcome: SettlementOutcome = proposedOutcome ?? 'success'
    const failureRoute = outcome === 'failure'
      ? node.proposed_failure_route ?? this.fallbackFailureRoute(node)
      : undefined
    node.state = 'settled'
    await this.settleNode(node, outcome, node.proposed_route, failureRoute, node.proposed_outputs, node.proposed_output_text, 'gate')
  }

  /** The first declared failure route, used only when a gate accepts a rejection. */
  private fallbackFailureRoute(node: NodeInstance): string | undefined {
    const definition = this.definitions.get(node.node_id)
    if (definition?.spec.kind !== 'check') return undefined
    if (!node.verdicts?.some(verdict => !verdict.pass)) return undefined
    return failureRoutesOf(node, definition)[0]?.id
  }

  /** Serialize public operations so only one pump mutates the run. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  /** The drive loop: dispatch ready nodes, wait for one, repeat. */
  private async driveLoop(): Promise<void> {
    if (this.disposed) return
    if (this.abortRequested) {
      this.state.status = 'aborted'
      this.state.ended_at = this.state.ended_at ?? this.now()
      await this.touch()
      return
    }
    this.syncStatus()
    await this.touch()
    await this.replaySettled()
    while (true) {
      if (this.abortRequested) return
      // Fill the host concurrency with ready nodes.
      while (this.active.size < this.deps.concurrency) {
        const ready = this.state.nodes.find(node => node.state === 'ready')
        if (ready === undefined) break
        this.dispatch(ready)
      }
      if (this.active.size === 0) {
        await this.maybeSettleBoundaries()
        if (this.state.nodes.some(node => node.state === 'ready')) continue
        break
      }
      await Promise.race(this.active)
    }
    this.syncStatus()
    await this.touch()
  }

  /** Start one node's attempt loop in the active set. */
  private dispatch(node: NodeInstance): void {
    node.state = 'running'
    const task = this.runNode(node).catch(error => {
      // A bug or an unexpected throw must not leave the node running forever.
      const message = error instanceof Error ? error.message : String(error)
      const attempt = node.attempts.at(-1)
      if (attempt !== undefined && attempt.status === 'running') {
        attempt.status = 'failed'
        attempt.ended_at = this.now()
        attempt.failure = { kind: 'HARD', severity: 'HIGH', retryable: false, message, observed_at: this.now(), attempt: attempt.number }
      }
      if (node.state === 'running') {
        node.state = 'settled'
        void this.settleGraph(node, 'failure')
      }
    }).finally(() => { this.active.delete(task) })
    this.active.add(task)
  }

  /** Run attempts for one node until it settles, opens a gate, or cancels. */
  private async runNode(node: NodeInstance): Promise<void> {
    const definition = this.definitions.get(node.node_id)
    if (definition === undefined) {
      await this.settleFailure(node, { kind: 'HARD', severity: 'HIGH', retryable: false, message: `definition for node "${node.node_id}" is unavailable`, observed_at: this.now() })
      return
    }
    if (definition.spec.kind === 'foreach') {
      await this.driveBoundary(node, definition)
      return
    }
    const feedback = node.feedback
    node.feedback = undefined
    while (true) {
      if (this.abortRequested || this.controller.signal.aborted) {
        node.state = 'cancelled'
        await this.touch()
        return
      }
      if (node.state !== 'running') return
      const attempt = await this.startAttempt(node)
      const context = this.contextFor(node, definition, attempt, feedback, 'attempt')
      let result: AttemptResult
      try {
        result = await this.deps.runner.runAttempt(context)
      } catch (error: unknown) {
        result = {
          status: 'failed',
          failure: {
            kind: 'HARD',
            severity: 'HIGH',
            retryable: true,
            message: error instanceof Error ? error.message : String(error),
            observed_at: this.now(),
          },
        }
      }
      if (node.state !== 'running') return
      if (result.status === 'cancelled' || this.abortRequested) {
        this.rememberSession(node, attempt, result)
        attempt.status = 'cancelled'
        attempt.ended_at = this.now()
        if (result.status === 'cancelled' && result.message !== undefined) {
          attempt.failure = { kind: 'HARD', severity: 'HIGH', retryable: false, message: result.message, observed_at: this.now(), attempt: attempt.number }
        }
        node.state = 'cancelled'
        await this.touch()
        return
      }
      if (result.status === 'failed') {
        this.rememberSession(node, attempt, result)
        const failure = result.failure ?? {
          kind: 'HARD' as const,
          severity: 'HIGH' as const,
          retryable: true,
          message: result.message ?? 'attempt failed',
          observed_at: this.now(),
        }
        await this.finishFailedAttempt(node, attempt, failure, definition)
        if ((node.state as string) === 'settled' || (node.state as string) === 'awaiting_gate' || (node.state as string) === 'cancelled') return
        if (await this.retryOrSettle(node, definition, attempt, failure)) continue
        return
      }
      if (result.unresolved !== undefined && result.unresolved.length > 0) {
        // The node finished its turn but left questions for its Owner. That is
        // never a silent pass: hold the node at an explicit Gate so the Owner
        // can accept the proposal or return it with feedback.
        await this.finishSuccessfulAttempt(attempt, result)
        node.outputs = result.outputs
        node.output_text = result.output_text
        node.proposed_outputs = result.outputs
        node.proposed_output_text = result.output_text
        node.proposed_route = result.route
        this.notify('node.needs_attention', node, { unresolved: result.unresolved }, `node.needs_attention:${attempt.attempt_id}`)
        await this.openGate(node, attempt, 'success', result.unresolved.join('; '))
        return
      }
      // A completed attempt carries a proposal; the coordinator validates it.
      if (definition.spec.kind === 'check') {
        const handled = await this.handleCheck(node, definition, attempt, result, feedback)
        if (handled === 'retry') continue
        return
      }
      const validated = this.validateSuccess(node, definition, result)
      if (!validated.ok) {
        const failure: AttemptFailure = {
          kind: 'HARD',
          severity: 'HIGH',
          retryable: true,
          message: validated.reason,
          observed_at: this.now(),
        }
        await this.finishFailedAttempt(node, attempt, failure, definition)
        if (await this.retryOrSettle(node, definition, attempt, failure)) continue
        return
      }
      await this.finishSuccessfulAttempt(attempt, result)
      node.outputs = result.outputs
      node.output_text = result.output_text
      node.proposed_outputs = result.outputs
      node.proposed_output_text = result.output_text
      node.proposed_route = result.route
      if (this.shouldGate(node, definition, 'success')) {
        await this.openGate(node, attempt, 'success')
        return
      }
      node.state = 'settled'
      await this.settleNode(node, 'success', result.route, undefined, result.outputs, result.output_text, 'attempt', result.deliverables, attempt.attempt_id)
      return
    }
  }

  /** The sibling source work node of a foreach boundary, in its own node scope. */
  private foreachSource(boundary: NodeInstance, from: string): NodeInstance | undefined {
    const nodeId = boundary.node_id
    const prefix = nodeId.includes('.') ? nodeId.slice(0, nodeId.lastIndexOf('.') + 1) : ''
    const scoped = prefix === '' ? undefined : this.state.nodes.find(candidate => candidate.node_id === prefix + from)
    if (scoped !== undefined) return scoped
    return this.state.nodes.find(candidate => candidate.node_id === from)
  }

  /** Expand a foreach boundary once, or continue an already-expanded one. */
  private async driveBoundary(boundary: NodeInstance, definition: NodeDefinition): Promise<void> {
    if (definition.spec.kind !== 'foreach') return
    boundary.state = 'running'
    if (boundary.expanded !== true) {
      const source = this.foreachSource(boundary, definition.spec.from)
      if (source === undefined) {
        await this.settleBoundaryFailure(boundary, `foreach boundary "${boundary.node_id}" has no source node "${definition.spec.from}"`)
        return
      }
      if (source.outcome !== 'success') {
        await this.settleBoundaryFailure(boundary, `foreach boundary "${boundary.node_id}" source "${source.node_id}" did not settle success`)
        return
      }
      const expand = this.deps.expandForeach
      if (expand === undefined) {
        await this.settleBoundaryFailure(boundary, 'this host cannot expand foreach boundaries')
        return
      }
      const result = await expand({ run: structuredClone(this.state), boundary: structuredClone(boundary), definition, source: structuredClone(source) })
      if (!result.ok) {
        await this.settleBoundaryFailure(boundary, result.error)
        return
      }
      boundary.expanded = true
      boundary.foreach_items = result.expansion.items
      this.addExpansion(result.expansion.nodes, result.expansion.definitions, result.expansion.edges)
      await this.touch()
    }
    await this.maybeSettleBoundaries()
  }

  /** Settle an expanded foreach boundary failure without inventing an Attempt. */
  private async settleBoundaryFailure(boundary: NodeInstance, message: string): Promise<void> {
    if (boundary.state !== 'running' && boundary.state !== 'ready') return
    boundary.state = 'settled'
    await this.settleNode(boundary, 'failure', undefined, undefined, undefined, message, 'graph')
    this.notify('node.failed', boundary, { outcome: 'failure', message }, `node.failed:${boundary.node_id}:${String(this.now())}`)
  }

  /** Settle every expanded foreach boundary whose item nodes are all finished. */
  private async maybeSettleBoundaries(): Promise<void> {
    for (const boundary of this.state.nodes) {
      if (boundary.state !== 'running' || boundary.expanded !== true) continue
      const items = boundary.foreach_items ?? []
      const itemNodes = this.state.nodes.filter(node => items.some(item => node.node_id.startsWith(`${boundary.node_id}.${item}.`)))
      const unfinished = itemNodes.some(node => node.state !== 'settled' && node.state !== 'cancelled')
      if (unfinished) continue
      const failed = itemNodes.some(node => node.outcome === 'failure' || node.outcome === 'blocked' || node.state === 'cancelled')
      if (failed) {
        boundary.state = 'settled'
        await this.settleNode(boundary, 'failure', undefined, undefined, undefined, undefined, 'graph')
        continue
      }
      const definition = this.definitions.get(boundary.node_id)
      const aggregated = items.map(item => {
        const prefix = `${boundary.node_id}.${item}.`
        const nodes = itemNodes.filter(node => node.node_id.startsWith(prefix))
        const exits = nodes.filter(node => !this.state.graph.edges.some(edge => edge.from === node.node_id && edge.to.startsWith(prefix)))
        const outputs = Object.fromEntries(exits.map(node => [
          node.node_id.slice(prefix.length),
          (node.outputs !== undefined && Object.keys(node.outputs).length === 1
            ? Object.values(node.outputs)[0]
            : node.outputs ?? node.output_text ?? null) as JsonValue,
        ]))
        return { id: item, outputs }
      })
      const textValue = JSON.stringify({ items: aggregated })
      const outputs = definition?.outputs === undefined
        ? undefined
        : Object.fromEntries(definition.outputs.map(port => [port, JSON.parse(textValue) as JsonValue]))
      const route = definition?.spec.kind === 'foreach' ? definition.routes?.[0] : undefined
      boundary.state = 'settled'
      await this.settleNode(boundary, 'success', route, undefined, outputs, textValue, 'graph')
    }
  }

  /** Create and record a new Attempt for a node. */
  private async startAttempt(node: NodeInstance): Promise<AttemptRecord> {
    const number = node.attempts.length + 1
    const attempt: AttemptRecord = {
      attempt_id: this.newId('att'),
      node_id: node.node_id,
      status: 'running',
      started_at: this.now(),
      number,
    }
    node.attempts.push(attempt)
    node.state = 'running'
    await this.touch()
    return attempt
  }

  /**
   * Collect the outputs of this node's active upstream predecessors. The map
   * feeds the legacy-style `input.upstream` view, so instructions written
   * against the task-template contract keep working.
   */
  private upstreamOf(node: NodeInstance): Record<string, JsonValue> {
    const upstream: Record<string, JsonValue> = {}
    for (const edge of this.state.graph.edges) {
      if (edge.to !== node.node_id) continue
      const resolution = this.state.edges.find(item => item.from === edge.from && item.to === edge.to)
      if (resolution?.state !== 'active') continue
      const source = this.state.nodes.find(item => item.node_id === edge.from)
      if (source?.outcome !== 'success') continue
      const definition = this.definitions.get(source.node_id)
      // A check node publishes a verdict, not an artifact; depending on it
      // buys ordering only, as in the task-template runtime.
      if (definition?.spec.kind === 'check') continue
      upstream[edge.from] = source.output_text ?? (source.outputs === undefined ? '' : JSON.stringify(source.outputs))
    }
    return upstream
  }

  /**
   * Collect every settled work node's published output. A check's repair
   * capability may target a transitive upstream node, so that capability needs
   * the whole settled prefix rather than only the check's direct predecessors.
   */
  private settledOutputs(): Record<string, JsonValue> {
    const outputs: Record<string, JsonValue> = {}
    for (const source of this.state.nodes) {
      if (source.outcome !== 'success') continue
      const definition = this.definitions.get(source.node_id)
      if (definition?.spec.kind === 'check') continue
      outputs[source.node_id] = source.output_text ?? (source.outputs === undefined ? '' : JSON.stringify(source.outputs))
    }
    return outputs
  }

  /** Build the context handed to the runner. */
  private contextFor(
    node: NodeInstance,
    definition: NodeDefinition,
    attempt: AttemptRecord,
    feedback: string | undefined,
    phase: 'attempt' | 'reevaluate',
    verdicts?: readonly Verdict[],
  ): AttemptContext {
    return {
      run_id: this.state.run_id,
      node_id: node.node_id,
      attempt_id: attempt.attempt_id,
      attempt_number: attempt.number,
      definition,
      node,
      inputs: node.inputs ?? {},
      ...this.state.params === undefined ? {} : { params: this.state.params },
      upstream: this.upstreamOf(node),
      feedback,
      previous_verdicts: verdicts === undefined ? undefined : [...verdicts],
      phase,
      signal: this.controller.signal,
    }
  }

  /** Record the Node Session one attempt used, on the node and its attempts. */
  private rememberSession(node: NodeInstance, attempt: AttemptRecord, result: { session_id?: string | undefined; report_path?: string | undefined; report_hash?: string | undefined }): void {
    if (result.session_id !== undefined) {
      node.current_session_id = result.session_id
      node.sessions = [...new Set([...node.sessions ?? [], result.session_id])]
      attempt.session_id = result.session_id
    }
    if (result.report_path !== undefined) attempt.report_path = result.report_path
    if (result.report_hash !== undefined) attempt.report_hash = result.report_hash
  }

  /** Mark a completed attempt and keep its session id. */
  private async finishSuccessfulAttempt(attempt: AttemptRecord, result: AttemptResult & { status: 'completed' }): Promise<void> {
    attempt.status = 'succeeded'
    attempt.ended_at = this.now()
    this.rememberSession(this.node(attempt.node_id), attempt, result)
    await this.touch()
  }

  /** Record a failed attempt's envelope. */
  private async finishFailedAttempt(
    node: NodeInstance,
    attempt: AttemptRecord,
    failure: AttemptFailure,
    definition: NodeDefinition,
  ): Promise<void> {
    attempt.status = 'failed'
    attempt.ended_at = this.now()
    attempt.failure = { ...failure, attempt: attempt.number, observed_at: failure.observed_at }
    void definition
    void node
    await this.touch()
  }

  /**
   * Retry a locally failed attempt when the policy still allows it; otherwise
   * settle the node as failure and return false.
   */
  private async retryOrSettle(
    node: NodeInstance,
    definition: NodeDefinition,
    attempt: AttemptRecord,
    failure: AttemptFailure,
  ): Promise<boolean> {
    const policy = resolveRetryPolicy(this.state.defaults, node.config, this.deps.retryCeiling ?? { maxAttempts: 5, maxBackoffMs: 30_000 })
    const failed = node.attempts.filter(item => item.status === 'failed').length
    if (failure.retryable && failed < policy.maxAttempts) {
      const delay = Math.min(policy.backoffMs * 2 ** Math.max(0, failed - 1), policy.maxBackoffMs)
      if (delay > 0) await this.sleep(delay)
      if (this.abortRequested) {
        node.state = 'cancelled'
        await this.touch()
        return false
      }
      node.state = 'running'
      await this.touch()
      return true
    }
    const last = failed >= policy.maxAttempts && policy.maxAttempts > 1
      ? { ...failure, kind: 'LOOP' as const, retryable: false, severity: 'HIGH' as const, message: `gave up after ${String(failed)} attempts: ${failure.message}` }
      : failure
    attempt.failure = { ...last, attempt: attempt.number, observed_at: last.observed_at }
    await this.settleFailure(node, last, undefined, definition)
    return false
  }

  /** Cancel-shaped failure when a node has no usable definition. */
  private async settleFailure(
    node: NodeInstance,
    failure: AttemptFailure,
    failureRoute?: string | undefined,
    definition?: NodeDefinition,
  ): Promise<void> {
    node.state = 'settled'
    await this.settleNode(
      node,
      'failure',
      undefined,
      failureRoute,
      undefined,
      undefined,
      'attempt',
      undefined,
      undefined,
      failure,
    )
    void definition
  }

  /** Validate a completed work/check result against declared ports and routes. */
  private validateSuccess(
    node: NodeInstance,
    definition: NodeDefinition,
    result: AttemptResult & { status: 'completed' },
  ): { ok: true } | { ok: false; reason: string } {
    const outputs = result.outputs ?? {}
    const declaredOutputs = definition.outputs ?? []
    for (const port of declaredOutputs) {
      if (!Object.hasOwn(outputs, port)) return { ok: false, reason: `node report omitted declared output port "${port}"` }
    }
    for (const port of Object.keys(outputs)) {
      if (!declaredOutputs.includes(port)) return { ok: false, reason: `node report declared undeclared output port "${port}"` }
    }
    const routes = routesOf(definition)
    if (routes.length > 0) {
      if (result.route === undefined || !routes.includes(result.route)) {
        return { ok: false, reason: `node report must select one declared route (${routes.join(', ')})` }
      }
    } else if (result.route !== undefined) {
      return { ok: false, reason: `node report selected route "${result.route}" but the definition declares no routes` }
    }
    void node
    return { ok: true }
  }

  /** Whether the node's implementation asks for an owner Gate after this outcome. */
  private shouldGate(node: NodeInstance, definition: NodeDefinition, outcome: 'success' | 'failure'): boolean {
    if (outcome === 'success') return node.config?.human === true
    return definition.spec.kind === 'check'
  }

  /** Open a persistent gate and hold the node without a settlement. */
  private async openGate(
    node: NodeInstance,
    attempt: AttemptRecord,
    outcome: 'success' | 'failure',
    reason?: string,
  ): Promise<void> {
    const gate = {
      gate_id: this.newId('gate'),
      node_id: node.node_id,
      attempt_id: attempt.attempt_id,
      status: 'open' as const,
      opened_at: this.now(),
      ...reason === undefined ? {} : { reason },
    }
    this.state.gates.push(gate)
    node.state = 'awaiting_gate'
    node.waiting_for = 'gate'
    if (outcome === 'failure') node.proposed_route = undefined
    this.syncStatus()
    await this.touch()
    this.notify('gate.opened', node, {
      gateId: gate.gate_id,
      attemptId: attempt.attempt_id,
      outcome,
      failureRoute: node.proposed_failure_route,
      ...reason === undefined ? {} : { reason },
    }, `gate.opened:${gate.gate_id}`)
  }

  /** Handle one completed check-node result, possibly looping through repair. */
  private async handleCheck(
    node: NodeInstance,
    definition: NodeDefinition,
    attempt: AttemptRecord,
    result: AttemptResult & { status: 'completed' },
    feedback: string | undefined,
  ): Promise<'retry' | 'done'> {
    if (definition.spec.kind !== 'check') return 'done'
    let current = result
    let verdicts = current.verdicts ?? node.verdicts ?? []
    while (true) {
      node.verdicts = verdicts
      const mechanical = verdicts.filter(verdict => verdict.mechanical !== undefined)
      if (mechanical.length > 0) {
        const failure: AttemptFailure = {
          kind: 'HARD',
          severity: 'HIGH',
          retryable: true,
          message: mechanical.map(verdict => `${verdict.check_id}: ${verdict.mechanical ?? ''}`).join('; '),
          observed_at: this.now(),
        }
        await this.finishFailedAttempt(node, attempt, failure, definition)
        return (await this.retryOrSettle(node, definition, attempt, failure)) ? 'retry' : 'done'
      }
      const failed = verdicts.filter(verdict => !verdict.pass)
      if (failed.length === 0) {
        const validation = this.validateSuccess(node, definition, current)
        if (!validation.ok) {
          const failure: AttemptFailure = {
            kind: 'HARD',
            severity: 'HIGH',
            retryable: true,
            message: validation.reason,
            observed_at: this.now(),
          }
          await this.finishFailedAttempt(node, attempt, failure, definition)
          return (await this.retryOrSettle(node, definition, attempt, failure)) ? 'retry' : 'done'
        }
        await this.finishSuccessfulAttempt(attempt, current)
        node.outputs = current.outputs
        node.output_text = current.output_text
        node.proposed_outputs = current.outputs
        node.proposed_output_text = current.output_text
        node.proposed_route = current.route
        if (this.shouldGate(node, definition, 'success')) {
          await this.openGate(node, attempt, 'success')
          return 'done'
        }
        node.state = 'settled'
        await this.settleNode(node, 'success', current.route, undefined, current.outputs, current.output_text, 'attempt', current.deliverables, attempt.attempt_id)
        return 'done'
      }
      const disposition = await this.resolveCheckFailure(node, definition, attempt, current, verdicts)
      if (disposition.kind === 'fail') {
        await this.finishFailedAttempt(node, attempt, {
          kind: 'HARD',
          severity: 'MEDIUM',
          retryable: false,
          message: `check node rejected the work${disposition.failureRoute === undefined ? '' : ` (failure route ${disposition.failureRoute})`}`,
          observed_at: this.now(),
        }, definition)
        node.state = 'settled'
        await this.settleNode(node, 'failure', undefined, disposition.failureRoute, undefined, undefined, 'attempt', undefined, undefined, {
          kind: 'HARD', severity: 'MEDIUM', retryable: false, message: 'checks failed', observed_at: this.now(),
        })
        return 'done'
      }
      if (disposition.kind === 'gate') {
        node.proposed_failure_route = disposition.failureRoute
        node.verdicts = verdicts
        await this.finishSuccessfulAttempt(attempt, current)
        await this.openGate(node, attempt, 'failure')
        return 'done'
      }
      // Repair was invoked; rerun the checks inside the same attempt.
      if (this.deps.runner.recheck === undefined) {
        node.proposed_failure_route = disposition.dispositionRoute
        await this.openGate(node, attempt, 'failure')
        return 'done'
      }
      const context = this.contextFor(node, definition, attempt, feedback, 'reevaluate', verdicts)
      let next: AttemptResult
      try {
        next = await this.deps.runner.recheck(context, verdicts)
      } catch (error: unknown) {
        next = {
          status: 'failed',
          failure: { kind: 'HARD', severity: 'HIGH', retryable: true, message: error instanceof Error ? error.message : String(error), observed_at: this.now() },
        }
      }
      if (next.status === 'cancelled') {
        attempt.status = 'cancelled'
        attempt.ended_at = this.now()
        node.state = 'cancelled'
        await this.touch()
        return 'done'
      }
      if (next.status === 'failed') {
        const failure = next.failure ?? {
          kind: 'HARD' as const, severity: 'HIGH' as const, retryable: true,
          message: next.message ?? 'check reevaluation failed', observed_at: this.now(),
        }
        await this.finishFailedAttempt(node, attempt, failure, definition)
        return (await this.retryOrSettle(node, definition, attempt, failure)) ? 'retry' : 'done'
      }
      current = next
      verdicts = current.verdicts ?? verdicts
    }
  }

  /** Decide one check rejection: repair, gate, or fail, and select the route. */
  private async resolveCheckFailure(
    node: NodeInstance,
    definition: NodeDefinition,
    attempt: AttemptRecord,
    result: AttemptResult & { status: 'completed' },
    verdicts: readonly Verdict[],
  ): Promise<
    | { kind: 'gate'; failureRoute: string | undefined }
    | { kind: 'fail'; failureRoute: string | undefined }
    | { kind: 'repair'; dispositionRoute: string | undefined }
  > {
    const declared = failureRoutesOf(node, definition)
    const failed = verdicts.filter(verdict => !verdict.pass)
    const candidateIds = [...new Set(failed.map(verdict => verdict.failure_route).filter((id): id is string => id !== undefined))]
    let routeId: string | undefined
    if (candidateIds.length > 0) {
      const candidates = declared.filter(route => candidateIds.includes(route.id))
      routeId = this.pickFailureRoute(node, candidates).id
    } else if (declared.length === 1) {
      routeId = declared[0]?.id
    } else if (declared.length === 0) {
      routeId = undefined
    }
    if (declared.length > 0 && routeId === undefined) {
      return { kind: 'gate', failureRoute: declared[0]?.id }
    }
    const targets = targetsOfRoute(node, definition, routeId)
    const levels = topologicalLevels(this.state.graph)
    const nodeLevel = levels[node.node_id] ?? 0
    const repairTargets = targets.filter(target => !('node' in target) || (levels[target.node] ?? 0) < nodeLevel)
    if (repairTargets.length === 0) {
      // No upstream or explicit repair target: the final failure activates its downstream edges.
      return { kind: 'fail', failureRoute: routeId }
    }
    const budget = Math.min(
      node.config?.repair_budget ?? this.state.defaults?.repair_budget ?? this.deps.repairBudget ?? 2,
      this.deps.repairBudget ?? 10,
    )
    const spent = node.repairs_spent ?? 0
    if (spent >= budget) return { kind: 'gate', failureRoute: routeId }
    node.repairs_spent = spent + 1
    await this.touch()
    for (const target of repairTargets) {
      if (this.abortRequested) return { kind: 'gate', failureRoute: routeId }
      const invocation: InvocationRecord = {
        invocation_id: this.newId('inv'),
        parent_node_id: node.node_id,
        attempt_id: attempt.attempt_id,
        target: 'definition' in target
          ? { definition: target.definition }
          : 'template' in target
            ? { template: { template_id: target.template.template_id, version: target.template.version ?? 1 } }
            : { definition: this.definitionOfNodeTarget(target.node, node, definition) },
        status: 'running',
        started_at: this.now(),
      }
      this.state.invocations.push(invocation)
      this.notify('repair.requested', node, {
        invocationId: invocation.invocation_id,
        failureRoute: routeId,
        verdicts: failed.map(verdict => ({ check: verdict.check_id, cause: verdict.cause, reason: verdict.reason })),
      }, `repair.requested:${invocation.invocation_id}`)
      await this.touch()
      const upstream = this.settledOutputs()
      if ('node' in target) delete upstream[target.node]
      const contextBundle: JsonValue = {
        runId: this.state.run_id,
        nodeId: node.node_id,
        attemptId: attempt.attempt_id,
        failureRoute: routeId ?? null,
        inputs: node.inputs ?? {},
        params: this.state.params ?? null,
        upstream,
        verdicts: failed as unknown as JsonValue,
        feedback: node.feedback ?? null,
        outputs: result.outputs ?? {},
        output: result.output_text ?? '',
      }
      let invoked: CapabilityResult
      try {
        invoked = await this.deps.invokeCapability({
          run_id: this.state.run_id,
          parent_node_id: node.node_id,
          attempt_id: attempt.attempt_id,
          target,
          context: contextBundle,
          signal: this.controller.signal,
        })
      } catch (error: unknown) {
        invoked = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
      }
      invocation.status = invoked.status
      invocation.ended_at = this.now()
      invocation.error = invoked.error
      invocation.output = invoked.output
      invocation.nodes = invoked.nodes
      await this.touch()
      if (this.abortRequested || invoked.status === 'cancelled') {
        if (invocation.status !== 'cancelled') invocation.status = 'cancelled'
        invocation.ended_at = this.now()
        await this.touch()
        return { kind: 'gate', failureRoute: routeId }
      }
      // A failed repair leaves the old verdicts in place; the checks are
      // re-evaluated so the next decision sees the same evidence.
    }
    return { kind: 'repair', dispositionRoute: routeId }
  }

  /** Pick the failure route whose earliest graph target is topologically first. */
  private pickFailureRoute(node: NodeInstance, candidates: readonly FailureRoute[]): FailureRoute {
    if (candidates.length <= 1) return candidates[0] as FailureRoute
    const levels = topologicalLevels(this.state.graph)
    const score = (route: FailureRoute): number => {
      const nodeLevels = route.targets
        .filter((target): target is { node: string } => 'node' in target)
        .map(target => levels[target.node] ?? Number.POSITIVE_INFINITY)
      return nodeLevels.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...nodeLevels)
    }
    let best = candidates[0] as FailureRoute
    let bestScore = score(best)
    for (const candidate of candidates.slice(1)) {
      const candidateScore = score(candidate)
      if (candidateScore < bestScore) {
        best = candidate
        bestScore = candidateScore
      }
    }
    void node
    return best
  }

  /** Find the definition reference behind a failure target that names a node. */
  private definitionOfNodeTarget(targetNode: string, parent: NodeInstance, parentDefinition: NodeDefinition | undefined): { id: string; version: number } {
    const target = this.state.nodes.find(node => node.node_id === targetNode)
    if (target !== undefined) return target.definition
    // A route may name a node in an outer graph; fall back to the parent's
    // definition reference (the graph validator rejects unknown ids).
    const fallback = this.state.nodes.find(node => node.node_id === parent.node_id)?.definition
    void parentDefinition
    if (fallback !== undefined) return fallback
    throw new Error(`engine: failure target "${targetNode}" has no definition`)
  }

  /** Error helper when a route target names a node with no runtime record. */
  private async settleGraph(node: NodeInstance, outcome: SettlementOutcome): Promise<void> {
    node.state = 'settled'
    await this.settleNode(node, outcome, undefined, undefined, undefined, undefined, 'graph')
  }

  /**
   * Write the authoritative settlement once, resolve outgoing edges, and mark
   * targets that now have all incoming edges resolved.
   */
  private async settleNode(
    node: NodeInstance,
    outcome: SettlementOutcome,
    route: string | undefined,
    failureRoute: string | undefined,
    outputs: Record<string, JsonValue> | undefined,
    outputText: string | undefined,
    source: 'attempt' | 'graph' | 'gate',
    deliverables?: readonly DeliverableRef[] | undefined,
    attemptId?: string | undefined,
    failure?: AttemptFailure | undefined,
  ): Promise<void> {
    if (node.outcome !== undefined && node.state === 'settled' && node.settlement_id !== undefined) return
    node.outcome = outcome
    node.route = route
    node.failure_route = failureRoute
    node.outputs = outputs
    node.output_text = outputText
    node.settlement_id = this.newId('stl')
    node.settled_at = this.now()
    node.proposed_outputs = undefined
    node.proposed_output_text = undefined
    node.proposed_route = undefined
    node.proposed_failure_route = undefined
    node.state = 'settled'
    if (outcome === 'success' && deliverables !== undefined && deliverables.length > 0 && attemptId !== undefined) {
      this.publishArtifacts(node, attemptId, deliverables)
    }
    if (outcome === 'failure' && failure !== undefined && source === 'attempt') {
      const last = node.attempts.at(-1)
      if (last !== undefined) last.failure = { ...failure, attempt: last.number, observed_at: failure.observed_at }
      this.notify('node.failed', node, {
        outcome,
        failureRoute,
        message: failure.message,
        kind: failure.kind,
      }, `node.failed:${node.node_id}:${node.settlement_id}`)
    }
    if (outcome === 'not_selected' || outcome === 'blocked') {
      // A graph settlement costs no attempt and creates no session.
    }
    node.state = 'settled'
    await this.touch()
    await this.resolveOutgoing(node)
    await this.maybeSettleBoundaries()
  }

  /** Publish a new artifact revision for each deliverable of an accepted attempt. */
  private publishArtifacts(node: NodeInstance, attemptId: string, deliverables: readonly DeliverableRef[]): void {
    for (const deliverable of deliverables) {
      const previous = this.state.artifacts
        .filter(artifact => artifact.path === deliverable.path)
        .sort((left, right) => right.published_at - left.published_at)[0]
      this.state.artifacts.push({
        revision_id: this.newId('art'),
        node_id: node.node_id,
        attempt_id: attemptId,
        path: deliverable.path,
        ...deliverable.sha256 === undefined ? {} : { sha256: deliverable.sha256 },
        published_at: this.now(),
        ...previous === undefined ? {} : { supersedes: previous.revision_id },
      })
    }
  }

  /** Resolve all outgoing edges of a settled node and propagate. */
  private async resolveOutgoing(node: NodeInstance): Promise<void> {
    const outgoing = this.state.graph.edges.filter(edge => edge.from === node.node_id)
    if (outgoing.length === 0) return
    for (const edge of outgoing) {
      const key = `${edge.from}->${edge.to}`
      if (this.state.edges.some(resolution => `${resolution.from}->${resolution.to}` === key)) continue
      let state = resolutionState(edge, node)
      // A check node's selected failure route makes its downstream target an
      // explicit failure edge even when the authored edge carries no activation.
      if (state !== 'active' && node.outcome === 'failure' && node.failure_route !== undefined) {
        const definition = this.definitions.get(node.node_id)
        const targets = targetsOfRoute(node, definition, node.failure_route)
        if (targets.some(target => 'node' in target && target.node === edge.to)) state = 'active'
      }
      const bindings = state === 'active' && node.outcome === 'success'
        ? this.boundValues(edge, node)
        : undefined
      const resolution: EdgeResolution = {
        from: edge.from,
        to: edge.to,
        state,
        ...bindings === undefined ? {} : { bindings },
        resolved_at: this.now(),
      }
      this.state.edges.push(resolution)
      await this.touch()
      await this.resolveTarget(edge.to)
    }
  }

  /** The active edge's bound input values, keyed by the target input name. */
  private boundValues(edge: GraphEdge, node: NodeInstance): Record<string, JsonValue> | undefined {
    if (edge.bindings === undefined) return undefined
    const values: Record<string, JsonValue> = {}
    for (const binding of edge.bindings) {
      const value = node.outputs?.[binding.output]
      if (value === undefined && !Object.hasOwn(node.outputs ?? {}, binding.output)) {
        // Missing bound value makes the target blocked, which is expressed by
        // not carrying a value here; the target check below treats the input
        // as missing only if it was declared. Keep a null marker for visibility.
        values[binding.input] = null
        continue
      }
      values[binding.input] = value as JsonValue
    }
    return Object.keys(values).length === 0 ? undefined : values
  }

  /** Evaluate a target once all its incoming edges have resolved. */
  private async resolveTarget(nodeId: string): Promise<void> {
    const node = this.node(nodeId)
    if (node.state !== 'waiting') return
    const incoming = this.state.graph.edges.filter(edge => edge.to === nodeId)
    if (incoming.length === 0) return
    const resolved = incoming.map(edge => this.state.edges.find(resolution => resolution.from === edge.from && resolution.to === edge.to))
    if (resolved.some(resolution => resolution === undefined)) return
    const resolutions = resolved as EdgeResolution[]
    if (resolutions.some(resolution => resolution.state === 'blocking')) {
      await this.settleGraph(node, 'blocked')
      return
    }
    const active = resolutions.filter(resolution => resolution.state === 'active')
    if (active.length === 0) {
      await this.settleGraph(node, 'not_selected')
      return
    }
    const inputs: Record<string, JsonValue> = {}
    for (const resolution of active) {
      for (const [input, value] of Object.entries(resolution.bindings ?? {})) {
        if (Object.hasOwn(inputs, input)) {
          await this.settleGraph(node, 'blocked')
          return
        }
        inputs[input] = value
      }
    }
    node.inputs = Object.keys(inputs).length === 0 ? undefined : inputs
    node.state = 'ready'
    await this.touch()
  }

  /** Recompute the run status from its authoritative node states. */
  private syncStatus(): void {
    if (this.abortRequested) {
      this.state.status = 'aborted'
      this.state.ended_at = this.state.ended_at ?? this.now()
      return
    }
    const nodes = this.state.nodes
    const unfinished = nodes.some(node => node.state === 'waiting' || node.state === 'ready' || node.state === 'running' || node.state === 'awaiting_gate')
    if (!unfinished) {
      const failed = nodes.some(node => node.outcome === 'failure' || node.outcome === 'blocked')
      this.state.status = failed ? 'failed' : 'succeeded'
      this.state.ended_at = this.state.ended_at ?? this.now()
      if (!this.terminalNotified) {
        this.terminalNotified = true
        this.notify('run.completed', undefined, { status: this.state.status }, `run.completed:${this.state.run_id}`)
      }
      return
    }
    this.state.status = nodes.some(node => node.state === 'awaiting_gate' || node.waiting_for === 'question')
      ? 'awaiting_human'
      : 'running'
  }

  /** Append one notification to the outbox, deduplicated by its key. */
  private notify(
    kind: string,
    node: NodeInstance | undefined,
    payload: Record<string, unknown>,
    dedupKey: string,
  ): void {
    if (this.state.notifications.some(event => event.dedup_key === dedupKey)) return
    const event: RunRecord['notifications'][number] = {
      event_id: this.newId('ntf'),
      kind,
      run_id: this.state.run_id,
      ...node === undefined ? {} : { node_id: node.node_id },
      ...node === undefined ? {} : { owner_id: node.owner_id },
      payload: payload as JsonValue,
      created_at: this.now(),
      dedup_key: dedupKey,
    }
    this.state.notifications.push(event)
    this.deps.onNotification?.(event)
  }

  /** Persist the authoritative record snapshot. */
  private async touch(): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(this.state)) as RunRecord
    await this.deps.persist(snapshot)
  }

  /** Sleep that ends early on abort. */
  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms)
      this.controller.signal.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
  }
}

/** Type alias to keep the gate argument readable without importing a private alias. */
type RunInstanceGate = RunRecord['gates'][number] | undefined
