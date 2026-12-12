/**
 * Shared presentation pieces of the Pipelines page: the page frame, the state
 * mark, and the small controls every view reuses.
 *
 * Every state is drawn as a mark plus its word, so a row still reads with the
 * colour removed, and a coordinate in the monospace face says where a node sits
 * in its plan.
 * @module dsh-pipeline/client/ui
 */

import type { ReactNode } from 'react'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import type { FailureView, IndexedRunView, RunDisplayStatus, TaskStatus } from './wire.ts'

export type { RunDisplayStatus } from './wire.ts'

/** Every state either surface can draw. */
type Status = RunDisplayStatus | TaskStatus

/**
 * The shape a state is drawn as. Shapes rather than colours, so a run still
 * reads when the hue is gone.
 */
type MarkKind = 'open' | 'half' | 'hold' | 'filled' | 'cross' | 'skip' | 'square' | 'bang'

/** Which mark stands for one state. */
const MARK: Record<Status, MarkKind> = {
  pending: 'open',
  running: 'half',
  in_progress: 'half',
  awaiting_human: 'hold',
  succeeded: 'filled',
  done: 'filled',
  failed: 'cross',
  aborted: 'square',
  interrupted: 'bang',
  skipped: 'skip',
}

/**
 * The mark for one state: a 10px figure drawn in the text colour.
 * @param props - the state to draw.
 * @returns the mark, hidden from assistive tech (the word sits beside it).
 */
export function StatusMark({ status }: { status: Status }) {
  const kind = MARK[status]
  return (
    <svg className="dsh-pipeline-mark" viewBox="0 0 10 10" data-mark={kind} aria-hidden focusable="false">
      {kind === 'open' ? <circle cx="5" cy="5" r="3.4" /> : null}
      {kind === 'half'
        ? (
          <>
            <circle cx="5" cy="5" r="3.4" />
            <path d="M5 1.6 A3.4 3.4 0 0 1 5 8.4 Z" className="dsh-pipeline-markFill" />
          </>
        )
        : null}
      {kind === 'hold' ? <path d="M3.4 2.2 V7.8 M6.6 2.2 V7.8" strokeWidth="1.8" /> : null}
      {kind === 'filled' ? <circle cx="5" cy="5" r="3.6" className="dsh-pipeline-markFill" /> : null}
      {kind === 'cross' ? <path d="M2.6 2.6 L7.4 7.4 M7.4 2.6 L2.6 7.4" strokeWidth="1.6" /> : null}
      {kind === 'skip'
        ? (
          <>
            <path d="M2.2 5 H7.4 M5.4 3 L7.6 5 L5.4 7" strokeWidth="1.4" />
          </>
        )
        : null}
      {kind === 'square' ? <rect x="2.2" y="2.2" width="5.6" height="5.6" className="dsh-pipeline-markFill" /> : null}
      {kind === 'bang'
        ? (
          <>
            <path d="M5 1.6 L9 8.4 H1 Z" strokeWidth="1.2" />
            <path d="M5 4 V6.2 M5 7.2 V7.4" strokeWidth="1.2" />
          </>
        )
        : null}
    </svg>
  )
}

/**
 * @param t - translator.
 * @param status - run state, recorded or derived.
 * @returns the localized run status label.
 */
export function runStatusLabel(t: Translate, status: RunDisplayStatus): string {
  return t(`run.status.${status}`)
}

/**
 * Format an elapsed span.
 * @param t - translator.
 * @param startedAt - epoch milliseconds.
 * @param endedAt - epoch milliseconds, or undefined while the run is live.
 * @param live - whether the clock should keep moving.
 * @param now - current epoch milliseconds.
 * @returns the span, or a bare dash when no end is known yet.
 */
export function elapsed(t: Translate, startedAt: number, endedAt: number | undefined, live: boolean, now: number): string {
  const stop = endedAt ?? (live ? now : undefined)
  if (stop === undefined) return '–'
  const seconds = Math.max(0, Math.round((stop - startedAt) / 1000))
  return seconds < 60
    ? fill(t('duration.seconds'), { s: seconds })
    : fill(t('duration.minutes'), { m: Math.floor(seconds / 60), s: seconds % 60 })
}

/**
 * The localized name of a failure kind, as the run's own vocabulary.
 * @param t - translator.
 * @param failure - the classified envelope.
 * @returns the kind label, with the severity beside it.
 */
export function failureLabel(t: Translate, failure: FailureView): string {
  return `${t(`failure.kind.${failure.kind}`)} · ${t(`failure.severity.${failure.severity}`)}`
}

/**
 * Say which attempt a task is on.
 *
 * The budget is only named when the run recorded one: "attempt 2 of 4" is more
 * useful than "attempt 2", but inventing the 4 for a row that never recorded a
 * policy would be a fabricated fact.
 * @param t - translator.
 * @param attempts - attempts used so far.
 * @param maxAttempts - the recorded budget, when there is one.
 * @returns the localized phrase.
 */
export function attemptLabel(t: Translate, attempts: number, maxAttempts: number | undefined): string {
  return maxAttempts !== undefined && maxAttempts > 1
    ? fill(t('task.attemptCount'), { n: attempts, max: maxAttempts })
    : fill(t('task.attemptCountInferred'), { n: attempts })
}

/**
 * A compact attempt and failure line for a table cell.
 *
 * The status word alone cannot say "tried twice, then gave up" or "skipped
 * because its dependency failed", and those are exactly the two things a reader
 * of a run wants next. Kept to one line so it fits a cell.
 * @param props - the task's attempt count and envelope, plus the translator.
 * @returns the line, or nothing when the first attempt settled normally.
 */
export function AttemptLine({ attempts, maxAttempts, failure, t }: {
  attempts?: number | undefined
  /** The budget the run recorded for this task, when it recorded one. */
  maxAttempts?: number | undefined
  failure?: FailureView | undefined
  t: Translate
}) {
  const count = attempts ?? 1
  if (count <= 1 && failure === undefined) return null
  return (
    <span className="dsh-pipeline-attempts">
      {count > 1 ? <span className="dsh-pipeline-tag">{attemptLabel(t, count, maxAttempts)}</span> : null}
      {failure === undefined
        ? null
        : (
          <span className="dsh-pipeline-tag" data-kind={failure.kind} title={failure.message}>
            {failureLabel(t, failure)}
          </span>
        )}
    </span>
  )
}

/**
 * @param value - epoch milliseconds.
 * @param locale - browser locale.
 * @returns local date and time, seconds omitted.
 */
export function when(value: number, locale: string | undefined): string {
  try {
    return new Date(value).toLocaleString(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return new Date(value).toISOString()
  }
}

/**
 * @param run - one catalog row.
 * @returns how many tasks reached a terminal state and the total.
 */
export function progressOf(run: IndexedRunView): { done: number; total: number } {
  const total = run.tasks.length
  // A gated task's work is done; only its release is not. Counting it as
  // unfinished would show a run parked at its last node as barely started.
  const done = run.tasks.filter(task => task.status === 'done' || task.status === 'awaiting_human'
    || task.status === 'failed' || task.status === 'skipped').length
  return { done, total }
}

/**
 * How many generations a graph has: the longest chain of dependencies.
 *
 * This is a fact about the template rather than a drawing, so the index can
 * state a plan's depth without opening it.
 * @param tasks - nodes with their authored edges.
 * @returns the number of levels, at least 1 for a non-empty graph.
 */
export function levelsOf(tasks: readonly { id: string; dependsOn: readonly string[] }[]): number {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const seen = new Map<string, number>()
  const walk = (id: string, trail: ReadonlySet<string>): number => {
    const known = seen.get(id)
    if (known !== undefined) return known
    // A cycle is not drawable and not this view's job to report; counting it as
    // one level keeps the figure finite instead of recursing.
    if (trail.has(id)) return 1
    const task = byId.get(id)
    if (task === undefined) return 0
    const next = new Set(trail).add(id)
    const depth = task.dependsOn.reduce((highest, dependency) => Math.max(highest, walk(dependency, next)), 0) + 1
    seen.set(id, depth)
    return depth
  }
  return tasks.reduce((highest, task) => Math.max(highest, walk(task.id, new Set())), 0)
}

/**
 * A two-digit sheet ordinal.
 * @param index - zero-based position.
 * @returns the number, padded.
 */
export function ordinal(index: number): string {
  return String(index + 1).padStart(2, '0')
}

/** Props of the page frame. */
export interface PageFrameProps {
  title?: string | undefined
  subtitle?: string | undefined
  actions?: ReactNode
  children: ReactNode
  /** Small print pinned under the content. */
  foot?: ReactNode
}

/**
 * The sheet every tab renders through: an optional title block, the content,
 * and the read-only note under it.
 * @param props - title, optional subtitle, header actions, content, and footnotes.
 * @returns the framed sheet.
 */
export function PageFrame({ title, subtitle, actions, children, foot }: PageFrameProps) {
  const headed = title !== undefined || actions !== undefined
  return (
    <div className="dsh-pipeline-page">
      {headed
        ? (
          <header className="dsh-pipeline-pageHead">
            <div className="dsh-pipeline-pageHeadMain">
              {title === undefined ? null : <h2 className="dsh-pipeline-pageTitle">{title}</h2>}
              {subtitle === undefined ? null : <p className="dsh-pipeline-pageSubtitle">{subtitle}</p>}
            </div>
            {actions === undefined ? null : <div className="dsh-pipeline-pageActions">{actions}</div>}
          </header>
        )
        : null}
      {children}
      {foot === undefined ? null : <p className="dsh-pipeline-pageFoot">{foot}</p>}
    </div>
  )
}

/** Props of a page-level notice. */
export interface NoticeProps {
  message: string
  onRetry?: (() => void) | undefined
  retryLabel?: string | undefined
}

/**
 * A failure or empty notice with an optional retry.
 * @param props - message and retry wiring.
 * @returns the notice row.
 */
export function Notice({ message, onRetry, retryLabel }: NoticeProps) {
  return (
    <div className="dsh-pipeline-pageNote" role="alert">
      <span>{message}</span>
      {onRetry === undefined || retryLabel === undefined
        ? null
        : <button type="button" className="dsh-pipeline-refresh" onClick={onRetry}>{retryLabel}</button>}
    </div>
  )
}

/** Props of an empty state. */
export interface EmptyStateProps {
  title: string
  hint?: string | undefined
}

/**
 * @param props - headline and optional hint.
 * @returns the empty-state block.
 */
export function EmptyState({ title, hint }: EmptyStateProps) {
  return (
    <div className="dsh-pipeline-pageEmpty">
      <p className="dsh-pipeline-empty">{title}</p>
      {hint === undefined ? null : <p className="dsh-pipeline-emptyHint">{hint}</p>}
    </div>
  )
}
