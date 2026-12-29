/**
 * Static template-reference expansion.
 *
 * A template-reference node is not an execution unit: at run start its
 * referenced template version contributes its node instances and edges to the
 * same flat graph under qualified ids (`<reference id>.<node id>`). The
 * reference node disappears. Incoming edges attach to the referenced graph's
 * entry nodes and outgoing edges leave from its exit nodes.
 * @module dsh-sop/expansion
 */

import type { GraphEdge, GraphNode, NodeDefinition, SopGraph } from './model.ts'

/** One referenced template version resolved for expansion. */
export interface ExpandedTemplateSource {
  templateId: string
  templateVersion: number
  templateName: string
  graph: SopGraph
  /** Definitions keyed by the local node ids of `graph`. */
  definitions: ReadonlyMap<string, NodeDefinition>
}

/** Lookup of one referenced template version (current version when omitted). */
export type TemplateExpansionLookup = (
  templateId: string,
  version: number | undefined,
) => Promise<{ ok: true; source: ExpandedTemplateSource } | { ok: false; reason: string }>

/** Limits that keep expansion finite. */
export interface ExpansionLimits {
  maxNodes: number
  maxDepth: number
}

/** One referenced template version that joined the run graph. */
export interface ExpandedInstance {
  /** Path of the reference node(s) that pinned this version. */
  path: string
  templateId: string
  templateVersion: number
  templateName: string
  /** Full graph node id of the reference node that contributed this splice. */
  reference: string
}

/** The result of an expansion. */
export type ExpansionResult =
  | {
    ok: true
    graph: SopGraph
    /** Definitions keyed by the final qualified node ids. */
    definitions: Map<string, NodeDefinition>
    instances: ExpandedInstance[]
  }
  | { ok: false; errors: string[] }

interface WorkingGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  definitions: Map<string, NodeDefinition>
}

/** Encode one qualified id. */
function qualify(prefix: string, id: string): string {
  return prefix === '' ? id : `${prefix}.${id}`
}

/**
 * Expand every template reference of a root graph.
 * @param root - the root graph and its resolved definitions.
 * @param lookup - resolves referenced template versions and their definitions.
 * @param limits - host node and nesting ceilings.
 * @returns the flat graph, its definitions, and the pinned instances.
 */
export async function expandTemplateReferences(
  root: { graph: SopGraph; definitions: ReadonlyMap<string, NodeDefinition> },
  lookup: TemplateExpansionLookup,
  limits: ExpansionLimits,
): Promise<ExpansionResult> {
  const errors: string[] = []
  const instances: ExpandedInstance[] = []

  const expandOne = async (
    graph: SopGraph,
    definitions: ReadonlyMap<string, NodeDefinition>,
    prefix: string,
    stack: readonly string[],
    depth: number,
  ): Promise<WorkingGraph> => {
    const nodes: GraphNode[] = []
    const edges: GraphEdge[] = []
    const outDefinitions = new Map<string, NodeDefinition>()
    // Reference node id -> its expanded graph plus entry/exit ids.
    const references = new Map<string, { entries: string[]; exits: string[]; source: ExpandedTemplateSource }>()

    for (const node of graph.nodes) {
      const definition = definitions.get(node.id)
      if (definition === undefined) continue
      if (definition.spec.kind !== 'template') {
        const qualified = qualify(prefix, node.id)
        nodes.push({ ...node, id: qualified })
        outDefinitions.set(qualified, definition)
        continue
      }
      const referenceId = qualify(prefix, node.id)
      const templateId = definition.spec.template_id
      const requestedVersion = definition.spec.version
      const resolved = await lookup(templateId, requestedVersion)
      if (!resolved.ok) {
        errors.push(`template reference ${referenceId}: ${resolved.reason}`)
        continue
      }
      const source = resolved.source
      const key = `${source.templateId}@${String(source.templateVersion)}`
      if (stack.includes(key)) {
        errors.push(`template reference ${referenceId}: recursive template reference through ${[...stack, key].join(' -> ')}`)
        continue
      }
      if (depth + 1 > limits.maxDepth) {
        errors.push(`template reference ${referenceId}: nesting exceeds the host ceiling of ${String(limits.maxDepth)}`)
        continue
      }
      const childPrefix = referenceId
      const child = await expandOne(source.graph, source.definitions, childPrefix, [...stack, key], depth + 1)
      // Determine the referenced graph's own entries and exits (after its own
      // nested references expanded) by looking at child edges.
      const childNodeIds = child.nodes.map(item => item.id)
      const hasIncoming = new Set(child.edges.map(edge => edge.to))
      const hasOutgoing = new Set(child.edges.map(edge => edge.from))
      const entries = childNodeIds.filter(id => !hasIncoming.has(id))
      const exits = childNodeIds.filter(id => !hasOutgoing.has(id))
      references.set(referenceId, { entries, exits, source })
      nodes.push(...child.nodes)
      edges.push(...child.edges)
      for (const [id, childDefinition] of child.definitions) outDefinitions.set(id, childDefinition)
      instances.push({
        path: referenceId,
        templateId: source.templateId,
        templateVersion: source.templateVersion,
        templateName: source.templateName,
        reference: referenceId,
      })
    }

    /** Rewire one boundary edge through a reference node's entries/exits. */
    const rewire = (edge: GraphEdge): GraphEdge[] => {
      const fromRef = references.get(qualify(prefix, edge.from))
      const toRef = references.get(qualify(prefix, edge.to))
      const fromIds = fromRef === undefined ? [qualify(prefix, edge.from)] : fromRef.exits
      const toIds = toRef === undefined ? [qualify(prefix, edge.to)] : toRef.entries
      const rewired: GraphEdge[] = []
      for (const from of fromIds) {
        for (const to of toIds) {
          if (from === to) continue
          rewired.push({ ...edge, from, to })
        }
      }
      if (rewired.some(item => item.bindings !== undefined && (fromRef !== undefined || toRef !== undefined))) {
        // A binding on a boundary edge belongs to the reference's own ports,
        // which disappeared; keep it only when it still names real ports.
      }
      return rewired
    }

    for (const edge of graph.edges) {
      const fromKey = qualify(prefix, edge.from)
      const toKey = qualify(prefix, edge.to)
      if (references.has(fromKey) || references.has(toKey)) {
        edges.push(...rewire(edge))
      } else {
        edges.push({ ...edge, from: fromKey, to: toKey })
      }
    }
    return { nodes, edges, definitions: outDefinitions }
  }

  const expanded = await expandOne(root.graph, root.definitions, '', [], 0)
  if (errors.length > 0) return { ok: false, errors }
  if (expanded.nodes.length > limits.maxNodes) {
    return {
      ok: false,
      errors: [`expanded graph has ${String(expanded.nodes.length)} nodes, above the host ceiling of ${String(limits.maxNodes)}`],
    }
  }
  const order = new Map(expanded.nodes.map((node, index) => [node.id, index]))
  const sortedEdges = [...expanded.edges].sort((left, right) => {
    const leftFrom = order.get(left.from) ?? Number.MAX_SAFE_INTEGER
    const rightFrom = order.get(right.from) ?? Number.MAX_SAFE_INTEGER
    if (leftFrom !== rightFrom) return leftFrom - rightFrom
    const leftTo = order.get(left.to) ?? Number.MAX_SAFE_INTEGER
    const rightTo = order.get(right.to) ?? Number.MAX_SAFE_INTEGER
    return leftTo - rightTo
  })
  instances.sort((left, right) => left.path.localeCompare(right.path))
  return {
    ok: true,
    graph: {
      protocol: 'sop-graph/v2',
      kind: 'graph',
      nodes: expanded.nodes,
      edges: sortedEdges,
    },
    definitions: expanded.definitions,
    instances,
  }
}
