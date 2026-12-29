import { mkdtemp } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import Storage from '@deepseek-ai/dsh-storage'
import { apply as storageJson } from '@deepseek-ai/dsh-storage-json'
import { apply as storageDomain } from '@deepseek-ai/dsh-storage-domain'
import { NodeDefinitionStore } from '../src/definitions.ts'
import type { NodeDefinition, SopGraph } from '../src/model.ts'
import { reportPath } from '../src/node-report.ts'
import { RunStore } from '../src/run-store.ts'
import { SopRuntime } from '../src/runtime.ts'
import { TemplateCatalog } from '../src/template-catalog.ts'

class EchoAdapter extends LlmAdapter {
  calls = 0
  text = 'ok'
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls += 1
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: this.text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class FixtureWorkingDirectory extends Service {
  constructor(ctx: Context) { super(ctx, 'workingDirectory') }
  get(session: { header: { cwd?: string } }): string { return session.header.cwd ?? process.cwd() }
  ensure(agent: { session: { header: { cwd?: string } } }): Promise<string> { return Promise.resolve(this.get(agent.session)) }
  set(): Promise<string> { return Promise.resolve(process.cwd()) }
}

class FixtureAgentPresets extends Service {
  constructor(ctx: Context) { super(ctx, 'agentPresets') }
  mount(): Promise<void> { return Promise.resolve() }
  composedPreset(): string | undefined { return undefined }
  composeFrom(): void {}
}

const work = (id: string, doText = `do ${id}`): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'agent', do: doText },
})

const templateRefDef = (id: string, templateId: string, version = 1): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'template', template_id: templateId, version },
})

const foreachDef = (id: string, from: string, templateId: string): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'foreach', from, template_id: templateId, version: 1 },
})

const checkNodeDef = (id: string, templateId: string): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: {
    kind: 'check',
    checks: [{ id: 'quality', kind: 'model', rubric: 'judge the work', causes: [{ id: 'bad', when: 'bad', failure_route: 'fix' }] }],
    failure_routes: [{ id: 'fix', targets: [{ template: { template_id: templateId, version: 1 } }] }],
  },
})

const chain = (nodes: Array<{ id: string; def: NodeDefinition; config?: Record<string, unknown> }>, edges: Array<{ from: string; to: string }>): SopGraph => ({
  protocol: 'sop-graph/v2', kind: 'graph',
  nodes: nodes.map(node => ({ id: node.id, definition: { id: node.def.id, version: 1 }, ...node.config === undefined ? {} : { config: node.config } })),
  edges,
})

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-runtime-'))
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(FixtureWorkingDirectory)
  await ctx.plugin(FixtureAgentPresets)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Storage)
  await ctx.plugin({ apply: storageJson, inject: ['storage'] }, { root: dir })
  await ctx.plugin({ apply: storageDomain, inject: ['storage'] }, { backend: 'json' })
  const adapter = new EchoAdapter()
  ctx.llm.registerAdapter(['scripted'], adapter)
  ctx.subagents.registerProvider({
    name: 'local',
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    inheritsParentContext: false,
    prepareContinuable: () => Promise.resolve({}),
  })
  const { agent: root } = await ctx.agents.create({
    sessionId: SessionId(`runtime-root-${Math.random().toString(36).slice(2)}`),
    agentOptions: { provider: 'scripted', model: 'scripted' },
    meta: { agentPreset: 'standard' },
  })
  const catalog = new TemplateCatalog(join(dir, 'templates'))
  const definitions = new NodeDefinitionStore(join(dir, 'definitions'))
  await catalog.init()
  await definitions.init()
  const store = new RunStore(ctx as never)
  await store.init()
  const runtime = new SopRuntime(ctx, catalog, definitions, store, {
    runsDir: join(dir, 'runs'),
    defaultProvider: 'local',
    maxConcurrentTasks: 4,
    maxExpandedTasks: 64,
    maxNestedDepth: 3,
    taskTimeoutMs: 5000,
    maxTaskAttempts: 3,
    maxRetryBackoffMs: 0,
    repairBudget: 2,
    maxParallelChecks: 2,
    maxCheckTimeoutMs: 1000,
    allowScriptChecks: false,
  })
  let attemptCount = 0
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message') return
    const source = event.data.source
    if (source.kind !== 'sop-task') return
    attemptCount += 1
    const nested = source.runId.match(/^(.*)-inv-([^-]+)$/u)
    const baseDir = nested === null ? join(dir, 'runs', source.runId) : join(dir, 'runs', nested[1] ?? '', 'invocations', nested[2] ?? '')
    const path = reportPath(baseDir, source.nodeId, source.attemptId)
    mkdirSync(join(path, '..'), { recursive: true })
    const text = source.taskKind === 'gate-return' ? `reworked ${String(attemptCount)}` : `done ${source.nodeId} ${String(attemptCount)}`
    writeFileSync(path, JSON.stringify({
      schemaVersion: 1,
      runId: source.runId,
      nodeId: source.nodeId,
      attemptId: source.attemptId,
      sessionId: session.id,
      status: 'completed',
      result: { outcome: 'success' },
      output: { text },
    }), 'utf8')
  })
  return { ctx, root, catalog, definitions, store, runtime, dir, adapter, attempts: () => attemptCount }
}

async function waitFor(
  runtime: SopRuntime,
  runId: string,
  predicate: (record: NonNullable<ReturnType<SopRuntime['getRunRecord']>>) => boolean,
  label = 'condition',
): Promise<NonNullable<ReturnType<SopRuntime['getRunRecord']>>> {
  for (let index = 0; index < 500; index += 1) {
    const record = runtime.getRunRecord(runId)
    if (record !== undefined && predicate(record)) return record
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const last = runtime.getRunRecord(runId)
  throw new Error(`run ${runId} never reached ${label}; last status ${last?.status ?? 'missing'}`)
}

describe('runtime coordinator', () => {
  it('validates and creates a template, then runs its static graph to success', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const b = work('work-b')
      const created = await f.runtime.createTemplate({
        name: 'Two steps',
        nodeDefinitions: [a, b],
        graph: chain([{ id: 'a', def: a }, { id: 'b', def: b }], [{ from: 'a', to: 'b' }]),
      })
      expect(created.template_id).toMatch(/^tpl-/)
      expect(created.current_version).toBe(1)
      expect(await f.definitions.resolve('work-a', 1)).toMatchObject({ status: 'available' })
      const record = await f.runtime.startRun(f.root, { templateId: created.template_id, params: { topic: 'x' } })
      const done = await waitFor(f.runtime, record.run_id, value => value.status === 'succeeded', 'succeeded')
      expect(done.nodes.map(node => node.outcome)).toEqual(['success', 'success'])
      expect(done.nodes[0]?.owner_id).toBeTruthy()
      expect(done.graph_hash).toHaveLength(64)
      expect(done.params).toEqual({ topic: 'x' })
      expect(done.defaults?.agent_preset).toBe('standard')
      expect(f.attempts()).toBe(2)
      expect(f.store.get(record.run_id)?.status).toBe('succeeded')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('applies the template version defaults to a new run', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const created = await f.runtime.createTemplate({
        name: 'With defaults',
        defaults: { model: 'template-model', agent_preset: 'standard', retry: { max_attempts: 2, backoff_ms: 10 } },
        nodeDefinitions: [a],
        graph: chain([{ id: 'a', def: a }], []),
      })
      const record = await f.runtime.startRun(f.root, { templateId: created.template_id })
      const done = await waitFor(f.runtime, record.run_id, value => value.status === 'succeeded', 'succeeded')
      expect(done.defaults).toMatchObject({
        model: 'template-model',
        agent_preset: 'standard',
        retry: { max_attempts: 2, backoff_ms: 10 },
      })
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('rejects a graph with a missing node definition and exits before storing a run', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      await expect(f.runtime.createTemplate({
        name: 'Missing',
        graph: chain([{ id: 'a', def: a }], []),
      })).rejects.toThrow(/work-a@1/)
      expect(await f.catalog.list()).toEqual([])
    } finally {
      await f.ctx.fiber.dispose()
    }
  })

  it('validates owners and attaches them to expanded nodes', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const created = await f.runtime.createTemplate({
        name: 'Owned',
        nodeDefinitions: [a],
        graph: chain([{ id: 'a', def: a }], []),
      })
      await expect(f.runtime.startRun(f.root, { templateId: created.template_id, owners: { ghost: 'someone' } })).rejects.toThrow(/ghost/)
      const record = await f.runtime.startRun(f.root, { templateId: created.template_id, owners: { a: '李雷' } })
      expect(record.owners?.a).toBe('李雷')
      await waitFor(f.runtime, record.run_id, value => value.status === 'succeeded', 'succeeded')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('gates a human node on approval and returns a gate into a new Attempt on the same node', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const b = work('work-b')
      const created = await f.runtime.createTemplate({
        name: 'Gated',
        nodeDefinitions: [a, b],
        graph: chain([
          { id: 'a', def: a, config: { human: true } },
          { id: 'b', def: b },
        ], [{ from: 'a', to: 'b' }]),
      })
      const started = await f.runtime.startRun(f.root, { templateId: created.template_id })
      let gated = await waitFor(f.runtime, started.run_id, value => value.status === 'awaiting_human', 'awaiting_human')
      expect(gated.gates).toHaveLength(1)
      expect(gated.nodes.find(node => node.node_id === 'a')?.state).toBe('awaiting_gate')
      const returned = await f.runtime.decideGate(started.run_id, 'a', 'return', 'please add detail')
      expect(returned.status).toBe('awaiting_human')
      expect(returned.nodes.find(node => node.node_id === 'a')?.attempts).toHaveLength(2)
      expect(returned.nodes.find(node => node.node_id === 'b')?.state).toBe('waiting')
      gated = await waitFor(f.runtime, started.run_id, value => value.status === 'awaiting_human' && value.gates.filter(gate => gate.status === 'open').length === 1, 'second gate')
      const approved = await f.runtime.decideGate(started.run_id, 'a', 'approve')
      const done = approved.status === 'succeeded'
        ? approved
        : await waitFor(f.runtime, started.run_id, value => value.status === 'succeeded', 'succeeded')
      expect(done.nodes.find(node => node.node_id === 'a')?.outcome).toBe('success')
      expect(done.nodes.find(node => node.node_id === 'b')?.outcome).toBe('success')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('resumes a failed run as a new run that inherits completed nodes and re-executes the rest', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const b = work('work-b')
      const created = await f.runtime.createTemplate({
        name: 'Resumable',
        nodeDefinitions: [a, b],
        graph: chain([{ id: 'a', def: a }, { id: 'b', def: b }], [{ from: 'a', to: 'b' }]),
      })
      // Make the first run fail at b once, leaving the resumed run free to succeed.
      let failOnce = true
      f.ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message') return
        const source = event.data.source
        if (source.kind !== 'sop-task' || source.nodeId !== 'b' || !failOnce) return
        failOnce = false
        const path = reportPath(join(f.dir, 'runs', source.runId), source.nodeId, source.attemptId)
        writeFileSync(path, JSON.stringify({
          schemaVersion: 1,
          runId: source.runId,
          nodeId: source.nodeId,
          attemptId: source.attemptId,
          sessionId: session.id,
          status: 'failed',
          result: { outcome: 'failure' },
          failure: { message: 'b broke' },
        }), 'utf8')
      })
      const started = await f.runtime.startRun(f.root, { templateId: created.template_id, params: { p: 1 } })
      const failed = await waitFor(f.runtime, started.run_id, value => value.status === 'failed', 'failed')
      expect(failed.nodes.find(node => node.node_id === 'a')?.outcome).toBe('success')
      expect(failed.nodes.find(node => node.node_id === 'b')?.outcome).toBe('failure')
      const resumed = await f.runtime.resumeRun(f.root, { runId: failed.run_id, params: { p: 1 } })
      expect(resumed.resumed_from).toBe(failed.run_id)
      expect(resumed.nodes.find(node => node.node_id === 'a')?.restored).toBe(true)
      expect(resumed.nodes.find(node => node.node_id === 'a')?.attempts).toHaveLength(0)
      const done = await waitFor(f.runtime, resumed.run_id, value => value.status === 'succeeded', 'resumed success')
      expect(done.nodes.find(node => node.node_id === 'b')?.attempts.length).toBeGreaterThan(0)
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('expands a static template reference at run start, records its instance path, and runs the spliced node', async () => {
    const f = await fixture()
    try {
      const inner = work('inner-work')
      const target = await f.runtime.createTemplate({
        name: 'Inner', nodeDefinitions: [inner],
        graph: chain([{ id: 'work', def: inner }], []),
      })
      const ref = templateRefDef('ref', target.template_id)
      const outer = await f.runtime.createTemplate({
        name: 'Outer', nodeDefinitions: [ref],
        graph: chain([{ id: 'ref', def: ref }], []),
      })
      const started = await f.runtime.startRun(f.root, { templateId: outer.template_id, owners: { ref: '韩梅梅' } })
      const done = await waitFor(f.runtime, started.run_id, value => value.status === 'succeeded', 'reference success')
      const node = done.nodes.find(item => item.node_id === 'ref.work')
      expect(node?.instance).toBe('ref')
      expect(node?.owner_id).toBe('韩梅梅')
      expect(done.nodes.some(item => item.node_id === 'ref')).toBe(false)
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('expands a foreach boundary into formal per-item nodes, aggregates their outputs, and releases downstream', async () => {
    const f = await fixture()
    try {
      const item = work('work-item')
      const target = await f.runtime.createTemplate({
        name: 'Items',
        nodeDefinitions: [item],
        graph: chain([{ id: 'work', def: item }], []),
      })
      const source = work('work-source')
      const after = work('work-after')
      const fanout = foreachDef('fanout', 'source', target.template_id)
      const parent = await f.runtime.createTemplate({
        name: 'Fanout',
        nodeDefinitions: [source, after, fanout],
        graph: chain([
          { id: 'source', def: source },
          { id: 'fan', def: fanout },
          { id: 'after', def: after },
        ], [{ from: 'source', to: 'fan' }, { from: 'fan', to: 'after' }]),
      })
      f.ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message') return
        const sourceInfo = event.data.source
        if (sourceInfo.kind !== 'sop-task' || !sourceInfo.nodeId.startsWith('fan.')) return
        const path = reportPath(join(f.dir, 'runs', sourceInfo.runId), sourceInfo.nodeId, sourceInfo.attemptId)
        writeFileSync(path, JSON.stringify({
          schemaVersion: 1, runId: sourceInfo.runId, nodeId: sourceInfo.nodeId,
          attemptId: sourceInfo.attemptId, sessionId: session.id, status: 'completed',
          result: { outcome: 'success' }, output: { text: `done ${sourceInfo.nodeId}` },
        }), 'utf8')
      })
      const originalWrite = f.ctx.on.bind(f.ctx)
      // The base listener writes non-foreach reports; this one overrides item reports above.
      void originalWrite
      void f
      // Override the source report via an event listener installed before start.
      f.ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message') return
        const sourceInfo = event.data.source
        if (sourceInfo.kind !== 'sop-task' || sourceInfo.nodeId !== 'source') return
        const path = reportPath(join(f.dir, 'runs', sourceInfo.runId), sourceInfo.nodeId, sourceInfo.attemptId)
        writeFileSync(path, JSON.stringify({
          schemaVersion: 1, runId: sourceInfo.runId, nodeId: sourceInfo.nodeId,
          attemptId: sourceInfo.attemptId, sessionId: session.id, status: 'completed',
          result: { outcome: 'success' },
          output: { text: JSON.stringify([{ id: 'x', input: { n: 1 } }, { id: 'y', input: { n: 2 } }]) },
        }), 'utf8')
      })
      const started = await f.runtime.startRun(f.root, { templateId: parent.template_id })
      const done = await waitFor(f.runtime, started.run_id, value => value.status === 'succeeded', 'foreach success')
      const ids = done.nodes.map(node => node.node_id)
      expect(ids).toContain('fan.x.work')
      expect(ids).toContain('fan.y.work')
      expect(done.nodes.find(node => node.node_id === 'fan')?.foreach_items).toEqual(['x', 'y'])
      expect(done.nodes.find(node => node.node_id === 'fan.x.work')?.owner_id).toBe(done.nodes.find(node => node.node_id === 'source')?.owner_id)
      expect(done.nodes.find(node => node.node_id === 'fan')?.output_text).toContain('fan.x.work')
      expect(done.nodes.find(node => node.node_id === 'after')?.outcome).toBe('success')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('fails the foreach boundary on one failed item and resume retries only the failed item without re-expanding', async () => {
    const f = await fixture()
    try {
      const item = work('work-item')
      const target = await f.runtime.createTemplate({
        name: 'Items',
        nodeDefinitions: [item],
        graph: chain([{ id: 'work', def: item }], []),
      })
      const source = work('work-source')
      const after = work('work-after')
      const fanout = foreachDef('fanout', 'source', target.template_id)
      const parent = await f.runtime.createTemplate({
        name: 'Fanout fail', nodeDefinitions: [source, after, fanout],
        graph: chain([
          { id: 'source', def: source }, { id: 'fan', def: fanout }, { id: 'after', def: after },
        ], [{ from: 'source', to: 'fan' }, { from: 'fan', to: 'after' }]),
      })
      let failX = true
      f.ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message') return
        const sourceInfo = event.data.source
        if (sourceInfo.kind !== 'sop-task') return
        const path = reportPath(join(f.dir, 'runs', sourceInfo.runId), sourceInfo.nodeId, sourceInfo.attemptId)
        if (sourceInfo.nodeId === 'source') {
          writeFileSync(path, JSON.stringify({
            schemaVersion: 1, runId: sourceInfo.runId, nodeId: sourceInfo.nodeId, attemptId: sourceInfo.attemptId,
            sessionId: session.id, status: 'completed', result: { outcome: 'success' },
            output: { text: JSON.stringify([{ id: 'x', input: 1 }, { id: 'y', input: 2 }]) },
          }), 'utf8')
        } else if (sourceInfo.nodeId.startsWith('fan.x.') && failX) {
          failX = false
          writeFileSync(path, JSON.stringify({
            schemaVersion: 1, runId: sourceInfo.runId, nodeId: sourceInfo.nodeId, attemptId: sourceInfo.attemptId,
            sessionId: session.id, status: 'failed', result: { outcome: 'failure' }, failure: { message: 'item x broke' },
          }), 'utf8')
        } else if (sourceInfo.nodeId.startsWith('fan.')) {
          writeFileSync(path, JSON.stringify({
            schemaVersion: 1, runId: sourceInfo.runId, nodeId: sourceInfo.nodeId, attemptId: sourceInfo.attemptId,
            sessionId: session.id, status: 'completed', result: { outcome: 'success' }, output: { text: `done ${sourceInfo.nodeId}` },
          }), 'utf8')
        }
      })
      const started = await f.runtime.startRun(f.root, { templateId: parent.template_id })
      const failed = await waitFor(f.runtime, started.run_id, value => value.status === 'failed', 'foreach failure')
      const boundary = failed.nodes.find(node => node.node_id === 'fan')
      expect(boundary?.outcome).toBe('failure')
      expect(boundary?.foreach_items).toEqual(['x', 'y'])
      expect(failed.nodes.find(node => node.node_id === 'after')?.state).toBe('settled')
      expect(failed.nodes.find(node => node.node_id === 'fan.y.work')?.outcome).toBe('success')
      const resumed = await f.runtime.resumeRun(f.root, { runId: failed.run_id })
      const done = await waitFor(f.runtime, resumed.run_id, value => value.status === 'succeeded', 'foreach resume')
      expect(done.nodes.find(node => node.node_id === 'fan.y.work')?.restored).toBe(true)
      expect(done.nodes.find(node => node.node_id === 'fan.y.work')?.attempts).toHaveLength(0)
      expect(done.nodes.find(node => node.node_id === 'fan.x.work')?.attempts.length).toBeGreaterThan(0)
      expect(done.nodes.find(node => node.node_id === 'fan')?.foreach_items).toEqual(['x', 'y'])
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('invokes a template capability inside the check attempt, keeps one repair budget, and then gates', async () => {
    const f = await fixture()
    try {
      const capWork = work('cap-work')
      const capability = await f.runtime.createTemplate({
        name: 'Capability',
        nodeDefinitions: [capWork],
        graph: chain([{ id: 'capwork', def: capWork }], []),
      })
      f.adapter.text = JSON.stringify({
        pass: false, cause: 'bad', reason: 'not good enough',
        evidence: { task: 'a', quote: 'not good enough' },
      })
      const a = work('work-a')
      const checkDef = checkNodeDef('review', capability.template_id)
      const parent = await f.runtime.createTemplate({
        name: 'Check capability',
        nodeDefinitions: [a, checkDef],
        graph: chain([
          { id: 'a', def: a }, { id: 'c', def: checkDef },
        ], [{ from: 'a', to: 'c' }]),
      })
      f.ctx.on('session/event', (session, event) => {
        if (event.type !== 'user/message') return
        const source = event.data.source
        if (source.kind !== 'sop-task' || source.nodeId !== 'a') return
        const path = reportPath(join(f.dir, 'runs', source.runId), source.nodeId, source.attemptId)
        writeFileSync(path, JSON.stringify({
          schemaVersion: 1, runId: source.runId, nodeId: source.nodeId, attemptId: source.attemptId,
          sessionId: session.id, status: 'completed', result: { outcome: 'success' },
          output: { text: 'this work is not good enough at all' },
        }), 'utf8')
      })
      const started = await f.runtime.startRun(f.root, { templateId: parent.template_id })
      const gated = await waitFor(f.runtime, started.run_id, value => value.status === 'awaiting_human', 'capability gate')
      expect(gated.invocations.length).toBeGreaterThanOrEqual(1)
      expect(gated.invocations.every(invocation => invocation.status === 'succeeded')).toBe(true)
      expect(gated.invocations[0]?.target).toEqual({ template: { template_id: capability.template_id, version: 1 } })
      expect(gated.invocations[0]?.nodes?.['capwork']).toBeDefined()
      const check = gated.nodes.find(node => node.node_id === 'c')
      expect(check?.repairs_spent).toBeGreaterThanOrEqual(1)
      expect(check?.state).toBe('awaiting_gate')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })

  it('aborts a live run without turning it into success, and persists the terminal record', async () => {
    const f = await fixture()
    try {
      const a = work('work-a')
      const created = await f.runtime.createTemplate({
        name: 'Abortable',
        nodeDefinitions: [a],
        graph: chain([{ id: 'a', def: a, config: { human: true } }], []),
      })
      const started = await f.runtime.startRun(f.root, { templateId: created.template_id })
      await waitFor(f.runtime, started.run_id, value => value.status === 'awaiting_human', 'awaiting_human')
      const aborted = await f.runtime.abortRun(started.run_id)
      expect(aborted.status).toBe('aborted')
      expect(aborted.nodes[0]?.state).toBe('cancelled')
      expect(f.store.get(started.run_id)?.status).toBe('aborted')
    } finally {
      await f.runtime.dispose()
      await f.ctx.fiber.dispose()
    }
  })
})
