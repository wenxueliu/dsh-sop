/**
 * The Session index of the catalogue: every child Session a run produced, and
 * the Workspace each one ran in.
 *
 * The workspace sidebar hides Sessions with `origin: 'subagent'`, and every
 * pipeline task — and the container that parents a multi-task run — is one, so
 * this projection is what makes them findable again. It is derived from the
 * run catalogue rather than from the Session list, because the run is what
 * knows which task (and which attempt) a Session belongs to; the Session list
 * only contributes the directory each one ran in.
 * @module dsh-pipeline/client/session-rows
 */

import type { IndexedRunView, RunDisplayStatus, TaskStatus } from './wire.ts'
import { displayRunStatus } from './wire.ts'

/**
 * One Session a run produced.
 *
 * A row is either the run's container (a session that parents the task
 * sessions and runs no task itself) or one task attempt. Attempts are rows of
 * their own: a retried task leaves earlier Sessions behind, and those must stay
 * findable.
 */
export interface PipelineSessionRow {
  /** The Session to open. */
  readonly sessionId: string
  readonly runId: string
  readonly templateName: string
  /** Run state as the sheet draws it, including a run parked on a human gate. */
  readonly runDisplayStatus: RunDisplayStatus
  /** The Session that owns the run, which is also the fallback directory source. */
  readonly ownerSessionId: string
  /** The Session this one hangs off: the container, or the run's owner. */
  readonly parentSessionId: string
  /** Task this Session executed; absent for the run's container. */
  readonly taskId?: string
  readonly taskTitle?: string
  /** Task state; absent for the run's container. */
  readonly taskStatus?: TaskStatus
  /** 1-based attempt number, only when the task ran more than once. */
  readonly attempt?: number
  /**
   * When the task started, for the first attempt only. The catalogue records one
   * start per task, so a later attempt shows no time rather than a borrowed one.
   */
  readonly startedAt?: number
}

/**
 * The Sessions of every run, in catalogue order (newest run first).
 *
 * Order inside one run is the run's own: the container, then tasks in template
 * order, then attempts oldest first. A Session that already appeared is not
 * repeated, so a catalogue answering twice for one run cannot double a row.
 * @param runs - the run catalogue.
 * @returns one row per recorded Session, in reading order.
 */
export function pipelineSessions(runs: readonly IndexedRunView[]): PipelineSessionRow[] {
  const seen = new Set<string>()
  const rows: PipelineSessionRow[] = []
  const push = (row: PipelineSessionRow): void => {
    if (seen.has(row.sessionId)) return
    seen.add(row.sessionId)
    rows.push(row)
  }
  for (const run of runs) {
    const runDisplayStatus = displayRunStatus(run.status, run.tasks)
    const parentSessionId = run.containerSessionId ?? run.sessionId
    if (run.containerSessionId !== undefined) {
      push({
        sessionId: run.containerSessionId,
        runId: run.runId,
        templateName: run.templateName,
        runDisplayStatus,
        ownerSessionId: run.sessionId,
        parentSessionId: run.sessionId,
        startedAt: run.startedAt,
      })
    }
    for (const task of run.tasks) {
      const recorded = task.attemptSessions !== undefined && task.attemptSessions.length > 0
        ? task.attemptSessions
        : task.childSessionId === undefined ? [] : [task.childSessionId]
      // `childSessionId` names the latest attempt; an older row may carry it
      // without the `attemptSessions` list, so append what the list omitted.
      const latest = task.childSessionId
      const sessions = latest === undefined || recorded.includes(latest) ? recorded : [...recorded, latest]
      sessions.forEach((sessionId, index) => {
        push({
          sessionId,
          runId: run.runId,
          templateName: run.templateName,
          runDisplayStatus,
          ownerSessionId: run.sessionId,
          parentSessionId,
          taskId: task.id,
          ...task.title === undefined ? {} : { taskTitle: task.title },
          taskStatus: task.status,
          ...sessions.length > 1 ? { attempt: index + 1 } : {},
          // One start is recorded per task, not per attempt: only the first
          // attempt can honestly claim it.
          ...task.startedAt === undefined || index > 0 ? {} : { startedAt: task.startedAt },
        })
      })
    }
  }
  return rows
}

/** One Workspace's share of the Session index. */
export interface SessionGroup {
  /** The canonical directory, or `''` for Sessions whose directory is unknown. */
  readonly key: string
  readonly title: string
  /** The directory, when the group names one. */
  readonly path?: string
  readonly rows: readonly PipelineSessionRow[]
}

/** What grouping needs to know about the rest of the client catalogue. */
export interface SessionGroupSources {
  /** Directory one Session ran in. */
  readonly cwdOf: (sessionId: string) => string | undefined
  /** Display title of a registered Workspace, matched by canonical path. */
  readonly workspaceTitleOf?: ((path: string) => string | undefined) | undefined
  /** Heading for Sessions grouped under no directory. */
  readonly fallbackTitle: string
}

/**
 * Group the Session rows by the Workspace directory they ran in.
 *
 * A row whose own header has no directory falls back to its run owner's, which
 * is the directory the run was started from. Group order is first appearance,
 * so the newest run's Workspace reads first; rows keep their run order inside
 * the group.
 * @param rows - rows from {@link pipelineSessions}.
 * @param sources - directory and Workspace lookups.
 * @returns the groups, in reading order.
 */
export function groupSessions(
  rows: readonly PipelineSessionRow[],
  sources: SessionGroupSources,
): SessionGroup[] {
  const groups = new Map<string, { title: string; path?: string; rows: PipelineSessionRow[] }>()
  for (const row of rows) {
    const path = sources.cwdOf(row.sessionId) ?? sources.cwdOf(row.ownerSessionId)
    const key = path ?? ''
    const existing = groups.get(key)
    if (existing !== undefined) {
      existing.rows.push(row)
      continue
    }
    const workspaceTitle = path === undefined ? undefined : sources.workspaceTitleOf?.(path)
    const title = path === undefined
      ? sources.fallbackTitle
      : workspaceTitle === undefined || workspaceTitle === '' ? (baseName(path) || path) : workspaceTitle
    groups.set(key, { title, ...path === undefined ? {} : { path }, rows: [row] })
  }
  return [...groups].map(([key, group]) => ({ key, title: group.title, ...group.path === undefined ? {} : { path: group.path }, rows: group.rows }))
}

/**
 * The last segment of a directory path, whichever separator the host uses.
 * @param path - a fully qualified directory.
 * @returns the final segment, or the whole path when it has none.
 */
function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/u, '')
  const at = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return at === -1 ? trimmed : trimmed.slice(at + 1)
}
