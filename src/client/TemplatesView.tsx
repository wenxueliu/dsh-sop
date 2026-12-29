/**
 * Template catalog tab: every versioned DAG template on this host.
 *
 * A template is a named, versioned node graph. The index states one line per
 * template — its current issue, how many nodes and levels the graph has —
 * and opening a row draws that version as a sheet.
 * @module dsh-sop/client/TemplatesView
 */

import { useCallback, useEffect, useState } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import { IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { fetchTemplateDetail, fetchTemplates, openTemplateFile, saveTemplateVersion } from './catalog.ts'
import type { Translate } from './contract.ts'
import { ConfigView } from './ConfigView.tsx'
import { DagGraph } from './DagGraph.tsx'
import { DiffView } from './DiffView.tsx'
import { fill } from './locales.ts'
import { definitionKey, definitionMapOf, graphLevels, incomingByNode, templateVersionDagTasks } from './template-graph.ts'
import type {
  IndexedRunView,
  NodeDefinitionView,
  TemplateGraphNodeView,
  TemplateGraphView,
  TemplateNodeConfigView,
  TemplateSummaryView,
  TemplateVersionView,
} from './wire.ts'
import { EmptyState, Notice, PageFrame, StatusMark, elapsed, levelsOf, ordinal, progressOf, runStatusLabel, when } from './ui.tsx'

/** Props of the templates tab. */
export interface TemplatesViewProps {
  t: Translate
  locale: string | undefined
  /** Open one run's detail. */
  openRun: (runId: string) => void
  /** Open the session that owns a run. */
  openSession: (sessionId: string) => void
  /** Template to open directly, when navigation arrived from a run. */
  initialTemplateId?: string | undefined
}

/** Loaded catalog state. */
type CatalogState =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; templates: TemplateSummaryView[] }

/**
 * The template tab.
 * @param props - translator, locale, and navigation callbacks.
 * @returns the index or, once a template is selected, its sheet.
 */
export function TemplatesView({ t, locale, openRun, openSession, initialTemplateId }: TemplatesViewProps) {
  const [state, setState] = useState<CatalogState>({ status: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [selected, setSelected] = useState<string | undefined>(initialTemplateId)

  // A later navigation (another run, another template) must move an already
  // mounted view, not only the first one.
  useEffect(() => { setSelected(initialTemplateId) }, [initialTemplateId])

  const load = useCallback(async (initial: boolean, search: string, archived: boolean) => {
    if (!initial) setRefreshing(true)
    try {
      setState({ status: 'ready', templates: await fetchTemplates({ query: search, includeArchived: archived }) })
    } catch (error: unknown) {
      setState(previous => previous.status === 'ready' ? previous : {
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (!initial) setRefreshing(false)
    }
  }, [])

  // The search box and the archive toggle are Host filters, so the read carries
  // them. The debounce keeps a keystroke from being one request, but the first
  // read — and every toggle — must be immediate, so the page is never stuck on
  // "loading" waiting for a timer that has nothing to coalesce.
  useEffect(() => {
    const immediate = query === ''
    if (immediate) {
      void load(true, query, showArchived)
      return undefined
    }
    const timer = setTimeout(() => { void load(true, query, showArchived) }, 250)
    return () => { clearTimeout(timer) }
  }, [load, query, showArchived])

  const templates = state.status === 'ready' ? state.templates : []

  if (selected !== undefined) {
    return (
      <TemplateDetailView
        t={t}
        locale={locale}
        templateId={selected}
        onBack={() => { setSelected(undefined) }}
        openRun={openRun}
        openSession={openSession}
      />
    )
  }

  return (
    <PageFrame foot={t('sops.readOnly')}>
      <div className="dsh-sop-toolbar">
        <label className="dsh-sop-search">
          <IconSearchOutlineRegular size={14} aria-hidden />
          <input
            type="search"
            value={query}
            placeholder={t('templates.searchPlaceholder')}
            aria-label={t('templates.search')}
            onChange={event => { setQuery(event.target.value) }}
          />
        </label>
        <label className="dsh-sop-toggle">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={event => { setShowArchived(event.target.checked) }}
          />
          {t('templates.showArchived')}
        </label>
        <span className="dsh-sop-toolbarSpacer" />
        {state.status === 'ready' ? <span className="dsh-sop-pageCount">{fill(t('templates.count'), { n: templates.length })}</span> : null}
        <button type="button" className="dsh-sop-refresh" disabled={refreshing} onClick={() => { void load(false, query, showArchived) }}>
          {refreshing ? t('sops.refreshing') : t('sops.refresh')}
        </button>
      </div>

      {state.status === 'loading' ? <p className="dsh-sop-pageNote">{t('sops.loading')}</p> : null}
      {state.status === 'failed'
        ? <Notice message={`${t('sops.failed')} ${state.message}`} onRetry={() => { void load(false, query, showArchived) }} retryLabel={t('sops.retry')} />
        : null}
      {state.status === 'ready' && templates.length === 0
        ? query !== '' || showArchived
          ? <EmptyState title={t('templates.noMatch')} hint={t('templates.noMatchHint')} />
          : <EmptyState title={t('templates.empty')} hint={t('templates.emptyHint')} />
        : null}

      {templates.length === 0 ? null : (
        <div className="dsh-sop-tableWrap">
          <table className="dsh-sop-table dsh-sop-index">
            <thead>
              <tr>
                <th scope="col" className="dsh-sop-indexNo">{t('templates.colSheet')}</th>
                <th scope="col">{t('templates.colTemplate')}</th>
                <th scope="col" className="dsh-sop-colNum">{t('templates.colCurrent')}</th>
                <th scope="col" className="dsh-sop-colNum">{t('templates.colNodes')}</th>
                <th scope="col" className="dsh-sop-colNum">{t('templates.colLevels')}</th>
              </tr>
            </thead>
            <tbody>
              {templates.map((template, index) => {
                const version = template.versions.find(item => item.version === template.currentVersion)
                  ?? template.versions[template.versions.length - 1]
                const graph = version?.graph
                const tasks = version?.tasks ?? []
                const nodeCount = graph?.nodes.length ?? tasks.length
                return (
                  <tr key={template.id}>
                    <td className="dsh-sop-indexNo dsh-sop-mono">{ordinal(index)}</td>
                    <td>
                      <button type="button" className="dsh-sop-link dsh-sop-cellBlock dsh-sop-cardBody" onClick={() => { setSelected(template.id) }}>
                        <span className="dsh-sop-rowTitle">
                          <span className="dsh-sop-strong">{template.name}</span>
                          {template.archived === true
                            ? <span className="dsh-sop-cardBadge dsh-sop-cardBadge--archived">{t('templates.archived')}</span>
                            : null}
                        </span>
                        <span className="dsh-sop-cardText">{template.description ?? t('templates.noDescription')}</span>
                        <span className="dsh-sop-mono dsh-sop-cardId">{template.id}</span>
                      </button>
                    </td>
                    <td className="dsh-sop-mono dsh-sop-colNum">{fill(t('templates.version'), { version: template.currentVersion })}</td>
                    <td className="dsh-sop-mono dsh-sop-colNum">{nodeCount}</td>
                    <td className="dsh-sop-mono dsh-sop-colNum">{graph === undefined ? levelsOf(tasks) : graphLevels(graph)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </PageFrame>
  )
}

/** Props of the template detail view. */
export interface TemplateDetailViewProps {
  t: Translate
  locale: string | undefined
  templateId: string
  onBack: () => void
  openRun: (runId: string) => void
  openSession: (sessionId: string) => void
}

/** Loaded detail state. */
type DetailState =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | {
    status: 'ready'
    template: TemplateSummaryView
    runs: IndexedRunView[]
    defaultProvider: string
    maxTaskAttempts: number
    maxRetryBackoffMs: number
    /** Whether the Host can open the YAML file with a native application. */
    canOpenFile: boolean
  }

/**
 * One template: its title block, version picker, the sheet (graph, config or
 * changes), the node table and its runs.
 * @param props - template id and navigation callbacks.
 * @returns the detail view.
 */
function TemplateDetailView({ t, locale, templateId, onBack, openRun, openSession }: TemplateDetailViewProps) {
  const [state, setState] = useState<DetailState>({ status: 'loading' })
  const [version, setVersion] = useState<number | undefined>(undefined)
  const [view, setView] = useState<'graph' | 'config' | 'diff'>('graph')
  const [now, setNow] = useState(() => Date.now())
  const [fileNote, setFileNote] = useState<string | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    fetchTemplateDetail(templateId, controller.signal)
      .then(detail => {
        setState({
          status: 'ready',
          template: detail.template,
          runs: detail.runs,
          defaultProvider: detail.defaults.defaultProvider,
          maxTaskAttempts: detail.defaults.maxTaskAttempts,
          maxRetryBackoffMs: detail.defaults.maxRetryBackoffMs,
          canOpenFile: detail.defaults.canOpenFile,
        })
        setVersion(undefined)
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) })
      })
    return () => { controller.abort() }
  }, [templateId])

  const live = state.status === 'ready' && state.runs.some(run => run.status === 'running')
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [live])

  if (state.status === 'loading') {
    return (
      <PageFrame title={t('sops.loading')} actions={<button type="button" className="dsh-sop-refresh" onClick={onBack}>{t('templates.back')}</button>}>
        <p className="dsh-sop-pageNote">{t('sops.loading')}</p>
      </PageFrame>
    )
  }
  if (state.status === 'failed') {
    return (
      <PageFrame title={t('templates.notFound')} actions={<button type="button" className="dsh-sop-refresh" onClick={onBack}>{t('templates.back')}</button>}>
        <Notice message={state.message} />
      </PageFrame>
    )
  }

  const { template, runs, defaultProvider, maxTaskAttempts, maxRetryBackoffMs, canOpenFile } = state
  const current = version ?? template.currentVersion
  const selectedVersion = template.versions.find(item => item.version === current)
    ?? template.versions[template.versions.length - 1]
  const graph = selectedVersion?.graph
  const definitionMap = definitionMapOf(selectedVersion)
  const graphNodes = templateVersionDagTasks(selectedVersion, t)
  const nodeCount = graph?.nodes.length ?? selectedVersion?.tasks.length ?? 0
  const edgeCount = graph?.edges.length ?? 0

  const openFile = async (mode: 'edit' | 'reveal') => {
    setFileNote(undefined)
    try {
      await openTemplateFile(template.id, mode)
    } catch (error: unknown) {
      setFileNote(error instanceof Error ? error.message : String(error))
    }
  }
  const copyPath = () => {
    if (template.file === undefined) return
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (clipboard === undefined) return
    void clipboard.writeText(template.file).then(() => {
      setFileNote(t('templates.pathCopied'))
    }).catch(() => undefined)
  }
  const saveVersion = async (document: string) => {
    const saved = await saveTemplateVersion(template.id, document)
    setState(previous => previous.status === 'ready' ? { ...previous, template: saved } : previous)
    setVersion(saved.currentVersion)
    return saved
  }

  return (
    <PageFrame
      title={template.name}
      subtitle={template.description ?? t('templates.noDescription')}
      actions={(
        <button type="button" className="dsh-sop-refresh" onClick={onBack}>{t('templates.back')}</button>
      )}
      foot={t('sops.readOnly')}
    >
      <dl className="dsh-sop-facts dsh-sop-titleBlock">
        <div>
          <dt>ID</dt>
          <dd className="dsh-sop-mono">{template.id}</dd>
        </div>
        {template.file === undefined ? null : (
          <div className="dsh-sop-fileFact">
            <dt>{t('templates.file')}</dt>
            <dd>
              <span className="dsh-sop-mono dsh-sop-filePath">{template.file}</span>
              <span className="dsh-sop-fileActions">
                <button type="button" className="dsh-sop-refresh" onClick={copyPath}>
                  {t('templates.copyPath')}
                </button>
                {canOpenFile
                  ? (
                    <>
                      <button type="button" className="dsh-sop-refresh" onClick={() => { void openFile('edit') }}>
                        {t('templates.openFile')}
                      </button>
                      <button type="button" className="dsh-sop-refresh" onClick={() => { void openFile('reveal') }}>
                        {t('templates.revealFile')}
                      </button>
                    </>
                  )
                  : null}
              </span>
              {fileNote === undefined ? null : <span className="dsh-sop-fileNote" role="status">{fileNote}</span>}
            </dd>
          </div>
        )}
        <div>
          <dt>{t('templates.versions')}</dt>
          <dd>
            <span className="dsh-sop-versionPicker">
              {template.versions.map(item => (
                <button
                  key={item.version}
                  type="button"
                  className="dsh-sop-versionChip"
                  aria-pressed={item.version === current}
                  title={fill(t('templates.viewVersion'), { version: item.version })}
                  onClick={() => { setVersion(item.version) }}
                >
                  {fill(t('templates.version'), { version: item.version })}
                </button>
              ))}
            </span>
          </dd>
        </div>
        <div>
          <dt>{t('templates.nodeTitle')}</dt>
          <dd className="dsh-sop-mono">{nodeCount}</dd>
        </div>
        <div>
          <dt>{t('templates.edgeTitle')}</dt>
          <dd className="dsh-sop-mono">{edgeCount}</dd>
        </div>
        <div>
          <dt>{t('templates.colLevels')}</dt>
          <dd className="dsh-sop-mono">{graph === undefined ? levelsOf(selectedVersion?.tasks ?? []) : graphLevels(graph)}</dd>
        </div>
        {graph === undefined
          ? null
          : (
            <div>
              <dt>{t('templates.definitionTitle')}</dt>
              <dd className="dsh-sop-mono">{selectedVersion?.definitions?.length ?? 0}</dd>
            </div>
          )}
        <div>
          <dt>{t('templates.runsTitle')}</dt>
          <dd className="dsh-sop-mono">{runs.length}</dd>
        </div>
      </dl>

      <nav className="dsh-sop-tabs dsh-sop-inlineTabs" aria-label={template.name} role="tablist">
        <button
          type="button"
          className="dsh-sop-tab"
          role="tab"
          aria-selected={view === 'graph'}
          onClick={() => { setView('graph') }}
        >
          {t('templates.graphTitle')}
        </button>
        <button
          type="button"
          className="dsh-sop-tab"
          role="tab"
          aria-selected={view === 'config'}
          onClick={() => { setView('config') }}
        >
          {t('config.tab')}
        </button>
        <button
          type="button"
          className="dsh-sop-tab"
          role="tab"
          aria-selected={view === 'diff'}
          onClick={() => { setView('diff') }}
        >
          {t('diff.tab')}
        </button>
      </nav>

      {view === 'graph'
        ? (
          <DagGraph
            tasks={graphNodes}
            t={t}
            exportName={`${template.id}-v${String(current)}`}
            note={<span className="dsh-sop-dagNote">{t('templates.graphHint')}</span>}
          />
        )
        : view === 'config'
          ? (
            <ConfigView
              t={t}
              template={template}
              version={selectedVersion}
              defaultProvider={defaultProvider}
              maxTaskAttempts={maxTaskAttempts}
              maxRetryBackoffMs={maxRetryBackoffMs}
              onSave={saveVersion}
            />
          )
          : <DiffView t={t} versions={template.versions} current={current} />}

      {graph === undefined
        ? <LegacyTaskSection t={t} tasks={selectedVersion?.tasks ?? []} />
        : (
          <>
            <NodeSection t={t} graph={graph} definitions={definitionMap} />
            <EdgeSection t={t} graph={graph} />
            <DefinitionSection t={t} definitions={selectedVersion?.definitions ?? []} />
          </>
        )}

      <section className="dsh-sop-section">
        <header className="dsh-sop-sectionHead">
          <h2 className="dsh-sop-sectionTitle">{t('templates.runsTitle')}</h2>
        </header>
        {runs.length === 0
          ? <EmptyState title={t('templates.noRuns')} />
          : (
            <div className="dsh-sop-tableWrap">
              <table className="dsh-sop-table">
                <thead>
                  <tr>
                    <th scope="col">{t('runs.colName')}</th>
                    <th scope="col">{t('runs.colStatus')}</th>
                    <th scope="col">{t('runs.colProgress')}</th>
                    <th scope="col">{t('runs.colStarted')}</th>
                    <th scope="col">{t('runs.colDuration')}</th>
                    <th scope="col">{t('runs.colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map(run => {
                    const { done, total } = progressOf(run)
                    return (
                      <tr key={run.runId}>
                        <td data-label={t('runs.colName')}>
                          <button type="button" className="dsh-sop-link" onClick={() => { openRun(run.runId) }}>
                            <span className="dsh-sop-mono">{run.runId}</span>
                            <span className="dsh-sop-tag">{fill(t('templates.version'), { version: run.templateVersion })}</span>
                          </button>
                        </td>
                        <td data-label={t('runs.colStatus')}>
                          <span className="dsh-sop-status" data-status={run.status}>
                            <StatusMark status={run.status} />
                            {runStatusLabel(t, run.status)}
                          </span>
                        </td>
                        <td className="dsh-sop-mono" data-label={t('runs.colProgress')}>{fill(t('run.progress'), { done, total })}</td>
                        <td className="dsh-sop-cellText" data-label={t('runs.colStarted')}>{when(run.startedAt, locale)}</td>
                        <td className="dsh-sop-mono" data-label={t('runs.colDuration')}>{elapsed(t, run.startedAt, run.endedAt, run.status === 'running', now)}</td>
                        <td data-label={t('runs.colActions')}>
                          <button type="button" className="dsh-sop-refresh" onClick={() => { openSession(run.sessionId) }}>
                            {t('runs.openSession')}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </PageFrame>
  )
}

/** One node's authored configuration as compact tags. */
function configTags(node: TemplateGraphNodeView, t: Translate): string[] {
  const config: TemplateNodeConfigView | undefined = node.config
  if (config === undefined) return []
  const tags: string[] = []
  if (config.human === true) tags.push(t('templates.nodeHumanGate'))
  if (config.retry?.maxAttempts !== undefined) {
    tags.push(fill(t('templates.nodeRetry'), { n: config.retry.maxAttempts }))
  }
  for (const [name, value] of [
    ['provider', config.provider],
    ['agent', config.agent],
    ['model', config.model],
    ['reasoning_effort', config.reasoningEffort],
    ['max_tokens', config.maxTokens],
    ['agent_preset', config.agentPreset],
    ['repair_budget', config.repairBudget],
    ['check_parallelism', config.checkParallelism],
    ['check_timeout_ms', config.checkTimeoutMs],
  ] as const) {
    if (value !== undefined) tags.push(`${name}=${String(value)}`)
  }
  if (config.failureRoutes !== undefined && config.failureRoutes.length > 0) {
    tags.push(`failure_routes=${config.failureRoutes.map(route => route.id).join(',')}`)
  }
  return tags
}

/** One node's authored configuration cell. */
function NodeConfigCell({ node, t }: { node: TemplateGraphNodeView; t: Translate }) {
  const tags = configTags(node, t)
  return tags.length === 0
    ? <span className="dsh-sop-configUnset">∅</span>
    : (
      <span className="dsh-sop-reference">
        {tags.map(tag => <span key={tag} className="dsh-sop-tag">{tag}</span>)}
      </span>
    )
}

/** The authored graph nodes, without run state. */
function NodeSection({
  t,
  graph,
  definitions,
}: {
  t: Translate
  graph: TemplateGraphView
  definitions: ReadonlyMap<string, NodeDefinitionView>
}) {
  const incoming = incomingByNode(graph)
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{t('templates.nodeTitle')}</h2>
      </header>
      <div className="dsh-sop-tableWrap">
        <table className="dsh-sop-table">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">{t('templates.nodeDefinition')}</th>
              <th scope="col">{t('templates.nodeKind')}</th>
              <th scope="col">{t('templates.nodeUpstream')}</th>
              <th scope="col">{t('templates.nodeConfig')}</th>
            </tr>
          </thead>
          <tbody>
            {graph.nodes.map(node => {
              const definition = definitions.get(definitionKey(node.definition))
              const upstream = incoming.get(node.id) ?? []
              return (
                <tr key={node.id}>
                  <td className="dsh-sop-mono" data-label="ID">{node.id}</td>
                  <td className="dsh-sop-mono dsh-sop-cellText" data-label={t('templates.nodeDefinition')}>
                    {node.definition.id}@{String(node.definition.version)}
                  </td>
                  <td className="dsh-sop-cellText" data-label={t('templates.nodeKind')}>
                    {definition === undefined
                      ? (
                        <span className="dsh-sop-tag">
                          {fill(t('templates.definitionMissing'), {
                            id: node.definition.id,
                            version: node.definition.version,
                          })}
                        </span>
                      )
                      : t(`templates.kind.${definition.spec.kind}`)}
                  </td>
                  <td className="dsh-sop-mono" data-label={t('templates.nodeUpstream')}>
                    {upstream.length === 0 ? '∅' : upstream.join(', ')}
                  </td>
                  <td className="dsh-sop-cellText" data-label={t('templates.nodeConfig')}>
                    <NodeConfigCell node={node} t={t} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** One edge's activation rule, in the page's words. */
function activationText(edge: TemplateGraphView['edges'][number], t: Translate): string {
  const parts: string[] = []
  const outcomes = edge.activation?.outcomes ?? []
  const routes = edge.activation?.routes ?? []
  if (outcomes.length > 0) parts.push(fill(t('templates.edgeOutcomes'), { value: outcomes.join(', ') }))
  if (routes.length > 0) parts.push(fill(t('templates.edgeRoutes'), { value: routes.join(', ') }))
  return parts.length === 0 ? t('templates.edgeDefaultActivation') : parts.join(' · ')
}

/** The authored edges between graph nodes. */
function EdgeSection({ t, graph }: { t: Translate; graph: TemplateGraphView }) {
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{t('templates.edgeTitle')}</h2>
      </header>
      {graph.edges.length === 0
        ? <p className="dsh-sop-pageNote">{t('dag.empty')}</p>
        : (
          <div className="dsh-sop-tableWrap">
            <table className="dsh-sop-table">
              <thead>
                <tr>
                  <th scope="col">{t('templates.edgeFrom')}</th>
                  <th scope="col">{t('templates.edgeTo')}</th>
                  <th scope="col">{t('templates.edgeActivation')}</th>
                  <th scope="col">{t('templates.edgeBindings')}</th>
                </tr>
              </thead>
              <tbody>
                {graph.edges.map((edge, index) => (
                  <tr key={`${edge.from}->${edge.to}:${String(index)}`}>
                    <td className="dsh-sop-mono" data-label={t('templates.edgeFrom')}>{edge.from}</td>
                    <td className="dsh-sop-mono" data-label={t('templates.edgeTo')}>{edge.to}</td>
                    <td className="dsh-sop-cellText" data-label={t('templates.edgeActivation')}>
                      {activationText(edge, t)}
                    </td>
                    <td className="dsh-sop-mono dsh-sop-cellText" data-label={t('templates.edgeBindings')}>
                      {edge.bindings === undefined || edge.bindings.length === 0
                        ? '∅'
                        : edge.bindings.map(binding => `${binding.output} → ${binding.input}`).join(', ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  )
}

/** The immutable node definitions this version pins. */
function DefinitionSection({ t, definitions }: { t: Translate; definitions: readonly NodeDefinitionView[] }) {
  if (definitions.length === 0) return null
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{t('templates.definitionTitle')}</h2>
      </header>
      <ul className="dsh-sop-diffList">
        {definitions.map(definition => (
          <li key={definitionKey(definition)} className="dsh-sop-diffItem">
            <details className="dsh-sop-diffDisclosure">
              <summary className="dsh-sop-diffItemHead">
                <span className="dsh-sop-mono">{definition.id}@{String(definition.version)}</span>
                <span className="dsh-sop-tag">{t(`templates.kind.${definition.spec.kind}`)}</span>
              </summary>
              <pre className="dsh-sop-pre dsh-sop-configRaw">
                {stringifyYaml(definition, { lineWidth: 0 })}
              </pre>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The old task-shaped table, kept for a Host that has not sent graph data yet. */
function LegacyTaskSection({ t, tasks }: { t: Translate; tasks: TemplateVersionView['tasks'] }) {
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{t('templates.nodeTitle')}</h2>
      </header>
      <div className="dsh-sop-tableWrap">
        <table className="dsh-sop-table">
          <thead>
            <tr>
              <th scope="col">ID</th>
              <th scope="col">{t('dag.dependsOn')}</th>
              <th scope="col">{t('task.output')}</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map(task => (
              <tr key={task.id}>
                <td className="dsh-sop-mono" data-label="ID">{task.id}</td>
                <td className="dsh-sop-mono" data-label={t('dag.dependsOn')}>{task.dependsOn.length === 0 ? '∅' : task.dependsOn.join(', ')}</td>
                <td className="dsh-sop-cellText" data-label={t('task.output')}>
                  {task.subSop === undefined
                    ? task.output ?? task.do ?? ''
                    : (
                      <span className="dsh-sop-reference">
                        <span className="dsh-sop-mono">{task.subSop.templateId}</span>
                        {' '}
                        <span className="dsh-sop-tag">
                          {task.subSop.version === undefined
                            ? t('task.subSopCurrent')
                            : fill(t('task.subSopVersion'), { version: task.subSop.version })}
                        </span>
                      </span>
                    )}
                  {task.agent === undefined ? null : <span className="dsh-sop-tag">{task.agent}</span>}
                  {task.model === undefined ? null : <span className="dsh-sop-tag">{task.model}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
