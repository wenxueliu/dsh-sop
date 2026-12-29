/**
 * The Coordinator's authoritative run store.
 *
 * Run records live in a host storage domain, not in the owning Session's log.
 * Session logs, page projections, and notifications are derived views; this
 * store is the single authority a resumed or re-entered process reads.
 * @module dsh-sop/run-store
 */

import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { runRecordSchema } from './model.ts'
import type { RunRecord } from './model.ts'

/** One host-wide run table, keyed by run id. */
export const runStateDomain = defineDomain({
  name: 'dsh_sop_run_state',
  version: 1,
  tables: { runs: domainTable<string, RunRecord>(runRecordSchema) },
})

/** Mark a run a previous process left live as interrupted and close its open activity. */
export function repairInterruptedRun(record: RunRecord, now: number): RunRecord {
  if (record.status !== 'running') return record
  const nodes = record.nodes.map(node => {
    if (node.state === 'settled' || node.state === 'cancelled') return node
    return {
      ...node,
      state: 'cancelled' as const,
      waiting_for: undefined,
      attempts: node.attempts.map(attempt => attempt.status === 'running'
        ? { ...attempt, status: 'cancelled' as const, ended_at: now }
        : attempt),
    }
  })
  return {
    ...record,
    status: 'aborted',
    interrupted: true,
    ended_at: record.ended_at ?? now,
    nodes,
    gates: record.gates.map(gate => gate.status === 'open'
      ? { ...gate, status: 'superseded' as const, decided_at: now }
      : gate),
  }
}

/**
 * The host-level run store.
 */
export class RunStore {
  private readonly records = new Map<string, RunRecord>()
  private chain: Promise<unknown> = Promise.resolve()
  private domain: Domain<typeof runStateDomain> | undefined

  /**
   * @param ctx - host context with the `storageDomain` service.
   */
  constructor(private readonly ctx: { storageDomain: { open(domain: typeof runStateDomain): Promise<Domain<typeof runStateDomain>> } }) {}

  /**
   * Open the storage domain and load every recorded run. Runs a previous
   * process left `running` are closed as interrupted; an `awaiting_human` run
   * keeps its persistent gates so a person can still settle one.
   */
  async init(): Promise<{ closed: number }> {
    const opened = await this.ctx.storageDomain.open(runStateDomain)
    this.domain = opened
    let closed = 0
    for (const [, record] of this.domain.table('runs').entries()) {
      const repaired = repairInterruptedRun(record, Date.now())
      this.records.set(repaired.run_id, repaired)
      if (repaired !== record) {
        closed += 1
        await this.persist(repaired)
      }
    }
    return { closed }
  }

  /** Close the underlying domain. */
  async close(): Promise<void> {
    await this.domain?.close()
  }

  /** One recorded run. */
  get(runId: string): RunRecord | undefined {
    const record = this.records.get(runId)
    return record === undefined ? undefined : structuredClone(record)
  }

  /** Every recorded run, newest first. */
  list(): RunRecord[] {
    return [...this.records.values()]
      .sort((left, right) => right.started_at - left.started_at)
      .map(record => structuredClone(record))
  }

  /**
   * Persist one authoritative run snapshot, serialized per store so an older
   * write cannot overtake a newer one.
   * @param record - the complete run record.
   */
  put(record: RunRecord): Promise<void> {
    const parsed = runRecordSchema.safeParse(record)
    if (!parsed.success) {
      return Promise.reject(new Error(`invalid run record: ${parsed.error.issues.map(issue => `${issue.path.map(String).join('.')}: ${issue.message}`).join('; ')}`))
    }
    this.records.set(parsed.data.run_id, structuredClone(parsed.data))
    const snapshot = structuredClone(parsed.data)
    return this.persist(snapshot)
  }

  /** Remove one run record from the host store. */
  delete(runId: string): Promise<void> {
    this.records.delete(runId)
    return this.persistDelete(runId)
  }

  /** Queue one write. */
  private persist(record: RunRecord): Promise<void> {
    const next = this.chain.then(async () => {
      await this.domain?.table('runs').put(record.run_id, record)
    })
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  /** Queue one delete. */
  private persistDelete(runId: string): Promise<void> {
    const next = this.chain.then(async () => {
      await this.domain?.table('runs').delete(runId)
    })
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }
}
