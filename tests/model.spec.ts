import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NodeDefinitionStore, dependencyClosureProblems } from '../src/definitions.ts'
import { validateGraph, topologicalLevels, graphHash } from '../src/graph.ts'
import { nodeDefinitionSchema, graphSchema } from '../src/model.ts'
import type { NodeDefinition } from '../src/model.ts'
import { parseTemplateAuthoringDocument, renderTemplateDocument, templateDraftDocument, buildTemplateVersion } from '../src/template-authoring.ts'
import { stringify } from 'yaml'

const work = (id: string, version = 1, extra: Partial<NodeDefinition> = {}): NodeDefinition => ({
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id,
  version,
  spec: { kind: 'agent', do: `do ${id}` },
  ...extra,
})

const graph = {
  protocol: 'sop-graph/v2' as const,
  kind: 'graph' as const,
  nodes: [
    { id: 'a', definition: { id: 'work-a', version: 1 } },
    { id: 'b', definition: { id: 'work-b', version: 1 } },
  ],
  edges: [{ from: 'a', to: 'b' }],
}

function catalog(...definitions: NodeDefinition[]): NodeDefinitionStore {
  return {
    resolve: async (id: string, version: number) => {
      const found = definitions.find(definition => definition.id === id && definition.version === version)
      if (found === undefined) return { status: 'missing' as const }
      return { status: 'available' as const, definition: found }
    },
    list: async () => definitions,
  } as unknown as NodeDefinitionStore
}

describe('model schemas', () => {
  it('accepts a node definition and rejects an unknown spec kind', () => {
    expect(nodeDefinitionSchema.safeParse(work('a')).success).toBe(true)
    expect(nodeDefinitionSchema.safeParse({ ...work('a'), spec: { kind: 'robot' } }).success).toBe(false)
  })

  it('accepts a graph with activation and bindings', () => {
    const result = graphSchema.safeParse({
      ...graph,
      nodes: [
        { id: 'a', definition: { id: 'work-a', version: 1 } },
        { id: 'b', definition: { id: 'work-b', version: 1 } },
      ],
      edges: [{ from: 'a', to: 'b', activation: { outcomes: ['success'], routes: ['ok'] }, bindings: [{ output: 'out', input: 'in' }] }],
    })
    expect(result.success).toBe(true)
  })
})

describe('node definition catalog', () => {
  it('stores immutable versions and resolves exact ranges', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-defs-'))
    const store = new NodeDefinitionStore(dir)
    await store.init()
    await store.put(work('a'))
    expect((await store.resolve('a', 1)).status).toBe('available')
    expect((await store.resolve('a', 2)).status).toBe('missing')
    await store.put(work('a', 2))
    expect((await store.list()).map(definition => definition.version)).toEqual([1, 2])
    await expect(store.put({ ...work('a'), spec: { kind: 'agent', do: 'changed' } })).rejects.toThrow(/different content/)
  })

  it('reports invalid files without exposing them as available', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-defs-'))
    const store = new NodeDefinitionStore(dir)
    await store.init()
    await mkdir(join(dir, 'a'), { recursive: true })
    await writeFile(join(dir, 'a', '1.yaml'), 'protocol: nope\n', 'utf8')
    expect((await store.list())).toEqual([])
    expect(store.getProblems().length).toBeGreaterThan(0)
  })

  it('resolves the full dependency closure and reports missing packages', async () => {
    const a = work('a', 1, { dependencies: [{ id: 'b', version: 1 }] })
    const b = work('b', 1)
    expect(await dependencyClosureProblems(a, catalog(a, b).resolve as never)).toEqual([])
    const missing = await dependencyClosureProblems(a, catalog(a).resolve as never)
    expect(missing).toHaveLength(1)
    expect(missing[0]).toContain('b@1')
  })
})

describe('graph validation', () => {
  it('accepts a sound graph', async () => {
    const defs = catalog(work('work-a'), work('work-b'))
    expect(await validateGraph(graph, { resolveDefinition: defs.resolve as never })).toEqual([])
  })

  it('reports duplicate ids, missing definitions, and cycles separately', async () => {
    const defs = catalog(work('work-a'), work('work-b'))
    const violations = await validateGraph({
      ...graph,
      nodes: [
        { id: 'a', definition: { id: 'work-a', version: 1 } },
        { id: 'a', definition: { id: 'work-b', version: 1 } },
        { id: 'c', definition: { id: 'missing', version: 1 } },
      ],
      edges: [{ from: 'a', to: 'c' }, { from: 'c', to: 'a' }],
    }, { resolveDefinition: defs.resolve as never })
    expect(violations.some(item => item.kind === 'structure' && /duplicate node id/.test(item.message))).toBe(true)
    expect(violations.some(item => item.kind === 'resolution' && /missing/.test(item.message))).toBe(true)
    expect(violations.some(item => item.kind === 'structure' && /cycle/.test(item.message))).toBe(true)
  })

  it('checks routes against the source definition and bindings against ports', async () => {
    const defs = catalog(
      work('work-a', 1, { outputs: ['out'], routes: ['ok'] }),
      work('work-b', 1, { inputs: ['in'], outputs: ['result'] }),
    )
    const violations = await validateGraph({
      ...graph,
      edges: [
        { from: 'a', to: 'b', activation: { outcomes: ['success'], routes: ['wrong'] }, bindings: [{ output: 'nope', input: 'bad' }] },
      ],
    }, { resolveDefinition: defs.resolve as never })
    expect(violations.some(item => /route "wrong"/.test(item.message))).toBe(true)
    expect(violations.some(item => /does not declare output "nope"/.test(item.message))).toBe(true)
    expect(violations.some(item => /does not declare input "bad"/.test(item.message))).toBe(true)
  })

  it('rejects runtime config on a template reference', async () => {
    const template = work('tmpl', 1, { spec: { kind: 'template', template_id: 'child' } })
    const defs = catalog(template, work('work-a'))
    const violations = await validateGraph({
      protocol: 'sop-graph/v2',
      kind: 'graph',
      nodes: [
        { id: 'ref', definition: { id: 'tmpl', version: 1 }, config: { retry: { max_attempts: 2 } } },
        { id: 'a', definition: { id: 'work-a', version: 1 } },
      ],
      edges: [],
    }, { resolveDefinition: defs.resolve as never, resolveTemplate: async () => ({ status: 'available' }) })
    expect(violations.some(item => /declares no runtime/.test(item.message))).toBe(true)
  })

  it('validates check failure routes and forbids self targets', async () => {
    const check: NodeDefinition = {
      protocol: 'sop-graph/v2',
      kind: 'node-definition',
      id: 'check',
      version: 1,
      routes: ['pass'],
      spec: {
        kind: 'check',
        checks: [
          { id: 'quality', kind: 'model', rubric: 'judge', causes: [{ id: 'bad', when: 'bad', failure_route: 'fix' }] },
        ],
        failure_routes: [
          { id: 'fix', targets: [{ node: 'self' }, { node: 'work' }] },
          { id: 'other', targets: [{ node: 'work' }] },
        ],
      },
    }
    const defs = catalog(check, work('work'))
    const violations = await validateGraph({
      protocol: 'sop-graph/v2',
      kind: 'graph',
      nodes: [
        { id: 'work', definition: { id: 'work', version: 1 } },
        { id: 'self', definition: { id: 'check', version: 1 } },
      ],
      edges: [{ from: 'work', to: 'self' }],
    }, { resolveDefinition: defs.resolve as never })
    expect(violations.some(item => /cannot target the current node itself/.test(item.message))).toBe(true)
    expect(violations.some(item => /is not declared/.test(item.message))).toBe(false)
  })

  it('requires a foreach boundary to depend on its source work node', async () => {
    const defs = catalog(work('work'), work('fan', 1, {
      spec: { kind: 'foreach', from: 'work', template_id: 'items' },
    }))
    const violations = await validateGraph({
      protocol: 'sop-graph/v2',
      kind: 'graph',
      nodes: [
        { id: 'work', definition: { id: 'work', version: 1 } },
        { id: 'fan', definition: { id: 'fan', version: 1 } },
      ],
      edges: [],
    }, { resolveDefinition: defs.resolve as never, resolveTemplate: async () => ({ status: 'available' }) })
    expect(violations.some(item => /must depend on its source/.test(item.message))).toBe(true)
  })
})

describe('layout and hashing', () => {
  it('ranks nodes after their sources', () => {
    const levels = topologicalLevels({
      ...graph,
      nodes: [
        ...graph.nodes,
        { id: 'c', definition: { id: 'work-b', version: 1 } },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }],
    })
    expect(levels.a).toBe(0)
    expect(levels.b).toBe(1)
    expect(levels.c).toBe(1)
  })

  it('hashes the graph and resolved definitions, so an edit changes the hash', () => {
    const a = work('work-a')
    const b = work('work-b')
    const first = graphHash(graph, new Map([['a', a], ['b', b]]), undefined)
    const second = graphHash(graph, new Map([['a', { ...a, version: 2 }], ['b', b]]), undefined)
    expect(first).not.toBe(second)
    expect(first).toBe(graphHash(graph, new Map([['b', b], ['a', a]]), undefined))
  })
})

describe('authoring document', () => {
  const yaml = (value: unknown): string => stringify(value, { lineWidth: 0 })

  it('parses a flat document with a graph and node definitions', () => {
    const parsed = parseTemplateAuthoringDocument(yaml({
      template_id: 'tpl',
      name: 'Template',
      defaults: { model: 'm' },
      graph,
      node_definitions: [work('work-a'), work('work-b')],
    }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.input.templateId).toBe('tpl')
    expect(parsed.input.nodeDefinitions?.map(definition => definition.id)).toEqual(['work-a', 'work-b'])
    expect(parsed.input.graph.nodes).toHaveLength(2)
  })

  it('accepts a full stored document and selects its current version', () => {
    const record = {
      template_id: 'tpl',
      name: 'Template',
      current_version: 2,
      versions: [
        { version: 1, created_at: 1, graph },
        { version: 2, created_at: 2, defaults: { model: 'v2' }, graph: { ...graph, edges: [] } },
      ],
    }
    const parsed = parseTemplateAuthoringDocument(renderTemplateDocument(record as never))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.input.defaults?.model).toBe('v2')
    expect(parsed.input.graph.edges).toEqual([])
  })

  it('reports both top-level and versioned graph as a violation', () => {
    const parsed = parseTemplateAuthoringDocument(yaml({
      template_id: 'tpl',
      name: 'Template',
      graph,
      versions: [{ version: 1, created_at: 1, graph }],
    }))
    expect(parsed.ok).toBe(false)
  })

  it('round-trips a draft document through YAML', () => {
    const input = { name: 'Template', graph, templateId: 'tpl' }
    expect(parseTemplateAuthoringDocument(yaml(templateDraftDocument(input)))).toMatchObject({ ok: true })
  })

  it('builds a version with a creation time and optional defaults', () => {
    const version = buildTemplateVersion({ name: 'T', graph }, 1, 10)
    expect(version).toEqual({ version: 1, created_at: 10, graph })
  })
})
