import { describe, expect, it } from 'vitest'
import { en, fill } from '../src/client/locales.ts'
import type { SopKey } from '../src/client/locales.ts'
import {
  definitionKey,
  definitionMapOf,
  graphDagTasks,
  graphLevels,
  incomingByNode,
  legacyDagTasks,
  templateVersionDagTasks,
} from '../src/client/template-graph.ts'
import type {
  NodeDefinitionView,
  TemplateGraphView,
  TemplateVersionView,
  TaskDefinitionView,
} from '../src/client/wire.ts'

const t = (key: SopKey) => en[key]

const definitions: NodeDefinitionView[] = [
  { id: 'agent-work', version: 1, spec: { kind: 'agent', do: 'Draft the article\nThen polish it', output: 'article' } },
  {
    id: 'check-work',
    version: 2,
    spec: {
      kind: 'check',
      checks: [{ id: 'claims', kind: 'model', rubric: 'Verify claims\nNo unsupported statement' }],
      failureRoutes: [{ id: 'to-draft', targets: [{ kind: 'node', node: 'draft' }] }],
    },
  },
  { id: 'splice-work', version: 1, spec: { kind: 'template', templateId: 'inner', version: 3 } },
  { id: 'fanout-work', version: 1, spec: { kind: 'foreach', from: 'research', templateId: 'inner', version: 4 } },
]

const graph: TemplateGraphView = {
  protocol: 'sop-graph/v2',
  kind: 'graph',
  nodes: [
    { id: 'research', definition: { id: 'agent-work', version: 1 } },
    { id: 'draft', definition: { id: 'agent-work', version: 1 } },
    { id: 'verify', definition: { id: 'check-work', version: 2 } },
    { id: 'splice', definition: { id: 'splice-work', version: 1 } },
    { id: 'fanout', definition: { id: 'fanout-work', version: 1 } },
    { id: 'missing', definition: { id: 'gone', version: 9 } },
  ],
  edges: [
    { from: 'research', to: 'draft' },
    { from: 'draft', to: 'verify' },
    { from: 'verify', to: 'splice' },
    { from: 'draft', to: 'fanout' },
  ],
}

describe('definition lookup', () => {
  it('keys definitions by exact id@version', () => {
    expect(definitionKey({ id: 'agent-work', version: 1 })).toBe('agent-work@1')
    const map = definitionMapOf({ definitions })
    expect(map.get('check-work@2')?.spec.kind).toBe('check')
    expect(map.size).toBe(4)
  })

  it('indexes incoming edges by target', () => {
    const incoming = incomingByNode(graph)
    expect(incoming.get('draft')).toEqual(['research'])
    expect(incoming.get('fanout')).toEqual(['draft'])
    expect(incoming.get('research')).toBeUndefined()
  })

  it('counts the authored graph depth from its edges', () => {
    expect(graphLevels(graph)).toBe(4)
  })
})

describe('graphDagTasks', () => {
  it('maps nodes to pending graph tasks with upstream edges and definition labels', () => {
    const tasks = graphDagTasks(graph, definitionMapOf({ definitions }), t)
    expect(tasks).toHaveLength(6)
    expect(tasks.every(task => task.status === 'pending')).toBe(true)
    expect(tasks.find(task => task.id === 'draft')?.dependsOn).toEqual(['research'])
    expect(tasks.find(task => task.id === 'verify')?.dependsOn).toEqual(['draft'])
    expect(tasks.find(task => task.id === 'draft')?.subtitle).toBe('agent · agent-work@v1')
    expect(tasks.find(task => task.id === 'verify')?.subtitle).toBe('check · check-work@v2')
    expect(tasks.find(task => task.id === 'splice')?.subtitle).toBe('template · splice-work@v1')
    expect(tasks.find(task => task.id === 'fanout')?.subtitle).toBe('foreach · fanout-work@v1')
  })

  it('carries the kind’s authored detail into the side panel', () => {
    const tasks = graphDagTasks(graph, definitionMapOf({ definitions }), t)
    const draft = tasks.find(task => task.id === 'draft')
    expect(draft?.instruction).toBe('article')
    expect(draft?.detail).toBe('Draft the article\nThen polish it')
    const verify = tasks.find(task => task.id === 'verify')
    expect(verify?.check).toBe(true)
    expect(verify?.instruction).toBe('Verify claims')
    expect(verify?.detail).toBe('Verify claims\nNo unsupported statement')
    expect(tasks.find(task => task.id === 'splice')?.instruction).toContain('inner')
    expect(tasks.find(task => task.id === 'fanout')?.instruction).toContain('research')
    expect(tasks.find(task => task.id === 'fanout')?.instruction).toContain('inner')
  })

  it('marks a missing definition instead of inventing its kind', () => {
    const tasks = graphDagTasks(graph, definitionMapOf({ definitions }), t)
    const missing = tasks.find(task => task.id === 'missing')
    expect(missing?.subtitle).toBe(fill(en['templates.definitionMissing'], { id: 'gone', version: 9 }))
    expect(missing?.instruction).toBeUndefined()
    expect(missing?.check).toBeUndefined()
  })
})

describe('templateVersionDagTasks', () => {
  const version: TemplateVersionView = {
    version: 1,
    graph,
    definitions,
    // Deliberately conflicting rows: a graph version must prefer its graph.
    tasks: [{ id: 'legacy-only', do: 'Should not draw', dependsOn: [] }],
  }

  it('prefers the graph when both graph and task rows are present', () => {
    const tasks = templateVersionDagTasks(version, t)
    expect(tasks.map(task => task.id)).toEqual(['research', 'draft', 'verify', 'splice', 'fanout', 'missing'])
    expect(tasks.some(task => task.id === 'legacy-only')).toBe(false)
  })

  it('falls back to task rows when the payload has no graph', () => {
    const legacy: TemplateVersionView = {
      version: 1,
      tasks: [{ id: 'legacy-only', do: 'Should draw', dependsOn: [] }],
    }
    expect(templateVersionDagTasks(legacy, t).map(task => task.id)).toEqual(['legacy-only'])
  })
})

describe('legacyDagTasks', () => {
  const tasks: TaskDefinitionView[] = [
    { id: 'draft', do: 'Write it', dependsOn: [], model: 'm1', output: 'draft.md' },
    { id: 'check', subSop: { templateId: 'fact-check', version: 2 }, dependsOn: ['draft'] },
  ]

  it('keeps the old task routing and splice wording for a graphless payload', () => {
    const converted = legacyDagTasks(tasks)
    expect(converted[0]).toMatchObject({ id: 'draft', subtitle: 'm1', detail: 'Write it', instruction: 'draft.md' })
    expect(converted[1]?.subtitle).toContain('fact-check')
    expect(converted[1]?.instruction).toBe('fact-check')
  })
})
