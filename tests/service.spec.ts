import { mkdtemp } from 'node:fs/promises'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import Storage from '@deepseek-ai/dsh-storage'
import { apply as storageJson } from '@deepseek-ai/dsh-storage-json'
import { apply as storageDomain } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SopService } from '../src/index.ts'
import type { NodeDefinition, SopGraph } from '../src/model.ts'
import { reportPath } from '../src/node-report.ts'

class EchoAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'ok' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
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

const work = (id: string): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'agent', do: `do ${id}` },
})
const graph = (id: string, def: NodeDefinition): SopGraph => ({
  protocol: 'sop-graph/v2', kind: 'graph',
  nodes: [{ id, definition: { id: def.id, version: 1 } }], edges: [],
})

describe('SopService plugin', () => {
  it('mounts, creates and runs a template through the final runtime, and lists it as YAML', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-service-'))
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(FixtureWorkingDirectory)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(Storage)
    await ctx.plugin({ apply: storageJson, inject: ['storage'] }, { root: join(dir, 'storage') })
    await ctx.plugin({ apply: storageDomain, inject: ['storage'] }, { backend: 'json' })
    const adapter = new EchoAdapter()
    ctx.llm.registerAdapter(['scripted'], adapter)
    ctx.subagents.registerProvider({
      name: 'local',
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      inheritsParentContext: false,
      prepareContinuable: () => Promise.resolve({}),
    })
    await ctx.plugin(SopService, {
      templatesDir: join(dir, 'templates'),
      definitionsDir: join(dir, 'definitions'),
      runsDir: join(dir, 'runs'),
      defaultProvider: 'local',
      maxConcurrentTasks: 4,
      taskTimeoutMs: 30_000,
      maxTaskAttempts: 2,
      maxRetryBackoffMs: 0,
      maxNestedDepth: 3,
      maxExpandedTasks: 64,
      allowScriptChecks: false,
      maxCheckRepairs: 3,
      maxParallelChecks: 4,
      maxCheckTimeoutMs: 600_000,
    })
    const sops = ctx.sops
    const { agent: root } = await ctx.agents.create({
      sessionId: SessionId(`service-root-${Math.random().toString(36).slice(2)}`),
      agentOptions: { provider: 'scripted', model: 'scripted' },
    })
    const definition = work('work-a')
    const seen: string[] = []
    const stop = sops.registerNotificationHandler(event => { seen.push(event.kind) })
    const created = await sops.createTemplate({
      name: 'Service flow',
      nodeDefinitions: [definition],
      graph: graph('a', definition),
    })
    expect(created.template_id).toMatch(/^tpl-/)
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message') return
      const source = event.data.source
      if (source.kind !== 'sop-task') return
      const path = reportPath(join(dir, 'runs', source.runId), source.nodeId, source.attemptId)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, JSON.stringify({
        schemaVersion: 1, runId: source.runId, nodeId: source.nodeId, attemptId: source.attemptId,
        sessionId: session.id, status: 'completed', result: { outcome: 'success' }, output: { text: 'done' },
      }), 'utf8')
    })
    const started = await sops.startRun(root, { templateId: created.template_id, owners: { a: '李雷' } })
    let view = started
    for (let index = 0; index < 300 && view.status !== 'succeeded'; index += 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
      view = sops.getRun(root, started.runId as string)
    }
    expect(view.status).toBe('succeeded')
    expect(JSON.stringify(view)).toContain('李雷')
    const yaml = (await sops.getTemplate(created.template_id)).name
    expect(yaml).toBe('Service flow')
    expect((await sops.listTemplates()).map(template => template.template_id)).toContain(created.template_id)
    expect(seen).toContain('run.completed')
    stop()
    await ctx.fiber.dispose()
  })
})
