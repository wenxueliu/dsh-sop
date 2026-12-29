import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readNodeReport, reportPath, writeNodeReport } from '../src/node-report.ts'

const identity = { runId: 'run-1', nodeId: 'node-a', attemptId: 'att-1', sessionId: 'sess-1' }

const report = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1 as const,
  ...identity,
  status: 'completed' as const,
  result: { outcome: 'success' as const },
  output: { text: 'done' },
  ...extra,
})

describe('node report contract', () => {
  it('accepts a matching report and validates its deliverables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-report-'))
    const workspace = join(dir, 'workspace')
    await mkdir(join(workspace, 'out'), { recursive: true })
    await writeFile(join(workspace, 'out', 'artifact.txt'), 'artifact', 'utf8')
    const path = reportPath(dir, 'node-a', 'att-1')
    await writeNodeReport(path, report({ output: { text: 'done', deliverables: [{ path: 'out/artifact.txt' }] } }))
    const read = await readNodeReport(path, identity, workspace)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.validated.deliverables[0]?.sha256).toHaveLength(64)
    expect(read.validated.deliverables[0]?.resolved).toContain('artifact.txt')
  })

  it('rejects missing, empty, or tampered deliverables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-report-'))
    const workspace = join(dir, 'workspace')
    await mkdir(workspace, { recursive: true })
    const path = reportPath(dir, 'node-a', 'att-1')
    await writeNodeReport(path, report({ output: { deliverables: [{ path: 'missing.txt' }] } }))
    expect((await readNodeReport(path, identity, workspace)).ok).toBe(false)
    await writeFile(join(workspace, 'empty.txt'), '', 'utf8')
    await writeNodeReport(path, report({ output: { deliverables: [{ path: 'empty.txt' }] } }))
    const empty = await readNodeReport(path, identity, workspace)
    expect(empty.ok).toBe(false)
    if (empty.ok) return
    expect(empty.reason).toMatch(/empty/)
    await writeFile(join(workspace, 'real.txt'), 'real', 'utf8')
    await writeNodeReport(path, report({ output: { deliverables: [{ path: 'real.txt', sha256: '0'.repeat(64) }] } }))
    const tampered = await readNodeReport(path, identity, workspace)
    expect(tampered.ok).toBe(false)
    if (tampered.ok) return
    expect(tampered.reason).toMatch(/hash mismatch/)
  })

  it('rejects a report whose identity belongs to another attempt or session', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-report-'))
    const workspace = join(dir, 'workspace')
    await mkdir(workspace, { recursive: true })
    const path = reportPath(dir, 'node-a', 'att-1')
    await writeNodeReport(path, report())
    const wrongAttempt = await readNodeReport(path, { ...identity, attemptId: 'att-2' }, workspace)
    expect(wrongAttempt.ok).toBe(false)
    if (wrongAttempt.ok) return
    expect(wrongAttempt.reason).toMatch(/identity/)
  })

  it('treats a missing report file as an invalid attempt result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-report-'))
    const read = await readNodeReport(reportPath(dir, 'node-a', 'att-1'), identity, dir)
    expect(read).toMatchObject({ ok: false })
    if (read.ok) return
    expect(read.reason).toMatch(/not written/)
  })

  it('rejects malformed documents with path-qualified reasons', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-report-'))
    const path = reportPath(dir, 'node-a', 'att-1')
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, JSON.stringify({ schemaVersion: 1 }), 'utf8')
    const read = await readNodeReport(path, identity, dir)
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.reason).toMatch(/invalid/)
  })
})
