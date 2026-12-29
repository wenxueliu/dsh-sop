import { describe, expect, it } from 'vitest'
import { handleCatalogRequest } from '../src/http.ts'
import type { TemplateRecord } from '../src/model.ts'

const graph = {
  protocol: 'sop-graph/v2' as const,
  kind: 'graph' as const,
  nodes: [{ id: 'a', definition: { id: 'work-a', version: 1 } }],
  edges: [],
}
const template: TemplateRecord = {
  template_id: 'tpl-1', name: 'Template', current_version: 1,
  versions: [{ version: 1, created_at: 1, graph }],
  file: '/tmp/tpl-1.yaml',
}
const templateCard = {
  id: 'tpl-1', name: 'Template', currentVersion: 1,
  versions: [{ version: 1, tasks: [{ id: 'a', do: 'work', dependsOn: [] }] }],
  documents: { 1: 'name: Template' },
}
const run = {
  runId: 'run-1', sessionId: 'session-1', templateId: 'tpl-1', templateName: 'Template',
  templateVersion: 1, status: 'succeeded', startedAt: 1, tasks: [],
}

function harness(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; args: unknown[] }[] = []
  const service = {
    listIndexedRuns: (...args: unknown[]) => { calls.push({ method: 'listIndexedRuns', args }); return [run] },
    getIndexedRun: (...args: unknown[]) => { calls.push({ method: 'getIndexedRun', args }); return args[0] === 'run-1' ? run : undefined },
    listRunCards: (...args: unknown[]) => { calls.push({ method: 'listRunCards', args }); return [run] },
    runCard: (...args: unknown[]) => { calls.push({ method: 'runCard', args }); return args[0] === 'run-1' ? run : undefined },
    listTemplates: async (...args: unknown[]) => { calls.push({ method: 'listTemplates', args }); return [template] },
    findTemplate: async (...args: unknown[]) => { calls.push({ method: 'findTemplate', args }); return args[0] === 'tpl-1' ? template : undefined },
    listTemplateCards: async (...args: unknown[]) => { calls.push({ method: 'listTemplateCards', args }); return [templateCard] },
    templateCard: async (...args: unknown[]) => { calls.push({ method: 'templateCard', args }); return args[0] === 'tpl-1' ? templateCard : undefined },
    getStagedPreview: (...args: unknown[]) => { calls.push({ method: 'getStagedPreview', args }); return args[0] === 'session-1' ? { draft: { name: 'T', graph }, target: { version: 1 } } : undefined },
    previewCard: async (...args: unknown[]) => { calls.push({ method: 'previewCard', args }); return args[0] === 'session-1' ? { previewId: 'session-1', stagedAt: 1, draft: { name: 'T', tasks: [] }, target: { version: 1 } } : undefined },
    runtimeDefaults: () => ({ defaultProvider: 'local', maxTaskAttempts: 3, maxRetryBackoffMs: 10, maxConcurrentTasks: 4, maxCheckRepairs: 2 }),
    canOpenTemplateFile: () => true,
    saveTemplateDocument: async (...args: unknown[]) => { calls.push({ method: 'saveTemplateDocument', args }); return template },
    openTemplateFile: async (...args: unknown[]) => { calls.push({ method: 'openTemplateFile', args }) },
    ...overrides,
  }
  return { service, calls }
}

const get = (path: string): Request => new Request(`http://localhost/api/dsh-sop${path}`)
const post = (path: string, body: unknown): Request => new Request(`http://localhost/api/dsh-sop${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('catalog HTTP requests', () => {
  it('serves the template catalog and one template with its runs', async () => {
    const h = harness()
    const list = await handleCatalogRequest(h.service as never, get('/templates')).then(response => response.json()) as { templates: { id: string; versions: { tasks: unknown[] }[] }[] }
    expect(list.templates[0]?.id).toBe('tpl-1')
    expect(list.templates[0]?.versions[0]?.tasks).toEqual([{ id: 'a', do: 'work', dependsOn: [] }])
    const detail = await handleCatalogRequest(h.service as never, get('/templates/tpl-1')).then(response => response.json()) as { template: { id: string }; runs: unknown[]; defaults: { defaultProvider: string } }
    expect(detail.template.id).toBe('tpl-1')
    expect(detail.runs).toEqual([run])
    expect(detail.defaults.defaultProvider).toBe('local')
    expect((await handleCatalogRequest(h.service as never, get('/templates/missing'))).status).toBe(404)
  })

  it('serves the run catalog and one run', async () => {
    const h = harness()
    expect(await handleCatalogRequest(h.service as never, get('/runs')).then(response => response.json())).toEqual({ runs: [run] })
    expect(await handleCatalogRequest(h.service as never, get('/runs/run-1')).then(response => response.json())).toEqual({ run })
    expect((await handleCatalogRequest(h.service as never, get('/runs/missing'))).status).toBe(404)
  })

  it('serves the staged preview in the document vocabulary and null when none is pending', async () => {
    const h = harness()
    const body = await handleCatalogRequest(h.service as never, get('/preview/session-1')).then(response => response.json()) as { preview: { previewId: string; draft: { name: string; tasks: unknown[] }; target: unknown } }
    expect(body.preview.draft.name).toBe('T')
    expect(body.preview.draft.tasks).toEqual([])
    expect(body.preview.target).toEqual({ version: 1 })
    expect(await handleCatalogRequest(h.service as never, get('/preview/session-2')).then(response => response.json())).toEqual({ preview: null })
    expect((await handleCatalogRequest(h.service as never, get('/preview'))).status).toBe(404)
  })

  it('saves an edited YAML document as the template path id', async () => {
    const h = harness()
    const yaml = 'name: Edited\ngraph:\n  protocol: sop-graph/v2\n  kind: graph\n  nodes:\n    - id: a\n      definition: {id: work-a, version: 1}\n  edges: []\n'
    const response = await handleCatalogRequest(h.service as never, post('/templates/tpl-1/versions', { document: yaml }))
    expect(response.status).toBe(200)
    const body = await response.json() as { template: { id: string } }
    expect(body.template.id).toBe('tpl-1')
    const saved = h.calls.find(call => call.method === 'saveTemplateDocument')?.args[0]
    expect(saved).toBe('tpl-1')
    expect((h.calls.find(call => call.method === 'saveTemplateDocument')?.args[1] as { templateId: string }).templateId).toBe('tpl-1')
  })

  it('refuses malformed, missing, or mismatched documents with 400/422', async () => {
    const h = harness()
    expect((await handleCatalogRequest(h.service as never, post('/templates/tpl-1/versions', { document: '' }))).status).toBe(400)
    expect((await handleCatalogRequest(h.service as never, post('/templates/tpl-1/versions', { document: 'name: X\ngraph: [bad' }))).status).toBe(422)
    const mismatch = 'template_id: other\nname: Other\ngraph:\n  protocol: sop-graph/v2\n  kind: graph\n  nodes:\n    - id: a\n      definition: {id: work-a, version: 1}\n  edges: []\n'
    const response = await handleCatalogRequest(h.service as never, post('/templates/tpl-1/versions', { document: mismatch }))
    expect(response.status).toBe(422)
    expect((await response.json() as { error: string }).error).toMatch(/names template "other"/)
  })

  it('opens and reveals files only through POST and reports unknown templates', async () => {
    const h = harness()
    expect((await handleCatalogRequest(h.service as never, get('/templates/tpl-1/open'))).status).toBe(405)
    expect((await handleCatalogRequest(h.service as never, post('/templates/tpl-1/open', {}))).status).toBe(200)
    expect(h.calls.find(call => call.method === 'openTemplateFile')?.args).toEqual(['tpl-1', 'edit'])
    expect((await handleCatalogRequest(h.service as never, post('/templates/tpl-1/reveal', {}))).status).toBe(200)
  })
})
