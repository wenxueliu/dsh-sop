/**
 * The host-level node definition catalog.
 *
 * A node definition is immutable by exact `(id, version)`. The catalog stores
 * one YAML protocol document per version under
 * `<dir>/<encoded id>/<version>.yaml`; reads are uncached so a hand edit is
 * visible on the next access, and a version that already exists is never
 * overwritten with different content.
 * @module dsh-sop/definitions
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'
import { nodeDefinitionSchema } from './model.ts'
import type { NodeDefinition } from './model.ts'

/** A catalog entry's availability. */
export type DefinitionStatus = 'available' | 'missing' | 'invalid'

/** One catalog lookup result. */
export type DefinitionResolution =
  | { status: 'available'; definition: NodeDefinition }
  | { status: 'missing' }
  | { status: 'invalid'; problems: string[] }

/** One unreadable definition file the catalog reports instead of hiding. */
export interface DefinitionProblem {
  path: string
  messages: string[]
}

/** Encode a definition id into a directory name safe on every filesystem. */
function directoryFor(id: string): string {
  return encodeURIComponent(id).replaceAll('.', '%2E')
}

/** Validate one parsed YAML value as a node definition document. */
function parseDefinition(value: unknown): { ok: true; definition: NodeDefinition } | { ok: false; messages: string[] } {
  const parsed = nodeDefinitionSchema.safeParse(value)
  if (parsed.success) return { ok: true, definition: parsed.data }
  return {
    ok: false,
    messages: parsed.error.issues.map(issue => {
      const path = issue.path.map(part => String(part)).join('.')
      return `${path === '' ? 'node definition' : path}: ${issue.message}`
    }),
  }
}

/** Render one definition as the YAML stored in the catalog. */
export function renderNodeDefinition(definition: NodeDefinition): string {
  const header = [
    `# dsh-sop node definition ${definition.id}@${String(definition.version)}`,
    '# This version is immutable: change behavior or interface by publishing a new version.',
    '',
  ].join('\n')
  const body = stringify(definition, { lineWidth: 0 })
  return body.endsWith('\n') ? `${header}${body}` : `${header}${body}\n`
}

/**
 * The node definition catalog over a directory of YAML files.
 */
export class NodeDefinitionStore {
  private readonly problems: DefinitionProblem[] = []

  /**
   * @param dir - absolute directory holding one subdirectory per definition id.
   */
  constructor(readonly dir: string) {}

  /** Create the directory and report unreadable files as problems. */
  async init(): Promise<{ problems: DefinitionProblem[] }> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    return { problems: [...this.problems] }
  }

  /**
   * List every readable definition version, sorted by id and version. Invalid
   * files are reported through {@link problems} instead of being presented as
   * available.
   * @returns all available definitions.
   */
  async list(): Promise<NodeDefinition[]> {
    const definitions: NodeDefinition[] = []
    let ids: string[]
    try {
      ids = await readdir(this.dir)
    } catch {
      return definitions
    }
    for (const directory of ids) {
      const path = join(this.dir, directory)
      let names: string[]
      try {
        names = await readdir(path)
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.endsWith('.yaml')) continue
        const file = join(path, name)
        const definition = await this.readFile(file)
        if (definition !== undefined) definitions.push(definition)
      }
    }
    return definitions.sort((left, right) => left.id === right.id
      ? left.version - right.version
      : left.id.localeCompare(right.id))
  }

  /** Problems encountered while scanning the catalog since the last reset. */
  getProblems(): DefinitionProblem[] {
    return [...this.problems]
  }

  /**
   * Resolve one exact version.
   * @param id - definition id.
   * @param version - exact positive version.
   * @returns available, missing, or invalid with problems.
   */
  async resolve(id: string, version: number): Promise<DefinitionResolution> {
    const file = join(this.dir, directoryFor(id), `${String(version)}.yaml`)
    try {
      await stat(file)
    } catch {
      return { status: 'missing' }
    }
    const text = await readFile(file, 'utf8').catch(() => undefined)
    if (text === undefined) return { status: 'invalid', problems: [`could not read ${file}`] }
    let raw: unknown
    try {
      raw = parse(text)
    } catch (error: unknown) {
      return { status: 'invalid', problems: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] }
    }
    const parsed = parseDefinition(raw)
    if (!parsed.ok) return { status: 'invalid', problems: parsed.messages }
    if (parsed.definition.id !== id || parsed.definition.version !== version) {
      return {
        status: 'invalid',
        problems: [`${file} declares ${parsed.definition.id}@${String(parsed.definition.version)}, not ${id}@${String(version)}`],
      }
    }
    return { status: 'available', definition: parsed.definition }
  }

  /**
   * Publish one definition version. Publishing an identical version is a
   * no-op; publishing different content under an existing version is refused.
   * @param definition - the definition to store.
   * @returns the stored definition.
   * @throws when the document is invalid or the version already differs.
   */
  async put(definition: NodeDefinition): Promise<NodeDefinition> {
    const parsed = parseDefinition(definition)
    if (!parsed.ok) throw new Error(`invalid node definition: ${parsed.messages.join('; ')}`)
    const file = join(this.dir, directoryFor(parsed.definition.id), `${String(parsed.definition.version)}.yaml`)
    const existing = await this.resolve(parsed.definition.id, parsed.definition.version)
    if (existing.status === 'available') {
      if (JSON.stringify(existing.definition) === JSON.stringify(parsed.definition)) return existing.definition
      throw new Error(`node definition ${parsed.definition.id}@${String(parsed.definition.version)} already exists with different content`)
    }
    if (existing.status === 'invalid') {
      throw new Error(`node definition ${parsed.definition.id}@${String(parsed.definition.version)} already exists but is invalid: ${existing.problems.join('; ')}`)
    }
    await mkdir(join(this.dir, directoryFor(parsed.definition.id)), { recursive: true, mode: 0o700 })
    await writeFile(file, renderNodeDefinition(parsed.definition), { encoding: 'utf8', flag: 'wx' })
    return parsed.definition
  }

  /**
   * Read one definition file, recording a problem when it is unusable.
   * @param file - absolute file path.
   * @returns the definition, or undefined when the file is not a valid one.
   */
  private async readFile(file: string): Promise<NodeDefinition | undefined> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error: unknown) {
      this.problems.push({ path: file, messages: [`could not read: ${error instanceof Error ? error.message : String(error)}`] })
      return undefined
    }
    let raw: unknown
    try {
      raw = parse(text)
    } catch (error: unknown) {
      this.problems.push({ path: file, messages: [`invalid YAML: ${error instanceof Error ? error.message : String(error)}`] })
      return undefined
    }
    const parsed = parseDefinition(raw)
    if (!parsed.ok) {
      this.problems.push({ path: file, messages: parsed.messages })
      return undefined
    }
    return parsed.definition
  }
}

/**
 * Resolve a definition's full package-dependency closure.
 * @param definition - the root definition.
 * @param resolve - exact lookup for each dependency.
 * @returns one problem per unresolved direct or transitive dependency; empty when complete.
 */
export async function dependencyClosureProblems(
  definition: NodeDefinition,
  resolve: (id: string, version: number) => Promise<DefinitionResolution>,
): Promise<string[]> {
  const problems: string[] = []
  const seen = new Set<string>()
  const visit = async (entry: NodeDefinition): Promise<void> => {
    for (const dependency of entry.dependencies ?? []) {
      const key = `${dependency.id}@${String(dependency.version)}`
      if (seen.has(key)) continue
      seen.add(key)
      const resolved = await resolve(dependency.id, dependency.version)
      if (resolved.status === 'missing') {
        problems.push(`${entry.id}@${String(entry.version)}: dependency ${key} is missing from the node definition catalog`)
        continue
      }
      if (resolved.status === 'invalid') {
        problems.push(`${entry.id}@${String(entry.version)}: dependency ${key} is invalid: ${resolved.problems.join('; ')}`)
        continue
      }
      await visit(resolved.definition)
    }
  }
  await visit(definition)
  return problems
}
