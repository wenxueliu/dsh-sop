/**
 * The host template catalog stored as one YAML file per template.
 *
 * Reads are uncached, so a person editing a file by hand is visible on the next
 * catalog access. Writes are atomic and carry the complete append-only version
 * list; a template's identity is its file name.
 * @module dsh-sop/template-catalog
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parse, stringify } from 'yaml'
import { templateRecordSchema } from './model.ts'
import type { TemplateRecord } from './model.ts'

/** A readable catalog entry plus its absolute file path. */
export interface CatalogTemplate {
  record: TemplateRecord
  file: string
}

/** One unusable template file. */
export interface CatalogProblem {
  path: string
  messages: string[]
}

/** Filter for the catalog listing. */
export interface CatalogFilter {
  includeArchived?: boolean | undefined
  query?: string | undefined
}

const SUFFIX = '.yaml'

/** Encode a template id into a safe file name. */
export function templateFileName(id: string): string {
  return `${encodeURIComponent(id).replaceAll('.', '%2E')}${SUFFIX}`
}

/** Decode a file name back to a template id. */
function decodeFileName(name: string): string {
  const stem = name.slice(0, -SUFFIX.length)
  try {
    return decodeURIComponent(stem)
  } catch {
    return stem
  }
}

/** Validate one parsed YAML document as a template record. */
function parseRecord(raw: unknown): { ok: true; record: TemplateRecord } | { ok: false; messages: string[] } {
  const parsed = templateRecordSchema.safeParse(raw)
  if (parsed.success) return { ok: true, record: parsed.data }
  return {
    ok: false,
    messages: parsed.error.issues.map(issue => {
      const path = issue.path.map(part => String(part)).join('.')
      return `${path === '' ? 'template' : path}: ${issue.message}`
    }),
  }
}

/** Check invariants the schema cannot express. */
export function templateCatalogIssues(record: TemplateRecord): string[] {
  const violations: string[] = []
  const seen = new Set<number>()
  for (const version of record.versions) {
    if (seen.has(version.version)) violations.push(`versions: duplicate version ${String(version.version)}`)
    seen.add(version.version)
  }
  if (!seen.has(record.current_version)) {
    violations.push(`current_version: ${String(record.current_version)} is not a declared version`)
  }
  if (record.template_id.trim() === '') violations.push('template_id: must not be blank')
  return violations
}

/** Render one template record as the YAML stored in its file. */
export function renderTemplateRecord(record: TemplateRecord, file?: string): string {
  const document = {
    template_id: record.template_id,
    name: record.name,
    ...record.description === undefined ? {} : { description: record.description },
    current_version: record.current_version,
    ...record.archived === true ? { archived: true } : {},
    ...record.updated_at === undefined ? {} : { updated_at: record.updated_at },
    ...file === undefined ? {} : { file },
    versions: record.versions.map(version => ({
      version: version.version,
      created_at: version.created_at,
      ...version.defaults === undefined ? {} : { defaults: version.defaults },
      graph: version.graph,
    })),
  }
  return stringify(document, { lineWidth: 0 })
}

/**
 * One template catalog over a directory of YAML files.
 */
export class TemplateCatalog {
  private problems: CatalogProblem[] = []

  /**
   * @param dir - absolute directory holding one file per template.
   */
  constructor(readonly dir: string) {}

  /** Create the directory and return any file problems discovered on init. */
  async init(): Promise<{ problems: CatalogProblem[] }> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await this.list()
    return { problems: this.problems }
  }

  /** Problems from the latest read pass. */
  getProblems(): CatalogProblem[] {
    return [...this.problems]
  }

  /**
   * List every readable template, newest first.
   * @param filter - whether to include archived entries and a text query.
   * @returns catalog templates.
   */
  async list(filter: CatalogFilter = {}): Promise<CatalogTemplate[]> {
    this.problems = []
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch {
      return []
    }
    const templates: CatalogTemplate[] = []
    for (const name of names) {
      if (!name.endsWith(SUFFIX)) continue
      const file = join(this.dir, name)
      const expected = decodeFileName(name)
      const read = await this.readFile(file)
      if (!read.ok) {
        this.problems.push({ path: file, messages: read.messages })
        continue
      }
      if (read.record.template_id !== expected) {
        this.problems.push({ path: file, messages: [`file name "${basename(file)}" does not match template id "${read.record.template_id}"`] })
        continue
      }
      const issues = templateCatalogIssues(read.record)
      if (issues.length > 0) {
        this.problems.push({ path: file, messages: issues })
        continue
      }
      const withFile: TemplateRecord = { ...read.record, file }
      if (withFile.archived === true && filter.includeArchived !== true) continue
      if (filter.query !== undefined && filter.query.trim() !== '') {
        const needle = filter.query.trim().toLowerCase()
        const haystack = `${withFile.template_id}\n${withFile.name}\n${withFile.description ?? ''}`.toLowerCase()
        if (!haystack.includes(needle)) continue
      }
      templates.push({ record: withFile, file })
    }
    return templates.sort((left, right) => {
      const leftTime = left.record.updated_at ?? left.record.versions.at(-1)?.created_at ?? 0
      const rightTime = right.record.updated_at ?? right.record.versions.at(-1)?.created_at ?? 0
      return rightTime - leftTime || left.record.template_id.localeCompare(right.record.template_id)
    })
  }

  /**
   * Read one template by id, or return undefined when no file exists.
   * @param id - template id.
   * @returns the record with its file path.
   */
  async get(id: string): Promise<CatalogTemplate | undefined> {
    const file = join(this.dir, templateFileName(id))
    const read = await this.readFile(file)
    if (!read.ok) return undefined
    if (read.record.template_id !== id) return undefined
    return { record: { ...read.record, file }, file }
  }

  /**
   * Write one complete template record atomically. The caller owns version
   * invariants; the catalog rejects a record that fails its schema.
   * @param record - the template to persist.
   * @returns the record with its current file path.
   */
  async save(record: TemplateRecord): Promise<TemplateRecord> {
    const parsed = templateRecordSchema.safeParse(record)
    if (!parsed.success) {
      throw new Error(`invalid template record: ${parsed.error.issues.map(issue => issue.message).join('; ')}`)
    }
    const issues = templateCatalogIssues(parsed.data)
    if (issues.length > 0) throw new Error(`invalid template record: ${issues.join('; ')}`)
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const file = join(this.dir, templateFileName(parsed.data.template_id))
    const temp = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`
    const stored = { ...parsed.data }
    delete stored.file
    await writeFile(temp, renderTemplateRecord(stored), 'utf8')
    await rename(temp, file)
    return { ...stored, file }
  }

  /** Read and validate one template file. */
  private async readFile(file: string): Promise<{ ok: true; record: TemplateRecord } | { ok: false; messages: string[] }> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error: unknown) {
      return { ok: false, messages: [`could not read: ${error instanceof Error ? error.message : String(error)}`] }
    }
    let raw: unknown
    try {
      raw = parse(text)
    } catch (error: unknown) {
      return { ok: false, messages: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] }
    }
    return parseRecord(raw)
  }
}
