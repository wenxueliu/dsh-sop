import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { apply as storageJson } from '@deepseek-ai/dsh-storage-json'
import { apply as storageDomain } from '@deepseek-ai/dsh-storage-domain'
import { RunStore, repairInterruptedRun } from '../src/run-store.ts'
import { createRunRecord } from '../src/engine.ts'
import type { NodeDefinition, SopGraph } from '../src/model.ts'

const work = (id: string): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'agent', do: `do ${id}` },
})

const makeRun = (runId: string, startedAt = 1) => {
  const def = work('work-a')
  const graph: SopGraph = {
    protocol: 'sop-graph/v2', kind: 'graph',
    nodes: [{ id: 'a', definition: { id: def.id, version: 1 } }],
    edges: [],
  }
  return createRunRecord({
    runId, sessionId: 's1', templateId: 'tpl', templateVersion: 1,
    graph, definitions: new Map([['a', def]]), defaultOwner: 'owner', now: startedAt,
  })
}

async function mount(dir: string) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin({ apply: storageJson, inject: ['storage'] }, { root: dir })
  await ctx.plugin({ apply: storageDomain, inject: ['storage'] }, { backend: 'json' })
  return ctx
}

describe('authoritative run store', () => {
  it('persists and reloads run records across store instances', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-store-'))
    const ctx = await mount(dir)
    const store = new RunStore(ctx as never)
    await store.init()
    const run = makeRun('run-1')
    await store.put(run)
    expect(store.get('run-1')?.template_id).toBe('tpl')
    await store.close()
    const store2 = new RunStore(ctx as never)
    await store2.init()
    expect(store2.get('run-1')?.run_id).toBe('run-1')
    expect(store2.list()).toHaveLength(1)
    await store2.delete('run-1')
    expect(store2.get('run-1')).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('closes a previous process running run as interrupted and cancels its live nodes', () => {
    const run = makeRun('run-2')
    const node = run.nodes[0]!
    node.state = 'running'
    node.attempts.push({ attempt_id: 'att-1', node_id: 'a', status: 'running', number: 1 })
    const repaired = repairInterruptedRun(run, 50)
    expect(repaired.status).toBe('aborted')
    expect(repaired.interrupted).toBe(true)
    expect(repaired.nodes[0]?.state).toBe('cancelled')
    expect(repaired.nodes[0]?.attempts[0]?.status).toBe('cancelled')
  })

  it('keeps an awaiting-human run and its gates for settlement after a restart', () => {
    const run = makeRun('run-3')
    run.status = 'awaiting_human'
    run.nodes[0]!.state = 'awaiting_gate'
    run.gates.push({ gate_id: 'gate-1', node_id: 'a', attempt_id: 'att-1', status: 'open', opened_at: 1 })
    expect(repairInterruptedRun(run, 50)).toEqual(run)
  })
})
