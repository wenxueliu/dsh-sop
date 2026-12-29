/**
 * Version diff view: what changed between two versions of one template.
 *
 * Editing a SOP means appending a version, so the useful question is what
 * moved. A graph version is compared by nodes, edges, definitions, and defaults;
 * a version with no readable graph falls back to the old task-shaped diff so an
 * older Host payload still renders. The comparisons themselves are pure modules
 * (`src/graph-diff.ts` and `src/diff.ts`) and are unit-tested without a DOM.
 * @module dsh-sop/client/DiffView
 */

import { useMemo, useState } from 'react'
import { diffCounts, diffVersions } from '../diff.ts'
import type { FieldChange, TaskDiff } from '../diff.ts'
import { diffGraphVersions, graphDiffCounts } from '../graph-diff.ts'
import type { GraphDiffEntry, GraphDiffGroup, GraphVersionDiff } from '../graph-diff.ts'
import type { Translate } from './contract.ts'
import { fill } from './locales.ts'
import type { SopKey } from './locales.ts'
import type { TemplateVersionView } from './wire.ts'

/** Props of the diff view. */
export interface DiffViewProps {
  t: Translate
  versions: readonly TemplateVersionView[]
  /** The version to compare to; defaults to the newest. */
  current: number | undefined
}

/**
 * Render old/new version pickers and the resulting diff.
 * @param props - every version of the template and the initially newer one.
 * @returns the diff.
 */
export function DiffView({ t, versions, current }: DiffViewProps) {
  const ordered = useMemo(() => [...versions].sort((left, right) => left.version - right.version), [versions])
  // Default to the last real change: the newest version against the one before it.
  const newest = ordered[ordered.length - 1]?.version
  const [to, setTo] = useState<number | undefined>(current ?? newest)
  const [from, setFrom] = useState<number | undefined>(() => {
    const index = ordered.findIndex(version => version.version === (current ?? newest))
    return ordered[index - 1]?.version ?? ordered[0]?.version
  })

  const newer = ordered.find(version => version.version === to)
  const older = ordered.find(version => version.version === from)
  const graphDiff = older !== undefined && newer !== undefined
    && older.graph !== undefined && newer.graph !== undefined
    ? diffGraphVersions(older, newer)
    : undefined
  const taskDiff = older !== undefined && newer !== undefined && graphDiff === undefined
    ? diffVersions(
      { version: older.version, tasks: older.tasks, ...older.defaults === undefined ? {} : { defaults: older.defaults } },
      { version: newer.version, tasks: newer.tasks, ...newer.defaults === undefined ? {} : { defaults: newer.defaults } },
    )
    : undefined

  if (ordered.length < 2) {
    return <p className="dsh-sop-pageNote">{t('diff.needsTwoVersions')}</p>
  }

  return (
    <div className="dsh-sop-diff">
      <div className="dsh-sop-toolbar">
        <label className="dsh-sop-diffPicker">
          <span>{t('diff.from')}</span>
          <select
            value={from}
            aria-label={t('diff.from')}
            onChange={event => { setFrom(Number(event.target.value)) }}
          >
            {ordered.map(version => (
              <option key={version.version} value={version.version}>
                {fill(t('templates.version'), { version: version.version })}
              </option>
            ))}
          </select>
        </label>
        <label className="dsh-sop-diffPicker">
          <span>{t('diff.to')}</span>
          <select
            value={to}
            aria-label={t('diff.to')}
            onChange={event => { setTo(Number(event.target.value)) }}
          >
            {ordered.map(version => (
              <option key={version.version} value={version.version}>
                {fill(t('templates.version'), { version: version.version })}
              </option>
            ))}
          </select>
        </label>
        {graphDiff !== undefined
          ? (
            <span className="dsh-sop-diffCounts">
              {graphSummary(t, graphDiff)}
            </span>
          )
          : taskDiff === undefined
            ? null
            : (
              <span className="dsh-sop-diffCounts">
                {summary(t, taskDiff)}
              </span>
            )}
      </div>

      {graphDiff !== undefined
        ? graphDiff.empty
          ? <p className="dsh-sop-pageNote">{t('diff.graphEmpty')}</p>
          : <GraphDiffBody diff={graphDiff} t={t} />
        : taskDiff === undefined
          ? null
          : taskDiff.empty
            ? <p className="dsh-sop-pageNote">{t('diff.empty')}</p>
            : <TaskDiffBody diff={taskDiff} t={t} />}
    </div>
  )
}

/**
 * One graph diff body: defaults, then nodes, edges, and definitions.
 * @param props - the computed diff and the translator.
 * @returns the grouped sections.
 */
function GraphDiffBody({ diff, t }: { diff: GraphVersionDiff; t: Translate }) {
  return (
    <div className="dsh-sop-diffBody">
      {diff.defaults.length === 0 ? null : (
        <section className="dsh-sop-section">
          <header className="dsh-sop-sectionHead">
            <h2 className="dsh-sop-sectionTitle">{t('diff.defaultsTitle')}</h2>
          </header>
          <FieldList changes={diff.defaults} t={t} />
        </section>
      )}
      <GraphDiffCategory
        title={t('diff.nodesTitle')}
        group={diff.nodes}
        titles={{ added: t('diff.nodesAddedTitle'), removed: t('diff.nodesRemovedTitle'), changed: t('diff.nodesChangedTitle') }}
        t={t}
      />
      <GraphDiffCategory
        title={t('diff.edgesTitle')}
        group={diff.edges}
        titles={{ added: t('diff.edgesAddedTitle'), removed: t('diff.edgesRemovedTitle'), changed: t('diff.edgesChangedTitle') }}
        t={t}
      />
      <GraphDiffCategory
        title={t('diff.definitionsTitle')}
        group={diff.definitions}
        titles={{
          added: t('diff.definitionsAddedTitle'),
          removed: t('diff.definitionsRemovedTitle'),
          changed: t('diff.definitionsChangedTitle'),
        }}
        t={t}
      />
    </div>
  )
}

/**
 * One category of graph items, split into added, removed, and changed groups.
 * @param props - category title, its groups, the three group titles, and translator.
 * @returns the section, or nothing when the category is unchanged.
 */
function GraphDiffCategory({
  title,
  group,
  titles,
  t,
}: {
  title: string
  group: GraphDiffGroup
  titles: { added: string; removed: string; changed: string }
  t: Translate
}) {
  if (group.added.length === 0 && group.removed.length === 0 && group.changed.length === 0) return null
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{title}</h2>
      </header>
      {[
        { title: titles.added, entries: group.added },
        { title: titles.removed, entries: group.removed },
        { title: titles.changed, entries: group.changed },
      ].filter(item => item.entries.length > 0).map(item => (
        <div key={item.title} className="dsh-sop-diffGroup">
          <h3 className="dsh-sop-sectionTitle">{item.title}</h3>
          <EntryList entries={item.entries} t={t} />
        </div>
      ))}
    </section>
  )
}

/**
 * The old task-shaped diff body.
 * @param props - the computed diff and the translator.
 * @returns defaults plus the added, removed, and changed task groups.
 */
function TaskDiffBody({ diff, t }: { diff: ReturnType<typeof diffVersions>; t: Translate }) {
  return (
    <div className="dsh-sop-diffBody">
      {diff.defaults.length === 0 ? null : (
        <section className="dsh-sop-section">
          <header className="dsh-sop-sectionHead">
            <h2 className="dsh-sop-sectionTitle">{t('diff.defaultsTitle')}</h2>
          </header>
          <FieldList changes={diff.defaults} t={t} />
        </section>
      )}
      <DiffSection title={t('diff.addedTitle')} entries={diff.added} t={t} />
      <DiffSection title={t('diff.removedTitle')} entries={diff.removed} t={t} />
      <DiffSection title={t('diff.changedTitle')} entries={diff.changed} t={t} />
    </div>
  )
}

/**
 * @param t - translator.
 * @param diff - the legacy task diff.
 * @returns one inline summary of the change counts.
 */
function summary(t: Translate, diff: ReturnType<typeof diffVersions>): string {
  const counts = diffCounts(diff)
  return [
    fill(t('diff.countAdded'), { n: counts.added }),
    fill(t('diff.countRemoved'), { n: counts.removed }),
    fill(t('diff.countChanged'), { n: counts.changed }),
    ...counts.defaults === 0 ? [] : [fill(t('diff.countDefaults'), { n: counts.defaults })],
  ].join(', ')
}

/**
 * @param t - translator.
 * @param diff - the graph diff.
 * @returns per-kind counts, omitting categories that did not change.
 */
function graphSummary(t: Translate, diff: GraphVersionDiff): string {
  const counts = graphDiffCounts(diff)
  const parts: string[] = []
  const add = (title: SopKey, entry: { added: number; removed: number; changed: number }): void => {
    if (entry.added === 0 && entry.removed === 0 && entry.changed === 0) return
    parts.push(fill(t(title), { added: entry.added, removed: entry.removed, changed: entry.changed }))
  }
  add('diff.countNodes', counts.nodes)
  add('diff.countEdges', counts.edges)
  add('diff.countDefinitions', counts.definitions)
  if (counts.defaults > 0) parts.push(fill(t('diff.countDefaults'), { n: counts.defaults }))
  return parts.join(', ')
}

/**
 * One group of entries (added, removed, or changed).
 * @param props - group title, its entries, and the translator.
 * @returns the section, or nothing when the group is empty.
 */
function DiffSection({
  title,
  entries,
  t,
}: {
  title: string
  entries: readonly (TaskDiff | GraphDiffEntry)[]
  t: Translate
}) {
  if (entries.length === 0) return null
  return (
    <section className="dsh-sop-section">
      <header className="dsh-sop-sectionHead">
        <h2 className="dsh-sop-sectionTitle">{title}</h2>
      </header>
      <EntryList entries={entries} t={t} />
    </section>
  )
}

/**
 * One list of changed entries.
 * @param props - entries and translator.
 * @returns the disclosure list.
 */
function EntryList({ entries, t }: { entries: readonly (TaskDiff | GraphDiffEntry)[]; t: Translate }) {
  return (
    <ul className="dsh-sop-diffList">
      {entries.map(entry => (
        <li key={entry.id} className="dsh-sop-diffItem" data-kind={entry.kind}>
          {/* A changed instruction or definition spec can be paragraphs long, so
              each entry is a disclosure: the list stays scannable, the full pair
              is one click in and needs no script to open. */}
          <details className="dsh-sop-diffDisclosure">
            <summary className="dsh-sop-diffItemHead">
              <span className="dsh-sop-mono">{entry.id}</span>
              <span className="dsh-sop-diffBadge" data-kind={entry.kind}>{t(`diff.kind.${entry.kind}`)}</span>
              {entry.changes.length === 0
                ? null
                : <span className="dsh-sop-diffCount">{fieldNames(entry.changes, t)}</span>}
            </summary>
            {entry.changes.length === 0
              ? null
              : <FieldList changes={entry.changes} t={t} />}
          </details>
        </li>
      ))}
    </ul>
  )
}

/**
 * Name the fields a closed row changed, so the list reads as a tally rather than
 * a count that has to be opened to mean anything.
 * @param changes - the entry's field changes.
 * @param t - translator.
 * @returns the field names, the last three folded into a count.
 */
function fieldNames(changes: readonly FieldChange[], t: Translate): string {
  const names = changes.map(change => t(`diff.field.${change.field}` as never) || change.field)
  const shown = names.slice(0, 3).join(', ')
  return names.length <= 3 ? shown : `${shown}, +${String(names.length - 3)}`
}

/**
 * A field-by-field before/after list.
 * @param props - the changes and the translator.
 * @returns the list.
 */
function FieldList({ changes, t }: { changes: readonly FieldChange[]; t: Translate }) {
  return (
    <ul className="dsh-sop-diffFields">
      {changes.map(change => (
        <li key={change.field} className="dsh-sop-diffField">
          <span className="dsh-sop-diffFieldName">{t(`diff.field.${change.field}` as never) || change.field}</span>
          <span className="dsh-sop-diffBefore" title={change.before}>{emptyMarker(change.before)}</span>
          <span className="dsh-sop-diffAfter" title={change.after}>{emptyMarker(change.after)}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * @param value - a field's text.
 * @returns a visible marker for "unset", so an empty value is distinguishable.
 */
function emptyMarker(value: string): string {
  return value === '' ? '∅' : value
}
