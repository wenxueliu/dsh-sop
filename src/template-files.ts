/**
 * The YAML-backed template catalog.
 *
 * Each template is one YAML file under the configured templates directory. The
 * file is the source of truth: the service reads it on every access, so an edit
 * made outside the plugin takes effect on the next catalog read, and tool writes
 * replace the file atomically. A person can edit it in place — that is how a
 * current version changes without appending a new one.
 *
 * The file uses the same snake_case document shape as the `sop_template` tool,
 * plus the version metadata (`version`, `created_at`, `current_version`, ...),
 * so a copied `Config` pane is readable as a file and a hand-written file matches
 * the authoring vocabulary readers already know.
 * @module dsh-sop/template-files
 */

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'
import { z } from 'zod'
import { SopError } from './errors.ts'
import { issueMessages, taskDefinitionSchema, templateRecordSchema, templateVersionSchema, validateTemplate } from './templates.ts'
import type { TemplateRecord } from './templates.ts'

/** The suffix every template file carries. */
export const TEMPLATE_FILE_SUFFIX = '.yaml'

/**
 * Expand a leading `~`, so a configured directory may be written the way a
 * shell user would write it.
 * @param path - the configured path.
 * @returns the expanded path.
 */
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * Resolve the DeepSeek Harness home the same way DSH does.
 * @param configured - an explicit home, highest precedence.
 * @returns the normalized absolute home path.
 */
export function resolveDshHome(configured?: string): string {
  const explicit = configured?.trim()
  if (explicit !== undefined && explicit !== '') return resolve(expandHome(explicit))
  const env = process.env.DSH_HOME?.trim()
  if (env !== undefined && env !== '') return resolve(env)
  return join(homedir(), '.dsh')
}

/**
 * Resolve the directory that holds one YAML file per template.
 * @param configured - an explicit directory from the plugin config.
 * @returns `$DSH_HOME/sops` by default, or the resolved configured directory.
 */
export function resolveTemplatesDir(configured?: string): string {
  const explicit = configured?.trim()
  return explicit !== undefined && explicit !== '' ? resolve(expandHome(explicit)) : join(resolveDshHome(), 'sops')
}

/**
 * Resolve the legacy storage-domain file templates are imported from once.
 * @param configured - an explicit path from the plugin config.
 * @returns `$DSH_HOME/storages/dsh_sop_templates.json` by default.
 */
export function resolveLegacyTemplatesFile(configured?: string): string {
  const explicit = configured?.trim()
  return explicit !== undefined && explicit !== ''
    ? resolve(expandHome(explicit))
    : join(resolveDshHome(), 'storages', 'dsh_sop_templates.json')
}

/**
 * The file-level task schema: same authored fields as a tool draft, so a legacy
 * `owner` carried by an old storage row is not accepted in a hand-edited file.
 */
const fileVersionSchema = templateVersionSchema.extend({
  tasks: z.array(taskDefinitionSchema).min(1).max(64),
}).strict()

/** A whole template file as validated before it becomes a record. */
const templateFileSchema = templateRecordSchema.extend({
  versions: z.array(fileVersionSchema).min(1),
}).strict()

/** Field names that differ between the file's snake_case and the record's camelCase. */
const FILE_TO_RECORD: Readonly<Record<string, string>> = {
  current_version: 'currentVersion',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
  sub_sop: 'subSop',
  template_id: 'templateId',
  reasoning_effort: 'reasoningEffort',
  max_tokens: 'maxTokens',
  agent_preset: 'agentPreset',
  max_returns: 'maxReturns',
  max_attempts: 'maxAttempts',
  backoff_ms: 'backoffMs',
  max_backoff_ms: 'maxBackoffMs',
  timeout_ms: 'timeoutMs',
  on_fail: 'onFail',
}

/** The inverse map, for writing a record out as a file. */
const RECORD_TO_FILE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(FILE_TO_RECORD).map(([file, record]) => [record, file]),
)

/** One readable template file and its observed modification time. */
export interface StoredTemplate {
  record: TemplateRecord
  /** Absolute path of the YAML file. */
  path: string
  /** File modification time, used for catalog recency after a manual edit. */
  mtimeMs: number
}

/** One template file the store could not read as a template. */
export interface TemplateFileProblem {
  /** Absolute path of the offending file. */
  path: string
  /** Path-qualified reasons, in walk order. */
  messages: string[]
}

/** Result of opening the store (which may also import the legacy catalog). */
export interface TemplateStoreInit {
  /** Number of legacy templates imported into YAML files. */
  migrated: number
  /** Problems the caller should log; a migration problem leaves legacy data intact. */
  problems: string[]
}

/**
 * Rename known keys recursively, keeping unknown keys intact so the strict
 * record schema still reports them instead of silently dropping a typo.
 * @param value - the parsed YAML value.
 * @param mapping - source key → target key.
 * @returns the same container with mapped keys.
 * @throws when two keys would land on the same target.
 */
function renameKeys(value: unknown, mapping: Readonly<Record<string, string>>): unknown {
  if (Array.isArray(value)) return value.map(item => renameKeys(item, mapping))
  if (typeof value !== 'object' || value === null) return value
  const source = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(source)) {
    const target = mapping[key] ?? key
    if (Object.hasOwn(out, target)) {
      throw new Error(`conflicting keys: "${key}" and another key both mean "${target}"`)
    }
    out[target] = renameKeys(item, mapping)
  }
  return out
}

/**
 * Order a record for a human editing the file, then map it to snake_case.
 * @param record - the validated record.
 * @returns a plain document ready for YAML serialization.
 */
export function templateFileDocument(record: TemplateRecord): unknown {
  const ordered = {
    id: record.id,
    name: record.name,
    ...record.description === undefined ? {} : { description: record.description },
    currentVersion: record.currentVersion,
    ...record.archived === undefined ? {} : { archived: record.archived },
    ...record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt },
    versions: record.versions.map(version => ({
      version: version.version,
      createdAt: version.createdAt,
      ...version.defaults === undefined ? {} : { defaults: version.defaults },
      tasks: version.tasks,
    })),
  }
  return renameKeys(ordered, RECORD_TO_FILE)
}

/**
 * Render one record as the text of its YAML file.
 * @param record - the validated record.
 * @returns the file text, with an editing note as YAML comments.
 */
export function renderTemplateFile(record: TemplateRecord): string {
  const header = [
    `# dsh-sop template ${record.id}`,
    '# Edit an existing version in place to change it without bumping its number.',
    '# Use sop_template to append a new version.',
    '',
  ].join('\n')
  const body = stringify(templateFileDocument(record), { lineWidth: 0 })
  return body.endsWith('\n') ? `${header}${body}` : `${header}${body}\n`
}

/**
 * Check the invariants the record schema cannot express: currentVersion names a
 * real version, version numbers are unique, and every version is a sound graph.
 * @param record - the parsed record.
 * @returns path-qualified violations; empty when the record is usable.
 */
export function templateRecordIssues(record: TemplateRecord): string[] {
  const violations: string[] = []
  const seen = new Set<number>()
  record.versions.forEach((version, index) => {
    if (seen.has(version.version)) {
      violations.push(`versions[${String(index)}].version: duplicate version ${String(version.version)}`)
    }
    seen.add(version.version)
    for (const violation of validateTemplate(version.tasks)) {
      violations.push(`versions[${String(index)}].${violation}`)
    }
  })
  if (!seen.has(record.currentVersion)) {
    violations.push(`current_version: ${String(record.currentVersion)} is not one of the declared versions`)
  }
  return violations
}

/**
 * Parse one YAML text into a record.
 * @param text - the file text.
 * @param path - the file path, for error messages.
 * @returns the record, or the reasons it is not usable.
 */
function parseTemplateText(text: string, path: string): { ok: true; record: TemplateRecord } | { ok: false; messages: string[] } {
  let raw: unknown
  try {
    raw = parse(text)
  } catch (error: unknown) {
    return { ok: false, messages: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] }
  }
  let mapped: unknown
  try {
    mapped = renameKeys(raw, FILE_TO_RECORD)
  } catch (error: unknown) {
    return { ok: false, messages: [error instanceof Error ? error.message : String(error)] }
  }
  const parsed = templateFileSchema.safeParse(mapped)
  if (!parsed.success) return { ok: false, messages: issueMessages('template', parsed.error.issues) }
  const record = parsed.data
  const expectedId = decodeFileName(basename(path))
  if (expectedId !== record.id) {
    return {
      ok: false,
      messages: [`file name "${basename(path)}" does not match template id "${record.id}" (expected "${fileNameFor(record.id)}")`],
    }
  }
  const violations = templateRecordIssues(record)
  if (violations.length > 0) return { ok: false, messages: violations }
  return { ok: true, record }
}

/**
 * Encode a template id into a safe file name stem.
 * @param id - the template id.
 * @returns a name safe on every filesystem, preserving ordinary ids verbatim.
 */
function fileNameFor(id: string): string {
  return `${encodeURIComponent(id).replaceAll('.', '%2E')}${TEMPLATE_FILE_SUFFIX}`
}

/**
 * Decode a file name back to its template id.
 * @param name - the file's basename.
 * @returns the decoded id.
 */
function decodeFileName(name: string): string {
  const stem = name.slice(0, -TEMPLATE_FILE_SUFFIX.length)
  try {
    return decodeURIComponent(stem)
  } catch {
    return stem
  }
}

/**
 * One template catalog stored as YAML files.
 *
 * Reads are deliberately uncached: a person editing a file by hand must see the
 * new content on the next catalog access, even when the edit lands in the same
 * filesystem timestamp quantum and keeps the file the same size.
 */
export class TemplateStore {
  /**
   * @param dir - absolute directory holding one `<id>.yaml` per template.
   * @param legacyFile - the old storage-domain file to import once; absent disables migration.
   */
  constructor(
    readonly dir: string,
    private readonly legacyFile: string | undefined,
  ) {}

  /**
   * Create the directory and import the legacy JSON catalog when it is the only
   * source present. An existing YAML file disables the import, so a second start
   * never resurrects data a person deleted.
   * @returns migration count and any problems to log.
   */
  async init(): Promise<TemplateStoreInit> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    return this.migrateLegacy()
  }

  /**
   * Absolute path of the YAML file for one template.
   * @param id - template id.
   * @returns the path.
   */
  filePath(id: string): string {
    if (id === '') throw new SopError('a template id cannot be empty', 'SOP_TEMPLATE_INVALID')
    return join(this.dir, fileNameFor(id))
  }

  /**
   * Read one template. A missing file is `undefined`; a present but invalid file
   * throws with every reason, so a hand-edited typo is never silently ignored.
   * @param id - template id.
   * @returns the record, or `undefined` when no file exists.
   */
  get(id: string): TemplateRecord | undefined {
    const path = this.filePath(id)
    if (!existsSync(path)) return undefined
    const result = this.readFile(path)
    if (!result.ok) {
      throw new SopError(
        `template file ${path} is invalid: ${result.messages.join('; ')}`,
        'SOP_TEMPLATE_INVALID',
        { violations: result.messages },
      )
    }
    return result.record
  }

  /**
   * Read every template file. Invalid files are reported separately, not
   * silently dropped from a caller's view of the directory.
   * @returns the valid records with their modification times and the problems.
   */
  entries(): { templates: StoredTemplate[]; problems: TemplateFileProblem[] } {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch (error: unknown) {
      if (isNotFound(error)) return { templates: [], problems: [] }
      return {
        templates: [],
        problems: [{ path: this.dir, messages: [`cannot read templates directory: ${errorMessage(error)}`] }],
      }
    }
    const templates: StoredTemplate[] = []
    const problems: TemplateFileProblem[] = []
    for (const name of names) {
      if (!name.endsWith(TEMPLATE_FILE_SUFFIX)) continue
      const path = join(this.dir, name)
      let stats
      try {
        stats = statSync(path)
      } catch (error: unknown) {
        problems.push({ path, messages: [`cannot read template file: ${errorMessage(error)}`] })
        continue
      }
      if (!stats.isFile()) continue
      const result = this.readFile(path)
      if (result.ok) templates.push({ record: result.record, path, mtimeMs: stats.mtimeMs })
      else problems.push({ path, messages: result.messages })
    }
    return { templates, problems }
  }

  /**
   * Persist one record as its YAML file, atomically replacing the old content.
   * @param record - the validated record.
   * @throws `SOP_TEMPLATE_INVALID` when the record itself is unsound.
   */
  async put(record: TemplateRecord): Promise<void> {
    const violations = templateRecordIssues(record)
    if (violations.length > 0) {
      throw new SopError(violations.join('; '), 'SOP_TEMPLATE_INVALID', { violations })
    }
    const path = this.filePath(record.id)
    const staged = join(this.dir, `.${randomUUID()}.tmp`)
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      await writeFile(staged, renderTemplateFile(record), { encoding: 'utf8', mode: 0o600 })
      await rename(staged, path)
    } catch (error: unknown) {
      await rm(staged, { force: true }).catch(() => undefined)
      throw new SopError(`cannot write template file ${path}: ${errorMessage(error)}`, 'SOP_TEMPLATE_FILE_ERROR')
    }
  }

  /**
   * Read one file, always from disk so an in-place edit is never hidden by a
   * stale cache.
   * @param path - the file path.
   * @returns the record or the reasons it failed.
   */
  private readFile(path: string): { ok: true; record: TemplateRecord } | { ok: false; messages: string[] } {
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error: unknown) {
      return { ok: false, messages: [`cannot read template file: ${errorMessage(error)}`] }
    }
    return parseTemplateText(text, path)
  }

  /**
   * Import the old storage-domain JSON once, when no YAML file exists yet.
   * The legacy file is renamed to `<name>.migrated` only after every record was
   * written, so a failed import leaves the old data intact.
   * @returns what was imported and any reason it could not be.
   */
  private async migrateLegacy(): Promise<TemplateStoreInit> {
    const problems: string[] = []
    if (this.legacyFile === undefined) return { migrated: 0, problems }
    if (!existsSync(this.legacyFile)) return { migrated: 0, problems }
    let names: string[]
    try {
      names = await readdir(this.dir)
    } catch (error: unknown) {
      if (!isNotFound(error)) problems.push(`cannot list templates directory ${this.dir}: ${errorMessage(error)}`)
      return { migrated: 0, problems }
    }
    if (names.some(name => name.endsWith(TEMPLATE_FILE_SUFFIX))) return { migrated: 0, problems }

    let raw: unknown
    try {
      raw = JSON.parse(await readFile(this.legacyFile, 'utf8')) as unknown
    } catch (error: unknown) {
      return { migrated: 0, problems: [`cannot read legacy template store ${this.legacyFile}: ${errorMessage(error)}`] }
    }
    const tables = isRecord(raw) && isRecord(raw.tables) ? raw.tables : undefined
    const templates = tables !== undefined && isRecord(tables.templates) ? tables.templates : undefined
    if (templates === undefined) {
      return { migrated: 0, problems: [`legacy template store ${this.legacyFile} has no templates table`] }
    }
    const records: TemplateRecord[] = []
    for (const [key, value] of Object.entries(templates)) {
      const parsed = templateRecordSchema.safeParse(value)
      if (!parsed.success) {
        problems.push(`${key}: ${issueMessages('template', parsed.error.issues).join('; ')}`)
        continue
      }
      const violations = templateRecordIssues(parsed.data)
      if (violations.length > 0) {
        problems.push(`${key}: ${violations.join('; ')}`)
        continue
      }
      if (parsed.data.id !== key) {
        problems.push(`${key}: record id "${parsed.data.id}" does not match its key`)
        continue
      }
      records.push(parsed.data)
    }
    if (problems.length > 0) return { migrated: 0, problems }
    let migrated = 0
    for (const record of records) {
      try {
        await this.put(record)
        migrated += 1
      } catch (error: unknown) {
        problems.push(`${record.id}: ${errorMessage(error)}`)
        return { migrated, problems }
      }
    }
    if (migrated === 0) return { migrated: 0, problems }
    let target = `${this.legacyFile}.migrated`
    if (existsSync(target)) target = `${target}-${String(Date.now())}`
    try {
      await rename(this.legacyFile, target)
    } catch (error: unknown) {
      if (!isNotFound(error)) problems.push(`could not mark ${this.legacyFile} as migrated: ${errorMessage(error)}`)
    }
    return { migrated, problems }
  }
}

/** Whether an unknown error is a missing file. */
function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ENOENT'
}

/** Whether an unknown value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Render an unknown error for a message. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
