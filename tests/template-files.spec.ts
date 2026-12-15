/**
 * The YAML template store: the file is the source of truth, a hand edit changes
 * the version it touches without bumping the number, and the old storage-domain
 * JSON is imported once.
 */
import { mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { TemplateStore, renderTemplateFile, resolveLegacyTemplatesFile, resolveTemplatesDir } from '../src/template-files.ts'
import { templateRecordSchema } from '../src/templates.ts'
import { SopError } from '../src/errors.ts'

/** A template exercising every field the file format carries. */
const fullRecord = templateRecordSchema.parse({
  id: 'tpl-full',
  name: 'full template',
  description: 'every authored field',
  currentVersion: 2,
  archived: false,
  updatedAt: 1_700_000_000_000,
  versions: [
    {
      version: 1,
      createdAt: 1_700_000_000_000,
      defaults: {
        provider: 'acp',
        model: 'shared',
        reasoningEffort: 'high',
        maxTokens: 1_000,
        agentPreset: 'coder',
        retry: { maxAttempts: 2, backoffMs: 50, maxBackoffMs: 500 },
      },
      tasks: [
        {
          id: 'work',
          do: 'do the work',
          output: 'notes',
          agent: 'local',
          model: 'fast',
          reasoningEffort: 'low',
          maxTokens: 200,
          agentPreset: 'planner',
          retry: { maxAttempts: 3, backoffMs: 10, maxBackoffMs: 100 },
          human: true,
        },
        {
          id: 'verify',
          depends_on: ['work'],
          maxReturns: 2,
          checks: [
            {
              kind: 'model',
              rubric: 'judge the notes',
              causes: [
                { id: 'bad', when: 'the notes miss a fact', target: 'work' },
                { id: 'unknown', when: 'cannot tell', target: null },
              ],
              agent: 'local',
              model: 'judge',
              reasoningEffort: 'medium',
              maxTokens: 100,
              agentPreset: 'judge-preset',
            },
            {
              kind: 'script',
              run: 'test -s notes.md',
              workdir: '/tmp',
              timeoutMs: 5_000,
              onFail: { target: 'work', reason: 'write the notes first' },
            },
          ],
        },
      ],
    },
    {
      version: 2,
      createdAt: 1_700_000_010_000,
      tasks: [
        { id: 'work', do: 'do the work again' },
        { id: 'reuse', subSop: { templateId: 'other', version: 3 }, depends_on: ['work'] },
      ],
    },
  ],
})

async function tempStore(): Promise<{ store: TemplateStore; dir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sop-files-'))
  const dir = join(root, 'templates')
  const store = new TemplateStore(dir, undefined)
  await store.init()
  return { store, dir }
}

describe('TemplateStore', () => {
  it('writes the authored field names as YAML and reads them back unchanged', async () => {
    const { store } = await tempStore()
    await store.put(fullRecord)
    expect(await store.get(fullRecord.id)).toEqual(fullRecord)

    const text = await readFile(store.filePath(fullRecord.id), 'utf8')
    expect(text).toContain('# dsh-sop template tpl-full')
    const document = parseYaml(text) as {
      current_version: number
      versions: Array<{
        created_at: number
        defaults: { reasoning_effort: string; agent_preset: string; retry: { max_attempts: number } }
        tasks: Array<{
          reasoning_effort?: string
          retry?: { max_backoff_ms: number }
          checks?: Array<{ timeout_ms?: number; reasoning_effort?: string }>
          sub_sop?: { template_id: string }
        }>
      }>
    }
    expect(document.current_version).toBe(2)
    expect(document.versions[0]?.created_at).toBe(1_700_000_000_000)
    expect(document.versions[0]?.defaults.reasoning_effort).toBe('high')
    expect(document.versions[0]?.defaults.agent_preset).toBe('coder')
    expect(document.versions[0]?.defaults.retry.max_attempts).toBe(2)
    expect(document.versions[0]?.tasks[0]?.reasoning_effort).toBe('low')
    expect(document.versions[0]?.tasks[0]?.retry?.max_backoff_ms).toBe(100)
    expect(document.versions[0]?.tasks[1]?.checks?.[0]?.reasoning_effort).toBe('medium')
    expect(document.versions[0]?.tasks[1]?.checks?.[1]?.timeout_ms).toBe(5_000)
    expect(document.versions[1]?.tasks[1]?.sub_sop?.template_id).toBe('other')
  })

  it('takes a hand edit to the current version in place without adding a version', async () => {
    const { store } = await tempStore()
    await store.put(fullRecord)
    const path = store.filePath(fullRecord.id)
    const document = parseYaml(await readFile(path, 'utf8')) as {
      name: string
      current_version: number
      versions: Array<{ version: number; tasks: Array<{ id: string; do?: string }> }>
    }
    document.name = 'renamed by hand'
    document.versions[0]!.tasks[0]!.do = 'edited by hand'
    await writeFile(path, stringifyYaml(document), 'utf8')

    const edited = store.get(fullRecord.id)
    expect(edited?.name).toBe('renamed by hand')
    expect(edited?.versions[0]?.tasks[0]?.do).toBe('edited by hand')
    expect(edited?.currentVersion).toBe(2)
    expect(edited?.versions).toHaveLength(2)
    expect(edited?.versions.map(version => version.version)).toEqual([1, 2])
  })

  it('reports a malformed file instead of silently dropping the template', async () => {
    const { store, dir } = await tempStore()
    await store.put(fullRecord)
    const path = join(dir, `${fullRecord.id}.yaml`)
    const document = parseYaml(await readFile(path, 'utf8')) as Record<string, unknown>
    document.unexpected = true
    await writeFile(path, stringifyYaml(document), 'utf8')

    const listed = store.entries()
    expect(listed.templates).toHaveLength(0)
    expect(listed.problems).toHaveLength(1)
    expect(listed.problems[0]?.path).toBe(path)
    expect(listed.problems[0]?.messages.join(' ')).toContain('unexpected')
    expect(() => store.get(fullRecord.id)).toThrow(SopError)
  })

  it('refuses a file whose name does not match its id', async () => {
    const { store } = await tempStore()
    await store.put(fullRecord)
    await rename(store.filePath(fullRecord.id), join(store.dir, 'another-name.yaml'))
    const listed = store.entries()
    expect(listed.problems[0]?.messages.join(' ')).toContain('does not match template id')
  })

  it('imports the legacy storage-domain JSON once, then renames it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sop-migrate-'))
    const legacy = join(root, 'dsh_sop_templates.json')
    const dir = join(root, 'sops')
    await writeFile(legacy, JSON.stringify({
      unit: { name: 'dsh_sop_templates', version: 9 },
      global: null,
      tables: {
        templates: {
          [fullRecord.id]: fullRecord,
        },
      },
    }), 'utf8')

    const store = new TemplateStore(dir, legacy)
    const opened = await store.init()
    expect(opened.migrated).toBe(1)
    expect(opened.problems).toEqual([])
    expect(store.get(fullRecord.id)).toEqual(fullRecord)
    expect(existsSync(legacy)).toBe(false)
    expect(existsSync(`${legacy}.migrated`)).toBe(true)

    // A second boot sees YAML and does not import anything again.
    const again = await new TemplateStore(dir, legacy).init()
    expect(again.migrated).toBe(0)
  })

  it('leaves the legacy file alone when any record is invalid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sop-migrate-bad-'))
    const legacy = join(root, 'dsh_sop_templates.json')
    const dir = join(root, 'sops')
    await writeFile(legacy, JSON.stringify({
      unit: { name: 'dsh_sop_templates', version: 9 },
      tables: { templates: { broken: { id: 'broken', name: 'broken' } } },
    }), 'utf8')
    const store = new TemplateStore(dir, legacy)
    const opened = await store.init()
    expect(opened.migrated).toBe(0)
    expect(opened.problems.length).toBeGreaterThan(0)
    expect(existsSync(legacy)).toBe(true)
    expect(existsSync(join(dir, 'broken.yaml'))).toBe(false)
  })
})

describe('template file paths', () => {
  it('respects an explicit directory and falls back to $DSH_HOME/sops', () => {
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = '/tmp/dsh-home-test'
    try {
      expect(resolveTemplatesDir(undefined)).toBe('/tmp/dsh-home-test/sops')
      expect(resolveTemplatesDir('~/somewhere')).toMatch(/\/somewhere$/u)
      expect(resolveLegacyTemplatesFile(undefined)).toBe('/tmp/dsh-home-test/storages/dsh_sop_templates.json')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  })

  it('renders an unmigrated record in the same shape it reads', () => {
    const text = renderTemplateFile(fullRecord)
    expect(text).toContain('current_version: 2')
    expect(text).toContain('created_at: 1700000000000')
  })
})
