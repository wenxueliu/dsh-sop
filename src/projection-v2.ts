/**
 * The final-design `sop` Session projection: one authoritative run snapshot
 * record per Coordinator mutation, rebuilt into the browser's current run rows.
 * @module dsh-sop/projection
 */

import { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { runRecordSchema } from './model.ts'
import type { RunRecord } from './model.ts'
import { legacyRunCard } from './legacy-view.ts'
import { runViewOf } from './runtime.ts'

const RUN_STATE = 'plugin:dsh-sop/run-state'
const RUN_DELETED = 'plugin:dsh-sop/run-deleted'

/** Projection state: Session identity and the authoritative run snapshots it owns. */
export const stateSchema = z.object({
  sessionId: z.string(),
  inherited: z.number().int().nonnegative(),
  runs: z.array(z.any()),
})
export type SopState = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:dsh-sop/run-state': { version: 1; run: RunRecord }
    'plugin:dsh-sop/run-deleted': { version: 1; runId: string }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    sop: { runs: Record<string, unknown>[] }
  }
}

/** Build the final-design SOP projection. */
export function createProjection(): ProjectionDefinition<'sop', SopState> & {
  wire: NonNullable<ProjectionDefinition<'sop', SopState>['wire']>
} {
  return {
    key: 'sop',
    stateVersion: 1,
    stateSchema,
    wire: {
      viewSchema: z.object({ runs: z.array(z.any()) }),
      view: state => ({
        runs: (state.runs as RunRecord[])
          .slice()
          .sort((left, right) => right.started_at - left.started_at)
          .map(record => legacyRunCard(runViewOf(record, false))),
      }),
      summary: false,
    },
    init: (header: SessionHeader, inherited: number) => ({ sessionId: header.id, inherited, runs: [] }),
    apply: (state, event: SessionEvent) => {
      if (event.seq < state.inherited) return state
      const record = pluginRecordOf(event)
      if (record === undefined) return state
      if (record.type === RUN_STATE) {
        if (record.data === null || typeof record.data !== 'object' || !('run' in record.data)) return state
        const parsed = runRecordSchema.safeParse((record.data as { run: unknown }).run)
        if (!parsed.success) return state
        const run = parsed.data
        const runs = state.runs as RunRecord[]
        const index = runs.findIndex(item => item.run_id === run.run_id)
        if (index < 0) return { ...state, runs: [...runs, run] }
        return { ...state, runs: runs.map((item, position) => position === index ? run : item) }
      }
      if (record.type === RUN_DELETED) {
        if (record.data === null || typeof record.data !== 'object' || !('runId' in record.data)) return state
        const runId = (record.data as { runId: unknown }).runId
        if (typeof runId !== 'string') return state
        return { ...state, runs: (state.runs as RunRecord[]).filter(item => item.run_id !== runId) }
      }
      return state
    },
  }
}
