/**
 * Right-sidebar body: every SOP run of the Session, newest first, each
 * drawn as its own sheet with per-node state. State arrives through the
 * `sop` projection, which the host pushes on each record, so no polling
 * reaches the server.
 * @module dsh-sop/client/SopPanel
 */

import { useEffect, useState } from 'react'
import { IconCompareSplitOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SopPanelProps, Translate } from './contract.ts'
import { DagGraph } from './DagGraph.tsx'
import type { DagGraphTask } from './DagGraph.tsx'
import { instanceGroups } from './groups.ts'
import { fill } from './locales.ts'
import type { RunView, TaskView } from './wire.ts'
import { displayRunStatus, readSopView } from './wire.ts'
import { StatusMark, elapsed } from './ui.tsx'

const UNKNOWN_DURATION = '∅'

/**
 * The state one run is in, as the panel should say it.
 * @param run - the projected run.
 * @returns the status to draw.
 */
function displayStatus(run: RunView): ReturnType<typeof displayRunStatus> {
  // The projection derives the same answer, but reading the tasks keeps the
  // panel and the host page on one rule rather than two implementations.
  return displayRunStatus(run.status, run.tasks)
}

/**
 * The panel body.
 * @param props - Session projection seat and this bundle's translator.
 * @returns the run list, or the empty state when the Session has no runs.
 */
export function SopPanel({ useProjection, t, sessionId, openAside }: SopPanelProps) {
  const view = readSopView(useProjection('sop'))
  const runs = view === undefined ? [] : [...view.runs].reverse()
  const live = runs.some(run => run.status === 'running')
  const now = useNow(live)
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({})
  const [selected, setSelected] = useState<Readonly<Record<string, string | undefined>>>({})

  if (runs.length === 0) {
    return (
      <div className="dsh-sop-root">
        <p className="dsh-sop-empty">{t('panel.empty')}</p>
        <p className="dsh-sop-emptyHint">{t('panel.emptyHint')}</p>
        <p className="dsh-sop-emptyExample">{t('panel.emptyExample')}</p>
      </div>
    )
  }

  return (
    <div className="dsh-sop-root">
      <ul className="dsh-sop-runs">
        {runs.map((run, index) => {
          const expanded = toggled[run.runId] ?? index === 0
          const done = run.tasks.filter(task => task.status === 'done' || task.status === 'awaiting_human').length
          const status = displayStatus(run)
          return (
            <li key={run.runId} className="dsh-sop-run">
              <button
                type="button"
                className="dsh-sop-runHeader"
                aria-expanded={expanded}
                title={fill(t('run.label'), {
                  template: `${run.templateId} v${run.templateVersion}`,
                  status: t(`run.status.${status}`),
                })}
                onClick={() => {
                  setToggled(previous => ({ ...previous, [run.runId]: !expanded }))
                }}
              >
                <span className="dsh-sop-chevron" aria-hidden>{expanded ? '▾' : '▸'}</span>
                <span className="dsh-sop-runTitle">
                  {run.templateId}
                  {' '}
                  <span className="dsh-sop-duration dsh-sop-mono">{fill(t('run.version'), { version: run.templateVersion })}</span>
                  {run.resumedFrom === undefined
                    ? null
                    : (
                      <span className="dsh-sop-tag" title={t('runs.resumedFromHint')}>
                        {fill(t('panel.resumedFrom'), { run: run.resumedFrom })}
                      </span>
                    )}
                </span>
                <span className="dsh-sop-runMeta">
                  <span className="dsh-sop-status" data-status={status}>
                    <StatusMark status={status} />
                    {t(`run.status.${status}`)}
                  </span>
                  <span className="dsh-sop-mono">{fill(t('run.progress'), { done, total: run.tasks.length })}</span>
                  <span className="dsh-sop-duration dsh-sop-mono">
                    {elapsed(t, run.startedAt, run.endedAt, run.status === 'running', now)}
                  </span>
                </span>
              </button>
              {expanded
                ? (
                  <>
                    <DagGraph
                      tasks={panelGraph(run, t, now)}
                      t={t}
                      groups={instanceGroups(run.instances, run.tasks, t)}
                      exportName={run.runId}
                      selected={selected[run.runId]}
                      onSelect={id => { setSelected(previous => ({ ...previous, [run.runId]: id })) }}
                      compact
                    />
                    {(run.gates ?? []).map(gate => (
                      <p key={gate.taskId} className="dsh-sop-gate">
                        <StatusMark status="awaiting_human" />
                        <span className="dsh-sop-gateText">{t('task.gateOpen')}</span>
                        <span className="dsh-sop-gateTargets">
                          {t('task.gateTargets')}: {gate.targets.join(', ')}
                        </span>
                      </p>
                    ))}
                    <ul className="dsh-sop-tasks">
                      {run.tasks.map(task => (
                        <TaskRow
                          key={task.id}
                          task={task}
                          t={t}
                          now={now}
                          onOpenAside={task.childSessionId === undefined
                            ? undefined
                            : () => { openAside(task.childSessionId as string, sessionId) }}
                        />
                      ))}
                    </ul>
                  </>
                )
                : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * Turn one projected run into graph nodes.
 * @param run - the projected run.
 * @param t - translator.
 * @param now - current epoch milliseconds, so a running node's elapsed time ticks.
 * @returns nodes with their edges, a subtitle naming the provider, and the node's span.
 */
export function panelGraph(run: RunView, t: Translate, now: number): DagGraphTask[] {
  return run.tasks.map(task => {
    // The state line already names the status, so the second line only adds what
    // it cannot say: the attempt this node is on, or that its output was carried.
    const subtitle = (task.attempts ?? 1) > 1
      ? fill(t('task.attemptCountInferred'), { n: task.attempts ?? 1 })
      : task.restored === true
        ? t('task.restored')
        : task.agent ?? (task.error === undefined ? undefined : t('task.status.failed'))
    const duration = task.startedAt === undefined
      ? undefined
      : elapsed(t, task.startedAt, task.endedAt, task.status === 'in_progress', now)
    return {
      id: task.id,
      title: task.id,
      status: task.status,
      dependsOn: task.dependsOn,
      ...subtitle === undefined ? {} : { subtitle },
      ...duration === undefined ? {} : { duration },
      detail: task.error ?? task.output,
      instruction: task.title,
      ...task.round === undefined ? {} : { round: task.round },
      ...task.owner === undefined ? {} : { owner: task.owner },
    }
  })
}

function TaskRow({ task, t, now, onOpenAside }: {
  task: TaskView
  t: Translate
  now: number
  /** Absent when the task recorded no child Session to open. */
  onOpenAside: (() => void) | undefined
}) {
  const duration = task.startedAt === undefined
    ? UNKNOWN_DURATION
    : elapsed(t, task.startedAt, task.endedAt, task.status === 'in_progress', now)
  const label = task.title ?? task.id
  return (
    <li className="dsh-sop-task" data-status={task.status}>
      <span className="dsh-sop-taskIcon" role="img" aria-label={t(`task.status.${task.status}`)}>
        <StatusMark status={task.status} />
      </span>
      <span className="dsh-sop-taskTitle" title={label}>{label}</span>
      {(task.round ?? 1) > 1
        ? <span className="dsh-sop-tag">{fill(t('task.round'), { n: task.round ?? 1 })}</span>
        : null}
      {(task.attempts ?? 1) > 1
        ? <span className="dsh-sop-tag">{fill(t('task.attemptCountInferred'), { n: task.attempts ?? 1 })}</span>
        : null}
      {task.instance === undefined
        ? null
        : <span className="dsh-sop-tag" title={fill(t('task.instancePath'), { path: task.instance })}>{task.instance}</span>}
      {task.human === true
        ? <span className="dsh-sop-tag" title={t('task.gateOpen')}>{t('task.gate')}</span>
        : null}
      {task.restored === true
        ? <span className="dsh-sop-tag" title={t('task.restoredHint')}>{t('task.restored')}</span>
        : null}
      {onOpenAside === undefined
        ? <span className="dsh-sop-duration dsh-sop-mono">{duration}</span>
        : (
          <span className="dsh-sop-taskActions">
            <span className="dsh-sop-duration dsh-sop-mono">{duration}</span>
            {/* The panel is itself a tab of this Session's right sidebar, so this
                opens the child's conversation in a second pane beside the graph
                rather than navigating away from the run. An icon rather than a
                label: the column is narrow and the task title needs the room. */}
            <button
              type="button"
              className="dsh-sop-taskAside"
              aria-label={t('panel.openAside')}
              title={t('panel.openAsideHint')}
              onClick={onOpenAside}
            >
              <IconCompareSplitOutlineRegular size={13} aria-hidden />
            </button>
          </span>
        )}
      {task.error === undefined ? null : <p className="dsh-sop-error">{task.error}</p>}
      {task.output === undefined ? null : (
        <details className="dsh-sop-output">
          <summary>{t('task.output')}</summary>
          <pre>{task.output}</pre>
        </details>
      )}
    </li>
  )
}

/** Re-render every second only while a run is in flight. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [live])
  return now
}
