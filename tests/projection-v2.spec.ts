import { describe, expect, it } from 'vitest'
import { createProjection } from '../src/projection-v2.ts'

describe('final SOP session projection', () => {
  it('replaces one run snapshot, sorts newest first, and handles deletion', () => {
    const projection = createProjection()
    let state = projection.init({ id: 's1' } as never, 0 as never)
    const base = {
      run_id: 'run-1', session_id: 's1', template_id: 'tpl', template_version: 1, status: 'running',
      started_at: 10,
      graph: {
        protocol: 'sop-graph/v2', kind: 'graph',
        nodes: [{ id: 'a', definition: { id: 'work-a', version: 1 } }], edges: [],
      },
      nodes: [{ node_id: 'a', definition: { id: 'work-a', version: 1 }, owner_id: 'owner', state: 'waiting', attempts: [] }],
      edges: [], gates: [], invocations: [], artifacts: [], notifications: [],
    }
    state = projection.apply(state, { seq: 1, time: 10, type: 'plugin:dsh-sop/run-state', ignorable: true, data: { run: base } } as never)
    state = projection.apply(state, {
      seq: 2, time: 11, type: 'plugin:dsh-sop/run-state', ignorable: true,
      data: { run: { ...base, run_id: 'run-2', started_at: 20, status: 'succeeded', ended_at: 21 } },
    } as never)
    state = projection.apply(state, {
      seq: 3, time: 12, type: 'plugin:dsh-sop/run-state', ignorable: true,
      data: { run: { ...base, status: 'failed', ended_at: 12 } },
    } as never)
    const view = projection.wire!.view(state) as { runs: { runId: string; status: string }[] }
    expect(view.runs.map(run => run.runId)).toEqual(['run-2', 'run-1'])
    expect(view.runs.find(run => run.runId === 'run-1')?.status).toBe('failed')
    state = projection.apply(state, {
      seq: 4, time: 13, type: 'plugin:dsh-sop/run-deleted', ignorable: true, data: { runId: 'run-2' },
    } as never)
    expect((projection.wire!.view(state) as { runs: { runId: string }[] }).runs.map(run => run.runId)).toEqual(['run-1'])
  })
})
