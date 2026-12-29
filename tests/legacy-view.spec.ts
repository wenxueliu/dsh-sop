import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { legacyPreviewCard, legacyTemplateCard, templateVersionDocument } from '../src/legacy-view.ts'
import type { NodeDefinition, TemplateRecord } from '../src/model.ts'
import type { StagedPreview } from '../src/service.ts'

const workA: NodeDefinition = {
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id: 'work-a',
  version: 1,
  inputs: ['prompt'],
  outputs: ['notes'],
  routes: ['ok'],
  dependencies: [{ id: 'base', version: 1 }],
  spec: { kind: 'agent', do: 'Do A', output: 'notes', acceptance: 'notes accepted' },
}

const checkA: NodeDefinition = {
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id: 'check-a',
  version: 1,
  spec: {
    kind: 'check',
    checks: [{
      id: 'c1',
      kind: 'model',
      rubric: 'judge the notes',
      causes: [{ id: 'bad', when: 'off-topic', failure_route: 'to-a' }],
    }],
    failure_routes: [{ id: 'to-a', targets: [{ node: 'a' }] }],
  },
}

const spliceA: NodeDefinition = {
  protocol: 'sop-graph/v2',
  kind: 'node-definition',
  id: 'splice-a',
  version: 2,
  spec: { kind: 'template', template_id: 'inner', version: 3 },
}

const record: TemplateRecord = {
  template_id: 'tpl-1',
  name: 'Graph template',
  description: 'authored graph',
  current_version: 1,
  versions: [{
    version: 1,
    created_at: 10,
    defaults: {
      provider: 'plugin-provider',
      agent: 'acp-default',
      model: 'm-default',
      reasoning_effort: 'medium',
      max_tokens: 100,
      agent_preset: 'coder-default',
      retry: { max_attempts: 2, backoff_ms: 10, max_backoff_ms: 20 },
      repair_budget: 3,
      check_parallelism: 2,
      check_timeout_ms: 1_500,
    },
    graph: {
      protocol: 'sop-graph/v2',
      kind: 'graph',
      nodes: [
        {
          id: 'a',
          definition: { id: 'work-a', version: 1 },
          config: {
            agent: 'acp',
            model: 'm-node',
            reasoning_effort: 'low',
            max_tokens: 50,
            agent_preset: 'coder',
            retry: { max_attempts: 2, backoff_ms: 5, max_backoff_ms: 10 },
            human: true,
            repair_budget: 4,
          },
        },
        {
          id: 'check',
          definition: { id: 'check-a', version: 1 },
          config: { repair_budget: 4 },
        },
        { id: 'splice', definition: { id: 'splice-a', version: 2 } },
        { id: 'missing', definition: { id: 'missing-def', version: 9 } },
      ],
      edges: [
        { from: 'a', to: 'check' },
        { from: 'a', to: 'splice' },
      ],
    },
  }],
}

const lookup = async (id: string, version: number): Promise<NodeDefinition | undefined> => {
  for (const definition of [workA, checkA, spliceA]) {
    if (definition.id === id && definition.version === version) return definition
  }
  return undefined
}

describe('legacyTemplateCard', () => {
  it('serves the authored graph, its referenced definitions, and the derived tasks', async () => {
    const card = await legacyTemplateCard(record, lookup)
    const versions = card.versions as Array<Record<string, unknown>>
    expect(versions[0]?.graph).toEqual(record.versions[0]?.graph)
    expect(versions[0]?.definitions).toEqual([workA, checkA, spliceA])
    const tasks = versions[0]?.tasks as Array<Record<string, unknown>>
    expect(tasks.map(task => task.id)).toEqual(['a', 'check', 'splice', 'missing'])
    expect(tasks[0]).toMatchObject({
      id: 'a',
      do: 'Do A',
      output: 'notes',
      dependsOn: [],
      agent: 'acp',
      model: 'm-node',
      reasoningEffort: 'low',
      maxTokens: 50,
      agentPreset: 'coder',
      retry: { maxAttempts: 2, backoffMs: 5, maxBackoffMs: 10 },
      human: true,
    })
    expect(tasks[1]).toMatchObject({
      id: 'check',
      dependsOn: ['a'],
      maxReturns: 4,
      checks: [{ kind: 'model', rubric: 'judge the notes' }],
    })
    expect(tasks[2]).toMatchObject({ id: 'splice', dependsOn: ['a'], subSop: { templateId: 'inner', version: 3 } })
    // A missing definition stays in the graph and gets a placeholder instruction.
    expect(tasks[3]).toMatchObject({ id: 'missing', do: 'definition missing-def@9' })
  })

  it('keeps the graph but omits a definition it cannot resolve', async () => {
    const card = await legacyTemplateCard(record, async (id, version) =>
      id === 'missing-def' ? undefined : lookup(id, version))
    const versions = card.versions as Array<Record<string, unknown>>
    expect(versions[0]?.graph).toEqual(record.versions[0]?.graph)
    expect(versions[0]?.definitions).toEqual([workA, checkA, spliceA])
  })

  it('sends the version defaults in camelCase, including agent, repair, and check fields', async () => {
    const card = await legacyTemplateCard(record, lookup)
    const versions = card.versions as Array<Record<string, unknown>>
    expect(versions[0]?.defaults).toEqual({
      provider: 'plugin-provider',
      agent: 'acp-default',
      model: 'm-default',
      reasoningEffort: 'medium',
      maxTokens: 100,
      agentPreset: 'coder-default',
      retry: { maxAttempts: 2, backoffMs: 10, maxBackoffMs: 20 },
      repairBudget: 3,
      checkParallelism: 2,
      checkTimeoutMs: 1_500,
    })
  })

  it('still ships the version YAML as a graph document without tasks', async () => {
    const version = record.versions[0]!
    const document = templateVersionDocument(record, version)
    const parsed = parse(document) as Record<string, unknown>
    expect(parsed.template_id).toBe('tpl-1')
    expect(parsed.name).toBe('Graph template')
    expect(parsed.description).toBe('authored graph')
    expect(parsed.defaults).toEqual(version.defaults)
    expect(parsed.graph).toEqual(version.graph)
    expect(parsed.tasks).toBeUndefined()
    expect(parsed.definitions).toBeUndefined()

    const card = await legacyTemplateCard(record, lookup)
    const documents = card.documents as Record<number, string>
    expect(parse(documents[1]!)).toEqual(parsed)
  })
})

describe('legacyPreviewCard', () => {
  const overlay: NodeDefinition = {
    protocol: 'sop-graph/v2',
    kind: 'node-definition',
    id: 'work-a',
    version: 1,
    spec: { kind: 'agent', do: 'Overlay A' },
  }

  it('serves the draft graph and definitions with the overlay applied, plus compatibility tasks', async () => {
    const graph = {
      protocol: 'sop-graph/v2' as const,
      kind: 'graph' as const,
      nodes: [
        { id: 'p-a', definition: { id: 'work-a', version: 1 } },
        { id: 'p-check', definition: { id: 'check-a', version: 1 } },
        { id: 'p-missing', definition: { id: 'missing-def', version: 1 } },
      ],
      edges: [{ from: 'p-a', to: 'p-check' }],
    }
    const staged: StagedPreview = {
      draft: {
        name: 'Preview template',
        description: 'draft graph',
        graph,
        defaults: {
          agent: 'acp-default',
          repair_budget: 2,
          check_parallelism: 2,
          check_timeout_ms: 1_000,
        },
        nodeDefinitions: [overlay],
      },
      target: { version: 4, templateId: 'tpl-1', currentVersion: 1 },
    }
    const lookedUp: Array<{ id: string; version: number }> = []
    const card = await legacyPreviewCard('sess-1', staged, async (id, version) => {
      lookedUp.push({ id, version })
      return id === 'check-a' && version === 1 ? checkA : undefined
    })
    const draft = card.draft as Record<string, unknown>
    expect(draft.graph).toEqual(graph)
    // The draft overlay supplies work-a; the catalog lookup supplies check-a;
    // the missing definition is not fabricated.
    expect(draft.definitions).toEqual([overlay, checkA])
    expect(lookedUp).not.toContainEqual({ id: 'work-a', version: 1 })
    const tasks = draft.tasks as Array<Record<string, unknown>>
    expect(tasks.map(task => task.id)).toEqual(['p-a', 'p-check', 'p-missing'])
    expect(tasks[0]).toMatchObject({ id: 'p-a', do: 'Overlay A' })
    expect(tasks[1]).toMatchObject({ id: 'p-check', dependsOn: ['p-a'] })
    expect(tasks[2]).toMatchObject({ id: 'p-missing', do: 'definition missing-def@1' })

    const documents = draft.documents as Record<number, string>
    const document = parse(documents[4]!) as Record<string, unknown>
    expect(document.graph).toEqual(graph)
    expect(document.tasks).toBeUndefined()
    expect(card.target).toEqual({ version: 4, templateId: 'tpl-1', currentVersion: 1 })
  })
})
