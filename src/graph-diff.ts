/**
 * Graph-aware version diff for one template.
 *
 * Editing a SOP means appending a version, so the operator's question is what
 * changed between two versions. When both versions carry an authored graph the
 * comparison follows the graph's identity rules — nodes by id, edges by
 * `from → to`, definitions by `id@version` — and reports defaults drift
 * separately. The old task-shaped diff in `src/diff.ts` remains the fallback
 * for a version payload that has no readable graph.
 * @module dsh-sop/graph-diff
 */

import type { FieldChange } from './diff.ts'
import type {
  NodeDefinitionView,
  TaskDefaultsView,
  TemplateGraphEdgeView,
  TemplateGraphNodeView,
  TemplateVersionView,
} from './client/wire.ts'

/** One version, as the graph diff needs to see it. */
export type GraphDiffVersion = Pick<TemplateVersionView, 'version' | 'graph' | 'definitions' | 'defaults'>

/** One graph item that changed, with its before/after text fields. */
export interface GraphDiffEntry {
  id: string
  kind: 'added' | 'removed' | 'changed'
  changes: FieldChange[]
  /** The item as it reads in the newer version, for added and changed items. */
  after?: Record<string, string>
  /** The item as it read in the older version, for removed and changed items. */
  before?: Record<string, string>
}

/** Added, removed, and changed items of one kind. */
export interface GraphDiffGroup {
  added: GraphDiffEntry[]
  removed: GraphDiffEntry[]
  changed: GraphDiffEntry[]
}

/** A complete diff between two graph-bearing versions. */
export interface GraphVersionDiff {
  from: number
  to: number
  nodes: GraphDiffGroup
  edges: GraphDiffGroup
  definitions: GraphDiffGroup
  /** Version-level defaults changes. */
  defaults: FieldChange[]
  /** Whether the two versions are equivalent. */
  empty: boolean
}

/** Item counts for one graph diff, for the page's summary line. */
export interface GraphDiffCounts {
  nodes: { added: number; removed: number; changed: number }
  edges: { added: number; removed: number; changed: number }
  definitions: { added: number; removed: number; changed: number }
  defaults: number
}

/** Node fields compared when a node exists in both versions. */
const NODE_FIELDS = [
  'definition',
  'provider',
  'agent',
  'model',
  'reasoningEffort',
  'maxTokens',
  'agentPreset',
  'retry',
  'human',
  'repairBudget',
  'checkParallelism',
  'checkTimeoutMs',
  'failureRoutes',
] as const

/** Edge fields compared when the same `from → to` edge exists in both versions. */
const EDGE_FIELDS = ['activation', 'bindings'] as const

/** Definition fields compared when the same `id@version` exists in both versions. */
const DEFINITION_FIELDS = ['kind', 'spec', 'inputs', 'outputs', 'routes', 'dependencies'] as const

/** Version-level default fields compared when either version declares defaults. */
const DEFAULT_FIELDS = [
  'provider',
  'agent',
  'model',
  'reasoningEffort',
  'maxTokens',
  'agentPreset',
  'retry',
  'repairBudget',
  'checkParallelism',
  'checkTimeoutMs',
] as const

/**
 * Stable text for an arbitrary JSON value, with object keys sorted.
 *
 * Definition specs are structured documents, not flat scalar fields, so their
 * comparable form is a stable serialization. Sorting keys keeps equal specs
 * with differently ordered properties from showing up as changes.
 * @param value - the value to serialize.
 * @returns stable JSON text.
 */
export function stableText(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? ''
  if (Array.isArray(value)) return `[${value.map(item => stableText(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const entries = Object.entries(record)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableText(entry)}`).join(',')}}`
}

/**
 * Render one retry policy as comparable text.
 * @param retry - the policy, if the node or the version declares one.
 * @returns its text form, empty when nothing is authored.
 */
function describeRetry(retry: TaskDefaultsView['retry']): string {
  if (retry === undefined) return ''
  const parts: string[] = []
  if (retry.maxAttempts !== undefined) parts.push(`×${String(retry.maxAttempts)}`)
  if (retry.backoffMs !== undefined) parts.push(`wait ${String(retry.backoffMs)}ms`)
  if (retry.maxBackoffMs !== undefined) parts.push(`cap ${String(retry.maxBackoffMs)}ms`)
  return parts.join(' ')
}

/**
 * Render one failure route declaration as comparable text.
 * @param routes - the routes, when the node or definition declares any.
 * @returns route id → target list, empty when none are authored.
 */
function describeFailureRoutes(routes: NodeDefinitionView['spec']['failureRoutes']): string {
  if (routes === undefined) return ''
  return routes.map(route => {
    const targets = route.targets.map(target => {
      if (target.kind === 'node') return `node ${target.node}`
      if (target.kind === 'definition') return `definition ${target.definition.id}@${String(target.definition.version)}`
      return `template ${target.templateId}${target.version === undefined ? '' : `@${String(target.version)}`}`
    })
    return `${route.id} → ${targets.join(' | ')}`
  }).join('; ')
}

/**
 * Render one node's authored fields as comparable text.
 * @param node - the graph node.
 * @returns field → text, for every comparable node field.
 */
function nodeFields(node: TemplateGraphNodeView): Record<string, string> {
  const config = node.config
  return {
    definition: `${node.definition.id}@${String(node.definition.version)}`,
    provider: config?.provider ?? '',
    agent: config?.agent ?? '',
    model: config?.model ?? '',
    reasoningEffort: config?.reasoningEffort ?? '',
    maxTokens: config?.maxTokens === undefined ? '' : String(config.maxTokens),
    agentPreset: config?.agentPreset ?? '',
    retry: describeRetry(config?.retry),
    human: config?.human === true ? 'yes' : 'no',
    repairBudget: config?.repairBudget === undefined ? '' : String(config.repairBudget),
    checkParallelism: config?.checkParallelism === undefined ? '' : String(config.checkParallelism),
    checkTimeoutMs: config?.checkTimeoutMs === undefined ? '' : String(config.checkTimeoutMs),
    failureRoutes: describeFailureRoutes(config?.failureRoutes),
  }
}

/**
 * Render one edge's authored fields as comparable text.
 * @param edge - the graph edge.
 * @returns activation and bindings text.
 */
function edgeFields(edge: TemplateGraphEdgeView): Record<string, string> {
  const outcomes = edge.activation?.outcomes ?? []
  const routes = edge.activation?.routes ?? []
  const activation = [
    outcomes.length === 0 ? '' : `outcomes: ${outcomes.join(', ')}`,
    routes.length === 0 ? '' : `routes: ${routes.join(', ')}`,
  ].filter(Boolean).join(' · ')
  return {
    activation,
    bindings: edge.bindings === undefined || edge.bindings.length === 0
      ? ''
      : edge.bindings.map(binding => `${binding.output} → ${binding.input}`).join(', '),
  }
}

/**
 * Render one node definition as comparable text.
 * @param definition - the definition.
 * @returns kind, spec, and port text.
 */
function definitionFields(definition: NodeDefinitionView): Record<string, string> {
  return {
    kind: definition.spec.kind,
    spec: stableText(definition.spec),
    inputs: (definition.inputs ?? []).join(', '),
    outputs: (definition.outputs ?? []).join(', '),
    routes: (definition.routes ?? []).join(', '),
    dependencies: (definition.dependencies ?? [])
      .map(dependency => `${dependency.id}@${String(dependency.version)}`)
      .join(', '),
  }
}

/**
 * Render one version's defaults as comparable text.
 * @param defaults - the version's defaults.
 * @returns field → text, with every comparable field present.
 */
function defaultsFields(defaults: TaskDefaultsView | undefined): Record<string, string> {
  return {
    provider: defaults?.provider ?? '',
    agent: defaults?.agent ?? '',
    model: defaults?.model ?? '',
    reasoningEffort: defaults?.reasoningEffort ?? '',
    maxTokens: defaults?.maxTokens === undefined ? '' : String(defaults.maxTokens),
    agentPreset: defaults?.agentPreset ?? '',
    retry: describeRetry(defaults?.retry),
    repairBudget: defaults?.repairBudget === undefined ? '' : String(defaults.repairBudget),
    checkParallelism: defaults?.checkParallelism === undefined ? '' : String(defaults.checkParallelism),
    checkTimeoutMs: defaults?.checkTimeoutMs === undefined ? '' : String(defaults.checkTimeoutMs),
  }
}

/**
 * Compare two records restricted to the given field order.
 * @param before - older values.
 * @param after - newer values.
 * @param fields - field order.
 * @returns one change per differing field.
 */
function compare(before: Record<string, string>, after: Record<string, string>, fields: readonly string[]): FieldChange[] {
  const changes: FieldChange[] = []
  for (const field of fields) {
    const left = before[field] ?? ''
    const right = after[field] ?? ''
    if (left === right) continue
    changes.push({ field, before: left, after: right })
  }
  return changes
}

/**
 * Compare two keyed collections and classify each item as added, removed, or changed.
 * @param before - older key → comparable text.
 * @param after - newer key → comparable text.
 * @param fields - fields to compare on a surviving item.
 * @returns the three groups in insertion order.
 */
function diffKeyed(
  before: Map<string, Record<string, string>>,
  after: Map<string, Record<string, string>>,
  fields: readonly string[],
): GraphDiffGroup {
  const added: GraphDiffEntry[] = []
  const removed: GraphDiffEntry[] = []
  const changed: GraphDiffEntry[] = []
  for (const [id, values] of after) {
    const previous = before.get(id)
    if (previous === undefined) {
      added.push({ id, kind: 'added', changes: [], after: values })
      continue
    }
    const changes = compare(previous, values, fields)
    if (changes.length > 0) {
      changed.push({ id, kind: 'changed', changes, before: previous, after: values })
    }
  }
  for (const [id, values] of before) {
    if (!after.has(id)) removed.push({ id, kind: 'removed', changes: [], before: values })
  }
  return { added, removed, changed }
}

/**
 * Compare two versions of one template by their authored graph.
 * @param older - the version being compared from.
 * @param newer - the version being compared to.
 * @returns nodes, edges, definitions, and defaults drift.
 */
export function diffGraphVersions(older: GraphDiffVersion, newer: GraphDiffVersion): GraphVersionDiff {
  const beforeGraph = older.graph
  const afterGraph = newer.graph

  const beforeNodes = new Map((beforeGraph?.nodes ?? []).map(node => [node.id, nodeFields(node)]))
  const afterNodes = new Map((afterGraph?.nodes ?? []).map(node => [node.id, nodeFields(node)]))
  const nodes = diffKeyed(beforeNodes, afterNodes, NODE_FIELDS)

  const edgeKey = (edge: TemplateGraphEdgeView): string => `${edge.from} → ${edge.to}`
  const beforeEdges = new Map((beforeGraph?.edges ?? []).map(edge => [edgeKey(edge), edgeFields(edge)]))
  const afterEdges = new Map((afterGraph?.edges ?? []).map(edge => [edgeKey(edge), edgeFields(edge)]))
  const edges = diffKeyed(beforeEdges, afterEdges, EDGE_FIELDS)

  const definitionKey = (definition: { id: string; version: number }): string => `${definition.id}@${String(definition.version)}`
  const beforeDefinitions = new Map((older.definitions ?? []).map(definition => [definitionKey(definition), definitionFields(definition)]))
  const afterDefinitions = new Map((newer.definitions ?? []).map(definition => [definitionKey(definition), definitionFields(definition)]))
  const definitions = diffKeyed(beforeDefinitions, afterDefinitions, DEFINITION_FIELDS)

  const defaults = compare(defaultsFields(older.defaults), defaultsFields(newer.defaults), DEFAULT_FIELDS)

  const empty = nodes.added.length === 0 && nodes.removed.length === 0 && nodes.changed.length === 0
    && edges.added.length === 0 && edges.removed.length === 0 && edges.changed.length === 0
    && definitions.added.length === 0 && definitions.removed.length === 0 && definitions.changed.length === 0
    && defaults.length === 0

  return {
    from: older.version,
    to: newer.version,
    nodes,
    edges,
    definitions,
    defaults,
    empty,
  }
}

/**
 * Count the changes in one graph diff.
 * @param diff - the diff.
 * @returns per-kind added/removed/changed counts and defaults count.
 */
export function graphDiffCounts(diff: GraphVersionDiff): GraphDiffCounts {
  return {
    nodes: {
      added: diff.nodes.added.length,
      removed: diff.nodes.removed.length,
      changed: diff.nodes.changed.length,
    },
    edges: {
      added: diff.edges.added.length,
      removed: diff.edges.removed.length,
      changed: diff.edges.changed.length,
    },
    definitions: {
      added: diff.definitions.added.length,
      removed: diff.definitions.removed.length,
      changed: diff.definitions.changed.length,
    },
    defaults: diff.defaults.length,
  }
}

