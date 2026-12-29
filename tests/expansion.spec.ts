import { describe, expect, it } from 'vitest'
import { expandTemplateReferences } from '../src/expansion.ts'
import type { ExpandedTemplateSource, TemplateExpansionLookup } from '../src/expansion.ts'
import type { NodeDefinition, SopGraph } from '../src/model.ts'

const work = (id: string, version = 1): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version,
  spec: { kind: 'agent', do: `do ${id}` },
})

const ref = (id: string, templateId: string, version?: number): NodeDefinition => ({
  protocol: 'sop-graph/v2', kind: 'node-definition', id, version: 1,
  spec: { kind: 'template', template_id: templateId, ...version === undefined ? {} : { version } },
})

const childGraph: SopGraph = {
  protocol: 'sop-graph/v2', kind: 'graph',
  nodes: [
    { id: 'a', definition: { id: 'work-a', version: 1 } },
    { id: 'b', definition: { id: 'work-b', version: 1 } },
  ],
  edges: [{ from: 'a', to: 'b' }],
}

const childSource = (name = 'child'): ExpandedTemplateSource => ({
  templateId: name, templateVersion: 1, templateName: name,
  graph: childGraph,
  definitions: new Map([['a', work('work-a')], ['b', work('work-b')]]),
})

const lookup = (sources: Record<string, ExpandedTemplateSource>, missing: string[] = []): TemplateExpansionLookup => async (id) => {
  if (missing.includes(id)) return { ok: false, reason: `template "${id}" is missing` }
  const source = sources[id]
  if (source === undefined) return { ok: false, reason: `template "${id}" is missing` }
  return { ok: true, source }
}

describe('template reference expansion', () => {
  it('qualifies referenced nodes and internal edges, and removes the reference node', async () => {
    const root = {
      graph: {
        protocol: 'sop-graph/v2' as const, kind: 'graph' as const,
        nodes: [
          { id: 'start', definition: { id: 'work-start', version: 1 } },
          { id: 'ref', definition: { id: 'tmpl', version: 1 } },
          { id: 'end', definition: { id: 'work-end', version: 1 } },
        ],
        edges: [
          { from: 'start', to: 'ref' },
          { from: 'ref', to: 'end' },
        ],
      },
      definitions: new Map([['start', work('work-start')], ['ref', ref('tmpl', 'child')], ['end', work('work-end')]]),
    }
    const result = await expandTemplateReferences(root, lookup({ child: childSource() }), { maxNodes: 64, maxDepth: 3 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.graph.nodes.map(node => node.id)).toEqual(['start', 'ref.a', 'ref.b', 'end'])
    expect(result.graph.edges.map(edge => `${edge.from}->${edge.to}`)).toEqual([
      'start->ref.a',
      'ref.a->ref.b',
      'ref.b->end',
    ])
    expect(result.instances).toEqual([{
      path: 'ref', templateId: 'child', templateVersion: 1, templateName: 'child', reference: 'ref',
    }])
    expect(result.definitions.get('ref.a')?.id).toBe('work-a')
    expect(result.definitions.has('ref')).toBe(false)
  })

  it('expands nested references and pins their paths', async () => {
    const outer = childSource()
    const nestedRoot: ExpandedTemplateSource = {
      templateId: 'outer', templateVersion: 1, templateName: 'outer',
      graph: {
        protocol: 'sop-graph/v2', kind: 'graph',
        nodes: [{ id: 'inner', definition: { id: 'tmpl', version: 1 } }],
        edges: [],
      },
      definitions: new Map([['inner', ref('tmpl', 'child')]]),
    }
    const root = {
      graph: {
        protocol: 'sop-graph/v2' as const, kind: 'graph' as const,
        nodes: [{ id: 'outer', definition: { id: 'tmpl-outer', version: 1 } }],
        edges: [],
      },
      definitions: new Map([['outer', ref('tmpl-outer', 'outer')]]),
    }
    const result = await expandTemplateReferences(root, lookup({ outer: nestedRoot, child: outer }), { maxNodes: 64, maxDepth: 3 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.graph.nodes.map(node => node.id)).toEqual(['outer.inner.a', 'outer.inner.b'])
    expect(result.instances.map(instance => instance.path)).toEqual(['outer', 'outer.inner'])
  })

  it('reports missing targets, recursive references, depth, and node ceilings', async () => {
    const missingResult = await expandTemplateReferences({
      graph: { protocol: 'sop-graph/v2', kind: 'graph', nodes: [{ id: 'r', definition: { id: 'tmpl', version: 1 } }], edges: [] },
      definitions: new Map([['r', ref('tmpl', 'nope')]]),
    }, lookup({}), { maxNodes: 64, maxDepth: 3 })
    expect(missingResult.ok).toBe(false)

    const recursiveSource: ExpandedTemplateSource = {
      templateId: 'a', templateVersion: 1, templateName: 'a',
      graph: { protocol: 'sop-graph/v2', kind: 'graph', nodes: [{ id: 'r', definition: { id: 'tmpl', version: 1 } }], edges: [] },
      definitions: new Map([['r', ref('tmpl', 'a')]]),
    }
    const recursive = await expandTemplateReferences({
      graph: { protocol: 'sop-graph/v2', kind: 'graph', nodes: [{ id: 'r', definition: { id: 'tmpl', version: 1 } }], edges: [] },
      definitions: new Map([['r', ref('tmpl', 'a')]]),
    }, lookup({ a: recursiveSource }), { maxNodes: 64, maxDepth: 3 })
    expect(recursive.ok).toBe(false)
    if (recursive.ok) return
    expect(recursive.errors[0]).toMatch(/recursive/)

    const tooDeep = await expandTemplateReferences({
      graph: { protocol: 'sop-graph/v2', kind: 'graph', nodes: [{ id: 'r', definition: { id: 'tmpl', version: 1 } }], edges: [] },
      definitions: new Map([['r', ref('tmpl', 'child')]]),
    }, lookup({ child: childSource() }), { maxNodes: 64, maxDepth: 0 })
    expect(tooDeep.ok).toBe(false)

    const tooLarge = await expandTemplateReferences({
      graph: { protocol: 'sop-graph/v2', kind: 'graph', nodes: [{ id: 'r', definition: { id: 'tmpl', version: 1 } }], edges: [] },
      definitions: new Map([['r', ref('tmpl', 'child')]]),
    }, lookup({ child: childSource() }), { maxNodes: 1, maxDepth: 3 })
    expect(tooLarge.ok).toBe(false)
  })
})
