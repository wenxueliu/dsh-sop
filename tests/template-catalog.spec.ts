import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TemplateCatalog, templateFileName } from '../src/template-catalog.ts'
import type { TemplateRecord } from '../src/model.ts'

const graph = {
  protocol: 'sop-graph/v2' as const,
  kind: 'graph' as const,
  nodes: [
    { id: 'a', definition: { id: 'work-a', version: 1 } },
    { id: 'b', definition: { id: 'work-b', version: 1 } },
  ],
  edges: [{ from: 'a', to: 'b' }],
}

const record = (extra: Partial<TemplateRecord> = {}): TemplateRecord => ({
  template_id: 'tpl',
  name: 'Template',
  current_version: 1,
  versions: [{ version: 1, created_at: 10, graph }],
  ...extra,
})

describe('template catalog', () => {
  it('saves, reads, and lists templates newest first with filters', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-cat-'))
    const catalog = new TemplateCatalog(dir)
    await catalog.init()
    await catalog.save(record({ template_id: 'one', name: 'One', updated_at: 10 }))
    await catalog.save(record({ template_id: 'two', name: 'Two', description: 'second', updated_at: 20 }))
    await catalog.save(record({ template_id: 'three', name: 'Three', archived: true, updated_at: 30 }))
    const all = await catalog.list()
    expect(all.map(entry => entry.record.template_id)).toEqual(['two', 'one'])
    expect((await catalog.list({ includeArchived: true })).map(entry => entry.record.template_id)).toEqual(['three', 'two', 'one'])
    expect((await catalog.list({ query: 'SECOND' })).map(entry => entry.record.template_id)).toEqual(['two'])
    const one = await catalog.get('one')
    expect(one?.record.name).toBe('One')
    expect(one?.record.file).toContain(templateFileName('one'))
    expect(await catalog.get('missing')).toBeUndefined()
  })

  it('round-trips versions, defaults, and snake_case graph fields through YAML', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-cat-'))
    const catalog = new TemplateCatalog(dir)
    await catalog.init()
    const value = record({
      versions: [{
        version: 1,
        created_at: 10,
        defaults: { model: 'm', retry: { max_attempts: 2, backoff_ms: 5 } },
        graph,
      }],
    })
    await catalog.save(value)
    const read = await catalog.get('tpl')
    expect(read?.record.versions[0]?.defaults?.retry).toEqual({ max_attempts: 2, backoff_ms: 5 })
    expect(read?.record.versions[0]?.graph.edges[0]?.from).toBe('a')
  })

  it('sees a manual file edit on the next read', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-cat-'))
    const catalog = new TemplateCatalog(dir)
    await catalog.init()
    await catalog.save(record())
    const file = join(dir, templateFileName('tpl'))
    await writeFile(file, `template_id: tpl\nname: Hand edited\ncurrent_version: 1\nversions:\n  - version: 1\n    created_at: 10\n    graph:\n      protocol: sop-graph/v2\n      kind: graph\n      nodes:\n        - id: a\n          definition: {id: work-a, version: 1}\n      edges: []\n`, 'utf8')
    expect((await catalog.get('tpl'))?.record.name).toBe('Hand edited')
  })

  it('reports invalid files and leaves them out of the list', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-cat-'))
    const catalog = new TemplateCatalog(dir)
    await catalog.init()
    await mkdir(join(dir, 'bad'), { recursive: true })
    await writeFile(join(dir, templateFileName('bad')), 'template_id: bad\nname: Bad\ncurrent_version: 1\nversions: []\n', 'utf8')
    expect(await catalog.list()).toEqual([])
    expect(catalog.getProblems().length).toBeGreaterThan(0)
  })

  it('rejects a record whose current version is not declared', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-sop-cat-'))
    const catalog = new TemplateCatalog(dir)
    await catalog.init()
    await expect(catalog.save(record({ current_version: 2 }))).rejects.toThrow(/not a declared version/)
  })
})
