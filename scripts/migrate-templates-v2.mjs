#!/usr/bin/env node
/**
 * Convert task-style dsh-sop templates into the `sop-graph/v2` format.
 *
 * Each legacy task becomes one graph node whose definition id is
 * `<template_id>.<task_id>` at the template version that authored it. Agent
 * specs keep `do`/`output`, check tasks keep their verifier rubrics and cause
 * targets as named failure routes, and `retry`/`human` move to the node config.
 * Every version in the append-only history is converted, so a current version
 * and its predecessors remain readable.
 *
 * The script backs up every converted template under
 * `<templatesDir>/legacy-backup-<timestamp>/`, validates the complete result
 * against the new catalog and graph validator, and only then writes it.
 *
 *   node scripts/migrate-templates-v2.mjs [--templates <dir>] [--definitions <dir>] [--dry-run]
 *
 * The defaults are `<DSH_HOME>/sops` and `<DSH_HOME>/sops/definitions`.
 */

import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import { TemplateCatalog } from '../lib/template-catalog.js'
import { NodeDefinitionStore } from '../lib/definitions.js'
import { validateGraph } from '../lib/graph.js'
import { nodeDefinitionSchema, templateRecordSchema, graphSchema } from '../lib/model.js'
import { resolveDshHome } from '../lib/paths.js'

const PROTOCOL = 'sop-graph/v2'

/** Print the script's usage and exit. */
function usage() {
  console.log('Usage: node scripts/migrate-templates-v2.mjs [--templates <dir>] [--definitions <dir>] [--dry-run]')
}

/** Read the script arguments, defaulting to the host template directory. */
function parseArgs(argv) {
  let templatesDir = join(resolveDshHome(), 'sops')
  let definitionsDir
  let dryRun = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') {
      dryRun = true
      continue
    }
    if (arg === '--definitions') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--definitions needs a path')
      definitionsDir = resolve(value)
      index += 1
      continue
    }
    if (arg.startsWith('--definitions=')) {
      definitionsDir = resolve(arg.slice('--definitions='.length))
      continue
    }
    if (arg === '--templates') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--templates needs a path')
      templatesDir = resolve(value)
      index += 1
      continue
    }
    if (arg.startsWith('--templates=')) {
      templatesDir = resolve(arg.slice('--templates='.length))
      continue
    }
    if (arg === '--help' || arg === '-h') {
      usage()
      process.exit(0)
    }
    throw new Error(`unknown argument: ${arg}`)
  }
  return { templatesDir, definitionsDir: definitionsDir ?? join(templatesDir, 'definitions'), dryRun }
}

/** Format zod issues with a path prefix. */
function messagesOf(error, prefix) {
  return error.issues.map(issue => {
    let path = prefix
    for (const part of issue.path) path += typeof part === 'number' ? `[${String(part)}]` : `.${String(part)}`
    return `${path}: ${issue.message}`
  })
}

/** Parse one node definition through the product schema. */
function parseDefinition(definition) {
  const parsed = nodeDefinitionSchema.safeParse(definition)
  if (!parsed.success) throw new Error(messagesOf(parsed.error, `definition ${definition.id}@${String(definition.version)}`).join('; '))
  return parsed.data
}

/**
 * Convert one task-based version into a graph plus the definitions it uses.
 * @param templateId - template id used to prefix the definition ids.
 * @param version - version number of the template version.
 * @param tasks - legacy task list.
 * @returns the graph and the definitions to publish.
 */
function convertVersion(templateId, version, tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) throw new Error(`template ${templateId} v${String(version)} has no tasks`)
  const definitions = []
  const nodes = []
  const edges = []
  const edgeSeen = new Set()
  const definitionId = taskId => `${templateId}.${taskId}`

  for (const task of tasks) {
    if (typeof task.id !== 'string' || task.id.trim() === '') throw new Error(`template ${templateId} v${String(version)} has a task without an id`)
    const defId = definitionId(task.id)
    const config = {}
    if (task.retry !== undefined) config.retry = task.retry
    if (task.human === true) config.human = true
    let definition
    if (Array.isArray(task.checks)) {
      if (task.do !== undefined) throw new Error(`template ${templateId} v${String(version)} task "${task.id}" has both do and checks`)
      const routeByTarget = new Map()
      const routes = []
      const routeFor = target => {
        const existing = routeByTarget.get(target)
        if (existing !== undefined) return existing
        const id = `to-${target}`
        if (id.length > 80) throw new Error(`failure route id "${id}" exceeds 80 characters`)
        routeByTarget.set(target, id)
        routes.push({ id, targets: [{ node: target }] })
        return id
      }
      const checks = task.checks.map((check, index) => {
        if (check.kind !== 'model') throw new Error(`task "${task.id}" uses unsupported check kind "${String(check.kind)}"`)
        if (typeof check.rubric !== 'string' || check.rubric.trim() === '') throw new Error(`task "${task.id}" check ${String(index + 1)} has no rubric`)
        if (!Array.isArray(check.causes)) throw new Error(`task "${task.id}" check ${String(index + 1)} has no causes`)
        const causes = check.causes.map(cause => {
          if (typeof cause.id !== 'string' || cause.id.trim() === '') throw new Error(`task "${task.id}" has a check cause without an id`)
          if (typeof cause.when !== 'string' || cause.when.trim() === '') throw new Error(`task "${task.id}" check cause "${cause.id}" has no when`)
          return {
            id: cause.id,
            when: cause.when,
            ...cause.target === undefined ? {} : { failure_route: routeFor(cause.target) },
          }
        })
        return {
          id: check.id ?? `check-${String(index + 1)}`,
          kind: 'model',
          rubric: check.rubric,
          causes,
          ...check.failure_route === undefined ? {} : { failure_route: check.failure_route },
        }
      })
      if (routes.length === 0) throw new Error(`task "${task.id}" has no failure target and cannot be expressed as v2 failure routes`)
      definition = parseDefinition({
        protocol: PROTOCOL, kind: 'node-definition', id: defId, version,
        spec: { kind: 'check', checks, failure_routes: routes },
      })
    } else {
      if (typeof task.do !== 'string' || task.do.trim() === '') throw new Error(`task "${task.id}" has neither do nor checks`)
      definition = parseDefinition({
        protocol: PROTOCOL, kind: 'node-definition', id: defId, version,
        spec: {
          kind: 'agent',
          do: task.do,
          ...task.output === undefined ? {} : { output: task.output },
        },
      })
    }
    definitions.push(definition)
    nodes.push({
      id: task.id,
      definition: { id: defId, version },
      ...Object.keys(config).length === 0 ? {} : { config },
    })
    for (const dependency of task.depends_on ?? []) {
      const key = `${dependency}->${task.id}`
      if (edgeSeen.has(key)) continue
      edgeSeen.add(key)
      edges.push({ from: dependency, to: task.id })
    }
  }
  const parsed = graphSchema.safeParse({ protocol: PROTOCOL, kind: 'graph', nodes, edges })
  if (!parsed.success) {
    throw new Error(messagesOf(parsed.error, `template ${templateId} v${String(version)} graph`).join('; '))
  }
  return { graph: parsed.data, definitions }
}

/** Convert one legacy template document into a new record. */
function convertTemplate(raw, fileName) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${fileName}: not a template mapping`)
  if (typeof raw.template_id !== 'string' || typeof raw.name !== 'string') throw new Error(`${fileName}: missing template_id or name`)
  if (!Array.isArray(raw.versions) || raw.versions.length === 0) throw new Error(`${fileName}: missing versions`)
  const definitions = []
  const versions = raw.versions.map(version => {
    if (typeof version !== 'object' || version === null) throw new Error(`${fileName}: invalid version entry`)
    if (!Array.isArray(version.tasks)) throw new Error(`${fileName}: version ${String(version.version)} is already migrated or malformed`)
    if (typeof version.version !== 'number' || typeof version.created_at !== 'number') {
      throw new Error(`${fileName}: version entry is missing version or created_at`)
    }
    const converted = convertVersion(raw.template_id, version.version, version.tasks)
    definitions.push(...converted.definitions)
    return { version: version.version, created_at: version.created_at, graph: converted.graph }
  })
  const record = {
    template_id: raw.template_id,
    name: raw.name,
    ...raw.description === undefined ? {} : { description: raw.description },
    current_version: raw.current_version,
    ...raw.archived === undefined ? {} : { archived: raw.archived },
    ...raw.updated_at === undefined ? {} : { updated_at: raw.updated_at },
    versions,
  }
  const parsed = templateRecordSchema.safeParse(record)
  if (!parsed.success) throw new Error(messagesOf(parsed.error, fileName).join('; '))
  return { record: parsed.data, definitions, file: fileName }
}

/** Validate every converted graph and definition against a fresh definition store. */
async function validateAll(converted) {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-sop-migrate-'))
  try {
    const store = new NodeDefinitionStore(scratch)
    await store.init()
    const seen = new Map()
    for (const entry of converted) {
      for (const definition of entry.definitions) {
        const key = `${definition.id}@${String(definition.version)}`
        const previous = seen.get(key)
        if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(definition)) {
          throw new Error(`conflicting definitions for ${key}`)
        }
        seen.set(key, definition)
        const existing = await store.resolve(definition.id, definition.version)
        if (existing.status === 'missing') await store.put(definition)
        else if (existing.status === 'invalid') throw new Error(`invalid definition ${key}: ${existing.problems.join('; ')}`)
      }
    }
    const problems = []
    for (const entry of converted) {
      for (const version of entry.record.versions) {
        const violations = await validateGraph(version.graph, {
          resolveDefinition: (id, ver) => store.resolve(id, ver),
        })
        for (const violation of violations) {
          problems.push(`${entry.record.template_id} v${String(version.version)}: ${violation.kind}: ${violation.message}`)
        }
      }
    }
    if (problems.length > 0) throw new Error(`converted graph validation failed:\n${problems.join('\n')}`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** Run the migration. */
async function main() {
  const { templatesDir, definitionsDir, dryRun } = parseArgs(process.argv.slice(2))
  const names = (await readdir(templatesDir)).filter(name => name.endsWith('.yaml')).sort()
  const converted = []
  const legacyFiles = []
  let alreadyMigrated = 0
  for (const name of names) {
    const file = join(templatesDir, name)
    const raw = parse(await readFile(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null || !Array.isArray(raw.versions)) {
      throw new Error(`${name}: not a readable template file`)
    }
    if (raw.versions.every(version => version?.graph !== undefined && version?.tasks === undefined)) {
      alreadyMigrated += 1
      continue
    }
    if (!raw.versions.every(version => Array.isArray(version?.tasks))) {
      throw new Error(`${name}: mixes task-style and graph-style versions; refusing to guess`)
    }
    converted.push(convertTemplate(raw, name))
    legacyFiles.push(name)
  }
  if (converted.length === 0) {
    console.log(`nothing to migrate (${String(alreadyMigrated)} template${alreadyMigrated === 1 ? '' : 's'} already use graph/v2)`)
    return
  }
  await validateAll(converted)
  let definitionCount = 0
  for (const entry of converted) definitionCount += entry.definitions.length
  console.log(`checked ${String(converted.length)} template files, ${String(definitionCount)} definitions, ${String(alreadyMigrated)} already migrated`)
  if (dryRun) {
    console.log('dry run: no files written')
    return
  }

  const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
  const backupDir = join(templatesDir, `legacy-backup-${stamp}`)
  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  for (const name of legacyFiles) {
    await copyFile(join(templatesDir, name), join(backupDir, name))
  }

  const store = new NodeDefinitionStore(definitionsDir)
  await store.init()
  for (const entry of converted) {
    for (const definition of entry.definitions) {
      try {
        await store.put(definition)
      } catch (error) {
        throw new Error(`could not publish ${definition.id}@${String(definition.version)}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  const catalog = new TemplateCatalog(templatesDir)
  await catalog.init()
  for (const entry of converted) await catalog.save(entry.record)
  const listed = await catalog.list({ includeArchived: true })
  const problems = catalog.getProblems()
  if (problems.length > 0) throw new Error(`catalog reports problems after migration: ${problems.map(problem => `${problem.path}: ${problem.messages.join('; ')}`).join(' | ')}`)
  console.log(`migrated ${String(converted.length)} templates; catalog now lists ${String(listed.length)}; backup in ${backupDir}`)
}

main().catch(error => {
  console.error(`migration failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
