import { describe, expect, it } from 'vitest'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { RunEngine, createRunRecord, resolveRetryPolicy } from '../src/engine.ts'
import type { AttemptContext, AttemptResult, EngineDeps, NodeRunner } from '../src/engine.ts'
import type { GraphEdge, NodeDefinition, RunRecord, SopGraph } from '../src/model.ts'
import { runRecordSchema } from '../src/model.ts'

const work = (id: string, version = 1, extra: Partial<NodeDefinition> = {}): NodeDefinition => ({
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id,
  version,
  spec: { kind: 'agent', do: `do ${id}` },
  ...extra,
})

const checkDef = (id: string, routes: NonNullable<Extract<NodeDefinition['spec'], { kind: 'check' }>['failure_routes']>, extra: Partial<NodeDefinition> = {}): NodeDefinition => ({
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id,
  version: 1,
  spec: {
    kind: 'check',
    checks: [{
      id: 'quality',
      kind: 'model',
      rubric: 'judge',
      causes: routes.map(route => ({ id: `bad-${route.id}`, when: 'bad', failure_route: route.id })),
    }],
    failure_routes: routes,
  },
  ...extra,
})

const graph = (nodes: Array<{ id: string; def: NodeDefinition; config?: Record<string, unknown> }>, edges: GraphEdge[]): { graph: SopGraph; definitions: Map<string, NodeDefinition> } => ({
  graph: {
    protocol: 'sop-graph/v2',
    kind: 'graph',
    nodes: nodes.map(node => ({ id: node.id, definition: { id: node.def.id, version: node.def.version }, ...node.config === undefined ? {} : { config: node.config } })),
    edges,
  },
  definitions: new Map(nodes.map(node => [node.id, node.def])),
})

interface Harness {
  engine: RunEngine
  snapshots: RunRecord[]
  contexts: AttemptContext[]
  invocations: Array<{ target: unknown; context: JsonValue }>
}

function harness(options: {
  nodes: Array<{ id: string; def: NodeDefinition; config?: Record<string, unknown> }>
  edges?: GraphEdge[]
  run: (context: AttemptContext) => Promise<AttemptResult>
  recheck?: (context: AttemptContext, verdicts: unknown) => Promise<AttemptResult>
  invoke?: (target: unknown, context: JsonValue) => Promise<{ status: 'succeeded' | 'failed' | 'cancelled'; output?: string; error?: string }>
  retry?: { max_attempts?: number; backoff_ms?: number; max_backoff_ms?: number }
  humanWait?: boolean
  concurrency?: number
}): Harness {
  const built = graph(options.nodes, options.edges ?? [])
  const definitions = built.definitions
  const snapshots: RunRecord[] = []
  const contexts: AttemptContext[] = []
  const invocations: Array<{ target: unknown; context: JsonValue }> = []
  const counter = new Map<string, number>()
  const runner: NodeRunner = {
    async runAttempt(context) {
      contexts.push(context)
      return options.run(context)
    },
    ...options.recheck === undefined ? {} : {
      async recheck(context, verdicts) {
        return options.recheck!(context, verdicts)
      },
    },
  }
  const deps: EngineDeps = {
    runner,
    async invokeCapability(request) {
      invocations.push({ target: request.target, context: request.context })
      return options.invoke === undefined
        ? { status: 'succeeded', output: 'repaired' }
        : options.invoke(request.target, request.context)
    },
    persist(run) {
      snapshots.push(JSON.parse(JSON.stringify(run)) as RunRecord)
    },
    concurrency: options.concurrency ?? 4,
    retryCeiling: { maxAttempts: 5, maxBackoffMs: 30_000 },
    newId(prefix) {
      const next = (counter.get(prefix) ?? 0) + 1
      counter.set(prefix, next)
      return `${prefix}-${String(next)}`
    },
    now: () => 1000,
  }
  const run = createRunRecord({
    runId: 'run-1',
    sessionId: 'session-1',
    templateId: 'tpl',
    templateVersion: 1,
    graph: built.graph,
    definitions,
    defaultOwner: 'owner',
    now: 1000,
    ...options.retry === undefined ? {} : { defaults: { retry: options.retry } },
  })
  const engine = new RunEngine(run, definitions, deps)
  return { engine, snapshots, contexts, invocations }
}

describe('run engine graph semantics', () => {
  it('settles a simple chain in order and passes bound values along active edges', async () => {
    const a = work('a', 1, { outputs: ['result'] })
    const b = work('b', 1, { inputs: ['incoming'] })
    const h = harness({
      nodes: [{ id: 'a', def: a }, { id: 'b', def: b }],
      edges: [{ from: 'a', to: 'b', bindings: [{ output: 'result', input: 'incoming' }] }],
      async run(context) {
        if (context.node_id === 'a') return { status: 'completed', outputs: { result: 'from-a' }, output_text: 'a done' }
        return { status: 'completed', output_text: `b got ${String(context.inputs.incoming)}` }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('succeeded')
    expect(run.nodes.map(node => node.outcome)).toEqual(['success', 'success'])
    expect(run.nodes[1]?.inputs).toEqual({ incoming: 'from-a' })
    expect(run.nodes[1]?.output_text).toBe('b got from-a')
    expect(run.edges).toMatchObject([{ from: 'a', to: 'b', state: 'active', bindings: { incoming: 'from-a' } }])
    expect(h.contexts.map(context => context.node_id)).toEqual(['a', 'b'])
    expect(runRecordSchema.safeParse(run).success).toBe(true)
  })

  it('passes only success down a route branch and marks the other by not_selected', async () => {
    const router = work('router', 1, { routes: ['left', 'right'] })
    const left = work('left')
    const right = work('right')
    const h = harness({
      nodes: [{ id: 'router', def: router }, { id: 'left', def: left }, { id: 'right', def: right }],
      edges: [
        { from: 'router', to: 'left', activation: { outcomes: ['success'], routes: ['left'] } },
        { from: 'router', to: 'right', activation: { outcomes: ['success'], routes: ['right'] } },
      ],
      async run(context) {
        if (context.node_id === 'router') return { status: 'completed', route: 'left' }
        return { status: 'completed' }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('succeeded')
    expect(run.nodes.find(node => node.node_id === 'left')?.outcome).toBe('success')
    expect(run.nodes.find(node => node.node_id === 'right')?.outcome).toBe('not_selected')
    expect(run.nodes.find(node => node.node_id === 'right')?.attempts).toHaveLength(0)
    expect(h.contexts.map(context => context.node_id)).toEqual(['router', 'left'])
    expect(run.edges.find(edge => edge.to === 'right')?.state).toBe('passive')
  })

  it('blocks downstream when a source fails and activates an explicit failure edge', async () => {
    const a = work('a')
    const b = work('b')
    const recovery = work('recovery')
    const h = harness({
      nodes: [{ id: 'a', def: a }, { id: 'b', def: b }, { id: 'recovery', def: recovery }],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'recovery', activation: { outcomes: ['failure'] } },
      ],
      async run(context) {
        if (context.node_id === 'a') return { status: 'failed', message: 'a broke' }
        return { status: 'completed' }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('failed')
    expect(run.nodes.find(node => node.node_id === 'a')?.outcome).toBe('failure')
    expect(run.nodes.find(node => node.node_id === 'b')?.outcome).toBe('blocked')
    expect(run.nodes.find(node => node.node_id === 'recovery')?.outcome).toBe('success')
    expect(run.nodes.find(node => node.node_id === 'b')?.attempts).toHaveLength(0)
  })

  it('blocks a target whose active edges bind the same input twice', async () => {
    const a = work('a', 1, { outputs: ['x'] })
    const b = work('b', 1, { outputs: ['x'] })
    const merge = work('merge', 1, { inputs: ['x'] })
    const h = harness({
      nodes: [{ id: 'a', def: a }, { id: 'b', def: b }, { id: 'merge', def: merge }],
      edges: [
        { from: 'a', to: 'merge', bindings: [{ output: 'x', input: 'x' }] },
        { from: 'b', to: 'merge', bindings: [{ output: 'x', input: 'x' }] },
      ],
      async run(context) {
        return { status: 'completed', outputs: { x: context.node_id } }
      },
    })
    const run = await h.engine.run()
    expect(run.nodes.find(node => node.node_id === 'merge')?.outcome).toBe('blocked')
    expect(run.nodes.find(node => node.node_id === 'merge')?.attempts).toHaveLength(0)
    expect(run.status).toBe('failed')
  })

  it('rejects a success report that omits a declared output port', async () => {
    const a = work('a', 1, { outputs: ['result'] })
    const b = work('b')
    const h = harness({
      nodes: [{ id: 'a', def: a }, { id: 'b', def: b }],
      edges: [{ from: 'a', to: 'b' }],
      async run() { return { status: 'completed' } },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('failed')
    expect(run.nodes[0]?.outcome).toBe('failure')
    expect(run.nodes[1]?.outcome).toBe('blocked')
    expect(run.nodes[0]?.attempts[0]?.failure?.message).toContain('omitted declared output port')
  })

  it('publishes artifact revisions with sha256 and supersedes earlier revisions of the same path', async () => {
    const a = work('a', 1)
    const b = work('b', 1)
    const h = harness({
      nodes: [{ id: 'a', def: a }, { id: 'b', def: b }],
      edges: [{ from: 'a', to: 'b' }],
      async run(context) {
        return context.node_id === 'a'
          ? { status: 'completed', output_text: 'first', deliverables: [{ path: 'out/report.md', sha256: 'a'.repeat(64) }] }
          : { status: 'completed', output_text: 'second', deliverables: [{ path: 'out/report.md', sha256: 'b'.repeat(64) }] }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('succeeded')
    expect(run.artifacts).toHaveLength(2)
    expect(run.artifacts[0]).toMatchObject({ node_id: 'a', path: 'out/report.md', sha256: 'a'.repeat(64) })
    expect(run.artifacts[1]).toMatchObject({ node_id: 'b', path: 'out/report.md', sha256: 'b'.repeat(64), supersedes: run.artifacts[0]?.revision_id })
  })

  it('retries a failed attempt up to the policy budget and then succeeds', async () => {
    let calls = 0
    const a = work('a')
    const h = harness({
      nodes: [{ id: 'a', def: a }],
      retry: { max_attempts: 2, backoff_ms: 0, max_backoff_ms: 0 },
      async run() {
        calls += 1
        return calls === 1 ? { status: 'failed', message: 'first' } : { status: 'completed' }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('succeeded')
    expect(run.nodes[0]?.attempts).toHaveLength(2)
    expect(run.nodes[0]?.attempts[0]?.status).toBe('failed')
    expect(run.nodes[0]?.attempts[1]?.status).toBe('succeeded')
  })

  it('resolves retry defaults, node override, and the host ceiling', () => {
    expect(resolveRetryPolicy({ retry: { max_attempts: 4 } }, { retry: { max_attempts: 2 } }, { maxAttempts: 3, maxBackoffMs: 10 }))
      .toEqual({ maxAttempts: 2, backoffMs: 0, maxBackoffMs: 0 })
    expect(resolveRetryPolicy(undefined, undefined, { maxAttempts: 5, maxBackoffMs: 10 }))
      .toEqual({ maxAttempts: 1, backoffMs: 0, maxBackoffMs: 0 })
  })
})

describe('gates', () => {
  it('holds a human node at an open gate, accepts on approval, and keeps its settlement until then', async () => {
    const a = work('a')
    const b = work('b')
    const h = harness({
      nodes: [{ id: 'a', def: a, config: { human: true } }, { id: 'b', def: b }],
      edges: [{ from: 'a', to: 'b' }],
      async run() { return { status: 'completed', output_text: 'ready' } },
    })
    let run = await h.engine.run()
    expect(run.status).toBe('awaiting_human')
    expect(run.nodes[0]?.state).toBe('awaiting_gate')
    expect(run.nodes[0]?.outcome).toBeUndefined()
    expect(run.nodes[1]?.state).toBe('waiting')
    expect(run.gates).toHaveLength(1)
    expect(run.notifications.some(event => event.kind === 'gate.opened')).toBe(true)
    const gate = run.gates[0]!
    run = await h.engine.decideGate(gate.gate_id, { action: 'approve' })
    expect(run.status).toBe('succeeded')
    expect(run.nodes[0]?.outcome).toBe('success')
    expect(run.gates[0]?.status).toBe('approved')
    expect(run.nodes[1]?.outcome).toBe('success')
  })

  it('returns a gate into a new Attempt on the same node with the owner feedback', async () => {
    const a = work('a')
    const b = work('b')
    const h = harness({
      nodes: [{ id: 'a', def: a, config: { human: true } }, { id: 'b', def: b }],
      edges: [{ from: 'a', to: 'b' }],
      async run() { return { status: 'completed', output_text: 'ready' } },
    })
    let run = await h.engine.run()
    const firstGate = run.gates[0]!
    run = await h.engine.decideGate(firstGate.gate_id, { action: 'return', feedback: 'add detail' })
    expect(run.status).toBe('awaiting_human')
    expect(run.nodes[0]?.attempts).toHaveLength(2)
    expect(run.nodes[1]?.state).toBe('waiting')
    expect(h.contexts.at(-1)?.feedback).toBe('add detail')
    expect(run.gates.filter(gate => gate.status === 'open')).toHaveLength(1)
    const secondGate = run.gates.find(gate => gate.status === 'open')!
    run = await h.engine.decideGate(secondGate.gate_id, { action: 'approve' })
    expect(run.status).toBe('succeeded')
    expect(run.nodes[0]?.outcome).toBe('success')
  })

  it('holds unresolved questions at an attention gate instead of passing silently or retrying', async () => {
    const a = work('a', 1)
    const h = harness({
      nodes: [{ id: 'a', def: a }],
      async run() {
        return { status: 'completed', output_text: 'partial work', unresolved: ['Which region should this cover?'] }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('awaiting_human')
    expect(run.nodes[0]?.state).toBe('awaiting_gate')
    expect(run.nodes[0]?.attempts).toHaveLength(1)
    expect(run.notifications.some(event => event.kind === 'node.needs_attention')).toBe(true)
    const gate = run.gates[0]!
    expect(gate.reason).toContain('Which region')
    const accepted = await h.engine.decideGate(gate.gate_id, { action: 'approve' })
    expect(accepted.status).toBe('succeeded')
    expect(accepted.nodes[0]?.outcome).toBe('success')
  })

  it('supersedes an open gate when the run aborts', async () => {
    const a = work('a')
    const h = harness({
      nodes: [{ id: 'a', def: a, config: { human: true } }],
      async run() { return { status: 'completed' } },
    })
    const waiting = await h.engine.run()
    expect(waiting.status).toBe('awaiting_human')
    const run = await h.engine.abort()
    expect(run.status).toBe('aborted')
    expect(run.gates[0]?.status).toBe('superseded')
    expect(run.nodes[0]?.state).toBe('cancelled')
  })
})

describe('check nodes, repair, and failure routes', () => {
  const failVerdict = (route: string): AttemptResult => ({
    status: 'completed',
    verdicts: [{ check_id: 'quality', kind: 'model', pass: false, cause: `bad-${route}`, failure_route: route, reason: 'not good' }],
  })

  it('invokes the upstream capability when a failure route targets a settled node, then rechecks', async () => {
    const workNode = work('work')
    const checks = checkDef('check', [{ id: 'fix', targets: [{ node: 'work' }] }])
    let rechecked = 0
    const h = harness({
      nodes: [{ id: 'work', def: workNode }, { id: 'check', def: checks }],
      edges: [{ from: 'work', to: 'check' }],
      async run(context) {
        if (context.node_id === 'work') return { status: 'completed' }
        return failVerdict('fix')
      },
      async recheck() {
        rechecked += 1
        return { status: 'completed', verdicts: [{ check_id: 'quality', kind: 'model', pass: true }] }
      },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('succeeded')
    expect(h.invocations).toHaveLength(1)
    expect(h.invocations[0]?.target).toMatchObject({ node: 'work' })
    expect(rechecked).toBe(1)
    expect(run.nodes.find(node => node.node_id === 'check')?.repairs_spent).toBe(1)
    expect(run.invocations).toHaveLength(1)
    expect(run.invocations[0]?.status).toBe('succeeded')
    expect(run.notifications.some(event => event.kind === 'repair.requested')).toBe(true)
    expect(run.nodes.find(node => node.node_id === 'check')?.outcome).toBe('success')
  })

  it('opens a gate when the repair budget is spent; approval settles the failure route', async () => {
    const workNode = work('work')
    const down = work('down')
    const checks = checkDef('check', [{ id: 'fix', targets: [{ node: 'work' }, { node: 'down' }] }])
    const h = harness({
      nodes: [
        { id: 'work', def: workNode },
        { id: 'check', def: checks, config: { repair_budget: 0 } },
        { id: 'down', def: down },
      ],
      edges: [
        { from: 'work', to: 'check' },
        { from: 'check', to: 'down' },
      ],
      async run(context) {
        if (context.node_id === 'check') return failVerdict('fix')
        return { status: 'completed' }
      },
      recheck: async () => failVerdict('fix'),
    })
    let run = await h.engine.run()
    expect(run.status).toBe('awaiting_human')
    expect(run.nodes.find(node => node.node_id === 'check')?.state).toBe('awaiting_gate')
    expect(h.invocations).toHaveLength(0)
    expect(run.nodes.find(node => node.node_id === 'down')?.state).toBe('waiting')
    const gate = run.gates[0]!
    expect(gate.node_id).toBe('check')
    run = await h.engine.decideGate(gate.gate_id, { action: 'approve' })
    expect(run.status).toBe('failed')
    expect(run.nodes.find(node => node.node_id === 'check')?.outcome).toBe('failure')
    expect(run.nodes.find(node => node.node_id === 'check')?.failure_route).toBe('fix')
    expect(run.nodes.find(node => node.node_id === 'down')?.outcome).toBe('success')
    expect(run.edges.find(edge => edge.to === 'down')?.state).toBe('active')
  })

  it('fails a check node without a route and activates the ordinary failure edges downstream', async () => {
    const check = checkDef('check', [])
    const down = work('down')
    const h = harness({
      nodes: [{ id: 'check', def: check }, { id: 'down', def: down }],
      edges: [{ from: 'check', to: 'down', activation: { outcomes: ['failure'] } }],
      async run() { return { status: 'completed', verdicts: [{ check_id: 'quality', kind: 'model', pass: false, reason: 'bad' }] } },
    })
    const run = await h.engine.run()
    expect(run.status).toBe('failed')
    expect(run.nodes[0]?.outcome).toBe('failure')
    expect(run.nodes[1]?.outcome).toBe('success')
  })

  it('returns a check gate to the same check node for a new Attempt', async () => {
    const workNode = work('work')
    const checks = checkDef('check', [{ id: 'fix', targets: [{ node: 'work' }] }])
    let checksRun = 0
    const h = harness({
      nodes: [
        { id: 'work', def: workNode },
        { id: 'check', def: checks, config: { repair_budget: 0 } },
      ],
      edges: [{ from: 'work', to: 'check' }],
      async run(context) {
        if (context.node_id === 'work') return { status: 'completed' }
        checksRun += 1
        return checksRun === 1 ? failVerdict('fix') : { status: 'completed', verdicts: [{ check_id: 'quality', kind: 'model', pass: true }] }
      },
    })
    let run = await h.engine.run()
    expect(run.status).toBe('awaiting_human')
    const gate = run.gates[0]!
    run = await h.engine.decideGate(gate.gate_id, { action: 'return', feedback: 'fix it properly' })
    expect(run.status).toBe('succeeded')
    expect(run.nodes.find(node => node.node_id === 'check')?.attempts).toHaveLength(2)
    expect(run.nodes.find(node => node.node_id === 'check')?.outcome).toBe('success')
  })
})

describe('persistence snapshots', () => {
  it('persists each authoritative state before returning to the caller', async () => {
    const a = work('a')
    const h = harness({
      nodes: [{ id: 'a', def: a }],
      async run() { return { status: 'completed' } },
    })
    const run = await h.engine.run()
    expect(h.snapshots.at(-1)).toEqual(run)
    expect(h.snapshots.length).toBeGreaterThan(1)
    expect(h.snapshots.at(-1)?.status).toBe('succeeded')
  })
})
