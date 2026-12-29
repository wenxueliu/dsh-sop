/**
 * The Node Report contract: one attempt's final `status.json` and its
 * deliverables, written atomically by the node and validated by the
 * Coordinator before it can become a settlement.
 * @module dsh-sop/node-report
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'

/** A report deliverable reference, as the node writes it. */
export const reportDeliverableSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
}).strict()

/** The final report one attempt writes once. */
export const nodeReportSchema = z.object({
  schemaVersion: z.literal(1),
  runId: z.string().min(1),
  nodeId: z.string().min(1),
  attemptId: z.string().min(1),
  sessionId: z.string().min(1),
  status: z.enum(['completed', 'failed', 'blocked', 'cancelled']),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  summary: z.string().optional(),
  result: z.object({
    outcome: z.enum(['success', 'failure']),
    route: z.string().min(1).optional(),
    failureRoute: z.string().min(1).optional(),
    /** Port values the node publishes; checked against the definition. */
    outputs: z.record(z.string(), z.json()).optional(),
  }).strict(),
  output: z.object({
    text: z.string().optional(),
    deliverables: z.array(reportDeliverableSchema).optional(),
  }).strict().optional(),
  failure: z.object({
    code: z.string().optional(),
    message: z.string().min(1),
    retryable: z.boolean().optional(),
    evidence: z.array(z.string()).optional(),
  }).strict().optional(),
  unresolved: z.array(z.string()).optional(),
}).strict()

/** One validated report and its deliverables. */
export interface ValidatedReport {
  report: z.infer<typeof nodeReportSchema>
  /** Deliverables with a computed hash, in report order. */
  deliverables: Array<{ path: string; sha256: string; resolved: string }>
}

/** The identity a report must carry. */
export interface ReportExpectedIdentity {
  runId: string
  nodeId: string
  attemptId: string
  sessionId: string
}

/** Result of validating one report file. */
export type ReportRead =
  | { ok: true; validated: ValidatedReport }
  | { ok: false; reason: string }

/** The attempt directory under the run directory. */
export function attemptDirectory(runDir: string, nodeId: string, attemptId: string): string {
  return join(runDir, 'nodes', encodeSegment(nodeId), 'attempts', encodeSegment(attemptId))
}

/** The report path under the run directory. */
export function reportPath(runDir: string, nodeId: string, attemptId: string): string {
  return join(attemptDirectory(runDir, nodeId, attemptId), 'status.json')
}

/** Encode one path segment so a node/attempt id is a single safe name. */
function encodeSegment(value: string): string {
  return encodeURIComponent(value).replaceAll('.', '%2E')
}

/** Resolve a deliverable path against the run workspace. */
function resolveDeliverable(workspace: string, path: string): string {
  return isAbsolute(path) ? resolve(path) : resolve(join(workspace, path))
}

/** Hash one regular, non-empty deliverable. */
async function validateDeliverable(
  workspace: string,
  deliverable: { path: string; sha256?: string | undefined },
): Promise<{ ok: true; sha256: string; resolved: string } | { ok: false; reason: string }> {
  const resolved = resolveDeliverable(workspace, deliverable.path)
  let info
  try {
    info = await stat(resolved)
  } catch {
    return { ok: false, reason: `deliverable "${deliverable.path}" does not exist` }
  }
  if (!info.isFile()) return { ok: false, reason: `deliverable "${deliverable.path}" is not a file` }
  if (info.size === 0) return { ok: false, reason: `deliverable "${deliverable.path}" is empty` }
  const bytes = await readFile(resolved)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (deliverable.sha256 !== undefined && deliverable.sha256.toLowerCase() !== sha256) {
    return { ok: false, reason: `deliverable "${deliverable.path}" hash mismatch` }
  }
  return { ok: true, sha256, resolved }
}

/**
 * Read and validate one Node Report.
 * @param path - absolute status.json path.
 * @param expected - the run/node/attempt/session identity the report must carry.
 * @param workspace - the run workspace deliverable paths resolve against.
 * @returns the report with validated deliverables, or why it cannot be accepted.
 */
export async function readNodeReport(path: string, expected: ReportExpectedIdentity, workspace: string): Promise<ReportRead> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { ok: false, reason: 'node report status.json was not written' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text) as unknown
  } catch (error: unknown) {
    return { ok: false, reason: `node report is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  const parsed = nodeReportSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 10).map(issue => `${issue.path.map(String).join('.')}: ${issue.message}`)
    return { ok: false, reason: `node report is invalid: ${issues.join('; ')}` }
  }
  const report = parsed.data
  if (
    report.runId !== expected.runId
    || report.nodeId !== expected.nodeId
    || report.attemptId !== expected.attemptId
    || report.sessionId !== expected.sessionId
  ) {
    return {
      ok: false,
      reason: `node report identity does not match this attempt (expected run=${expected.runId} node=${expected.nodeId} attempt=${expected.attemptId} session=${expected.sessionId})`,
    }
  }
  const deliverables: ValidatedReport['deliverables'] = []
  for (const deliverable of report.output?.deliverables ?? []) {
    const checked = await validateDeliverable(workspace, deliverable)
    if (!checked.ok) return { ok: false, reason: checked.reason }
    deliverables.push({ path: deliverable.path, sha256: checked.sha256, resolved: checked.resolved })
  }
  return { ok: true, validated: { report, deliverables } }
}

/**
 * Write one report atomically (temp file + rename). A helper for the node and
 * for tests; a node with ordinary file tools writes the same document itself.
 * @param path - absolute status.json path.
 * @param report - the report content.
 */
export async function writeNodeReport(path: string, report: z.input<typeof nodeReportSchema>): Promise<void> {
  const parsed = nodeReportSchema.parse(report)
  const temp = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  const { mkdir, writeFile, rename } = await import('node:fs/promises')
  await mkdir(resolve(path, '..'), { recursive: true })
  await writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  await rename(temp, path)
}
