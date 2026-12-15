/**
 * Runtime task ownership: every node of a run must name who is accountable for
 * it when the run starts. The template cannot know its future owners, so the
 * start assigns them — explicitly, or to the current user — and the run stores
 * the result, never the template.
 * @module dsh-sop/owners
 */

import { userInfo } from 'node:os'
import type { TaskOwners } from './types.ts'

/** How many violations one ownership check reports before it stops piling on. */
const VIOLATION_LIMIT = 40

/** The result of checking a runtime owners map against a run's task graph. */
export type OwnersCheck =
  | { readonly ok: true; readonly owners: TaskOwners }
  | { readonly ok: false; readonly violations: readonly string[] }

/**
 * The current user's name, used as the owner of any task the run does not
 * assign explicitly. This is the local operating-system account because the
 * plugin runs on the host; a profile that wants a display name can pass one in
 * its `owners` map.
 * @returns a non-empty owner of at most 30 characters.
 */
export function currentUserName(): string {
  let name = ''
  try {
    name = userInfo().username
  } catch {
    // No passwd entry (a container, for example): fall back to the environment.
  }
  if (name.trim() === '') name = process.env.USER ?? process.env.USERNAME ?? ''
  const owner = name.trim().slice(0, 30)
  return owner === '' ? 'current user' : owner
}

/**
 * Complete a run's owner map and refuse malformed entries.
 *
 * Every task always has an owner: an explicit entry is validated and kept, and
 * a task with no entry takes the current user. The owner is free text the host
 * stores verbatim — a name, a role, a team — so it is validated for shape only
 * (non-empty, at most 30 characters). Extra keys are refused rather than
 * ignored: a typo would otherwise look like an assignment while naming no node.
 * @param taskIds - the expanded graph's task ids, qualified ids included.
 * @param input - the runtime owners map, as it arrived over the tool boundary.
 * @param defaultOwner - the owner for tasks the map leaves out; the current user.
 * @returns the trimmed owners, or every violation in one list.
 */
export function checkOwners(taskIds: readonly string[], input: unknown, defaultOwner: string = currentUserName()): OwnersCheck {
  if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
    return { ok: false, violations: ['owners: expected an object mapping task ids to owners'] }
  }
  const fallback = defaultOwner.trim()
  if (fallback === '' || fallback.length > 30) {
    return { ok: false, violations: ['owners: the default owner must be a non-empty string of at most 30 characters'] }
  }
  const provided = (input ?? {}) as Record<string, unknown>
  const known = new Set(taskIds)
  const violations: string[] = []
  const owners: TaskOwners = {}

  for (const id of taskIds) {
    if (!Object.hasOwn(provided, id)) {
      owners[id] = fallback
      continue
    }
    const value = provided[id]
    const where = `owners[${JSON.stringify(id)}]`
    if (typeof value !== 'string') {
      violations.push(`${where}: owner must be a string`)
      continue
    }
    const owner = value.trim()
    if (owner === '') {
      violations.push(`${where}: owner cannot be blank`)
      continue
    }
    if (owner.length > 30) {
      violations.push(`${where}: owner must be at most 30 characters`)
      continue
    }
    owners[id] = owner
  }
  for (const id of Object.keys(provided)) {
    if (!known.has(id)) {
      violations.push(`owners[${JSON.stringify(id)}]: no task with this id in this run`)
    }
  }

  if (violations.length > 0) return { ok: false, violations: violations.slice(0, VIOLATION_LIMIT) }
  return { ok: true, owners }
}

/**
 * Carry a run's recorded owners into a new run, task by task.
 * @param tasks - the predecessor run's tasks, as its view reports them.
 * @returns the owners it recorded, omitting tasks that had none.
 */
export function recordedOwners(tasks: readonly { id: string; owner?: string | undefined }[]): TaskOwners {
  return Object.fromEntries(tasks.flatMap(task => task.owner === undefined ? [] : [[task.id, task.owner]]))
}
