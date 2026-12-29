import { describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { apply } from '../src/tools.ts'
import { APPROVE_LABEL } from '../src/confirm.ts'
import type { TemplateDraftInput } from '../src/template-authoring.ts'
import type { TemplateRecord } from '../src/model.ts'

interface RegisteredTool {
  name: string
  description: string
  output: { render: (args: unknown, value: unknown) => [{ type: 'text'; text: string }] }
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

const graph = {
  protocol: 'sop-graph/v2' as const,
  kind: 'graph' as const,
  nodes: [{ id: 'a', definition: { id: 'work-a', version: 1 } }],
  edges: [],
}

const record = (extra: Partial<TemplateRecord> = {}): TemplateRecord => ({
  template_id: 'tpl-1', name: 'Legacy', current_version: 1,
  versions: [{ version: 1, created_at: 1, graph }],
  ...extra,
})

const document = (extra: Record<string, unknown> = {}): string => stringifyYaml({
  template_id: 'tpl-1',
  name: 'Legacy',
  graph,
  ...extra,
}, { lineWidth: 0 })

function harness(options: {
  inspection?: { violations: string[]; warnings: string[]; target?: TemplateDraftInput['graph'] extends never ? never : { version: number; templateId?: string; currentVersion?: number }; markdown?: string }
  answers?: Array<{ selected: string[]; custom?: string }>
} = {}) {
  const tools = new Map<string, RegisteredTool>()
  const calls: { method: string; args: unknown }[] = []
  const staged: string[] = []
  const cleared: string[] = []
  const questions = options.answers ?? []
  const inspects: TemplateDraftInput[] = []
  const ctx = {
    tools: { register: (tool: RegisteredTool) => { tools.set(tool.name, tool); return () => undefined } },
    get: (name: string) => name === 'userQuestions'
      ? {
        ask: async (request: { questions: { id: string }[] }) => {
          const answer = questions.shift() ?? { selected: [APPROVE_LABEL] }
          return { answers: [{ id: request.questions[0]?.id ?? 'sop-template-review', ...answer }] }
        },
      }
      : undefined,
    sops: {
      inspectTemplate: async (input: TemplateDraftInput) => {
        inspects.push(input)
        calls.push({ method: 'inspect', args: input })
        const inspection = options.inspection ?? { violations: [], warnings: [], target: { version: 1 }, markdown: '# Preview' }
        return {
          violations: inspection.violations,
          warnings: inspection.warnings,
          draft: input,
          ...inspection.target === undefined ? {} : { target: inspection.target },
          markdown: inspection.markdown ?? '# Preview',
        }
      },
      createTemplate: async (input: TemplateDraftInput) => {
        calls.push({ method: 'create', args: input })
        return record({ template_id: input.templateId ?? 'tpl-new', name: input.name })
      },
      listTemplates: async (filter: unknown) => {
        calls.push({ method: 'list', args: filter })
        return [record({ archived: true }), record()]
      },
      getTemplate: async (id: string) => { calls.push({ method: 'get', args: id }); return record({ template_id: id }) },
      updateTemplate: async (id: string, patch: unknown) => {
        calls.push({ method: 'update', args: { id, patch } })
        return record({ template_id: id, name: (patch as { name?: string }).name ?? 'Legacy' })
      },
      archiveTemplate: async (id: string) => { calls.push({ method: 'archive', args: id }); return record({ template_id: id, archived: true }) },
      unarchiveTemplate: async (id: string) => { calls.push({ method: 'unarchive', args: id }); return record({ template_id: id }) },
      stagePreview: (sessionId: string, draft: TemplateDraftInput, target: unknown) => {
        staged.push(sessionId); calls.push({ method: 'stage', args: { draft, target } }); return { draft, target }
      },
      clearPreview: (sessionId: string) => { cleared.push(sessionId) },
      startRun: async (_agent: unknown, request: unknown) => { calls.push({ method: 'startRun', args: request }); return { runId: 'run-1', status: 'running' } },
      resumeRun: async (_agent: unknown, request: unknown) => { calls.push({ method: 'resumeRun', args: request }); return { runId: 'run-2', status: 'running' } },
      getRun: (_agent: unknown, runId: string) => { calls.push({ method: 'getRun', args: runId }); return { runId, status: 'succeeded' } },
      listRuns: (_agent: unknown) => { calls.push({ method: 'listRuns', args: undefined }); return [{ runId: 'run-1' }] },
      abortRun: async (_agent: unknown, runId: string) => { calls.push({ method: 'abortRun', args: runId }) },
      deleteRun: async (_agent: unknown, runId: string) => { calls.push({ method: 'deleteRun', args: runId }) },
      approveGate: async (_agent: unknown, request: unknown) => { calls.push({ method: 'approve', args: request }); return { runId: (request as { runId: string }).runId } },
      reworkTask: async (_agent: unknown, request: unknown) => { calls.push({ method: 'rework', args: request }); return { runId: (request as { runId: string }).runId } },
    },
  }
  apply(ctx as never)
  const exec = { agent: { session: { id: 'session-1' } }, signal: new AbortController().signal }
  return { tools, calls, staged, cleared, inspects, exec }
}

const templateTool = (tools: Map<string, RegisteredTool>) => tools.get('sop_template')!
const runTool = (tools: Map<string, RegisteredTool>) => tools.get('sop_run')!

describe('sop_template tool', () => {
  it('previews YAML without asking or writing and reports the snake_case draft and target', async () => {
    const h = harness({ inspection: { violations: [], warnings: [], target: { version: 2, templateId: 'tpl-1', currentVersion: 1 } } })
    const result = await templateTool(h.tools).execute({ action: 'preview', document: document() }, h.exec) as {
      preview: { draft: { template_id: string; graph: unknown }; target: unknown }
    }
    expect(result.preview.draft.template_id).toBe('tpl-1')
    expect(result.preview.draft.graph).toBeDefined()
    expect(result.preview.target).toEqual({ template_id: 'tpl-1', version: 2, current_version: 1 })
    expect(h.calls.map(call => call.method)).toEqual(['inspect'])
    expect(h.staged).toEqual([])
  })

  it('reports malformed YAML as preview violations without inspecting or writing', async () => {
    const h = harness()
    const result = await templateTool(h.tools).execute({ action: 'preview', document: 'graph: [unclosed' }, h.exec) as { preview: { violations: string[] } }
    expect(result.preview.violations[0]).toMatch(/invalid YAML/)
    expect(h.calls).toEqual([])
  })

  it('refuses a top-level name beside the document', async () => {
    const h = harness()
    await expect(templateTool(h.tools).execute({ action: 'preview', name: 'old', document: document() }, h.exec)).rejects.toThrow(/inside the YAML document/)
  })

  it('refuses to create a draft that does not pass preview without asking', async () => {
    const h = harness({ inspection: { violations: ['nodes: missing definition'], warnings: [] } })
    const error = await templateTool(h.tools).execute({ action: 'create', document: document() }, h.exec).catch((cause: unknown) => cause) as { code: string; violations: string[] }
    expect(error.code).toBe('SOP_TEMPLATE_INVALID')
    expect(error.violations).toEqual(['nodes: missing definition'])
    expect(h.calls.map(call => call.method)).toEqual(['inspect'])
  })

  it('stages, asks, clears the preview, and creates once approved', async () => {
    const h = harness({ answers: [{ selected: [APPROVE_LABEL] }] })
    const result = await templateTool(h.tools).execute({ action: 'create', document: document() }, h.exec) as { template: { template_id: string } }
    expect(result.template.template_id).toBe('tpl-1')
    expect(h.staged).toEqual(['session-1'])
    expect(h.cleared).toEqual(['session-1'])
    expect(h.calls.map(call => call.method)).toEqual(['inspect', 'stage', 'create'])
  })

  it('writes nothing when the user asks for changes', async () => {
    const h = harness({ answers: [{ selected: [], custom: 'add a review node' }] })
    const error = await templateTool(h.tools).execute({ action: 'create', document: document() }, h.exec).catch((cause: unknown) => cause) as { code: string; message: string }
    expect(error.code).toBe('SOP_CONFIRMATION_DECLINED')
    expect(error.message).toContain('add a review node')
    expect(h.calls.some(call => call.method === 'create')).toBe(false)
    expect(h.cleared).toEqual(['session-1'])
  })

  it('returns templates as YAML documents and lists with filters', async () => {
    const h = harness()
    const tool = templateTool(h.tools)
    const got = await tool.execute({ action: 'get', template_id: 'tpl-1' }, h.exec)
    const parsed = parseYaml(tool.output.render({ action: 'get' }, got)[0]!.text) as { template: { template_id: string; current_version: number; versions: { graph: unknown }[] } }
    expect(parsed.template.template_id).toBe('tpl-1')
    expect(parsed.template.versions[0]?.graph).toBeDefined()
    const listed = await tool.execute({ action: 'list', query: 'leg', include_archived: true }, h.exec)
    const list = parseYaml(tool.output.render({ action: 'list' }, listed)[0]!.text) as { templates: { template_id: string }[] }
    expect(list.templates).toHaveLength(2)
    expect(h.calls.find(call => call.method === 'list')?.args).toEqual({ query: 'leg', includeArchived: true })
  })

  it('updates metadata in place and archives through the review', async () => {
    const h = harness({ answers: [{ selected: ['Archive'] }] })
    await templateTool(h.tools).execute({ action: 'update', template_id: 'tpl-1', name: 'Renamed' }, h.exec)
    expect(h.calls.find(call => call.method === 'update')?.args).toEqual({ id: 'tpl-1', patch: { name: 'Renamed' } })
    const archived = await templateTool(h.tools).execute({ action: 'archive', template_id: 'tpl-1' }, h.exec)
    expect(archived).toMatchObject({ template: { template_id: 'tpl-1', archived: true } })
    expect(h.calls.some(call => call.method === 'archive')).toBe(true)
  })
})

describe('sop_run tool', () => {
  it('starts with params and owners and lists the calling Session runs', async () => {
    const h = harness()
    const started = await runTool(h.tools).execute({ action: 'start', template_id: 'tpl-1', params: { x: 1 }, owners: { a: '李雷' } }, h.exec)
    expect(started).toEqual({ run: { runId: 'run-1', status: 'running' } })
    expect(h.calls.find(call => call.method === 'startRun')?.args).toEqual({ templateId: 'tpl-1', params: { x: 1 }, owners: { a: '李雷' } })
    const listed = await runTool(h.tools).execute({ action: 'list' }, h.exec)
    expect(listed).toEqual({ runs: [{ runId: 'run-1' }] })
  })

  it('resumes, approves, reworks, aborts, deletes, and gets runs', async () => {
    const h = harness()
    await runTool(h.tools).execute({ action: 'resume', run_id: 'run-1', params: { x: 1 } }, h.exec)
    await runTool(h.tools).execute({ action: 'approve', run_id: 'run-1', task_id: 'a' }, h.exec)
    await runTool(h.tools).execute({ action: 'rework', run_id: 'run-1', task_id: 'a', target: 'a', feedback: 'more' }, h.exec)
    await runTool(h.tools).execute({ action: 'abort', run_id: 'run-1' }, h.exec)
    await runTool(h.tools).execute({ action: 'delete', run_id: 'run-1' }, h.exec)
    expect(h.calls.find(call => call.method === 'resumeRun')?.args).toEqual({ runId: 'run-1', params: { x: 1 } })
    expect(h.calls.find(call => call.method === 'approve')?.args).toEqual({ runId: 'run-1', taskId: 'a' })
    expect(h.calls.find(call => call.method === 'rework')?.args).toEqual({ runId: 'run-1', taskId: 'a', target: 'a', feedback: 'more' })
    expect(h.calls.some(call => call.method === 'abortRun')).toBe(true)
    expect(h.calls.some(call => call.method === 'deleteRun')).toBe(true)
    expect(h.calls.some(call => call.method === 'getRun')).toBe(true)
  })
})
