/**
 * Page-level render tests: the template list, a template detail with its DAG,
 * the run list, and a run detail.
 *
 * These mount into a real DOM so effects run — the pages load their catalog in
 * an effect, so a static render would only ever see the loading state. The
 * catalog client is stubbed, so no network is involved.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ReactElement } from 'react'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { en, fill } from '../src/client/locales.ts'
import type { SopKey } from '../src/client/locales.ts'
import type { IndexedRunView, TemplateSummaryView } from '../src/client/wire.ts'
import type { SessionListLike, SessionTarget, WorkspaceSnapshotLike } from '../src/client/contract.ts'
import { parseTemplateAuthoringDocument } from '../src/template-authoring.ts'

// React only batches into a test-friendly queue when it is told it runs under a
// test; without the flag every `act` warns.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = (key: SopKey) => en[key]

// The primitives package cannot load under Node: it imports its own CSS modules
// and peer packages. These views use it for icons only.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconChevronDownOutlineRegular: () => <span aria-hidden>▾</span>,
  IconChevronUpOutlineRegular: () => <span aria-hidden>▴</span>,
  IconDownloadOutlineRegular: () => <span aria-hidden>⤓</span>,
  IconFullscreenOutlineRegular: () => <span aria-hidden>⛶</span>,
  IconRefreshOutlineRegular: () => <span aria-hidden>↻</span>,
  IconSearchOutlineRegular: () => <span aria-hidden>⌕</span>,
  IconChecklistOutlineRegular: () => <span aria-hidden>☑</span>,
  IconCompareSplitOutlineRegular: () => <span aria-hidden>⧉</span>,
}))

const catalog = vi.hoisted(() => ({
  fetchTemplates: vi.fn(),
  fetchTemplateDetail: vi.fn(),
  fetchRuns: vi.fn(),
  fetchRunDetail: vi.fn(),
  openTemplateFile: vi.fn(),
  saveTemplateVersion: vi.fn(),
}))

vi.mock('../src/client/catalog.ts', () => ({
  CatalogError: class CatalogError extends Error {},
  fetchTemplates: catalog.fetchTemplates,
  fetchTemplateDetail: catalog.fetchTemplateDetail,
  fetchRuns: catalog.fetchRuns,
  fetchRunDetail: catalog.fetchRunDetail,
  openTemplateFile: catalog.openTemplateFile,
  saveTemplateVersion: catalog.saveTemplateVersion,
}))

const { TemplatesView } = await import('../src/client/TemplatesView.tsx')
const { RunsView } = await import('../src/client/RunsView.tsx')
const { SopsPage } = await import('../src/client/SopsPage.tsx')
const { configDocument } = await import('../src/client/ConfigView.tsx')

const definitions = [
  {
    id: 'research-work',
    version: 1,
    spec: { kind: 'agent' as const, do: 'Research cooling', output: 'notes' },
  },
  {
    id: 'draft-work',
    version: 1,
    spec: { kind: 'agent' as const, do: 'Draft 800 words' },
  },
  {
    id: 'check-claims',
    version: 1,
    spec: {
      kind: 'check' as const,
      checks: [{
        id: 'claims',
        kind: 'model' as const,
        rubric: 'Check claims',
        causes: [{ id: 'missing', when: 'Claims are missing', failureRoute: 'to-draft' }],
      }],
      failureRoutes: [{ id: 'to-draft', targets: [{ kind: 'node' as const, node: 'draft' }] }],
    },
  },
]

const templates: TemplateSummaryView[] = [{
  id: 'tpl-1',
  name: 'tech-article',
  description: 'research, draft, review',
  currentVersion: 2,
  versions: [
    {
      version: 1,
      tasks: [{ id: 'research', do: 'Research cooling', dependsOn: [] }],
      graph: {
        protocol: 'sop-graph/v2',
        kind: 'graph',
        nodes: [{ id: 'research', definition: { id: 'research-work', version: 1 } }],
        edges: [],
      },
      definitions,
    },
    {
      version: 2,
      tasks: [
        { id: 'research', do: 'Research cooling', dependsOn: [], output: 'notes' },
        { id: 'draft', do: 'Draft 800 words', dependsOn: ['research'], agent: 'acp' },
        { id: 'factcheck', do: 'Check claims', dependsOn: ['draft'] },
      ],
      graph: {
        protocol: 'sop-graph/v2',
        kind: 'graph',
        nodes: [
          {
            id: 'research',
            definition: { id: 'research-work', version: 1 },
            config: { failureRoutes: [{ id: 'retry-research', targets: [{ kind: 'node', node: 'research' }] }] },
          },
          { id: 'draft', definition: { id: 'draft-work', version: 1 }, config: { agent: 'acp' } },
          { id: 'factcheck', definition: { id: 'check-claims', version: 1 }, config: { human: true } },
        ],
        edges: [
          { from: 'research', to: 'draft' },
          { from: 'draft', to: 'factcheck' },
        ],
      },
      definitions,
    },
  ],
}]

const run: IndexedRunView = {
  runId: 'run-1',
  sessionId: 'session-1',
  templateId: 'tpl-1',
  templateName: 'tech-article',
  templateVersion: 2,
  status: 'running',
  startedAt: Date.now() - 4_000,
  params: { topic: 'cooling' },
  tasks: [
    { id: 'research', status: 'done', title: 'Research cooling', dependsOn: [], output: 'notes' },
    { id: 'draft', status: 'in_progress', title: 'Draft 800 words', dependsOn: ['research'], agent: 'acp' },
    { id: 'factcheck', status: 'pending', title: 'Check claims', dependsOn: ['draft'] },
  ],
}

/** A run whose sessions the index lists: a container, one task, and a retried task. */
const sessionRun: IndexedRunView = {
  runId: 'run-sessions',
  sessionId: 'session-owner',
  containerSessionId: 'session-container',
  templateId: 'tpl-1',
  templateName: 'tech-article',
  templateVersion: 2,
  status: 'running',
  startedAt: Date.now() - 2_000,
  tasks: [
    { id: 'research', status: 'done', title: 'Research cooling', dependsOn: [], childSessionId: 'session-research', attemptSessions: ['session-research'] },
    { id: 'draft', status: 'in_progress', title: 'Draft 800 words', dependsOn: ['research'], childSessionId: 'session-draft-2', attemptSessions: ['session-draft-1', 'session-draft-2'] },
  ],
}

const sessionSnapshots: SessionListLike = {
  ids: ['session-owner', 'session-container', 'session-research', 'session-draft-1', 'session-draft-2'],
  byId: {
    'session-owner': { id: 'session-owner', cwd: '/work/alpha' },
    'session-container': { id: 'session-container', cwd: '/work/alpha' },
    'session-research': { id: 'session-research', cwd: '/work/alpha' },
    'session-draft-1': { id: 'session-draft-1', cwd: '/work/beta' },
    'session-draft-2': { id: 'session-draft-2', cwd: '/work/beta' },
  },
}

const workspaceSnapshots: WorkspaceSnapshotLike = {
  items: [
    { workspaceId: 'w-alpha', path: '/work/alpha', title: 'Alpha Workspace' },
    { workspaceId: 'w-beta', path: '/work/beta', title: 'Beta Workspace' },
  ],
}

const sessionListSource = () => ({
  getSnapshot: () => sessionSnapshots,
  subscribe: () => () => undefined,
})

const workspaceListSource = () => ({
  getSnapshot: () => workspaceSnapshots,
  subscribe: () => () => undefined,
})

/** Mount into a detached container and let the effects settle. */
async function mount(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(element)
    // Two ticks: one for the pending fetch, one for the state update it causes.
    await Promise.resolve()
  })
  return container
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('SopsPage', () => {
  it('opens on the template tab with all three tabs offered', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    const container = await mount(<SopsPage t={t} openSession={() => undefined} />)
    const tabs = [...container.querySelectorAll('.dsh-sop-tab')]
    expect(tabs.map(tab => tab.textContent)).toEqual([
      en['sops.tabTemplates'], en['sops.tabRuns'], en['sops.tabSessions'],
    ])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
  })

  it('opens the session index from the third tab', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    catalog.fetchRuns.mockResolvedValue([sessionRun])
    const opened: SessionTarget[] = []
    const container = await mount(
      <SopsPage
        t={t}
        openSession={sessionId => { opened.push(sessionId) }}
        sessionList={sessionListSource}
        workspaceList={workspaceListSource}
      />,
    )
    const sessionsTab = [...container.querySelectorAll('.dsh-sop-tab')][2] as HTMLElement
    await act(async () => { sessionsTab.click(); await Promise.resolve() })
    expect(container.textContent).toContain(sessionRun.containerSessionId)
    expect(container.textContent).toContain('Alpha Workspace')
    expect(container.textContent).toContain('Beta Workspace')
    // Container first, then tasks in template order, attempts oldest first.
    const openButtons = [...container.querySelectorAll('button')]
      .filter(button => button.textContent === en['sessions.open'])
    expect(openButtons).toHaveLength(4)
    await act(async () => { (openButtons[1] as HTMLElement).click() })
    expect(opened).toEqual(['session-research'])
  })

  it('switches to the instance tab on click', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    catalog.fetchRuns.mockResolvedValue([run])
    const container = await mount(<SopsPage t={t} openSession={() => undefined} />)
    const runsTab = [...container.querySelectorAll('.dsh-sop-tab')][1] as HTMLElement
    await act(async () => { runsTab.click(); await Promise.resolve() })
    expect(container.textContent).toContain('run-1')
    expect(container.textContent).toContain(en['runs.colTemplate'])
  })
})

describe('TemplatesView', () => {
  it('lists templates with version, task, and description', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    const text = container.textContent ?? ''
    expect(text).toContain('tech-article')
    expect(text).toContain('research, draft, review')
    expect(text).toContain('tpl-1')
    // The index is a sheet: the current issue, the node count and the plan's
    // depth are columns rather than labels on a card.
    const headers = [...container.querySelectorAll('thead th')].map(th => th.textContent)
    expect(headers).toContain(en['templates.colCurrent'])
    expect(headers).toContain(en['templates.colLevels'])
    const cells = [...(container.querySelector('tbody tr') as Element).querySelectorAll('td')]
      .map(td => td.textContent?.trim())
    expect(cells[1]).toContain('tech-article')
    expect(cells[2]).toBe('v2')
    expect(cells[3]).toBe('3')
    expect(cells[4]).toMatch(/^\d+$/)
  })

  it('takes the node count and levels from the graph when legacy rows disagree', async () => {
    const conflicting: TemplateSummaryView = {
      id: 'tpl-conflict',
      name: 'conflicted',
      currentVersion: 1,
      versions: [{
        version: 1,
        tasks: [
          { id: 'one', do: 'One', dependsOn: [] },
          { id: 'two', do: 'Two', dependsOn: ['one'] },
          { id: 'three', do: 'Three', dependsOn: ['two'] },
        ],
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            { id: 'graph-a', definition: { id: 'work', version: 1 } },
            { id: 'graph-b', definition: { id: 'work', version: 1 } },
          ],
          edges: [{ from: 'graph-a', to: 'graph-b' }],
        },
      }],
    }
    catalog.fetchTemplates.mockResolvedValue([conflicting])
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    const cells = [...(container.querySelector('tbody tr') as Element).querySelectorAll('td')]
      .map(td => td.textContent?.trim())
    expect(cells[3]).toBe('2')
    expect(cells[4]).toBe('2')
  })

  it('sends the search term to the Host, which does the filtering', async () => {
    // The catalog can outgrow what a client should pull, so the box is a Host
    // query rather than a filter over an already-fetched list.
    catalog.fetchTemplates.mockResolvedValue(templates)
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    expect(catalog.fetchTemplates).toHaveBeenLastCalledWith({ query: '', includeArchived: false })

    const input = container.querySelector('input[type="search"]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, 'zzz-no-match')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      // The debounce is 250 ms; advancing past it is what makes the read happen.
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(catalog.fetchTemplates).toHaveBeenLastCalledWith({ query: 'zzz-no-match', includeArchived: false })
  })

  it('asks the Host for archived templates when the toggle is set', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    const toggle = container.querySelector('.dsh-sop-toggle input') as HTMLInputElement
    await act(async () => {
      toggle.click()
      await Promise.resolve()
    })
    expect(catalog.fetchTemplates).toHaveBeenLastCalledWith({ query: '', includeArchived: true })
  })

  it('marks an archived template and explains an empty filtered list', async () => {
    catalog.fetchTemplates.mockResolvedValue([{ ...templates[0]!, archived: true }])
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    expect(container.textContent).toContain(en['templates.archived'])
  })

  it('opens a template detail with its DAG and task table', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    catalog.fetchTemplateDetail.mockResolvedValue({ template: templates[0], runs: [run], defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 } })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    const card = container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement
    await act(async () => { card.click(); await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain(en['templates.graphTitle'])
    // Three nodes of v2, with their authored edges.
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(3)
    expect(container.querySelectorAll('.dsh-sop-dagEdge')).toHaveLength(2)
    expect(text).toContain(en['templates.runsTitle'])
    expect(text).toContain('run-1')
    // The version picker can show the older, single-task version.
    const chips = [...container.querySelectorAll('.dsh-sop-versionChip')] as HTMLElement[]
    expect(chips).toHaveLength(2)
    await act(async () => { chips[0]?.click(); await Promise.resolve() })
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(1)
  })

  it('shows authored nodes, edges, and node definitions for a graph version', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    catalog.fetchTemplateDetail.mockResolvedValue({ template: templates[0], runs: [], defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 } })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const text = container.textContent ?? ''
    expect(text).toContain(en['templates.nodeTitle'])
    expect(text).toContain(en['templates.edgeTitle'])
    expect(text).toContain(en['templates.definitionTitle'])
    expect(text).toContain('research-work@1')
    expect(text).toContain('check-claims@1')
    const nodeHeaders = [...container.querySelectorAll('.dsh-sop-table thead th')].map(th => th.textContent)
    expect(nodeHeaders).toContain(en['templates.nodeDefinition'])
    expect(nodeHeaders).toContain(en['templates.nodeKind'])
    expect(nodeHeaders).toContain(en['templates.edgeActivation'])
    const sections = [...container.querySelectorAll('.dsh-sop-section')]
    const edges = sections.find(section => section.querySelector('h2')?.textContent === en['templates.edgeTitle'])
    expect(edges?.querySelectorAll('tbody tr')).toHaveLength(2)
    const definitionSection = sections.find(section => section.querySelector('h2')?.textContent === en['templates.definitionTitle'])
    expect(definitionSection?.querySelectorAll('details')).toHaveLength(3)
    expect(definitionSection?.textContent).toContain('Draft 800 words')
    expect(definitionSection?.textContent).toContain(en['templates.kind.check'])
    // The check node's human gate and the draft node's agent are authored config.
    expect(text).toContain('agent=acp')
    expect(text).toContain('failure_routes=retry-research')
    expect(text).toContain(en['templates.nodeHumanGate'])
    // A graph version never falls back to the old task table.
    expect(nodeHeaders).not.toContain(en['dag.dependsOn'])
    expect(nodeHeaders).not.toContain(en['task.output'])
  })

  it('marks a node whose definition is missing instead of drawing it as a normal node', async () => {
    const missingTemplate: TemplateSummaryView = {
      id: 'tpl-missing',
      name: 'missing-definition',
      currentVersion: 1,
      versions: [{
        version: 1,
        tasks: [],
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [{ id: 'orphan', definition: { id: 'gone', version: 9 } }],
          edges: [],
        },
      }],
    }
    catalog.fetchTemplates.mockResolvedValue([missingTemplate])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: missingTemplate,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const text = container.textContent ?? ''
    const missing = fill(en['templates.definitionMissing'], { id: 'gone', version: 9 })
    expect(text).toContain(missing)
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(1)
  })

  it('renders every authored node config tag and the edge activation and bindings', async () => {
    const detailed: TemplateSummaryView = {
      id: 'tpl-detailed',
      name: 'detailed',
      currentVersion: 1,
      versions: [{
        version: 1,
        tasks: [],
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            {
              id: 'a',
              definition: { id: 'work-a', version: 1 },
              config: {
                human: true,
                retry: { maxAttempts: 3, backoffMs: 10, maxBackoffMs: 20 },
                provider: 'node-provider',
                agent: 'node-agent',
                model: 'node-model',
                reasoningEffort: 'high',
                maxTokens: 900,
                agentPreset: 'node-preset',
                repairBudget: 2,
                checkParallelism: 4,
                checkTimeoutMs: 1_200,
                failureRoutes: [{ id: 'retry-a', targets: [{ kind: 'node', node: 'a' }] }],
              },
            },
            { id: 'b', definition: { id: 'work-b', version: 1 } },
          ],
          edges: [
            {
              from: 'a',
              to: 'b',
              activation: { outcomes: ['success', 'failure'], routes: ['ok'] },
              bindings: [{ output: 'notes', input: 'prompt' }],
            },
            { from: 'b', to: 'a' },
          ],
        },
        definitions: [
          { id: 'work-a', version: 1, spec: { kind: 'agent' as const, do: 'Do A' } },
          { id: 'work-b', version: 1, spec: { kind: 'agent' as const, do: 'Do B' } },
        ],
      }],
    }
    catalog.fetchTemplates.mockResolvedValue([detailed])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: detailed,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const sections = [...container.querySelectorAll('.dsh-sop-section')]
    const nodesSection = sections.find(section => section.querySelector('h2')?.textContent === en['templates.nodeTitle'])
    const row = [...(nodesSection?.querySelectorAll('tbody tr') ?? [])]
      .find(candidate => candidate.querySelector('td')?.textContent?.trim() === 'a')
    const rowText = row?.textContent ?? ''
    // Every authored node config field reaches the table as its own tag.
    expect(rowText).toContain(en['templates.nodeHumanGate'])
    expect(rowText).toContain(fill(en['templates.nodeRetry'], { n: 3 }))
    for (const tag of [
      'provider=node-provider',
      'agent=node-agent',
      'model=node-model',
      'reasoning_effort=high',
      'max_tokens=900',
      'agent_preset=node-preset',
      'repair_budget=2',
      'check_parallelism=4',
      'check_timeout_ms=1200',
      'failure_routes=retry-a',
    ]) {
      expect(rowText).toContain(tag)
    }
    const edgesSection = sections.find(section => section.querySelector('h2')?.textContent === en['templates.edgeTitle'])
    const edgeRows = [...(edgesSection?.querySelectorAll('tbody tr') ?? [])]
    expect(edgeRows).toHaveLength(2)
    const explicit = edgeRows[0]?.textContent ?? ''
    expect(explicit).toContain(fill(en['templates.edgeOutcomes'], { value: 'success, failure' }))
    expect(explicit).toContain(fill(en['templates.edgeRoutes'], { value: 'ok' }))
    expect(explicit).toContain('notes → prompt')
    // An edge without an authored rule says what happens by default.
    const implicit = edgeRows[1]?.textContent ?? ''
    expect(implicit).toContain(en['templates.edgeDefaultActivation'])
    expect(implicit).toContain('∅')
  })

  it('shows the empty state on an empty host', async () => {
    catalog.fetchTemplates.mockResolvedValue([])
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    expect(container.textContent).toContain(en['templates.empty'])
    expect(container.textContent).toContain(en['templates.emptyHint'])
  })

  it('shows a retryable failure when the catalog cannot be read', async () => {
    catalog.fetchTemplates.mockRejectedValue(new Error('boom'))
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    expect(container.textContent).toContain(en['sops.failed'])
    expect(container.textContent).toContain('boom')
    expect(container.textContent).toContain(en['sops.retry'])
  })
})

describe('RunsView', () => {
  it('lists runs with progress, filter chips, and a meter', async () => {
    catalog.fetchRuns.mockResolvedValue([run])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    const text = container.textContent ?? ''
    expect(text).toContain('run-1')
    expect(text).toContain('tech-article')
    expect(text).toContain(en['run.status.running'])
    expect(text).toContain('1/3')
    // all, running, awaiting a person, succeeded, failed, aborted
    expect(container.querySelectorAll('.dsh-sop-chip')).toHaveLength(6)
    expect(container.querySelector('.dsh-sop-meter > span')).not.toBeNull()
  })

  it('shows a run parked at a gate as waiting for a person, not as running', async () => {
    // The catalog only records `running`, so the page has to derive the wait from
    // the graph; otherwise the one run that needs a decision reads as busy.
    const gated: IndexedRunView = {
      ...run,
      tasks: [
        { id: 'architecture', status: 'done', title: 'Architect it', dependsOn: [], output: 'the design' },
        { id: 'sign-off', status: 'awaiting_human', title: 'Sign off', dependsOn: ['architecture'], human: true, round: 1 },
        { id: 'build', status: 'pending', title: 'Build it', dependsOn: ['sign-off'] },
      ],
    }
    catalog.fetchRuns.mockResolvedValue([gated])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    const text = container.textContent ?? ''
    // The chip row always names every filter, so the assertion is on the row's
    // own status cell rather than on the page text.
    const statusCell = container.querySelector('tbody tr .dsh-sop-status')
    expect(statusCell?.textContent).toContain(en['run.status.awaiting_human'])
    expect(text).not.toContain('◐')
    // A gated task's work is done; only its release is not.
    expect(text).toContain('2/3')
  })

  it('finds a waiting run through its own filter', async () => {
    const gated: IndexedRunView = {
      ...run,
      tasks: [
        { id: 'architecture', status: 'done', title: 'Architect it', dependsOn: [] },
        { id: 'sign-off', status: 'awaiting_human', title: 'Sign off', dependsOn: ['architecture'], human: true },
      ],
    }
    catalog.fetchRuns.mockResolvedValue([gated, { ...run, runId: 'run-2' }])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    const chip = [...container.querySelectorAll('.dsh-sop-chip')]
      .find(item => item.textContent === en['run.status.awaiting_human']) as HTMLElement
    expect(chip).toBeDefined()
    await act(async () => { chip.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    const rows = container.querySelectorAll('tbody tr')
    expect(rows).toHaveLength(1)
    expect(container.textContent ?? '').toContain('run-1')
  })

  it('filters by status', async () => {
    catalog.fetchRuns.mockResolvedValue([run])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    const succeeded = [...container.querySelectorAll('.dsh-sop-chip')]
      .find(chip => chip.textContent === en['run.status.succeeded']) as HTMLElement
    await act(async () => { succeeded.click(); await Promise.resolve() })
    expect(container.querySelectorAll('.dsh-sop-table tbody tr')).toHaveLength(0)
  })

  it('opens a run detail with its DAG, task table, and parameters', async () => {
    catalog.fetchRuns.mockResolvedValue([run])
    catalog.fetchRunDetail.mockResolvedValue({ run, template: templates[0] })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    const open = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['runs.open']) as HTMLButtonElement
    await act(async () => { open.click(); await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain(en['runs.graphTitle'])
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(3)
    expect(container.querySelectorAll('.dsh-sop-dagEdge')).toHaveLength(2)
    expect(text).toContain(en['runs.params'])
    expect(text).toContain('"topic": "cooling"')
    expect(text).toContain('notes')

    // Every cell carries the column it belongs to, so a phone can restack the row
    // rather than ask the reader to drag the table sideways.
    const cells = [...container.querySelectorAll('.dsh-sop-table tbody td')]
    expect(cells.length).toBeGreaterThan(0)
    expect(cells.every(cell => (cell.getAttribute('data-label') ?? '') !== '')).toBe(true)
  })

  it('reports a run that left the catalog', async () => {
    catalog.fetchRuns.mockResolvedValue([run])
    const missing = Object.assign(new Error('gone'), { status: 404 })
    catalog.fetchRunDetail.mockRejectedValue(missing)
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId="run-1" />,
    )
    await act(async () => { await Promise.resolve() })
    expect(container.textContent).toContain(en['runs.notFound'])
  })

  it('shows the empty state on an empty host', async () => {
    catalog.fetchRuns.mockResolvedValue([])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />,
    )
    expect(container.textContent).toContain(en['runs.empty'])
  })
})

describe('localized copy', () => {
  it('renders no unfilled placeholder anywhere on the page', async () => {
    catalog.fetchTemplates.mockResolvedValue(templates)
    catalog.fetchTemplateDetail.mockResolvedValue({ template: templates[0], runs: [run], defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 } })
    catalog.fetchRuns.mockResolvedValue([run])
    catalog.fetchRunDetail.mockResolvedValue({ run, template: templates[0] })

    const templatesPage = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    expect(templatesPage.textContent).not.toMatch(/\{\w+\}/u)

    await act(async () => {
      (templatesPage.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    expect(templatesPage.textContent).not.toMatch(/\{\w+\}/u)

    const runsPage = await mount(<RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} />)
    expect(runsPage.textContent).not.toMatch(/\{\w+\}/u)
    await act(async () => {
      const open = [...runsPage.querySelectorAll('button')]
        .find(button => button.textContent === en['runs.open']) as HTMLButtonElement
      open.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Guard the guard: the detail must actually be on screen, or this assertion
    // would pass against the loading state alone.
    expect(runsPage.textContent).toContain(en['runs.graphTitle'])
    expect(runsPage.textContent).not.toMatch(/\{\w+\}/u)
  })
})

describe('template configuration view', () => {
  const configured: TemplateSummaryView = {
    id: 'tpl-cfg',
    name: 'routed',
    currentVersion: 1,
    versions: [{
      version: 1,
      defaults: { provider: 'acp', agent: 'shared-agent', model: 'shared-model' },
      graph: {
        protocol: 'sop-graph/v2',
        kind: 'graph',
        nodes: [
          { id: 'plan', definition: { id: 'plan-work', version: 1 } },
          {
            id: 'code',
            definition: { id: 'code-work', version: 1 },
            config: { provider: 'node-provider', agent: 'node-agent', model: 'fast-model', agentPreset: 'coder' },
          },
        ],
        edges: [{ from: 'plan', to: 'code' }],
      },
      definitions: [
        { id: 'plan-work', version: 1, spec: { kind: 'agent' as const, do: 'Plan it', output: 'plan' } },
        { id: 'code-work', version: 1, spec: { kind: 'agent' as const, do: 'Write it' } },
      ],
      // A stale task row list: config must read the graph, not these.
      tasks: [
        { id: 'plan', do: 'Plan it', dependsOn: [], output: 'plan' },
        { id: 'code', do: 'Write it', dependsOn: ['plan'], model: 'stale-task-model' },
      ],
    }],
  }

  const openConfig = async (template: TemplateSummaryView, defaultProvider = 'spawn') => {
    catalog.fetchTemplates.mockResolvedValue([template])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template,
      runs: [],
      defaults: { defaultProvider, maxTaskAttempts: 5, maxRetryBackoffMs: 30_000, canOpenFile: true },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const configTab = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(tab => tab.textContent === en['config.tab']) as HTMLButtonElement
    await act(async () => { configTab.click(); await Promise.resolve() })
    return container
  }

  it('shows the authored graph YAML as a copyable document', async () => {
    const container = await openConfig(configured)
    const raw = container.querySelector('.dsh-sop-configRaw')?.textContent ?? ''
    // It is the shape sop_template accepts, so it round-trips as a version.
    const parsed = parseYaml(raw) as Record<string, unknown>
    expect(parsed.template_id).toBe('tpl-cfg')
    expect(parsed.defaults).toEqual({ provider: 'acp', agent: 'shared-agent', model: 'shared-model' })
    expect(parsed.tasks).toBeUndefined()
    const graph = parsed.graph as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> }
    expect(graph.nodes[0]?.definition).toEqual({ id: 'plan-work', version: 1 })
    expect(graph.nodes[1]).toMatchObject({
      id: 'code',
      config: { provider: 'node-provider', agent: 'node-agent', model: 'fast-model', agent_preset: 'coder' },
    })
    expect(graph.edges).toEqual([{ from: 'plan', to: 'code' }])
  })

  it('edits graph YAML online and saves it as the next version', async () => {
    const base = configured.versions[0]!
    const graph = base.graph!
    const editedGraph = {
      ...graph,
      nodes: graph.nodes.map(node => node.id === 'code'
        ? { ...node, config: { ...node.config, model: 'edited-model' } }
        : node),
    }
    const saved: TemplateSummaryView = {
      ...configured,
      currentVersion: 2,
      versions: [
        ...configured.versions,
        {
          version: 2,
          graph: editedGraph,
          tasks: base.tasks,
          ...base.defaults === undefined ? {} : { defaults: base.defaults },
          ...base.definitions === undefined ? {} : { definitions: base.definitions },
        },
      ],
    }
    catalog.saveTemplateVersion.mockResolvedValue(saved)
    const container = await openConfig(configured)
    const edit = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['config.edit']) as HTMLButtonElement
    await act(async () => { edit.click(); await Promise.resolve() })
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea.value).toContain('template_id: tpl-cfg')
    expect(textarea.value).toContain('graph:')
    expect(textarea.value).not.toContain('tasks:')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    const edited = textarea.value.replace('model: fast-model', 'model: edited-model')
    await act(async () => {
      setter?.call(textarea, edited)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
    const save = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['config.save']) as HTMLButtonElement
    await act(async () => {
      save.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(catalog.saveTemplateVersion).toHaveBeenCalledWith('tpl-cfg', expect.stringContaining('edited-model'))
    expect(container.querySelector('textarea')).toBeNull()
    expect(container.textContent).toContain(fill(en['config.savedVersion'], { version: 2 }))
    const raw = container.querySelector('.dsh-sop-configRaw')?.textContent ?? ''
    expect(raw).toContain('model: edited-model')
    const chips = [...container.querySelectorAll('.dsh-sop-versionChip')].map(chip => chip.textContent)
    expect(chips).toEqual(['v1', 'v2'])
  })

  it('keeps the editor open and shows the reason when a save is rejected', async () => {
    catalog.saveTemplateVersion.mockRejectedValue(new Error('graph.nodes[0].id: duplicate node id "plan"'))
    const container = await openConfig(configured)
    const edit = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['config.edit']) as HTMLButtonElement
    await act(async () => { edit.click(); await Promise.resolve() })
    const save = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['config.save']) as HTMLButtonElement
    await act(async () => {
      save.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('textarea')).not.toBeNull()
    expect(container.textContent).toContain(en['config.saveFailed'])
    expect(container.textContent).toContain('duplicate node id')
  })

  it('offers no online editing for an archived template', async () => {
    const container = await openConfig({ ...configured, archived: true })
    const edit = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['config.edit'])
    expect(edit).toBeUndefined()
  })

  it('shows the YAML file path and opens or reveals it through the Host', async () => {
    const withFile: TemplateSummaryView = { ...configured, file: '/home/test/.dsh/sops/tpl-cfg.yaml' }
    const container = await openConfig(withFile)
    expect(container.textContent).toContain('/home/test/.dsh/sops/tpl-cfg.yaml')
    catalog.openTemplateFile.mockResolvedValue(undefined)
    const button = (label: string) => [...container.querySelectorAll('.dsh-sop-fileActions button')]
      .find(item => item.textContent === label) as HTMLButtonElement
    await act(async () => {
      button(en['templates.openFile']).click()
      await Promise.resolve()
    })
    await act(async () => {
      button(en['templates.revealFile']).click()
      await Promise.resolve()
    })
    expect(catalog.openTemplateFile).toHaveBeenCalledWith('tpl-cfg', 'edit')
    expect(catalog.openTemplateFile).toHaveBeenCalledWith('tpl-cfg', 'reveal')
  })

  it('writes retries, checks, and runtime fields in the tool YAML shape', () => {
    const template: TemplateSummaryView = {
      id: 'tpl-checks',
      name: 'checked',
      currentVersion: 1,
      versions: [{
        version: 1,
        defaults: { retry: { maxAttempts: 2 }, reasoningEffort: 'low' },
        tasks: [
          { id: 'plan', do: 'Plan it', dependsOn: [], retry: { maxAttempts: 3, backoffMs: 20 }, agentPreset: 'coder' },
          {
            id: 'verify',
            dependsOn: ['plan'],
            maxReturns: 2,
            checks: [
              {
                kind: 'model',
                rubric: 'judge the plan',
                causes: [{ id: 'gap', when: 'the plan is missing', target: 'plan' }],
                reasoningEffort: 'high',
                maxTokens: 100,
                agentPreset: 'judge-preset',
              },
              { kind: 'script', run: 'test -s plan.md', workdir: '/tmp', timeoutMs: 500, onFail: { target: 'plan', reason: 'redo' } },
            ],
          },
        ],
      }],
    }
    const document = configDocument(template, template.versions[0]) as {
      defaults: Record<string, unknown>
      tasks: Array<Record<string, unknown>>
    }
    expect(document.defaults).toEqual({ reasoning_effort: 'low', retry: { max_attempts: 2 } })
    expect(document.tasks[0]).toMatchObject({ agent_preset: 'coder', retry: { max_attempts: 3, backoff_ms: 20 } })
    expect(document.tasks[1]).toMatchObject({ max_returns: 2 })
    const checks = document.tasks[1]?.checks as Array<Record<string, unknown>>
    expect(checks[0]).toMatchObject({ reasoning_effort: 'high', max_tokens: 100, agent_preset: 'judge-preset' })
    expect(checks[1]).toMatchObject({ timeout_ms: 500, on_fail: { target: 'plan', reason: 'redo' } })
  })

  it('writes graph node config, failure routes, and defaults in the tool YAML shape', () => {
    const template: TemplateSummaryView = {
      id: 'tpl-v2doc',
      name: 'graph-doc',
      currentVersion: 1,
      versions: [{
        version: 1,
        tasks: [],
        defaults: {
          provider: 'p-default',
          agent: 'agent-default',
          model: 'm-default',
          reasoningEffort: 'low',
          maxTokens: 100,
          agentPreset: 'preset-default',
          retry: { maxAttempts: 2, backoffMs: 100, maxBackoffMs: 1_000 },
          repairBudget: 3,
          checkParallelism: 2,
          checkTimeoutMs: 1_500,
        },
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            {
              id: 'work',
              definition: { id: 'work-def', version: 1 },
              config: {
                provider: 'p-node',
                agent: 'agent-node',
                model: 'm-node',
                reasoningEffort: 'high',
                maxTokens: 200,
                agentPreset: 'preset-node',
                retry: { maxAttempts: 4, backoffMs: 20, maxBackoffMs: 200 },
                human: true,
                repairBudget: 1,
                checkParallelism: 1,
                checkTimeoutMs: 500,
                failureRoutes: [{
                  id: 'fix',
                  targets: [
                    { kind: 'node', node: 'other' },
                    { kind: 'definition', definition: { id: 'repair-def', version: 2 } },
                    { kind: 'template', templateId: 'inner', version: 3 },
                  ],
                }],
              },
            },
            { id: 'other', definition: { id: 'work-def', version: 1 } },
          ],
          edges: [{
            from: 'work',
            to: 'other',
            activation: { outcomes: ['success', 'failure'], routes: ['ok'] },
            bindings: [{ output: 'out', input: 'in' }],
          }],
        },
      }],
    }
    const document = configDocument(template, template.versions[0]) as {
      defaults: Record<string, unknown>
      graph: {
        protocol: string
        kind: string
        nodes: Array<Record<string, unknown>>
        edges: Array<Record<string, unknown>>
      }
      tasks?: unknown
    }
    expect(document.tasks).toBeUndefined()
    expect(document.graph).toMatchObject({ protocol: 'sop-graph/v2', kind: 'graph' })
    expect(document.defaults).toEqual({
      provider: 'p-default',
      agent: 'agent-default',
      model: 'm-default',
      reasoning_effort: 'low',
      max_tokens: 100,
      agent_preset: 'preset-default',
      retry: { max_attempts: 2, backoff_ms: 100, max_backoff_ms: 1_000 },
      repair_budget: 3,
      check_parallelism: 2,
      check_timeout_ms: 1_500,
    })
    expect(document.graph.nodes[0]).toMatchObject({
      id: 'work',
      definition: { id: 'work-def', version: 1 },
      config: {
        provider: 'p-node',
        agent: 'agent-node',
        model: 'm-node',
        reasoning_effort: 'high',
        max_tokens: 200,
        agent_preset: 'preset-node',
        retry: { max_attempts: 4, backoff_ms: 20, max_backoff_ms: 200 },
        human: true,
        repair_budget: 1,
        check_parallelism: 1,
        check_timeout_ms: 500,
      },
    })
    const work = document.graph.nodes[0] as { config: { failure_routes: unknown } }
    expect(work.config.failure_routes).toEqual([{
      id: 'fix',
      targets: [
        { node: 'other' },
        { definition: { id: 'repair-def', version: 2 } },
        { template: { template_id: 'inner', version: 3 } },
      ],
    }])
    expect(document.graph.edges[0]).toEqual({
      from: 'work',
      to: 'other',
      activation: { outcomes: ['success', 'failure'], routes: ['ok'] },
      bindings: [{ output: 'out', input: 'in' }],
    })
    const parsed = parseTemplateAuthoringDocument(stringifyYaml(document, { lineWidth: 0 }))
    expect(parsed.ok).toBe(true)
  })

  it('resolves each node against defaults and names the layer', async () => {
    const container = await openConfig(configured)
    const rows = [...container.querySelectorAll('.dsh-sop-config table tbody tr')]
    expect(rows).toHaveLength(2)
    const cells = (row: Element) => [...row.querySelectorAll('td')].map(td => ({
      text: td.textContent?.replace(/\s+/g, ' ').trim(),
      layer: td.querySelector('[data-layer]')?.getAttribute('data-layer'),
    }))

    const plan = cells(rows[0] as Element)
    // id, provider, agent, model, reasoningEffort, maxTokens, agentPreset
    expect(plan[1]).toMatchObject({ layer: 'template' })
    expect(plan[1]?.text).toContain('acp')
    expect(plan[1]?.text).toContain(en['config.layer.template'])
    expect(plan[2]?.text).toContain('shared-agent')
    expect(plan[2]).toMatchObject({ layer: 'template' })
    expect(plan[3]?.text).toContain('shared-model')
    expect(plan[3]).toMatchObject({ layer: 'template' })

    const code = cells(rows[1] as Element)
    expect(code[1]).toMatchObject({ layer: 'node' })
    expect(code[1]?.text).toContain('node-provider')
    expect(code[1]?.text).toContain(en['config.layer.node'])
    expect(code[2]).toMatchObject({ layer: 'node' })
    expect(code[2]?.text).toContain('node-agent')
    expect(code[3]?.text).toContain('fast-model')
    expect(code[3]).toMatchObject({ layer: 'node' })
    expect(code[6]).toMatchObject({ layer: 'node' })
    // The stale task rows are not the data source for a graph version.
    expect(code[3]?.text).not.toContain('stale-task-model')
    // Unset fields read as absent, never as a fabricated value.
    expect(code[4]?.text).toBe('∅')
  })

  it('renders template references, foreach expansion, and a missing definition explicitly', async () => {
    const template: TemplateSummaryView = {
      id: 'tpl-refs',
      name: 'refs',
      currentVersion: 1,
      versions: [{
        version: 1,
        tasks: [],
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            { id: 'items', definition: { id: 'items-work', version: 1 } },
            { id: 'splice', definition: { id: 'splice-def', version: 1 } },
            { id: 'fanout', definition: { id: 'fanout-def', version: 1 } },
            { id: 'broken', definition: { id: 'gone', version: 9 }, config: { agent: 'orphan-agent' } },
          ],
          edges: [{ from: 'items', to: 'fanout' }],
        },
        definitions: [
          { id: 'items-work', version: 1, spec: { kind: 'agent' as const, do: 'List items' } },
          { id: 'splice-def', version: 1, spec: { kind: 'template' as const, templateId: 'inner', version: 3 } },
          { id: 'fanout-def', version: 1, spec: { kind: 'foreach' as const, from: 'items', templateId: 'inner', version: 4 } },
        ],
      }],
    }
    const container = await openConfig(template)
    const text = container.textContent ?? ''
    expect(text).toContain(fill(en['config.templateRef'], { template: 'inner' }))
    expect(text).toContain(fill(en['config.foreachRef'], { from: 'items', template: 'inner' }))
    expect(text).toContain(fill(en['config.templateRefVersion'], { version: 3 }))
    expect(text).toContain(fill(en['config.templateRefVersion'], { version: 4 }))
    const missing = container.querySelector('tr[data-missing="true"]')
    expect(missing?.textContent).toContain('broken')
    expect(missing?.textContent).toContain(fill(en['config.missingDefinition'], { id: 'gone', version: 9 }))
    expect(missing?.textContent).toContain('orphan-agent')
    // Template nodes show their reference rather than runtime fields.
    const spliceRow = [...container.querySelectorAll('tbody tr')]
      .find(row => row.querySelector('td')?.textContent?.trim() === 'splice')
    expect(spliceRow?.querySelectorAll('td')).toHaveLength(2)
  })

  it('shows the plugin default as the bottom layer', async () => {
    const container = await openConfig(configured, 'codex')
    const layers = [...container.querySelectorAll('.dsh-sop-layerList li')]
      .map(li => li.textContent ?? '')
    expect(layers[0]).toContain('codex')
    expect(layers).toHaveLength(4)
  })

  it('renders an older version that predates defaults', async () => {
    const legacy: TemplateSummaryView = {
      id: 'tpl-old',
      name: 'legacy',
      currentVersion: 1,
      versions: [{ version: 1, tasks: [{ id: 'solo', do: 'Do it', dependsOn: [] }] }],
    }
    const container = await openConfig(legacy)
    const raw = parseYaml(container.querySelector('.dsh-sop-configRaw')?.textContent ?? '{}') as Record<string, unknown>
    expect(raw.defaults).toBeUndefined()
    const row = container.querySelector('.dsh-sop-config table tbody tr') as Element
    // Only the plugin default resolves; everything else stays unset.
    expect(row.textContent).toContain('spawn')
    expect(row.textContent).toContain('∅')
  })

  it('keeps the graph one click away', async () => {
    const container = await openConfig(configured)
    expect(container.querySelector('.dsh-sop-dagSvg')).toBeNull()
    const graphTab = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(tab => tab.textContent === en['templates.graphTitle']) as HTMLButtonElement
    await act(async () => { graphTab.click(); await Promise.resolve() })
    expect(container.querySelector('.dsh-sop-dagSvg')).not.toBeNull()
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(2)
  })

  it('renders no unfilled placeholder in the config view', async () => {
    const container = await openConfig(configured)
    expect(container.textContent).not.toMatch(/\{\w+\}/u)
  })
})

describe('run detail runtime configuration', () => {
  const routed: IndexedRunView = {
    ...run,
    config: {
      research: { provider: 'spawn', model: 'm1' },
      draft: { provider: 'spawn', model: 'm2', reasoningEffort: 'high', maxTokens: 900, agentPreset: 'coder' },
    },
    tasks: [
      { id: 'research', status: 'done', title: 'Research cooling', dependsOn: [], output: 'notes', agent: 'spawn', model: 'm1' },
      { id: 'draft', status: 'done', title: 'Draft 800 words', dependsOn: ['research'], agent: 'spawn', model: 'm2', agentPreset: 'coder' },
    ],
  }

  const openDetail = async (row: IndexedRunView) => {
    catalog.fetchRuns.mockResolvedValue([row])
    catalog.fetchRunDetail.mockResolvedValue({ run: row })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={row.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    return container
  }

  it('shows the model, preset, and knobs each task actually ran with', async () => {
    const container = await openDetail(routed)
    const rows = [...container.querySelectorAll('.dsh-sop-table tbody tr')]
    const draft = rows.find(row => row.textContent?.includes('draft')) as Element
    const text = draft.textContent ?? ''
    expect(text).toContain('spawn')
    expect(text).toContain('m2')
    expect(text).toContain('coder')
    expect(text).toContain('effort=high')
    expect(text).toContain('maxTokens=900')
  })

  it('falls back to the per-task catalog fields when no resolution was recorded', async () => {
    const legacy: IndexedRunView = {
      ...run,
      tasks: [{ id: 'solo', status: 'done', title: 'Solo', dependsOn: [], agent: 'acp', model: 'kept-model' }],
    }
    const container = await openDetail(legacy)
    const text = container.textContent ?? ''
    expect(text).toContain('acp')
    expect(text).toContain('kept-model')
  })

  it('renders an absent runtime as a mark rather than a blank cell', async () => {
    const bare: IndexedRunView = {
      ...run,
      tasks: [{ id: 'solo', status: 'pending', title: 'Solo', dependsOn: [] }],
    }
    const container = await openDetail(bare)
    const row = container.querySelector('.dsh-sop-table tbody tr') as Element
    expect(row.textContent).toContain('∅')
  })

  it('shows each node’s elapsed time on the run graph', async () => {
    const now = Date.now()
    const timed: IndexedRunView = {
      ...run,
      status: 'running',
      tasks: [
        { id: 'research', status: 'done', title: 'Research cooling', dependsOn: [], startedAt: now - 5_000, endedAt: now - 2_000 },
        { id: 'draft', status: 'in_progress', title: 'Draft 800 words', dependsOn: ['research'], startedAt: now - 2_000 },
      ],
    }
    catalog.fetchRuns.mockResolvedValue([timed])
    catalog.fetchRunDetail.mockResolvedValue({ run: timed })
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: templates[0],
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={timed.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const nodes = [...container.querySelectorAll('.dsh-sop-dagNode')]
    const research = nodes.find(node => node.textContent?.includes('research')) as Element
    const draft = nodes.find(node => node.textContent?.includes('draft')) as Element
    expect(research.textContent).toContain('Elapsed 3s')
    expect(draft.textContent).toMatch(/Elapsed \d+s/)
  })

  it('adds the runtime column header', async () => {
    const container = await openDetail(routed)
    const headers = [...container.querySelectorAll('.dsh-sop-table thead th')].map(th => th.textContent)
    expect(headers).toContain(en['runs.colRuntime'])
  })
})

describe('version diff', () => {
  const twoVersions: TemplateSummaryView = {
    id: 'tpl-diff',
    name: 'evolving',
    currentVersion: 2,
    versions: [
      { version: 1, tasks: [{ id: 'a', do: 'Old work', dependsOn: [] }, { id: 'gone', do: 'Removed', dependsOn: [] }] },
      {
        version: 2,
        defaults: { model: 'm2' },
        tasks: [
          { id: 'a', do: 'New work', dependsOn: [], model: 'm2' },
          { id: 'fresh', do: 'Added', dependsOn: ['a'] },
        ],
      },
    ],
  }

  const openDiff = async (template: TemplateSummaryView) => {
    catalog.fetchTemplates.mockResolvedValue([template])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const tab = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(item => item.textContent === en['diff.tab']) as HTMLButtonElement
    await act(async () => { tab.click(); await Promise.resolve() })
    return container
  }

  it('groups added, removed, and changed tasks', async () => {
    const container = await openDiff(twoVersions)
    const text = container.textContent ?? ''
    expect(text).toContain(en['diff.addedTitle'])
    expect(text).toContain(en['diff.removedTitle'])
    expect(text).toContain(en['diff.changedTitle'])
    const kinds = [...container.querySelectorAll('.dsh-sop-diffBadge')].map(badge => badge.getAttribute('data-kind'))
    expect(kinds).toEqual(expect.arrayContaining(['added', 'removed', 'changed']))
  })

  it('shows before and after for a changed field', async () => {
    const container = await openDiff(twoVersions)
    const fields = [...container.querySelectorAll('.dsh-sop-diffField')].map(field => ({
      name: field.querySelector('.dsh-sop-diffFieldName')?.textContent,
      before: field.querySelector('.dsh-sop-diffBefore')?.textContent,
      after: field.querySelector('.dsh-sop-diffAfter')?.textContent,
    }))
    const instruction = fields.find(field => field.before === 'Old work')
    expect(instruction?.after).toBe('New work')
  })

  it('reports defaults drift separately', async () => {
    const container = await openDiff(twoVersions)
    expect(container.textContent).toContain(en['diff.defaultsTitle'])
  })

  const graphTwoVersions: TemplateSummaryView = {
    id: 'tpl-graph-diff',
    name: 'graph-evolving',
    currentVersion: 2,
    versions: [
      {
        version: 1,
        tasks: [],
        defaults: { model: 'm1' },
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            { id: 'a', definition: { id: 'work', version: 1 }, config: { agent: 'old-agent', model: 'm1' } },
            { id: 'gone', definition: { id: 'work', version: 1 } },
            { id: 'b', definition: { id: 'work', version: 1 } },
          ],
          edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
        },
        definitions: [
          { id: 'work', version: 1, spec: { kind: 'agent' as const, do: 'old work' } },
          { id: 'gone-def', version: 1, spec: { kind: 'agent' as const, do: 'gone work' } },
        ],
      },
      {
        version: 2,
        tasks: [],
        defaults: { model: 'm2' },
        graph: {
          protocol: 'sop-graph/v2',
          kind: 'graph',
          nodes: [
            { id: 'a', definition: { id: 'work', version: 2 }, config: { agent: 'new-agent', model: 'm2' } },
            { id: 'b', definition: { id: 'work', version: 1 } },
            { id: 'fresh', definition: { id: 'work', version: 2 } },
          ],
          edges: [
            { from: 'a', to: 'b', activation: { outcomes: ['failure'] }, bindings: [{ output: 'out', input: 'in' }] },
            { from: 'b', to: 'fresh' },
          ],
        },
        definitions: [
          { id: 'work', version: 1, spec: { kind: 'agent' as const, do: 'new work' } },
          { id: 'work', version: 2, spec: { kind: 'agent' as const, do: 'fresh work' } },
        ],
      },
    ],
  }

  it('groups graph nodes, edges, definitions, and defaults drift', async () => {
    const container = await openDiff(graphTwoVersions)
    const text = container.textContent ?? ''
    for (const key of [
      'diff.nodesTitle',
      'diff.edgesTitle',
      'diff.definitionsTitle',
      'diff.nodesAddedTitle',
      'diff.nodesRemovedTitle',
      'diff.nodesChangedTitle',
      'diff.edgesAddedTitle',
      'diff.edgesRemovedTitle',
      'diff.edgesChangedTitle',
      'diff.definitionsAddedTitle',
      'diff.definitionsRemovedTitle',
      'diff.definitionsChangedTitle',
      'diff.defaultsTitle',
    ] as const) {
      expect(text).toContain(en[key])
    }
    expect(text).toContain(fill(en['diff.countNodes'], { added: 1, removed: 1, changed: 1 }))
    expect(text).toContain(fill(en['diff.countEdges'], { added: 1, removed: 1, changed: 1 }))
    expect(text).toContain(fill(en['diff.countDefinitions'], { added: 1, removed: 1, changed: 1 }))
    expect(text).toContain(fill(en['diff.countDefaults'], { n: 1 }))
    // Edges are identified by from → to, and changed node fields stay readable.
    expect(text).toContain('a → b')
    expect(text).toContain('b → fresh')
    expect(text).toContain('work@1')
    expect(text).toContain('work@2')
  })

  it('shows graph node field changes, edge fields, and definition spec changes', async () => {
    const container = await openDiff(graphTwoVersions)
    const changedNode = [...container.querySelectorAll('.dsh-sop-diffItem')]
      .find(item => item.querySelector('summary .dsh-sop-mono')?.textContent === 'a')
    const nodeFields = [...(changedNode?.querySelectorAll('.dsh-sop-diffFieldName') ?? [])]
      .map(field => field.textContent)
    expect(nodeFields).toEqual(expect.arrayContaining([
      en['diff.field.definition'],
      en['diff.field.agent'],
      en['diff.field.model'],
    ]))
    const changedEdge = [...container.querySelectorAll('.dsh-sop-diffItem')]
      .find(item => item.querySelector('summary .dsh-sop-mono')?.textContent === 'a → b')
    const edgeFields = [...(changedEdge?.querySelectorAll('.dsh-sop-diffFieldName') ?? [])]
      .map(field => field.textContent)
    expect(edgeFields).toEqual([
      en['diff.field.activation'],
      en['diff.field.bindings'],
    ])
    const changedDefinition = [...container.querySelectorAll('.dsh-sop-diffItem')]
      .find(item => item.querySelector('summary .dsh-sop-mono')?.textContent === 'work@1')
    const definitionFields = [...(changedDefinition?.querySelectorAll('.dsh-sop-diffFieldName') ?? [])]
      .map(field => field.textContent)
    expect(definitionFields).toEqual([en['diff.field.spec']])
  })

  it('uses the old task diff when either version lacks a graph', async () => {
    const mixed: TemplateSummaryView = {
      id: 'tpl-mixed',
      name: 'mixed',
      currentVersion: 2,
      versions: [
        {
          version: 1,
          graph: {
            protocol: 'sop-graph/v2',
            kind: 'graph',
            nodes: [{ id: 'a', definition: { id: 'work', version: 1 } }],
            edges: [],
          },
          tasks: [{ id: 'a', do: 'Old work', dependsOn: [] }],
        },
        { version: 2, tasks: [{ id: 'a', do: 'New work', dependsOn: [] }] },
      ],
    }
    const container = await openDiff(mixed)
    const text = container.textContent ?? ''
    expect(text).toContain(en['diff.changedTitle'])
    expect(text).not.toContain(en['diff.nodesChangedTitle'])
    expect(text).not.toContain(en['diff.definitionsTitle'])
  })

  it('explains that a single-version template cannot be diffed', async () => {
    const container = await openDiff({
      id: 'tpl-one',
      name: 'solo',
      currentVersion: 1,
      versions: [{ version: 1, tasks: [{ id: 'a', do: 'Only', dependsOn: [] }] }],
    })
    expect(container.textContent).toContain(en['diff.needsTwoVersions'])
  })

  it('renders no unfilled placeholder', async () => {
    const container = await openDiff(twoVersions)
    expect(container.textContent).not.toMatch(/\{\w+\}/u)
  })
})

describe('template links from runs', () => {
  it('opens the template named by a run', async () => {
    const openTemplate = vi.fn()
    catalog.fetchRuns.mockResolvedValue([run])
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={openTemplate} />,
    )
    const link = container.querySelector('.dsh-sop-linkInline') as HTMLButtonElement
    await act(async () => { link.click(); await Promise.resolve() })
    expect(openTemplate).toHaveBeenCalledWith('tpl-1')
  })

  it('offers the template link on the run detail too', async () => {
    const openTemplate = vi.fn()
    catalog.fetchRuns.mockResolvedValue([run])
    catalog.fetchRunDetail.mockResolvedValue({ run })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={openTemplate} initialRunId="run-1" />,
    )
    await act(async () => { await Promise.resolve() })
    const action = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['runs.openTemplate']) as HTMLButtonElement
    await act(async () => { action.click(); await Promise.resolve() })
    expect(openTemplate).toHaveBeenCalledWith('tpl-1')
  })
})

describe('task detail', () => {
  const detailed: IndexedRunView = {
    ...run,
    config: { research: { provider: 'spawn', model: 'm1', maxTokens: 900, agentPreset: 'coder' } },
    tasks: [{
      id: 'research',
      status: 'done',
      title: 'Research cooling',
      dependsOn: [],
      agent: 'spawn',
      model: 'm1',
      output: 'the notes',
      childSessionId: 'session-child',
      startedAt: Date.now() - 5_000,
      endedAt: Date.now() - 1_000,
    }],
  }

  /** Mount the run detail, then click the DAG node so the task detail replaces the graph. */
  const openTask = async (row: IndexedRunView, template: TemplateSummaryView = templates[0] as TemplateSummaryView) => {
    catalog.fetchRuns.mockResolvedValue([row])
    catalog.fetchRunDetail.mockResolvedValue({ run: row })
    catalog.fetchTemplateDetail.mockResolvedValue({
      template,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={row.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const node = container.querySelector('.dsh-sop-dagNode') as SVGGElement
    await act(async () => {
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => { await Promise.resolve() })
    return container
  }

  it('replaces the graph with the selected task’s detail', async () => {
    const container = await openTask(detailed)
    expect(container.querySelector('.dsh-sop-taskDetail')).not.toBeNull()
    expect(container.querySelector('.dsh-sop-dagSvg')).toBeNull()
  })

  it('shows the runtime the run recorded, including the knobs', async () => {
    const container = await openTask(detailed)
    const detail = container.querySelector('.dsh-sop-taskDetail') as Element
    const text = detail.textContent ?? ''
    expect(text).toContain(en['task.runtime'])
    expect(text).toContain('m1')
    expect(text).toContain('900')
    expect(text).toContain('coder')
  })

  it('shows the instruction from the template version and the recorded output', async () => {
    const container = await openTask(detailed)
    const text = container.textContent ?? ''
    // templates[0] v2 research instruction ends with "cooling".
    expect(text).toContain('Research cooling')
    expect(text).toContain('the notes')
  })

  it('links the child session, and says so when none was recorded', async () => {
    const container = await openTask(detailed)
    const link = [...container.querySelectorAll('.dsh-sop-linkInline')]
      .find(button => button.textContent?.includes('session-child'))
    expect(link).toBeDefined()

    const { childSessionId: _omitted, ...bareTask } = detailed.tasks[0] as IndexedRunView['tasks'][number]
    const bare: IndexedRunView = { ...detailed, tasks: [bareTask] }
    const withoutChild = await openTask(bare)
    const absent = [...withoutChild.querySelectorAll('.dsh-sop-configUnset')]
      .some(node => node.textContent === '∅')
    expect(absent).toBe(true)
  })

  it('hands the child session to navigation as a bare id, not a wrapper object', async () => {
    // The navigation API reads `target.childSessionId` or takes the id itself; a
    // `{ sessionId }` wrapper reads as `undefined` there and silently does
    // nothing, which is exactly how these jumps used to fail.
    const openSession = vi.fn()
    catalog.fetchRuns.mockResolvedValue([detailed])
    catalog.fetchRunDetail.mockResolvedValue({ run: detailed })
    catalog.fetchTemplateDetail.mockResolvedValue({ template: templates[0] as TemplateSummaryView, runs: [], defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 } })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={openSession} openTemplate={() => undefined} initialRunId={detailed.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const node = container.querySelector('.dsh-sop-dagNode') as SVGGElement
    await act(async () => {
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => { await Promise.resolve() })
    const link = [...container.querySelectorAll('.dsh-sop-linkInline')]
      .find(button => button.textContent?.includes('session-child')) as HTMLButtonElement
    await act(async () => { link.click(); await Promise.resolve() })
    expect(openSession).toHaveBeenCalledWith('session-child')
    expect(typeof openSession.mock.calls[0]?.[0]).toBe('string')
  })

  it('keeps the instruction unavailable rather than inventing one when the template is gone', async () => {
    catalog.fetchTemplates.mockResolvedValue([])
    catalog.fetchRuns.mockResolvedValue([detailed])
    catalog.fetchRunDetail.mockResolvedValue({ run: detailed })
    catalog.fetchTemplateDetail.mockRejectedValue(new Error('gone'))
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId="run-1" />,
    )
    await act(async () => { await Promise.resolve() })
    await act(async () => { await Promise.resolve() })
    const node = container.querySelector('.dsh-sop-dagNode') as SVGGElement
    await act(async () => {
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => { await Promise.resolve() })
    expect(container.textContent).toContain(en['task.noInstruction'])
  })

  it('renders no unfilled placeholder', async () => {
    const container = await openTask(detailed)
    expect(container.textContent).not.toMatch(/\{\w+\}/u)
  })
})

/**
 * Attempts, classified failures, and resume, as the pages show them.
 *
 * These are the two questions a reader has that a bare status word cannot answer:
 * "did this node get more than one try, and why did it stop?" and "was this output
 * produced here, or carried over from the run this one continues?"
 */
describe('attempts and failures in the run detail', () => {
  const retriedRun: IndexedRunView = {
    ...run,
    status: 'failed',
    resumedFrom: 'run-earlier',
    tasks: [
      {
        id: 'research',
        status: 'done',
        title: 'Research cooling',
        dependsOn: [],
        output: 'notes',
        attempts: 1,
        restored: true,
      },
      {
        id: 'draft',
        status: 'failed',
        title: 'Draft 800 words',
        dependsOn: ['research'],
        attempts: 3,
        attemptSessions: ['session-a', 'session-b', 'session-c'],
        failure: {
          kind: 'LOOP',
          severity: 'HIGH',
          retryable: false,
          message: 'gave up after 3 attempts: upstream 503',
          attempt: 3,
          observedAt: Date.now(),
        },
      },
      {
        id: 'factcheck',
        status: 'skipped',
        title: 'Check claims',
        dependsOn: ['draft'],
        failure: {
          kind: 'CASCADE',
          severity: 'LOW',
          retryable: false,
          message: 'dependency "draft" failed',
          attempt: 0,
          observedAt: Date.now(),
          causedBy: ['draft'],
        },
      },
    ],
  }

  const openRetried = async (): Promise<HTMLElement> => {
    catalog.fetchRuns.mockResolvedValue([retriedRun])
    catalog.fetchRunDetail.mockResolvedValue({ run: retriedRun })
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: templates[0],
      runs: [retriedRun],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={retriedRun.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    return container
  }

  it('counts the attempts under the status word', async () => {
    const container = await openRetried()
    const text = container.textContent ?? ''
    expect(text).toContain('attempt 3')
  })

  it('names the failure kind in words, never by colour alone', async () => {
    const container = await openRetried()
    const text = container.textContent ?? ''
    expect(text).toContain(en['failure.kind.LOOP'])
    expect(text).toContain(en['failure.kind.CASCADE'])
  })

  it('marks an output the run carried over rather than produced', async () => {
    const container = await openRetried()
    expect(container.textContent).toContain(en['task.restored'])
  })

  it('links a run to the one it resumed', async () => {
    const container = await openRetried()
    expect(container.textContent).toContain(en['runs.resumedFrom'])
    const link = [...container.querySelectorAll('button')]
      .find(button => button.textContent === 'run-earlier')
    expect(link).toBeDefined()
  })

  it('shows the restored reason and the failure chain on the task detail', async () => {
    const container = await openRetried()
    const open = [...container.querySelectorAll('button')]
      .find(button => button.textContent?.includes('research')) as HTMLButtonElement
    await act(async () => { open.click(); await Promise.resolve() })
    expect(container.textContent).toContain(en['task.restoredHint'])

    const back = [...container.querySelectorAll('button')]
      .find(button => button.textContent === en['task.backToRun']) as HTMLButtonElement
    await act(async () => { back.click(); await Promise.resolve() })
    const draft = [...container.querySelectorAll('button')]
      .find(button => button.textContent?.includes('draft')) as HTMLButtonElement
    await act(async () => { draft.click(); await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain(en['failure.kind.LOOP'])
    expect(text).toContain(en['task.failureTerminal'])
    expect(text).toContain('gave up after 3 attempts')
  })

  it('does not invent an attempt count for a row written before attempts', async () => {
    catalog.fetchRuns.mockResolvedValue([run])
    catalog.fetchRunDetail.mockResolvedValue({ run })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={run.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    expect(container.textContent).not.toContain('attempt ')
    expect(container.textContent).not.toContain(` ${en['task.attempts']}`)
  })
})

describe('retry policy in the config view', () => {
  const retried: TemplateSummaryView = {
    id: 'tpl-retry',
    name: 'retried',
    currentVersion: 1,
    versions: [{
      version: 1,
      defaults: { retry: { maxAttempts: 3, backoffMs: 1_000 } },
      graph: {
        protocol: 'sop-graph/v2',
        kind: 'graph',
        nodes: [
          { id: 'shared', definition: { id: 'work', version: 1 } },
          { id: 'once', definition: { id: 'work', version: 1 }, config: { retry: { maxAttempts: 1 } } },
        ],
        edges: [{ from: 'shared', to: 'once' }],
      },
      definitions: [
        { id: 'work', version: 1, spec: { kind: 'agent' as const, do: 'work' } },
      ],
      tasks: [
        { id: 'shared', do: 'inherit the policy', dependsOn: [] },
        { id: 'once', do: 'never retry', dependsOn: [], retry: { maxAttempts: 1 } },
      ],
    }],
  }

  it('shows the inherited policy and the node that overrides it', async () => {
    catalog.fetchTemplates.mockResolvedValue([retried])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: retried,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const config = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(tab => tab.textContent === en['config.tab']) as HTMLButtonElement
    await act(async () => { config.click(); await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain(en['config.retryTitle'])
    expect(text).toContain('3 attempts')
    expect(text).toContain(en['config.layer.template'])
    expect(text).toContain('1 attempts')
    expect(text).toContain(en['config.layer.node'])
  })

  it('names the host ceiling so a shortened policy is not a mystery', async () => {
    catalog.fetchTemplates.mockResolvedValue([retried])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: retried,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 2, maxRetryBackoffMs: 10_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const config = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(tab => tab.textContent === en['config.tab']) as HTMLButtonElement
    await act(async () => { config.click(); await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain('at most 2 attempts')
    expect(text).toContain('10000ms')
  })

  it('renders no unfilled placeholder in the retry section', async () => {
    catalog.fetchTemplates.mockResolvedValue([retried])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: retried,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const config = [...container.querySelectorAll('.dsh-sop-tab')]
      .find(tab => tab.textContent === en['config.tab']) as HTMLButtonElement
    await act(async () => { config.click(); await Promise.resolve() })
    expect(container.textContent).not.toMatch(/\{\w+\}/u)
  })
})

describe('the retry policy a run actually applied', () => {
  const withRetry: IndexedRunView = {
    ...run,
    status: 'failed',
    tasks: [
      { id: 'research', status: 'done', title: 'Research cooling', dependsOn: [], output: 'notes', attempts: 1 },
      {
        id: 'draft',
        status: 'failed',
        title: 'Draft 800 words',
        dependsOn: ['research'],
        attempts: 3,
        failure: {
          kind: 'LOOP',
          severity: 'HIGH',
          retryable: false,
          message: 'gave up after 3 attempts',
          attempt: 3,
          observedAt: Date.now(),
        },
      },
    ],
    retry: { draft: { maxAttempts: 3, backoffMs: 1_000, maxBackoffMs: 30_000 } },
  }

  const open = async (): Promise<HTMLElement> => {
    catalog.fetchRuns.mockResolvedValue([withRetry])
    catalog.fetchRunDetail.mockResolvedValue({ run: withRetry })
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: templates[0],
      runs: [withRetry],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId={withRetry.runId} />,
    )
    await act(async () => { await Promise.resolve() })
    return container
  }

  it('shows the budget the run recorded, not the template\u2019s current one', async () => {
    const container = await open()
    const text = container.textContent ?? ''
    expect(text).toContain(en['runs.colRetry'])
    expect(text).toContain('×3')
    expect(text).toContain('wait 1000ms')
  })

  it('names the budget in the attempt count when the run recorded one', async () => {
    const container = await open()
    // "attempt 3 of 3" — the max comes from the recorded policy.
    expect(container.textContent).toContain('attempt 3 of 3')
  })

  it('shows a dash rather than inventing a policy for a task that had none', async () => {
    const container = await open()
    const rows = [...container.querySelectorAll('tbody tr')]
    const research = rows.find(row => row.textContent?.includes('research'))
    // The policy names only `draft`, so `research` must read as unrecorded.
    expect(research?.textContent).not.toContain('×')
  })

  it('renders no unfilled placeholder in the retry column', async () => {
    const container = await open()
    expect(container.textContent).not.toMatch(/\{\w+\}/u)
  })
})

describe('ownership stays off the template surface', () => {
  const unowned: TemplateSummaryView[] = [{
    id: 'tpl-own',
    name: 'owned-sop',
    currentVersion: 1,
    versions: [{
      version: 1,
      tasks: [{ id: 'design', do: 'Write the design', dependsOn: [] }],
    }],
  }]

  it('draws no owner on a template node, table, or configuration document', async () => {
    catalog.fetchTemplates.mockResolvedValue(unowned)
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: unowned[0],
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    // The template author does not yet know the owner, so no template surface
    // draws one: the graph, the node table, and the copyable document all leave
    // it to the run that will assign it.
    expect(container.querySelectorAll('.dsh-sop-dagOwner')).toHaveLength(0)
    const headings = [...container.querySelectorAll('th')].map(node => node.textContent ?? '')
    expect(headings).not.toContain(en['task.owner'])
    const template = unowned[0] as TemplateSummaryView
    const document = configDocument(template, template.versions[0]) as { tasks: Record<string, unknown>[] }
    expect(document.tasks[0]).not.toHaveProperty('owner')
  })
})

describe('spliced graphs', () => {
  const check: TemplateSummaryView = {
    id: 'fact-check',
    name: 'fact-check',
    currentVersion: 1,
    versions: [{
      version: 1,
      tasks: [
        { id: 'extract', do: 'Extract claims', dependsOn: [] },
        { id: 'verify', do: 'Verify claims', dependsOn: ['extract'] },
      ],
    }],
  }
  const referenced: TemplateSummaryView = {
    id: 'tpl-2',
    name: 'article',
    currentVersion: 1,
    versions: [{
      version: 1,
      tasks: [
        { id: 'draft', do: 'Write the draft', dependsOn: [] },
        { id: 'check', subSop: { templateId: 'fact-check', version: 1 }, dependsOn: ['draft'] },
        { id: 'publish', do: 'Publish', dependsOn: ['check'] },
      ],
    }],
  }
  const splicedRun: IndexedRunView = {
    runId: 'run-2',
    sessionId: 'session-1',
    templateId: 'tpl-2',
    templateName: 'article',
    templateVersion: 1,
    status: 'succeeded',
    startedAt: Date.now() - 3_000,
    endedAt: Date.now(),
    instances: [{ path: 'check', templateId: 'fact-check', templateName: 'fact-check', templateVersion: 1 }],
    tasks: [
      { id: 'draft', status: 'done', title: 'Write the draft', dependsOn: [], output: 'ok' },
      { id: 'check.extract', status: 'done', title: 'Extract claims', dependsOn: ['draft'], instance: 'check', output: 'ok' },
      { id: 'check.verify', status: 'done', title: 'Verify claims', dependsOn: ['check.extract'], instance: 'check', output: 'ok' },
      { id: 'publish', status: 'done', title: 'Publish', dependsOn: ['check.verify'], output: 'ok' },
    ],
  }

  it('shows a reference in the template task table and graph', async () => {
    catalog.fetchTemplates.mockResolvedValue([referenced])
    catalog.fetchTemplateDetail.mockResolvedValue({
      template: referenced,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    })
    const container = await mount(
      <TemplatesView t={t} locale="en" openRun={() => undefined} openSession={() => undefined} />,
    )
    await act(async () => {
      (container.querySelector('.dsh-sop-cardBody') as HTMLButtonElement).click()
      await Promise.resolve()
    })
    const text = container.textContent ?? ''
    expect(text).toContain('fact-check')
    expect(text).toContain(en['task.subSopVersion'].replace('{version}', '1'))
    // The reference is a node of the authored graph, but its subtasks are not.
    expect(container.querySelectorAll('.dsh-sop-dagNode')).toHaveLength(3)
  })

  it('draws the spliced instance as a frame and opens a spliced task with its own instruction', async () => {
    catalog.fetchRuns.mockResolvedValue([splicedRun])
    catalog.fetchRunDetail.mockResolvedValue({ run: splicedRun })
    catalog.fetchTemplateDetail.mockImplementation((id: string) => Promise.resolve({
      template: id === 'fact-check' ? check : referenced,
      runs: [],
      defaults: { defaultProvider: 'spawn', maxTaskAttempts: 5, maxRetryBackoffMs: 30_000 },
    }))
    const container = await mount(
      <RunsView t={t} locale="en" openSession={() => undefined} openTemplate={() => undefined} initialRunId="run-2" />,
    )
    // Let the run fetch and the per-instance template fetches settle.
    for (let tick = 0; tick < 4; tick += 1) await act(async () => { await Promise.resolve() })
    const text = container.textContent ?? ''
    expect(text).toContain(en['runs.instances'])
    expect(container.querySelectorAll('.dsh-sop-dagGroup')).toHaveLength(1)
    expect(text).toContain('check → fact-check')

    const nodes = [...container.querySelectorAll('.dsh-sop-dagNode')] as SVGGElement[]
    const spliced = nodes.find(node => node.textContent?.includes('check.extract'))
    expect(spliced).toBeDefined()
    await act(async () => {
      spliced?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    const detail = container.textContent ?? ''
    expect(detail).toContain('Extract claims')
    expect(detail).toContain(en['task.subSop'])
  })
})
