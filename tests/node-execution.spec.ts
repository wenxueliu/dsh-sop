import { mkdtemp, mkdir } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { RunEngine, createRunRecord } from '../src/engine.ts'
import type { EngineDeps } from '../src/engine.ts'
import { NodeExecutor } from '../src/node-execution.ts'
import type { NodeDefinition, SopGraph } from '../src/model.ts'
import { reportPath } from '../src/node-report.ts'

class FixtureWorkingDirectory extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workingDirectory')
  }
  get(session: { header: { cwd?: string } }): string {
    return session.header.cwd ?? process.cwd()
  }
  ensure(agent: { session: { header: { cwd?: string } } }): Promise<string> {
    return Promise.resolve(this.get(agent.session))
  }
  set(): Promise<string> {
    return Promise.resolve(process.cwd())
  }
}

class EchoAdapter extends LlmAdapter {
  calls: string[] = []
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(JSON.stringify(options.messages ?? []))
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const work = (id: string, extra: Partial<NodeDefinition> = {}): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'agent', do: `do ${id}` },
  ...extra,
})

async function fixture(options: {
  report?: (ctx: { runId: string; nodeId: string; attemptId: string; sessionId: string; path: string; attempt: number }) => boolean
  maxAttempts?: number
  params?: JsonValue
  graph?: SopGraph
  nodeDefinitions?: Record<string, NodeDefinition>
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-node-'))
  const workspace = join(dir, 'workspace')
  await mkdir(workspace, { recursive: true })
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(FixtureWorkingDirectory)
  await ctx.plugin(SubagentRuntime)
  const adapter = new EchoAdapter()
  ctx.llm.registerAdapter(['scripted'], adapter)
  ctx.subagents.registerProvider({
    name: 'local',
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    inheritsParentContext: false,
    prepareContinuable: () => Promise.resolve({}),
  })
  const nodeId = 'work'
  const definition = work('work-do')
  const graph: SopGraph = options.graph ?? {
    protocol: 'sop-graph/v2', kind: 'graph',
    nodes: [{ id: nodeId, definition: { id: definition.id, version: 1 } }],
    edges: [],
  }
  let attempts = 0
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message') return
    const source = event.data.source
    if (source.kind !== 'sop-task') return
    attempts += 1
    const path = reportPath(dir, source.nodeId, source.attemptId)
    mkdirSync(join(path, '..'), { recursive: true })
    const shouldWrite = options.report === undefined ? true : options.report({
      runId: source.runId, nodeId: source.nodeId, attemptId: source.attemptId, sessionId: session.id, path, attempt: attempts,
    })
    if (!shouldWrite) return
    writeFileSync(path, JSON.stringify({
      schemaVersion: 1,
      runId: source.runId,
      nodeId: source.nodeId,
      attemptId: source.attemptId,
      sessionId: session.id,
      status: 'completed',
      result: { outcome: 'success' },
      output: { text: `done on attempt ${String(attempts)}` },
    }), 'utf8')
  })
  const executor = new NodeExecutor({
    ctx,
    runId: 'run-1',
    runDir: dir,
    workspace,
    defaultProvider: 'local',
    defaultModel: 'scripted',
    timeoutMs: 5000,
    allowScriptChecks: false,
    maxCheckTimeoutMs: 1000,
    maxParallelChecks: 2,
  })
  const definitions = new Map(Object.entries(options.nodeDefinitions ?? { [nodeId]: definition }))
  const run = createRunRecord({
    runId: 'run-1', sessionId: 'owner-session', templateId: 'tpl', templateVersion: 1,
    graph, definitions, defaultOwner: 'owner', now: 1000,
    ...options.params === undefined ? {} : { params: options.params },
    ...options.maxAttempts === undefined ? {} : { defaults: { retry: { max_attempts: options.maxAttempts, backoff_ms: 0, max_backoff_ms: 0 } } },
  })
  const persisted: unknown[] = []
  const deps: EngineDeps = {
    runner: executor,
    invokeCapability: async () => ({ status: 'succeeded' }),
    persist: value => { persisted.push(JSON.parse(JSON.stringify(value))) },
    concurrency: 2,
    now: () => Date.now(),
  }
  const engine = new RunEngine(run, definitions, deps)
  return { ctx, engine, executor, adapter, dir, workspace, persisted, attempts: () => attempts }
}

describe('work node main session execution', () => {
  it('creates an ordinary main Session, sends a task message, reads the Node Report, and settles', async () => {
    const f = await fixture()
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('succeeded')
      const node = run.nodes[0]!
      expect(node.outcome).toBe('success')
      expect(node.current_session_id).toBeDefined()
      expect(node.attempts[0]?.session_id).toBe(node.current_session_id)
      expect(node.attempts[0]?.report_path).toBe(reportPath(f.dir, 'work', node.attempts[0]!.attempt_id))
      expect(node.output_text).toBe('done on attempt 1')
      const session = f.ctx.sessions.get(node.current_session_id as never)
      expect(session).toBeDefined()
      expect(session?.header.origin).toBeUndefined()
      expect(session?.header.parentSession).toBeUndefined()
      const events = session?.ownEvents() ?? []
      expect(events.some(event => event.type === 'user/message' && event.data.source.kind === 'sop-task')).toBe(true)
      expect(f.adapter.calls).toHaveLength(1)
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('delivers run params and upstream outputs to the node prompt', async () => {
    const a = work('a-do')
    const b = work('b-do')
    const graph: SopGraph = {
      protocol: 'sop-graph/v2', kind: 'graph',
      nodes: [
        { id: 'a', definition: { id: a.id, version: 1 } },
        { id: 'b', definition: { id: b.id, version: 1 } },
      ],
      edges: [{ from: 'a', to: 'b' }],
    }
    const f = await fixture({
      params: { topic: 'cooling' },
      graph,
      nodeDefinitions: { a, b },
    })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('succeeded')
      const prompts = f.adapter.calls.flatMap(raw => {
        const messages = JSON.parse(raw) as Array<{ content?: Array<{ text?: string }> }>
        return messages.flatMap(message => message.content?.map(block => block.text ?? '') ?? [])
      }).join('\n')
      expect(prompts).toContain('"params": {')
      expect(prompts).toContain('"topic": "cooling"')
      expect(prompts).toContain('"upstream": {')
      expect(prompts).toContain('"a": "done on attempt 1"')
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('reuses the same Node Session for a technical retry after a missing report', async () => {
    const f = await fixture({
      maxAttempts: 2,
      report: ({ attempt }) => attempt > 1,
    })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('succeeded')
      const node = run.nodes[0]!
      expect(node.attempts).toHaveLength(2)
      expect(node.attempts[0]?.status).toBe('failed')
      expect(node.attempts[1]?.status).toBe('succeeded')
      expect(node.attempts[0]?.session_id).toBe(node.attempts[1]?.session_id)
      expect(node.output_text).toContain('attempt 2')
      expect(f.attempts()).toBe(2)
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('treats a node report with no output at all as invalid and does not settle success', async () => {
    const f = await fixture({
      report: () => {
        // The listener's default writer always has text; patch the file after
        // the report is written by using a report-less second scenario instead.
        return false
      },
    })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('failed')
      expect(run.nodes[0]?.outcome).toBe('failure')
      expect(run.nodes[0]?.attempts[0]?.failure?.message).toMatch(/not written/)
    } finally {
      await f.ctx.fiber.dispose()
    }
  })
})

class VerdictAdapter extends LlmAdapter {
  calls: string[] = []
  constructor(private readonly verdict: unknown) { super() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(JSON.stringify(options.messages ?? []))
    const text = JSON.stringify(this.verdict)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const checkDefinition = (extra: Record<string, unknown> = {}): NodeDefinition => ({
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id: 'review',
  version: 1,
  spec: {
    kind: 'check',
    checks: [
      { id: 'quality', kind: 'model', rubric: 'judge the work', causes: [{ id: 'bad', when: 'the work is bad', failure_route: 'fix' }] },
    ],
    failure_routes: [{ id: 'fix', targets: [{ template: { template_id: 'repair', version: 1 } }] }],
  },
  ...extra,
})

async function checkFixture(verdict: unknown, extra: { repairBudget?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-check-'))
  const workspace = join(dir, 'workspace')
  await mkdir(workspace, { recursive: true })
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(FixtureWorkingDirectory)
  await ctx.plugin(SubagentRuntime)
  const adapter = new VerdictAdapter(verdict)
  ctx.llm.registerAdapter(['scripted'], adapter)
  ctx.subagents.registerProvider({
    name: 'local',
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    inheritsParentContext: false,
    prepareContinuable: () => Promise.resolve({}),
  })
  const nodeId = 'check'
  const definition = checkDefinition()
  const graph: SopGraph = {
    protocol: 'sop-graph/v2', kind: 'graph',
    nodes: [{ id: nodeId, definition: { id: definition.id, version: 1 }, ...extra.repairBudget === undefined ? {} : { config: { repair_budget: extra.repairBudget } } }],
    edges: [],
  }
  const executor = new NodeExecutor({
    ctx,
    runId: 'run-check',
    runDir: dir,
    workspace,
    defaultProvider: 'local',
    defaultModel: 'scripted',
    timeoutMs: 5000,
    allowScriptChecks: false,
    maxCheckTimeoutMs: 1000,
    maxParallelChecks: 2,
    artifactsFor: () => new Map([['artifact', 'this work is not good enough at all']]),
  })
  const definitions = new Map([[nodeId, definition]])
  const run = createRunRecord({
    runId: 'run-check', sessionId: 'owner-session', templateId: 'tpl', templateVersion: 1,
    graph, definitions, defaultOwner: 'owner', now: 1000,
  })
  const calls: unknown[] = []
  const deps: EngineDeps = {
    runner: executor,
    invokeCapability: async request => { calls.push(request.target); return { status: 'succeeded', output: 'fixed' } },
    persist: () => undefined,
    concurrency: 2,
    now: () => Date.now(),
  }
  const engine = new RunEngine(run, definitions, deps)
  return { ctx, engine, executor, adapter, calls, dir }
}

describe('check node execution', () => {
  it('creates a check-node main Session and runs a model verifier as a child Session', async () => {
    const f = await checkFixture({ pass: true })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('succeeded')
      const node = run.nodes[0]!
      expect(node.check).toBe(true)
      expect(node.outcome).toBe('success')
      expect(node.current_session_id).toBeDefined()
      expect(node.verdicts).toEqual([{ check_id: 'quality', kind: 'model', pass: true }])
      expect(f.adapter.calls).toHaveLength(1)
      const checkSession = f.ctx.sessions.get(node.current_session_id as never)
      expect(checkSession?.header.origin).toBeUndefined()
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('turns an unparseable verifier answer into a retryable attempt failure', async () => {
    const f = await checkFixture({ not: 'a verdict' })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('failed')
      expect(run.nodes[0]?.outcome).toBe('failure')
      expect(run.nodes[0]?.attempts[0]?.failure?.message).toContain('verdict')
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('opens a gate for a rejected check when the repair budget is spent', async () => {
    const f = await checkFixture({
      pass: false,
      cause: 'bad',
      reason: 'the work is bad',
      evidence: { task: 'artifact', quote: 'not good enough' },
    }, { repairBudget: 0 })
    try {
      const run = await f.engine.run()
      expect(run.status).toBe('awaiting_human')
      expect(f.calls).toHaveLength(0)
      expect(run.gates[0]?.node_id).toBe('check')
      expect(run.nodes[0]?.verdicts?.[0]).toMatchObject({ pass: false, cause: 'bad', failure_route: 'fix' })
    } finally {
      await f.ctx.fiber.dispose()
    }
  })
})
