/**
 * Sessions tab: the child Sessions every run on this host produced, grouped by
 * the Workspace they ran in.
 *
 * Every pipeline task runs as a subagent child Session, and the workspace
 * sidebar hides those by origin. The run catalogue is the one place that knows
 * which task and attempt each Session belongs to, so this tab projects the
 * catalogue into a Session index: one row per container or task attempt, each
 * one opening its full conversation in the main column.
 * @module dsh-pipeline/client/SessionsView
 */

import { Fragment, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { fetchRuns } from './catalog.ts'
import type {
  ObservableSnapshotLike,
  SessionListLike,
  Translate,
  WorkspaceSnapshotLike,
} from './contract.ts'
import { fill } from './locales.ts'
import { groupSessions, pipelineSessions } from './session-rows.ts'
import type { SessionGroup, SessionGroupSources } from './session-rows.ts'
import type { IndexedRunView } from './wire.ts'
import { EmptyState, Notice, PageFrame, StatusMark, runStatusLabel, when } from './ui.tsx'

/** Props of the sessions tab. */
export interface SessionsViewProps {
  t: Translate
  locale: string | undefined
  /** Open one Session's full conversation in the main column. */
  openSession: (sessionId: string) => void
  /** Live Session list, when the composition has the Session service. */
  sessionList?: (() => ObservableSnapshotLike<SessionListLike> | undefined) | undefined
  /** Live Workspace projection, when the composition has the Workspace service. */
  workspaceList?: (() => ObservableSnapshotLike<WorkspaceSnapshotLike> | undefined) | undefined
}

/** Loaded catalogue state. */
type CatalogState =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; runs: IndexedRunView[] }

/** An empty Session list for compositions without the Session service. */
const NO_SESSIONS: SessionListLike = { ids: [], byId: {} }

/** An empty Workspace projection for compositions without the Workspace service. */
const NO_WORKSPACES: WorkspaceSnapshotLike = { items: [] }

/**
 * Subscribe to a projection a service owns, or to nothing when it is absent.
 *
 * The fallback snapshot is a module constant, so `useSyncExternalStore` sees a
 * stable value in a composition that has no Session or Workspace service.
 * @param source - resolves the projection at render time; absent without the service.
 * @param empty - the snapshot to read when there is no projection.
 * @returns the live snapshot.
 */
function useProjection<T>(source: (() => ObservableSnapshotLike<T> | undefined) | undefined, empty: T): T {
  const store = source?.()
  const subscribe = useCallback(
    (listener: () => void) => store === undefined ? () => undefined : store.subscribe(listener),
    [store],
  )
  const getSnapshot = useCallback(() => store === undefined ? empty : store.getSnapshot(), [store, empty])
  return useSyncExternalStore(subscribe, getSnapshot)
}

/**
 * The sessions tab.
 * @param props - translator, locale, the Session opener, and the projection sources.
 * @returns the grouped Session index.
 */
export function SessionsView({ t, locale, openSession, sessionList, workspaceList }: SessionsViewProps) {
  const [state, setState] = useState<CatalogState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')

  const load = useCallback(async (initial: boolean) => {
    if (!initial) setRefreshing(true)
    try {
      setState({ status: 'ready', runs: await fetchRuns() })
    } catch (error: unknown) {
      setState(previous => previous.status === 'ready' ? previous : {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (!initial) setRefreshing(false)
    }
  }, [])

  useEffect(() => { void load(true) }, [load])

  const sessions = useProjection(sessionList, NO_SESSIONS)
  const workspaces = useProjection(workspaceList, NO_WORKSPACES)

  const workspaceTitles = useMemo(() => {
    const titles = new Map<string, string>()
    for (const workspace of workspaces.items) titles.set(workspace.path, workspace.title)
    return titles
  }, [workspaces])

  const sources = useMemo<SessionGroupSources>(() => ({
    cwdOf: (sessionId: string) => sessions.byId[sessionId]?.cwd,
    workspaceTitleOf: (path: string) => workspaceTitles.get(path),
    fallbackTitle: t('sessions.unknownWorkspace'),
  }), [sessions, workspaceTitles, t])

  const runs = state.status === 'ready' ? state.runs : []
  const rows = useMemo(() => pipelineSessions(runs), [runs])

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (keyword === '') return rows
    return rows.filter(row => [
      row.sessionId,
      row.runId,
      row.templateName,
      row.taskId ?? '',
      row.taskTitle ?? '',
    ].some(value => value.toLowerCase().includes(keyword)))
  }, [rows, query])

  const groups = useMemo(() => groupSessions(visible, sources), [visible, sources])

  return (
    <PageFrame foot={t('sessions.foot')}>
      <div className="dsh-pipeline-toolbar">
        <label className="dsh-pipeline-search">
          <IconSearchOutlineRegular size={14} aria-hidden />
          <input
            type="search"
            value={query}
            placeholder={t('sessions.searchPlaceholder')}
            aria-label={t('sessions.search')}
            onChange={event => { setQuery(event.target.value) }}
          />
        </label>
        <span className="dsh-pipeline-toolbarSpacer" />
        {state.status === 'ready' ? <span className="dsh-pipeline-pageCount">{fill(t('sessions.count'), { n: rows.length })}</span> : null}
        <button type="button" className="dsh-pipeline-refresh" disabled={refreshing} onClick={() => { void load(false) }}>
          {refreshing ? t('workflows.refreshing') : t('workflows.refresh')}
        </button>
      </div>

      {state.status === 'loading' ? <p className="dsh-pipeline-pageNote">{t('workflows.loading')}</p> : null}
      {state.status === 'failed'
        ? <Notice message={`${t('workflows.failed')} ${state.message}`} onRetry={() => { void load(false) }} retryLabel={t('workflows.retry')} />
        : null}
      {state.status === 'ready' && rows.length === 0
        ? <EmptyState title={t('sessions.empty')} hint={t('sessions.emptyHint')} />
        : null}
      {state.status === 'ready' && rows.length > 0 && groups.length === 0
        ? <EmptyState title={t('sessions.empty')} />
        : null}

      {groups.length === 0 ? null : (
        <div className="dsh-pipeline-tableWrap">
          <table className="dsh-pipeline-table">
            <thead>
              <tr>
                <th scope="col">{t('sessions.colStatus')}</th>
                <th scope="col">{t('sessions.colSession')}</th>
                <th scope="col">{t('sessions.colTask')}</th>
                <th scope="col">{t('sessions.colRun')}</th>
                <th scope="col">{t('sessions.colStarted')}</th>
                <th scope="col">{t('sessions.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(group => (
                <SessionGroupRows
                  key={group.key}
                  group={group}
                  t={t}
                  locale={locale}
                  onOpen={openSession}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </PageFrame>
  )
}

/** One Workspace's heading and its rows. */
function SessionGroupRows({ group, t, locale, onOpen }: {
  group: SessionGroup
  t: Translate
  locale: string | undefined
  onOpen: (sessionId: string) => void
}) {
  return (
    <Fragment>
      <tr className="dsh-pipeline-sessionGroup">
        <th scope="colgroup" colSpan={6}>
          <span className="dsh-pipeline-sessionGroupHead">
            <span className="dsh-pipeline-strong">{group.title}</span>
            {group.path === undefined
              ? null
              : <span className="dsh-pipeline-mono dsh-pipeline-sessionGroupPath" title={group.path}>{group.path}</span>}
            <span className="dsh-pipeline-pageCount">{fill(t('sessions.groupCount'), { n: group.rows.length })}</span>
          </span>
        </th>
      </tr>
      {group.rows.map(row => {
        const status = row.taskStatus ?? row.runDisplayStatus
        const statusLabel = row.taskStatus === undefined
          ? runStatusLabel(t, row.runDisplayStatus)
          : t(`task.status.${row.taskStatus}`)
        return (
          <tr key={row.sessionId}>
            <td data-label={t('sessions.colStatus')}>
              <span className="dsh-pipeline-status" data-status={status}>
                <StatusMark status={status} />
                {statusLabel}
              </span>
            </td>
            <td data-label={t('sessions.colSession')}>
              <button
                type="button"
                className="dsh-pipeline-link dsh-pipeline-linkInline dsh-pipeline-mono dsh-pipeline-sessionId"
                title={t('sessions.openHint')}
                onClick={() => { onOpen(row.sessionId) }}
              >
                {row.sessionId}
              </button>
            </td>
            <td data-label={t('sessions.colTask')}>
              {row.taskId === undefined
                ? <span className="dsh-pipeline-sessionMuted">{t('sessions.container')}</span>
                : (
                  <span className="dsh-pipeline-cellBlock">
                    <span>{row.taskTitle ?? row.taskId}</span>
                    <span className="dsh-pipeline-sessionMeta">
                      <span className="dsh-pipeline-mono">{row.taskId}</span>
                      {row.attempt === undefined
                        ? null
                        : <span className="dsh-pipeline-tag">{fill(t('sessions.attempt'), { n: row.attempt })}</span>}
                    </span>
                  </span>
                )}
            </td>
            <td data-label={t('sessions.colRun')}>
              <span className="dsh-pipeline-cellBlock">
                <span className="dsh-pipeline-mono dsh-pipeline-runId">{row.runId}</span>
                <span className="dsh-pipeline-sessionMuted">{row.templateName}</span>
              </span>
            </td>
            <td className="dsh-pipeline-cellText" data-label={t('sessions.colStarted')}>
              {row.startedAt === undefined ? '—' : when(row.startedAt, locale)}
            </td>
            <td data-label={t('sessions.colActions')}>
              <button type="button" className="dsh-pipeline-refresh" onClick={() => { onOpen(row.sessionId) }}>
                {t('sessions.open')}
              </button>
            </td>
          </tr>
        )
      })}
    </Fragment>
  )
}
