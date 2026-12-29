/**
 * Graph structure, reference resolution, and validation.
 *
 * The graph is the protocol-shaped `sop-graph/v2` document inside one template
 * version. Validation reports structural problems separately from resolution
 * problems, so a bad edge is not mixed in with a missing node definition.
 * @module dsh-sop/graph
 */

import { createHash } from 'node:crypto'
import type {
  FailureRoute,
  FailureTarget,
  GraphEdge,
  GraphNode,
  NodeDefinition,
  SopGraph,
} from './model.ts'
import type { DefinitionResolution } from './definitions.ts'

/** One validation finding, classified by what kind of problem it is. */
export interface GraphViolation {
  kind: 'structure' | 'resolution' | 'capability'
  message: string
}

/** How the validator reaches the host's catalogs and limits. */
export interface GraphValidationOptions {
  resolveDefinition: (id: string, version: number) => Promise<DefinitionResolution>
  /** Resolve a referenced template version; absent means the check is skipped. */
  resolveTemplate?: (id: string, version: number | undefined) => Promise<{ status: 'available' | 'missing' | 'archived' }>
  /** Maximum node count after static expansion; defaults to the host ceiling. */
  maxNodes?: number
  /** Maximum template reference nesting; defaults to the host ceiling. */
  maxDepth?: number
}

/** One resolved template reference edge target. */
export interface ResolvedTemplateTarget {
  status: 'available' | 'missing' | 'archived'
}

/**
 * Canonical JSON with sorted object keys, for content hashes.
 * @param value - any JSON value.
 * @returns the stable string.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Hash one resolved graph snapshot; a later template edit cannot change it. */
export function graphHash(graph: SopGraph, definitions: ReadonlyMap<string, NodeDefinition>, defaults: unknown): string {
  const resolved = [...definitions.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, definition]) => [key, definition] as const)
  return createHash('sha256')
    .update(canonicalJson({ graph, definitions: resolved, defaults }))
    .digest('hex')
}

/** The key used for one exact definition version in a resolved map. */
export function definitionKey(id: string, version: number): string {
  return `${id}@${String(version)}`
}

/** Whether a node's definition is a template reference or a foreach boundary. */
export function isGraphShapingNode(definition: NodeDefinition): boolean {
  return definition.spec.kind === 'template' || definition.spec.kind === 'foreach'
}

/** Topological levels per node, roots first; all targets rank after their sources. */
export function topologicalLevels(graph: SopGraph): Record<string, number> {
  const levels: Record<string, number> = {}
  const incoming = new Map<string, string[]>()
  for (const node of graph.nodes) incoming.set(node.id, [])
  for (const edge of graph.edges) incoming.get(edge.to)?.push(edge.from)
  const visiting = new Set<string>()
  const visit = (id: string): number => {
    const cached = levels[id]
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    const sources = incoming.get(id) ?? []
    const level = sources.length === 0 ? 0 : Math.max(...sources.map(source => visit(source))) + 1
    visiting.delete(id)
    levels[id] = level
    return level
  }
  for (const node of graph.nodes) visit(node.id)
  return levels
}

/** Whether the graph contains a cycle; returns the offending ids for a message. */
export function cycleMembers(graph: SopGraph): string[] {
  const outgoing = new Map<string, string[]>()
  for (const node of graph.nodes) outgoing.set(node.id, [])
  for (const edge of graph.edges) outgoing.get(edge.from)?.push(edge.to)
  const color = new Map<string, 'white' | 'gray' | 'black'>()
  const stack: string[] = []
  let found: string[] = []
  const visit = (id: string): boolean => {
    const current = color.get(id) ?? 'white'
    if (current === 'gray') {
      const start = stack.indexOf(id)
      found = stack.slice(start < 0 ? 0 : start).concat(id)
      return true
    }
    if (current === 'black') return false
    color.set(id, 'gray')
    stack.push(id)
    for (const next of outgoing.get(id) ?? []) {
      if (visit(next)) return true
    }
    stack.pop()
    color.set(id, 'black')
    return false
  }
  for (const node of graph.nodes) {
    if (visit(node.id)) break
  }
  return found
}

/** Effective activation outcomes of an edge; absence means `success` only. */
export function edgeOutcomes(edge: GraphEdge): readonly string[] {
  return edge.activation?.outcomes ?? ['success']
}

/** Effective activation routes of an edge; absence means no route restriction. */
export function edgeRoutes(edge: GraphEdge): readonly string[] | undefined {
  return edge.activation?.routes
}

/**
 * Validate a graph's structure, references, routes, bindings, and node kinds.
 * @param graph - the graph document.
 * @param options - catalog resolution and limits.
 * @returns every finding, classified; empty when the graph is runnable.
 */
export async function validateGraph(graph: SopGraph, options: GraphValidationOptions): Promise<GraphViolation[]> {
  const violations: GraphViolation[] = []
  const definitions = new Map<string, NodeDefinition>()

  const ids = new Set<string>()
  for (const node of graph.nodes) {
    if (ids.has(node.id)) violations.push({ kind: 'structure', message: `nodes: duplicate node id "${node.id}"` })
    ids.add(node.id)
  }

  for (const node of graph.nodes) {
    const resolved = await options.resolveDefinition(node.definition.id, node.definition.version)
    if (resolved.status === 'missing') {
      violations.push({
        kind: 'resolution',
        message: `nodes[${node.id}].definition: ${definitionKey(node.definition.id, node.definition.version)} is missing from the node definition catalog`,
      })
      continue
    }
    if (resolved.status === 'invalid') {
      violations.push({
        kind: 'resolution',
        message: `nodes[${node.id}].definition: ${definitionKey(node.definition.id, node.definition.version)} is invalid: ${resolved.problems.join('; ')}`,
      })
      continue
    }
    definitions.set(node.id as string, resolved.definition)
    const spec = resolved.definition.spec
    if ((spec.kind === 'template' || spec.kind === 'foreach') && node.config !== undefined) {
      violations.push({
        kind: 'structure',
        message: `nodes[${node.id}].config: a ${spec.kind === 'template' ? 'template reference' : 'foreach boundary'} declares no runtime, retry, gate, or output fields`,
      })
    }
    if (spec.kind === 'foreach') {
      // A spliced template keeps its local node ids while its graph nodes gain a
      // `<reference>.` prefix. Resolve the foreach source in that same scope.
      const prefix = node.id.includes('.') ? node.id.slice(0, node.id.lastIndexOf('.') + 1) : ''
      const scoped = prefix === '' ? undefined : graph.nodes.find(candidate => candidate.id === prefix + spec.from)
      const source = scoped !== undefined && graph.edges.some(edge => edge.from === scoped.id && edge.to === node.id)
        ? scoped
        : graph.nodes.find(candidate => candidate.id === spec.from)
      const sourceId = source?.id ?? spec.from
      if (source === undefined) {
        violations.push({
          kind: 'structure',
          message: `nodes[${node.id}].spec.from: no node "${spec.from}" exists in this graph`,
        })
      } else {
        const sourceDefinition = definitions.get(source.id)
        if (sourceDefinition !== undefined && sourceDefinition.spec.kind !== 'agent') {
          violations.push({
            kind: 'structure',
            message: `nodes[${node.id}].spec.from: "${source.id}" must be a work node, not a ${sourceDefinition.spec.kind} node`,
          })
        }
        if (!graph.edges.some(edge => edge.from === source.id && edge.to === node.id)) {
          violations.push({
            kind: 'structure',
            message: `nodes[${node.id}].spec.from: the foreach boundary must depend on its source "${spec.from}" through an edge`,
          })
        }
      }
      if (sourceId === node.id) {
        violations.push({ kind: 'structure', message: `nodes[${node.id}].spec.from: a foreach boundary cannot be its own source` })
      }
    }
    if (spec.kind === 'template' && options.resolveTemplate !== undefined) {
      const target = await options.resolveTemplate(spec.template_id, spec.version)
      if (target.status !== 'available') {
        violations.push({
          kind: 'resolution',
          message: `nodes[${node.id}].spec.template_id: template "${spec.template_id}"${spec.version === undefined ? '' : ` version ${String(spec.version)}`} is ${target.status}`,
        })
      }
    }
    if (spec.kind === 'foreach' && options.resolveTemplate !== undefined) {
      const target = await options.resolveTemplate(spec.template_id, spec.version)
      if (target.status !== 'available') {
        violations.push({
          kind: 'resolution',
          message: `nodes[${node.id}].spec.template_id: template "${spec.template_id}"${spec.version === undefined ? '' : ` version ${String(spec.version)}`} is ${target.status}`,
        })
      }
    }
  }

  const pairs = new Set<string>()
  for (const edge of graph.edges) {
    const pair = `${edge.from}->${edge.to}`
    if (!ids.has(edge.from)) {
      violations.push({ kind: 'structure', message: `edges[${pair}].from: no node "${edge.from}" exists in this graph` })
      continue
    }
    if (!ids.has(edge.to)) {
      violations.push({ kind: 'structure', message: `edges[${pair}].to: no node "${edge.to}" exists in this graph` })
      continue
    }
    if (edge.from === edge.to) {
      violations.push({ kind: 'structure', message: `edges[${pair}]: a node cannot depend on itself` })
    }
    if (pairs.has(pair)) violations.push({ kind: 'structure', message: `edges[${pair}]: duplicate edge` })
    pairs.add(pair)
    const source = definitions.get(edge.from)
    const target = definitions.get(edge.to)
    if (edge.activation?.routes !== undefined) {
      if (edge.activation.routes.length !== new Set(edge.activation.routes).size) {
        violations.push({ kind: 'structure', message: `edges[${pair}].activation.routes: duplicate route name` })
      }
      const outcomes = edgeOutcomes(edge)
      if (outcomes.some(outcome => outcome !== 'success')) {
        violations.push({
          kind: 'structure',
          message: `edges[${pair}].activation: a route restriction applies only to a success outcome`,
        })
      }
      if (source !== undefined) {
        const declared = new Set(source.routes ?? [])
        for (const route of edge.activation.routes) {
          if (!declared.has(route)) {
            violations.push({ kind: 'structure', message: `edges[${pair}].activation.routes: route "${route}" is not declared by ${source.id}@${String(source.version)}` })
          }
        }
      }
    }
    if (edge.bindings !== undefined) {
      const outcomes = edgeOutcomes(edge)
      if (outcomes.some(outcome => outcome !== 'success')) {
        violations.push({ kind: 'structure', message: `edges[${pair}].bindings: a binding is carried only by a success outcome` })
      }
      const targetInputs = new Set<string>()
      for (const binding of edge.bindings) {
        if (source !== undefined && !(source.outputs ?? []).includes(binding.output)) {
          violations.push({ kind: 'structure', message: `edges[${pair}].bindings: ${source.id}@${String(source.version)} does not declare output "${binding.output}"` })
        }
        if (target !== undefined && !(target.inputs ?? []).includes(binding.input)) {
          violations.push({ kind: 'structure', message: `edges[${pair}].bindings: ${target.id}@${String(target.version)} does not declare input "${binding.input}"` })
        }
        if (targetInputs.has(binding.input)) {
          violations.push({ kind: 'structure', message: `edges[${pair}].bindings: input "${binding.input}" is bound twice on one edge` })
        }
        targetInputs.add(binding.input)
      }
    }
  }

  const cycle = cycleMembers(graph)
  if (cycle.length > 0) {
    violations.push({ kind: 'structure', message: `graph: dependency cycle through ${cycle.join(' -> ')}` })
  }

  for (const node of graph.nodes) {
    const definition = definitions.get(node.id)
    if (definition === undefined || definition.spec.kind !== 'check') continue
    const spec = definition.spec
    const routes = new Map<string, FailureRoute>()
    const declaredRoutes = node.config?.failure_routes ?? spec.failure_routes
    for (const route of declaredRoutes) {
      if (routes.has(route.id)) {
        violations.push({ kind: 'structure', message: `nodes[${node.id}].failure_routes: duplicate route id "${route.id}"` })
      }
      routes.set(route.id, route)
    }
    for (const route of declaredRoutes) {
      for (const target of route.targets) {
        await validateFailureTarget(node, route, target, graph, definitions, options, violations)
      }
    }
    const checkIds = new Set<string>()
    for (const check of spec.checks) {
      if (checkIds.has(check.id)) {
        violations.push({ kind: 'structure', message: `nodes[${node.id}].checks: duplicate check id "${check.id}"` })
      }
      checkIds.add(check.id)
      if (check.failure_route !== undefined && !routes.has(check.failure_route)) {
        violations.push({ kind: 'structure', message: `nodes[${node.id}].checks[${check.id}].failure_route: route "${check.failure_route}" is not declared` })
      }
      if (check.kind === 'model') {
        const causeIds = new Set<string>()
        for (const cause of check.causes) {
          if (causeIds.has(cause.id)) {
            violations.push({ kind: 'structure', message: `nodes[${node.id}].checks[${check.id}].causes: duplicate cause id "${cause.id}"` })
          }
          causeIds.add(cause.id)
          if (cause.failure_route !== undefined && !routes.has(cause.failure_route)) {
            violations.push({ kind: 'structure', message: `nodes[${node.id}].checks[${check.id}].causes[${cause.id}].failure_route: route "${cause.failure_route}" is not declared` })
          }
        }
      }
    }
  }

  const maxNodes = options.maxNodes ?? 64
  if (graph.nodes.length > maxNodes) {
    violations.push({ kind: 'capability', message: `graph: ${String(graph.nodes.length)} nodes exceed the host ceiling of ${String(maxNodes)}` })
  }
  return violations
}

/** Validate one failure route target against the graph and catalogs. */
async function validateFailureTarget(
  node: GraphNode,
  route: FailureRoute,
  target: FailureTarget,
  graph: SopGraph,
  definitions: ReadonlyMap<string, NodeDefinition>,
  options: GraphValidationOptions,
  violations: GraphViolation[],
): Promise<void> {
  if ('node' in target) {
    if (target.node === node.id) {
      violations.push({ kind: 'structure', message: `nodes[${node.id}].failure_routes[${route.id}]: a failure route cannot target the current node itself` })
      return
    }
    if (!graph.nodes.some(candidate => candidate.id === target.node)) {
      violations.push({ kind: 'structure', message: `nodes[${node.id}].failure_routes[${route.id}]: no node "${target.node}" exists in this graph` })
      return
    }
    const targetDefinition = definitions.get(target.node)
    if (targetDefinition !== undefined && targetDefinition.spec.kind === 'template') {
      // Template references are graph shaping, not capability targets.
      violations.push({ kind: 'structure', message: `nodes[${node.id}].failure_routes[${route.id}]: target "${target.node}" is a template reference, not a node capability` })
    }
    return
  }
  if ('definition' in target) {
    const resolved = await options.resolveDefinition(target.definition.id, target.definition.version)
    if (resolved.status !== 'available') {
      violations.push({
        kind: 'resolution',
        message: `nodes[${node.id}].failure_routes[${route.id}]: capability ${definitionKey(target.definition.id, target.definition.version)} is ${resolved.status}`,
      })
    }
    return
  }
  if (options.resolveTemplate !== undefined) {
    const resolved = await options.resolveTemplate(target.template.template_id, target.template.version)
    if (resolved.status !== 'available') {
      violations.push({
        kind: 'resolution',
        message: `nodes[${node.id}].failure_routes[${route.id}]: template capability "${target.template.template_id}" is ${resolved.status}`,
      })
    }
  }
}
