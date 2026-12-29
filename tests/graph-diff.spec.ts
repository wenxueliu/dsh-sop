import { describe, expect, it } from 'vitest'
import { diffGraphVersions, graphDiffCounts, stableText } from '../src/graph-diff.ts'
import type { GraphDiffVersion } from '../src/graph-diff.ts'
import type {
  NodeDefinitionView,
  TemplateGraphEdgeView,
  TemplateGraphNodeView,
  TemplateGraphView,
  TaskDefaultsView,
} from '../src/client/wire.ts'

const node = (id: string, overrides: Partial<TemplateGraphNodeView> = {}): TemplateGraphNodeView => ({
  id,
  definition: { id: 'work', version: 1 },
  ...overrides,
})

const edge = (from: string, to: string, overrides: Partial<TemplateGraphEdgeView> = {}): TemplateGraphEdgeView => ({
  from,
  to,
  ...overrides,
})

const definition = (id: string, version: number, overrides: Partial<NodeDefinitionView> = {}): NodeDefinitionView => ({
  id,
  version,
  spec: { kind: 'agent', do: `work ${id}` },
  ...overrides,
})

const graph = (nodes: TemplateGraphNodeView[], edges: TemplateGraphEdgeView[] = []): TemplateGraphView => ({
  protocol: 'sop-graph/v2',
  kind: 'graph',
  nodes,
  edges,
})

const version = (
  number: number,
  nodes: TemplateGraphNodeView[],
  options: {
    edges?: TemplateGraphEdgeView[]
    definitions?: NodeDefinitionView[]
    defaults?: TaskDefaultsView
  } = {},
): GraphDiffVersion => ({
  version: number,
  graph: graph(nodes, options.edges ?? []),
  ...options.definitions === undefined ? {} : { definitions: options.definitions },
  ...options.defaults === undefined ? {} : { defaults: options.defaults },
})

describe('diffGraphVersions', () => {
  it('reports an identical pair as empty with zero counts', () => {
    const diff = diffGraphVersions(version(1, [node('a')]), version(2, [node('a')]))
    expect(diff.empty).toBe(true)
    expect(graphDiffCounts(diff)).toEqual({
      nodes: { added: 0, removed: 0, changed: 0 },
      edges: { added: 0, removed: 0, changed: 0 },
      definitions: { added: 0, removed: 0, changed: 0 },
      defaults: 0,
    })
  })

  it('classifies nodes by id, preserving the newer order for additions', () => {
    const diff = diffGraphVersions(
      version(1, [node('a'), node('gone')]),
      version(2, [node('a'), node('b')]),
    )
    expect(diff.nodes.added.map(item => item.id)).toEqual(['b'])
    expect(diff.nodes.removed.map(item => item.id)).toEqual(['gone'])
    expect(diff.nodes.changed).toEqual([])
    expect(diff.nodes.added[0]?.after?.definition).toBe('work@1')
    expect(diff.nodes.removed[0]?.before?.definition).toBe('work@1')
  })

  it('compares definition references and node config field by field', () => {
    const diff = diffGraphVersions(
      version(1, [node('a', {
        definition: { id: 'work', version: 1 },
        config: {
          provider: 'p1',
          agent: 'a1',
          model: 'm1',
          reasoningEffort: 'low',
          maxTokens: 100,
          agentPreset: 'p1',
          retry: { maxAttempts: 2, backoffMs: 100 },
          human: true,
          repairBudget: 1,
          checkParallelism: 1,
          checkTimeoutMs: 1_000,
        },
      })]),
      version(2, [node('a', {
        definition: { id: 'work', version: 2 },
        config: {
          provider: 'p2',
          agent: 'a2',
          model: 'm2',
          reasoningEffort: 'high',
          maxTokens: 200,
          agentPreset: 'p2',
          retry: { maxAttempts: 3, backoffMs: 500, maxBackoffMs: 2_000 },
          repairBudget: 2,
          checkParallelism: 2,
          checkTimeoutMs: 2_000,
        },
      })]),
    )
    const changed = diff.nodes.changed[0]
    expect(changed?.id).toBe('a')
    expect(changed?.changes.map(change => change.field)).toEqual([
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
    ])
    expect(changed?.changes.find(change => change.field === 'definition')).toEqual({
      field: 'definition',
      before: 'work@1',
      after: 'work@2',
    })
    expect(changed?.changes.find(change => change.field === 'retry')).toEqual({
      field: 'retry',
      before: '×2 wait 100ms',
      after: '×3 wait 500ms cap 2000ms',
    })
    expect(changed?.changes.find(change => change.field === 'human')).toEqual({
      field: 'human',
      before: 'yes',
      after: 'no',
    })
  })

  it('compares node failure routes including their targets', () => {
    const diff = diffGraphVersions(
      version(1, [node('a', { config: { failureRoutes: [{ id: 'fix', targets: [{ kind: 'node', node: 'b' }] }] } })]),
      version(2, [node('a', {
        config: {
          failureRoutes: [
            { id: 'fix', targets: [{ kind: 'definition', definition: { id: 'repair', version: 1 } }] },
            { id: 'template-fix', targets: [{ kind: 'template', templateId: 'tpl', version: 2 }] },
          ],
        },
      })]),
    )
    const change = diff.nodes.changed[0]?.changes.find(item => item.field === 'failureRoutes')
    expect(change?.before).toContain('node b')
    expect(change?.after).toContain('definition repair@1')
    expect(change?.after).toContain('template tpl@2')
  })

  it('classifies edges by from → to and compares activation and bindings', () => {
    const diff = diffGraphVersions(
      version(1, [node('a'), node('b')], { edges: [edge('a', 'b'), edge('b', 'a')] }),
      version(2, [node('a'), node('b')], {
        edges: [
          edge('a', 'b', {
            activation: { outcomes: ['failure'], routes: ['to-a'] },
            bindings: [{ output: 'notes', input: 'source' }],
          }),
        ],
      }),
    )
    expect(diff.edges.added).toEqual([])
    expect(diff.edges.removed.map(item => item.id)).toEqual(['b → a'])
    const change = diff.edges.changed[0]
    expect(change?.id).toBe('a → b')
    expect(change?.changes.map(item => item.field)).toEqual(['activation', 'bindings'])
    expect(change?.changes[0]).toEqual({
      field: 'activation',
      before: '',
      after: 'outcomes: failure · routes: to-a',
    })
    expect(change?.changes[1]).toEqual({
      field: 'bindings',
      before: '',
      after: 'notes → source',
    })
  })

  it('compares definitions by id@version, including ports, dependencies, and spec', () => {
    const diff = diffGraphVersions(
      version(1, [node('a')], {
        definitions: [
          definition('work', 1, { inputs: ['in'], outputs: ['out'], routes: ['ok'], dependencies: [{ id: 'base', version: 1 }] }),
          definition('gone', 1),
        ],
      }),
      version(2, [node('a')], {
        definitions: [
          definition('work', 1, {
            inputs: ['in2'],
            outputs: ['out2'],
            routes: ['ok', 'fix'],
            dependencies: [{ id: 'base', version: 2 }],
            spec: { kind: 'agent', do: 'different' },
          }),
          definition('added', 1),
        ],
      }),
    )
    expect(diff.definitions.added.map(item => item.id)).toEqual(['added@1'])
    expect(diff.definitions.removed.map(item => item.id)).toEqual(['gone@1'])
    const change = diff.definitions.changed[0]
    expect(change?.id).toBe('work@1')
    expect(change?.changes.map(item => item.field)).toEqual(['spec', 'inputs', 'outputs', 'routes', 'dependencies'])
    expect(change?.changes.find(item => item.field === 'inputs')).toMatchObject({ before: 'in', after: 'in2' })
    expect(change?.changes.find(item => item.field === 'dependencies')).toMatchObject({ before: 'base@1', after: 'base@2' })
  })

  it('compares definition kind and treats a reordered but equal spec as unchanged', () => {
    const reordered = diffGraphVersions(
      version(1, [node('a')], { definitions: [definition('work', 1)] }),
      version(2, [node('a')], {
        definitions: [{ id: 'work', version: 1, spec: { do: 'work work', kind: 'agent' } as unknown as NodeDefinitionView['spec'] }],
      }),
    )
    expect(reordered.empty).toBe(true)

    const kindChanged = diffGraphVersions(
      version(1, [node('a')], { definitions: [definition('work', 1)] }),
      version(2, [node('a')], {
        definitions: [{
          id: 'work',
          version: 1,
          spec: {
            kind: 'check',
            checks: [{ id: 'c', kind: 'model', rubric: 'judge' }],
            failureRoutes: [{ id: 'fix', targets: [{ kind: 'node', node: 'a' }] }],
          },
        }],
      }),
    )
    expect(kindChanged.definitions.changed[0]?.changes.map(item => item.field)).toEqual(['kind', 'spec'])
  })

  it('compares defaults including agent, repair, and check knobs', () => {
    const diff = diffGraphVersions(
      version(1, [node('a')], {
        defaults: {
          provider: 'p1',
          agent: 'a1',
          model: 'm1',
          reasoningEffort: 'low',
          maxTokens: 100,
          agentPreset: 'preset1',
          retry: { maxAttempts: 2 },
          repairBudget: 1,
          checkParallelism: 1,
          checkTimeoutMs: 1_000,
        },
      }),
      version(2, [node('a')], {
        defaults: {
          provider: 'p2',
          agent: 'a2',
          model: 'm2',
          reasoningEffort: 'high',
          maxTokens: 200,
          agentPreset: 'preset2',
          retry: { maxAttempts: 3 },
          repairBudget: 2,
          checkParallelism: 2,
          checkTimeoutMs: 2_000,
        },
      }),
    )
    expect(diff.defaults.map(item => item.field)).toEqual([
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
    ])
    expect(diff.nodes).toEqual({ added: [], removed: [], changed: [] })
    expect(diff.empty).toBe(false)
  })

  it('reports counts across categories', () => {
    const diff = diffGraphVersions(
      version(1, [node('a'), node('old')], {
        edges: [edge('a', 'old')],
        definitions: [definition('work', 1), definition('gone', 1)],
        defaults: { model: 'm1' },
      }),
      version(2, [node('a', { config: { model: 'm2' } }), node('new')], {
        edges: [edge('a', 'new')],
        definitions: [definition('work', 1), definition('added', 1)],
        defaults: { model: 'm2' },
      }),
    )
    expect(graphDiffCounts(diff)).toEqual({
      nodes: { added: 1, removed: 1, changed: 1 },
      edges: { added: 1, removed: 1, changed: 0 },
      definitions: { added: 1, removed: 1, changed: 0 },
      defaults: 1,
    })
  })
})

describe('stableText', () => {
  it('sorts object keys so equivalent specs compare equal', () => {
    expect(stableText({ b: 1, a: { d: true, c: [2, 1] } })).toBe(stableText({ a: { c: [2, 1], d: true }, b: 1 }))
    expect(stableText({ a: 1 })).not.toBe(stableText({ a: 2 }))
    expect(stableText(undefined)).toBe('')
  })
})
