/**
 * Host path defaults for the dsh-sop catalog and run store.
 * @module dsh-sop/paths
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Expand a leading `~`, so a configured directory may use shell notation. */
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/** Resolve the DeepSeek Harness home the same way DSH does. */
export function resolveDshHome(configured?: string): string {
  const explicit = configured?.trim()
  if (explicit !== undefined && explicit !== '') return resolve(expandHome(explicit))
  const env = process.env.DSH_HOME?.trim()
  if (env !== undefined && env !== '') return resolve(env)
  return join(homedir(), '.dsh')
}

/** Resolve the directory that holds one YAML file per template. */
export function resolveTemplatesDir(configured?: string): string {
  const explicit = configured?.trim()
  return explicit !== undefined && explicit !== '' ? resolve(expandHome(explicit)) : join(resolveDshHome(), 'sops')
}
