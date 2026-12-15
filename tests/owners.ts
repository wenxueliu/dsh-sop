/**
 * Build an explicit owner for every node of a test run.
 *
 * Ownership defaults to the current user at start, so most tests need no map;
 * this helper gives tests that assert on an owner a complete one derived from
 * the template's current graph, expanding references the same way a run does.
 * @module dsh-sop/tests/owners
 */

import type { SopService } from '../src/index.ts'
import type { TaskOwners } from '../src/types.ts'

/**
 * Build a complete runtime owners map for one template.
 * @param service - the SOP service holding the catalog.
 * @param templateId - the template whose graph will run.
 * @param owner - the owner assigned to every task.
 * @param version - the template version to expand; defaults to its current one.
 * @returns one owner per task of the expanded graph, keyed by qualified id.
 */
export function ownersFor(
  service: SopService,
  templateId: string,
  owner = '测试责任人',
  version?: number,
): TaskOwners {
  const owners: TaskOwners = {}
  collect(service, templateId, version, '', owner, owners, 0)
  return owners
}

/**
 * Walk one template version and record an owner for each task it contributes.
 * @param service - the SOP service holding the catalog.
 * @param templateId - the template to walk.
 * @param version - the pinned version, or its current one.
 * @param prefix - the instance path leading here.
 * @param owner - the owner to assign.
 * @param owners - the accumulating map.
 * @param depth - reference nesting so far.
 */
function collect(
  service: SopService,
  templateId: string,
  version: number | undefined,
  prefix: string,
  owner: string,
  owners: TaskOwners,
  depth: number,
): void {
  if (depth > 8) throw new Error(`test helper: reference depth exceeded at "${templateId}"`)
  const template = service.getTemplate(templateId)
  const selected = template.versions.find(item => item.version === (version ?? template.currentVersion))
  if (selected === undefined) throw new Error(`test helper: template "${templateId}" has no version ${String(version)}`)
  for (const task of selected.tasks) {
    if (task.subSop !== undefined) {
      collect(service, task.subSop.templateId, task.subSop.version, `${prefix}${task.id}.`, owner, owners, depth + 1)
    } else {
      owners[`${prefix}${task.id}`] = owner
    }
  }
}
