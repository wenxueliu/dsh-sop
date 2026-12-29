/**
 * Small request shapes shared by the service and its callers. The final
 * runtime's records live in `model.ts`; this module only keeps the tool-facing
 * owner and gate-decision request vocabulary.
 * @module dsh-sop/types
 */

/** Runtime owners: a free-text owner for every formal node id. */
export type TaskOwners = Record<string, string>

/** A gate approval or return request from the owning Session. */
export type GateDecisionRequest = {
  runId: string
  /** The gated node; omit when exactly one gate is open. */
  taskId?: string | undefined
  /** A return applies only to this gated node itself. */
  target?: string | undefined
  /** Why the work is being returned; required by `reworkTask`. */
  feedback?: string | undefined
}
