/**
 * Pure graph helpers shared by the template page and the draft preview.
 *
 * The authored `sop-graph/v2` graph is the template page's primary data. These
 * helpers turn its nodes and edges into the shape `DagGraph` draws, keep exact
 * definition lookup in one place, and leave the old task-shaped conversion in
 * `legacyDagTasks` for a Host payload that has not started sending a graph yet.
 * @module dsh-sop/client/template-graph
 */

import type { Translate } from './contract.ts'
import type { DagGraphTask } from './DagGraph.tsx'
import { fill } from './locales.ts'
import type {
  NodeDefinitionView,
  TemplateGraphView,
  TemplateVersionView,
  TaskDefinitionView,
} from './wire.ts'
import { levelsOf } from './ui.tsx'

/** The version's definitions keyed by exact `id@version`. */
export type DefinitionMap = ReadonlyMap<string, NodeDefinitionView>

/**
 * A stable lookup key for one exact node definition version.
 * @param reference - the definition reference.
 * @returns `id@version`.
 */
export function definitionKey(reference: { id: string; version: number }): string {
  return `${reference.id}@${String(reference.version)}`
}

/**
 * Index the definitions referenced by one template version.
 * @param version - the version, when the template has one.
 * @returns exact `id@version` → definition.
 */
export function definitionMapOf(version: { definitions?: readonly NodeDefinitionView[] | undefined } | undefined): Map<string, NodeDefinitionView> {
  return new Map((version?.definitions ?? []).map(definition => [definitionKey(definition), definition]))
}

/**
 * Group incoming edge sources by target node id.
 * @param graph - the authored graph.
 * @returns node id → upstream node ids.
 */
export function incomingByNode(graph: TemplateGraphView): Map<string, string[]> {
  const incoming = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const list = incoming.get(edge.to) ?? []
    list.push(edge.from)
    incoming.set(edge.to, list)
  }
  return incoming
}

/** The graph's nodes in the shape `levelsOf` counts. */
function graphDependencies(graph: TemplateGraphView): { id: string; dependsOn: string[] }[] {
  const incoming = incomingByNode(graph)
  return graph.nodes.map(node => ({ id: node.id, dependsOn: incoming.get(node.id) ?? [] }))
}

/**
 * The authored graph's topological depth.
 * @param graph - the authored graph.
 * @returns the number of levels the nodes span.
 */
export function graphLevels(graph: TemplateGraphView): number {
  return levelsOf(graphDependencies(graph))
}

/** The first line of an authored instruction, for a node's subtitle. */
function firstLine(value: string | undefined): string {
  return (value ?? '').split('\n', 1)[0] ?? ''
}

/**
 * Turn one authored graph into the nodes `DagGraph` draws.
 *
 * Every node is pending because a template has no run state. The second line
 * names the referenced definition (`id@vN`) and its kind; a missing definition
 * stays in the graph and is marked rather than silently treated as normal.
 * @param graph - the version's authored graph.
 * @param definitions - the exact definitions the version pins.
 * @param t - translator for node kinds and the missing-definition notice.
 * @returns nodes with their upstream edges derived from the graph's edges.
 */
export function graphDagTasks(
  graph: TemplateGraphView,
  definitions: DefinitionMap,
  t: Translate,
): DagGraphTask[] {
  const incoming = incomingByNode(graph)
  return graph.nodes.map(node => {
    const definition = definitions.get(definitionKey(node.definition))
    const label = `${node.definition.id}@v${String(node.definition.version)}`
    if (definition === undefined) {
      return {
        id: node.id,
        status: 'pending',
        dependsOn: incoming.get(node.id) ?? [],
        subtitle: fill(t('templates.definitionMissing'), {
          id: node.definition.id,
          version: node.definition.version,
        }),
      }
    }
    const spec = definition.spec
    const instruction = spec.kind === 'agent'
      ? spec.output ?? firstLine(spec.do)
      : spec.kind === 'check'
        ? firstLine(spec.checks?.[0]?.rubric) || t('templates.kind.check')
        : spec.kind === 'template'
          ? `${t('templates.kind.template')} ${spec.templateId ?? ''}`.trim()
          : `${t('templates.kind.foreach')} ${spec.from ?? ''} → ${spec.templateId ?? ''}`.trim()
    const detail = spec.kind === 'agent'
      ? spec.do
      : spec.kind === 'check'
        ? spec.checks?.map(check => check.rubric ?? '').filter(line => line !== '').join('\n') || undefined
        : undefined
    return {
      id: node.id,
      status: 'pending',
      dependsOn: incoming.get(node.id) ?? [],
      subtitle: `${t(`templates.kind.${spec.kind}`)} · ${label}`,
      ...instruction === undefined ? {} : { instruction },
      ...detail === undefined ? {} : { detail },
      check: spec.kind === 'check',
    }
  })
}

/**
 * Turn an old task-shaped version into graph nodes.
 *
 * This is the fallback for a payload with no readable graph. A real graph
 * version never uses it, so task vocabulary stays out of the graph view.
 * @param tasks - the version's legacy task rows.
 * @returns nodes with their authored dependencies and routing.
 */
export function legacyDagTasks(tasks: readonly TaskDefinitionView[]): DagGraphTask[] {
  return tasks.map(task => {
    const reference = task.subSop
    const routing = reference === undefined
      ? [task.agent, task.model].filter((value): value is string => value !== undefined).join(' · ')
      : `splices ${reference.templateId}${reference.version === undefined ? '' : ` v${String(reference.version)}`}`
    return {
      id: task.id,
      status: 'pending',
      dependsOn: task.dependsOn,
      ...routing === '' ? {} : { subtitle: routing },
      detail: reference === undefined ? task.do : `Splices ${reference.templateId} into this template when a run starts.`,
      instruction: reference === undefined ? task.output ?? firstLine(task.do) : reference.templateId,
    }
  })
}

/**
 * Turn the selected version into graph nodes, preferring its graph.
 * @param version - the selected version.
 * @param t - translator.
 * @returns graph nodes, or the legacy task conversion when no graph is readable.
 */
export function templateVersionDagTasks(
  version: TemplateVersionView | undefined,
  t: Translate,
): DagGraphTask[] {
  if (version === undefined) return []
  if (version.graph !== undefined) {
    return graphDagTasks(version.graph, definitionMapOf(version), t)
  }
  return legacyDagTasks(version.tasks)
}
