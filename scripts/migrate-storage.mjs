#!/usr/bin/env node
/**
 * Copy this plugin's storage units from their pre-rename names.
 *
 * The plugin was renamed from `dsh-pipeline` to `dsh-sop`, and a storage unit's
 * name is its file name, so the rename starts from an empty catalog unless the
 * old documents are moved. This script copies (never deletes) the two units:
 *
 *   dsh_pipeline_templates.json → dsh_sop_templates.json
 *   dsh_pipeline_runs.json      → dsh_sop_runs.json
 *
 * It is idempotent: a target that already exists is left alone. Run it once
 * against the same storage root `dsh web` boots with — by default
 * `$DSH_HOME/storages`, else `~/.dsh/storages`:
 *
 *   node scripts/migrate-storage.mjs [--dir <storage root>] [--force]
 *
 * `--force` overwrites existing targets, keeping the previous file next to it as
 * `<unit>.json.prev-rename`. The source unit is copied, not moved, so a profile
 * still running the old package keeps reading its data.
 */

import { constants } from 'node:fs'
import { access, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

/** One unit this rename moves. */
const UNITS = [
  { from: 'dsh_pipeline_templates', to: 'dsh_sop_templates' },
  { from: 'dsh_pipeline_runs', to: 'dsh_sop_runs' },
]

const DEFAULT_ROOT = path.join(process.env.DSH_HOME ?? path.join(homedir(), '.dsh'), 'storages')

/**
 * Parse `--dir <path>` and `--force` from the command line.
 * @param argv - arguments after the script name.
 * @returns where to migrate and whether an existing target may be replaced.
 */
function parseArgs(argv) {
  let root = DEFAULT_ROOT
  let force = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dir') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error('--dir needs a path')
      root = path.resolve(value)
      index += 1
      continue
    }
    if (arg.startsWith('--dir=')) {
      root = path.resolve(arg.slice('--dir='.length))
      continue
    }
    if (arg === '--force') {
      force = true
      continue
    }
    throw new Error(`unknown argument "${arg}"`)
  }
  return { root, force }
}

/** @param candidate - absolute path. @returns whether it exists. */
async function exists(candidate) {
  try {
    await access(candidate, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Copy one unit document under its new name, restamping the recorded unit name.
 * @param root - the storage root holding `<unit>.json` files.
 * @param unit - source and target unit names.
 * @param force - replace an existing target instead of skipping it.
 * @returns what happened, for the summary line.
 */
async function migrateUnit(root, unit, force) {
  const source = path.join(root, `${unit.from}.json`)
  const target = path.join(root, `${unit.to}.json`)
  if (!await exists(source)) return 'absent'
  if (await exists(target)) {
    if (!force) return 'exists'
    await rename(target, `${target}.prev-rename`)
  }
  const document = JSON.parse(await readFile(source, 'utf8'))
  if (document.unit !== undefined) document.unit.name = unit.to
  // Write beside the target and rename, so a crash never leaves half a catalog.
  const staged = `${target}.tmp`
  await writeFile(staged, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(staged, target)
  return 'copied'
}

const { root, force } = parseArgs(process.argv.slice(2))
console.log(`storage root: ${root}`)
let copied = 0
for (const unit of UNITS) {
  const outcome = await migrateUnit(root, unit, force)
  if (outcome === 'copied') copied += 1
  console.log(`  ${unit.from} → ${unit.to}: ${outcome}`)
}
if (copied === 0) {
  console.log('nothing copied; pass --dir if dsh web stores its units elsewhere')
}
