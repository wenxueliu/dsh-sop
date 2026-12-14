/**
 * Session-index derivation: which Sessions a run produced, in what order, and
 * how they group by Workspace.
 */
import { describe, expect, it } from 'vitest'
import { groupSessions, pipelineSessions } from '../src/client/session-rows.ts'
import type { SessionGroupSources } from '../src/client/session-rows.ts'
import type { IndexedRunView } from '../src/client/wire.ts'

/** A copy with no container, for the single-task / caller-owned shape. */
function withoutContainer(source: IndexedRunView): IndexedRunView {
  const copy = { ...source }
  delete (copy as { containerSessionId?: string }).containerSessionId
  return copy
}

const run: IndexedRunView = {
  runId: 'run-1',
  sessionId: 'owner',
  containerSessionId: 'container',
  templateId: 'tpl',
  templateName: 'tech-article',
  templateVersion: 1,
  status: 'running',
  startedAt: 1_000,
  tasks: [
    { id: 'research', status: 'done', title: 'Research', dependsOn: [], childSessionId: 's-research', attemptSessions: ['s-research'] },
    { id: 'draft', status: 'in_progress', title: 'Draft', dependsOn: ['research'], childSessionId: 's-draft-2', attemptSessions: ['s-draft-1', 's-draft-2'] },
    { id: 'review', status: 'pending', dependsOn: ['draft'] },
  ],
}

describe('pipelineSessions', () => {
  it('lists the container, then tasks in template order, attempts oldest first', () => {
    const rows = pipelineSessions([run])
    expect(rows.map(row => row.sessionId)).toEqual(['container', 's-research', 's-draft-1', 's-draft-2'])
    expect(rows[0]?.taskId).toBeUndefined()
    expect(rows[0]).toMatchObject({ parentSessionId: 'owner', startedAt: 1_000 })
    expect(rows[1]).toMatchObject({ taskId: 'research', parentSessionId: 'container' })
    expect(rows[1]?.attempt).toBeUndefined()
    expect(rows[2]).toMatchObject({ taskId: 'draft', attempt: 1, taskStatus: 'in_progress' })
    expect(rows[3]).toMatchObject({ taskId: 'draft', attempt: 2 })
  })

  it('keeps a latest attempt the attempt list omitted exactly once', () => {
    const legacy: IndexedRunView = {
      ...withoutContainer(run),
      tasks: [
        { id: 'only', status: 'done', dependsOn: [], childSessionId: 's-latest' },
        { id: 'older', status: 'done', dependsOn: [], childSessionId: 's-latest', attemptSessions: ['s-latest'] },
      ],
    }
    const rows = pipelineSessions([legacy])
    expect(rows.map(row => row.sessionId)).toEqual(['s-latest'])
    // A single recorded session is not an attempt series.
    expect(rows[0]?.attempt).toBeUndefined()
    // Without a container the task hangs off the run owner.
    expect(rows[0]?.parentSessionId).toBe('owner')
  })

  it('reads a single-task run as one row under the caller', () => {
    const single: IndexedRunView = {
      ...withoutContainer(run),
      tasks: [{ id: 'only', status: 'in_progress', dependsOn: [], childSessionId: 's-only' }],
    }
    expect(pipelineSessions([single])).toEqual([
      expect.objectContaining({ sessionId: 's-only', parentSessionId: 'owner', taskId: 'only' }),
    ])
  })
})

describe('groupSessions', () => {
  const sources = (titles: Record<string, string> = {}): SessionGroupSources => ({
    cwdOf: sessionId => ({
      container: '/work/alpha',
      's-research': '/work/alpha',
      's-draft-1': '/work/beta',
      's-draft-2': '/work/beta',
    })[sessionId],
    workspaceTitleOf: path => titles[path],
    fallbackTitle: 'No workspace',
  })

  it('groups by directory in first-appearance order and names registered Workspaces', () => {
    const groups = groupSessions(pipelineSessions([run]), sources({ '/work/alpha': 'Alpha', '/work/beta': 'Beta' }))
    expect(groups.map(group => group.title)).toEqual(['Alpha', 'Beta'])
    expect(groups[0]?.rows.map(row => row.sessionId)).toEqual(['container', 's-research'])
    expect(groups[1]?.rows.map(row => row.sessionId)).toEqual(['s-draft-1', 's-draft-2'])
    expect(groups[1]?.path).toBe('/work/beta')
  })

  it('falls back to the directory segment, then to the no-workspace heading', () => {
    const groups = groupSessions(pipelineSessions([run]), sources())
    expect(groups.map(group => group.title)).toEqual(['alpha', 'beta'])
    const orphan = groupSessions(pipelineSessions([run]), {
      cwdOf: () => undefined,
      fallbackTitle: 'No workspace',
    })
    expect(orphan).toHaveLength(1)
    expect(orphan[0]?.title).toBe('No workspace')
    expect(orphan[0]?.path).toBeUndefined()
  })

  it('falls back to the run owner directory when a child header has none', () => {
    const rows = pipelineSessions([run])
    const groups = groupSessions(rows, {
      cwdOf: sessionId => sessionId === 'owner' ? '/work/alpha' : undefined,
      workspaceTitleOf: () => 'Alpha',
      fallbackTitle: 'No workspace',
    })
    expect(groups).toHaveLength(1)
    expect(groups[0]?.title).toBe('Alpha')
    expect(groups[0]?.rows).toHaveLength(4)
  })
})
