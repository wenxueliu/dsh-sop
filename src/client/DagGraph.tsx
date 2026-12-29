/**
 * Dependency graph for one template version or one run.
 *
 * Drawn as plain SVG rather than with a graph library: the browser bundle shares
 * the page's React runtime and offers no React DOM, so a canvas layout engine
 * would have to be hand-rolled anyway. A layered layout computed here keeps the
 * component dependency-free, testable, and readable at any zoom.
 *
 * The sheet is drawn at its true size and scrolls, rather than being scaled into
 * the window until twelve nodes become a strip of hairlines: every node carries
 * its plan coordinate, its state mark and its word, and an orthogonal route
 * joins it to the nodes that wait for it.
 * @module dsh-sop/client/DagGraph
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconDownloadOutlineRegular,
  IconFullscreenOutlineRegular,
  IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { layoutDag } from '../dag.ts'
import type { DagDirection, DagLayout } from '../dag.ts'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import type { TaskStatus } from './wire.ts'

/** One node the graph draws: identity, state, and its upstream edges. */
export interface DagGraphTask {
  id: string
  /** Display name; defaults to the id. */
  title?: string | undefined
  status: TaskStatus
  dependsOn: readonly string[]
  /** Secondary line: provider, model, or expected artifact. */
  subtitle?: string | undefined
  /** First line of the task instruction, shown in the side panel. */
  detail?: string | undefined
  /** Human-readable instruction headline, shown in the side panel under the id. */
  instruction?: string | undefined
  /** Rework round this node is on; above 1 it is drawn as a badge. */
  round?: number | undefined
  /** Who is accountable for this node, as the run declared it. */
  owner?: string | undefined
  /** Whether this node judges its inputs instead of producing an artifact. */
  check?: boolean | undefined
  /** Formatted run time for this node; absent when it has not started or has no run state. */
  duration?: string | undefined
}

/** One spliced template version's nodes, drawn as a dashed frame behind them. */
export interface DagGraphGroup {
  id: string
  /** Frame label, e.g. `fact-check · v2`. */
  label: string
  /** Node ids the frame encloses. */
  taskIds: readonly string[]
}

/** Props of the graph. */
export interface DagGraphProps {
  tasks: readonly DagGraphTask[]
  t: Translate
  /** Spliced instances, drawn as labelled frames; absent for a hand-written graph. */
  groups?: readonly DagGraphGroup[] | undefined
  /** Called with the task id when a node is activated. */
  onSelect?: ((id: string) => void) | undefined
  /** Node id drawn as selected. */
  selected?: string | undefined
  /** Name used for the exported file. */
  exportName?: string | undefined
  /** Extra summary shown in the toolbar legend. */
  note?: ReactNode
  /** Start stacked rather than across, for a narrow column. */
  compact?: boolean | undefined
}

const NODE_WIDTH = 196
// Four lines: the coordinate and state row, the title, the routing line, and the
// owner; each gets its own baseline rather than sharing one. A run graph adds a
// fifth line for the elapsed time and grows by that line's height.
const NODE_HEIGHT = 80
const NODE_HEIGHT_WITH_RUNTIME = 96
const PADDING = 28
const MIN_ZOOM = 0.5
const MAX_ZOOM = 1.6

/**
 * Where each node's rework round comes from.
 *
 * The badge is a property of the drawn node, not of the graph's shape: sending
 * work back does not add an edge, because an edge back would make the layout's
 * acyclic assumption false and the graph unreadable.
 * @param task - the node being drawn.
 * @returns the round, when it is above the first.
 */
function roundOf(task: DagGraphTask): number | undefined {
  return (task.round ?? 1) > 1 ? task.round : undefined
}

/** Icon glyph per state, so status never depends on colour alone. */
const STATUS_GLYPH: Record<TaskStatus, string> = {
  pending: '○',
  in_progress: '◐',
  // A gate is a pause a person owns, not a stall: the glyph reads as "held"
  // beside the running glyph and the finished dot, and never depends on colour.
  awaiting_human: '∥',
  done: '●',
  failed: '✕',
  skipped: '⤼',
}

/**
 * Whether a status's glyph must be drawn rather than typed.
 *
 * The pause glyph is not in every font a host may resolve, and a node whose
 * state marker renders as tofu is exactly the failure the glyph exists to
 * prevent. Two bars are the same shape with no font involved — the same reason
 * `docs/diagrams/` draws `⤼` as a path.
 * @param status - the task state.
 * @returns whether to draw bars instead of a character.
 */
function hasDrawnGlyph(status: TaskStatus): boolean {
  return status === 'awaiting_human'
}

/**
 * Lay a task list out once per graph or direction change.
 * @param tasks - the graph.
 * @param direction - layout direction.
 * @returns the layout with coordinates.
 */
function layoutOf(tasks: readonly DagGraphTask[], direction: DagDirection, nodeHeight: number): DagLayout {
  return layoutDag(tasks.map(task => ({ id: task.id, depends_on: task.dependsOn })), {
    direction,
    nodeWidth: NODE_WIDTH,
    nodeHeight,
  })
}

/**
 * The graph, its toolbar, and its node detail.
 * @param props - tasks, translator, and selection wiring.
 * @returns the interactive graph.
 */
export function DagGraph({ tasks, t, groups, onSelect, selected, exportName, note, compact }: DagGraphProps) {
  const [direction, setDirection] = useState<DagDirection>(compact === true ? 'TB' : 'LR')
  const [zoom, setZoom] = useState(1)
  const [expanded, setExpanded] = useState(false)
  const [hovered, setHovered] = useState<string | undefined>(undefined)
  const [inlineSelected, setInlineSelected] = useState<string | undefined>(undefined)
  const rootRef = useRef<HTMLDivElement | null>(null)

  // Only a run graph carries node runtime; a template or preview graph keeps
  // the original four-line node height.
  const nodeHeight = tasks.some(task => task.duration !== undefined) ? NODE_HEIGHT_WITH_RUNTIME : NODE_HEIGHT
  const layout = useMemo(() => layoutOf(tasks, direction, nodeHeight), [tasks, direction, nodeHeight])
  // A group frames the nodes it contributed; the frame is a reading aid for the
  // composition, not a scheduling boundary — the graph is one flat task graph.
  const groupBoxes = useMemo(() => {
    return (groups ?? []).flatMap((group, index) => {
      const nodes = group.taskIds.flatMap(id => {
        const node = layout.nodes.find(item => item.id === id)
        return node === undefined ? [] : [node]
      })
      if (nodes.length === 0) return []
      const left = Math.min(...nodes.map(node => node.x)) - 14
      // Extra headroom above the first node leaves room for the frame's label
      // without shrinking the node spacing.
      const top = Math.min(...nodes.map(node => node.y)) - 30
      const right = Math.max(...nodes.map(node => node.x + NODE_WIDTH)) + 14
      const bottom = Math.max(...nodes.map(node => node.y + nodeHeight)) + 14
      return [{ id: group.id, label: group.label, x: left, y: top, width: right - left, height: bottom - top, tone: index % 3 }]
    })
  }, [groups, layout, nodeHeight])
  const active = selected ?? inlineSelected
  const activeTask = tasks.find(task => task.id === active)
  const inspected = activeTask ?? tasks.find(task => task.id === hovered)

  const byId = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks])

  const clamp = useCallback((next: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)), [])

  // Fullscreen is a document-level state; Escape and the browser's own exit both
  // land here, so the button's label stays truthful without extra bookkeeping.
  useEffect(() => {
    const sync = () => { setExpanded(document.fullscreenElement === rootRef.current) }
    document.addEventListener('fullscreenchange', sync)
    return () => { document.removeEventListener('fullscreenchange', sync) }
  }, [])

  const select = useCallback((id: string) => {
    setInlineSelected(id)
    onSelect?.(id)
  }, [onSelect])

  const toggleFullscreen = useCallback(() => {
    const root = rootRef.current
    if (root === null) return
    if (document.fullscreenElement === root) {
      void document.exitFullscreen().catch(() => undefined)
      return
    }
    if (typeof root.requestFullscreen !== 'function') return
    void root.requestFullscreen().catch(() => undefined)
  }, [])

  const exportPng = useCallback(() => {
    const svg = rootRef.current?.querySelector('svg')
    if (svg === null || svg === undefined) return
    const clone = svg.cloneNode(true) as SVGSVGElement
    // Inline the theme's resolved colours: a serialized SVG cannot resolve the
    // page's custom properties.
    const styles = getComputedStyle(svg)
    for (const [token, fallback] of [['--dsw-alias-bg-base', '#ffffff'], ['--dsw-alias-label-primary', '#111111']] as const) {
      const value = styles.getPropertyValue(token).trim()
      clone.style.setProperty(token, value === '' ? fallback : value)
    }
    const markup = new XMLSerializer().serializeToString(clone)
    const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      const scale = 2
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(svg.clientWidth * scale))
      canvas.height = Math.max(1, Math.round(svg.clientHeight * scale))
      const context = canvas.getContext('2d')
      if (context === null) { URL.revokeObjectURL(url); return }
      context.scale(scale, scale)
      context.drawImage(image, 0, 0)
      URL.revokeObjectURL(url)
      canvas.toBlob(result => {
        if (result === null) return
        const href = URL.createObjectURL(result)
        const link = document.createElement('a')
        link.href = href
        link.download = `${exportName ?? 'sop-dag'}.png`
        link.click()
        URL.revokeObjectURL(href)
      }, 'image/png')
    }
    image.onerror = () => { URL.revokeObjectURL(url) }
    image.src = url
  }, [exportName])

  const boxWidth = layout.width + PADDING * 2
  const boxHeight = layout.height + PADDING * 2
  const viewBox = `${-PADDING} ${-PADDING} ${boxWidth} ${boxHeight}`
  const horizontal = direction === 'LR'

  return (
    <div className="dsh-sop-dag" ref={rootRef} data-expanded={expanded ? 'true' : 'false'} data-compact={compact === true ? 'true' : 'false'}>
      <div className="dsh-sop-dagBar">
        <div className="dsh-sop-dagLegend" role="list">
          {(['pending', 'in_progress', 'awaiting_human', 'done', 'failed', 'skipped'] as const).map(status => (
            <span key={status} className="dsh-sop-dagLegendItem" data-status={status} role="listitem">
              <span className="dsh-sop-dagLegendMark" aria-hidden>{STATUS_GLYPH[status]}</span>
              {t(`task.status.${status}`)}
            </span>
          ))}
          {note}
        </div>
        <div className="dsh-sop-dagTools">
          <button type="button" className="dsh-sop-iconButton" title={t('dag.layout')} aria-label={t('dag.layout')} onClick={() => { setDirection(current => current === 'LR' ? 'TB' : 'LR') }}>
            {direction === 'LR' ? <IconChevronDownOutlineRegular size={13} aria-hidden /> : <IconChevronUpOutlineRegular size={13} aria-hidden />}
          </button>
          <button type="button" className="dsh-sop-iconButton" title={t('dag.zoomOut')} aria-label={t('dag.zoomOut')} onClick={() => { setZoom(current => clamp(current - 0.15)) }}>
            −
          </button>
          <span className="dsh-sop-dagZoom dsh-sop-mono">{Math.round(zoom * 100)}%</span>
          <button type="button" className="dsh-sop-iconButton" title={t('dag.zoomIn')} aria-label={t('dag.zoomIn')} onClick={() => { setZoom(current => clamp(current + 0.15)) }}>
            +
          </button>
          <button type="button" className="dsh-sop-iconButton" title={t('dag.reset')} aria-label={t('dag.reset')} onClick={() => { setZoom(1) }}>
            <IconRefreshOutlineRegular size={13} aria-hidden />
          </button>
          <button type="button" className="dsh-sop-iconButton" data-active={expanded ? 'true' : 'false'} title={expanded ? t('dag.exitFullscreen') : t('dag.fullscreen')} aria-label={expanded ? t('dag.exitFullscreen') : t('dag.fullscreen')} onClick={toggleFullscreen}>
            <IconFullscreenOutlineRegular size={13} aria-hidden />
          </button>
          <button type="button" className="dsh-sop-iconButton" title={t('dag.export')} aria-label={t('dag.export')} onClick={exportPng}>
            <IconDownloadOutlineRegular size={13} aria-hidden />
          </button>
        </div>
      </div>

      <div className="dsh-sop-dagBody">
        <div className="dsh-sop-dagCanvas">
          {tasks.length === 0 ? <p className="dsh-sop-dagEmpty">{t('dag.empty')}</p> : null}
          {tasks.length === 0 ? null : (
            <div className="dsh-sop-dagScale" style={{ width: boxWidth * zoom, height: boxHeight * zoom }}>
              <svg
                className="dsh-sop-dagSvg"
                width={boxWidth}
                height={boxHeight}
                viewBox={viewBox}
                style={{ transform: `scale(${zoom})` }}
                role="img"
                aria-label={t('dag.label')}
              >
                <defs>
                  <pattern id="dsh-sop-grid" width="28" height="28" patternUnits="userSpaceOnUse">
                    <path d="M 28 0 L 0 0 0 28" className="dsh-sop-dagGridLine" />
                  </pattern>
                  <marker id="dsh-sop-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
                  </marker>
                </defs>
                <rect className="dsh-sop-dagGrid" x={-PADDING} y={-PADDING} width={boxWidth} height={boxHeight} fill="url(#dsh-sop-grid)" />
                {groupBoxes.length === 0 ? null : (
                  <g className="dsh-sop-dagGroups">
                    {groupBoxes.map(box => (
                      <g key={box.id} className="dsh-sop-dagGroup" data-tone={box.tone}>
                        <rect x={box.x} y={box.y} width={box.width} height={box.height} className="dsh-sop-dagGroupBox" />
                        <text x={box.x + 10} y={box.y + 16} className="dsh-sop-dagGroupLabel">
                          {clip(box.label, 46)}
                        </text>
                      </g>
                    ))}
                  </g>
                )}
                <g className="dsh-sop-dagEdges">
                  {layout.edges.map(edge => {
                    const source = layout.nodes.find(node => node.id === edge.source)
                    const target = layout.nodes.find(node => node.id === edge.target)
                    if (source === undefined || target === undefined) return null
                    // Orthogonal route: out of the source's side, one turn on the
                    // half-way line, into the target. A curve reads as decoration
                    // on a sheet where every other line is ruled.
                    const from = horizontal
                      ? { x: source.x + NODE_WIDTH, y: source.y + nodeHeight / 2 }
                      : { x: source.x + NODE_WIDTH / 2, y: source.y + nodeHeight }
                    const to = horizontal
                      ? { x: target.x, y: target.y + nodeHeight / 2 }
                      : { x: target.x + NODE_WIDTH / 2, y: target.y }
                    const mid = horizontal ? (from.x + to.x) / 2 : (from.y + to.y) / 2
                    const path = horizontal
                      ? `M ${from.x} ${from.y} L ${mid} ${from.y} L ${mid} ${to.y} L ${to.x} ${to.y}`
                      : `M ${from.x} ${from.y} L ${from.x} ${mid} L ${to.x} ${mid} L ${to.x} ${to.y}`
                    // An edge into a running task is the one still moving data, so
                    // it takes the running style; every other edge follows its source.
                    const targetStatus = byId.get(edge.target)?.status
                    const state = targetStatus === 'in_progress'
                      ? 'in_progress'
                      : byId.get(edge.source)?.status ?? 'pending'
                    return (
                      <path
                        key={`${edge.source}->${edge.target}`}
                        d={path}
                        className="dsh-sop-dagEdge"
                        data-status={state}
                        markerEnd="url(#dsh-sop-arrow)"
                      />
                    )
                  })}
                </g>
                <g className="dsh-sop-dagNodes">
                  {layout.nodes.map(node => {
                    const task = byId.get(node.id)
                    if (task === undefined) return null
                    const isActive = task.id === active
                    const docked = !horizontal
                    return (
                      <g
                        key={task.id}
                        className="dsh-sop-dagNode"
                        data-status={task.status}
                        data-selected={isActive ? 'true' : 'false'}
                        transform={`translate(${node.x} ${node.y})`}
                        role="button"
                        tabIndex={0}
                        aria-label={`${task.title ?? task.id}, ${t(`task.status.${task.status}`)}${task.duration === undefined ? '' : `, ${fill(t('dag.duration'), { duration: task.duration })}`}`}
                        onClick={() => { select(task.id) }}
                        onFocus={() => { setHovered(task.id) }}
                        onBlur={() => { setHovered(undefined) }}
                        onMouseEnter={() => { setHovered(task.id) }}
                        onMouseLeave={() => { setHovered(undefined) }}
                        onKeyDown={event => {
                          if (event.key !== 'Enter' && event.key !== ' ') return
                          event.preventDefault()
                          select(task.id)
                        }}
                      >
                        <rect width={NODE_WIDTH} height={nodeHeight} className="dsh-sop-dagNodeBox" />
                        <rect width={3} height={nodeHeight} className="dsh-sop-dagNodeRule" />
                        <text x={12} y={17} className="dsh-sop-dagCoord">
                          {`${String(node.level + 1).padStart(2, '0')}.${String(node.order + 1).padStart(2, '0')}`}
                        </text>
                        {hasDrawnGlyph(task.status)
                          ? (
                            <g className="dsh-sop-dagPause" aria-hidden>
                              <rect x={52} y={8} width={3} height={10} rx={0.6} />
                              <rect x={58} y={8} width={3} height={10} rx={0.6} />
                            </g>
                          )
                          : (
                            <text x={52} y={17} className="dsh-sop-dagState">
                              {STATUS_GLYPH[task.status]}
                            </text>
                          )}
                        <text x={hasDrawnGlyph(task.status) ? 68 : 62} y={17} className="dsh-sop-dagState">
                          {t(`task.status.${task.status}`)}
                        </text>
                        <text x={12} y={38} className="dsh-sop-dagTitle">
                          {clip(task.title ?? task.id, docked ? 24 : 22)}
                        </text>
                        <text x={12} y={55} className="dsh-sop-dagSubtitle">
                          {clip(subtitleOf(task, t), docked ? 30 : 30)}
                        </text>
                        {task.owner === undefined
                          ? null
                          : (
                            <text x={12} y={71} className="dsh-sop-dagOwner">
                              {clip(fill(t('dag.owner'), { name: task.owner }), 28)}
                            </text>
                          )}
                        {task.duration === undefined
                          ? null
                          : (
                            <text x={12} y={88} className="dsh-sop-dagDuration">
                              {clip(fill(t('dag.duration'), { duration: task.duration }), 30)}
                            </text>
                          )}
                        {/* A rework round is drawn on the node itself: the graph keeps
                            its acyclic layout, so an earlier round cannot be an edge. */}
                        {roundOf(task) === undefined
                          ? null
                          : (
                            <text x={NODE_WIDTH - 10} y={71} textAnchor="end" className="dsh-sop-dagRound">
                              {fill(t('task.round'), { n: roundOf(task) ?? 1 })}
                            </text>
                          )}
                        {task.check === true
                          ? (
                            <text x={NODE_WIDTH - 10} y={17} textAnchor="end" className="dsh-sop-dagCheck">
                              {t('dag.check')}
                            </text>
                          )
                          : null}
                      </g>
                    )
                  })}
                </g>
              </svg>
            </div>
          )}
        </div>

        {inspected === undefined
          ? null
          : (
            <aside className="dsh-sop-dagAside" aria-label={t('dag.detail')}>
              <header className="dsh-sop-dagAsideHead">
                <span className="dsh-sop-status" data-status={inspected.status}>{t(`task.status.${inspected.status}`)}</span>
                <span className="dsh-sop-dagAsideId">{inspected.id}</span>
              </header>
              <p className="dsh-sop-dagAsideTitle">{inspected.instruction ?? inspected.title ?? inspected.id}</p>
              {inspected.dependsOn.length === 0
                ? <p className="dsh-sop-dagAsideMeta">{t('dag.noDependencies')}</p>
                : (
                  <p className="dsh-sop-dagAsideMeta">
                    {t('dag.dependsOn')}: {inspected.dependsOn.join(', ')}
                  </p>
                )}
              {inspected.subtitle === undefined ? null : <p className="dsh-sop-dagAsideMeta">{inspected.subtitle}</p>}
              {inspected.duration === undefined
                ? null
                : <p className="dsh-sop-dagAsideMeta">{fill(t('dag.duration'), { duration: inspected.duration })}</p>}
              {inspected.detail === undefined ? null : <p className="dsh-sop-dagAsideDetail">{inspected.detail}</p>}
              {onSelect === undefined ? null : (
                <button type="button" className="dsh-sop-refresh" onClick={() => { select(inspected.id) }}>
                  {t('dag.openTask')}
                </button>
              )}
            </aside>
          )}
      </div>
    </div>
  )
}

/**
 * Second line of a node. An explicit subtitle wins; otherwise the line says what
 * the task waits for, unless the task id is already visible there — repeating a
 * small id reads as a rendering bug.
 * @param task - the node's task.
 * @param t - translator.
 * @returns the subtitle text.
 */
function subtitleOf(task: DagGraphTask, t: Translate): string {
  if (task.subtitle !== undefined && task.subtitle !== '') return task.subtitle
  if (task.dependsOn.length === 0) return t('dag.noDependencies')
  const edges = `← ${task.dependsOn.join(', ')}`
  return edges === task.id ? t('dag.noDependencies') : edges
}

/**
 * Clip a label to a character budget that leaves room for the node width.
 * @param value - label text.
 * @param limit - maximum characters.
 * @returns the label, ellipsized when it is longer.
 */
function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}
