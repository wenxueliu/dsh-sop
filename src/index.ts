/**
 * Plugin entry: the final-design SOP service over YAML templates, immutable node
 * definitions, authoritative run records, and main-session node execution.
 * @module dsh-sop
 */

export { SopService, SopService as default } from './service.ts'
export type { Config, StagedPreview, TemplateInspection } from './service.ts'
export { SopError } from './errors.ts'
export type { SopErrorCode } from './errors.ts'
export type { GateDecisionRequest, TaskOwners } from './types.ts'
export * from './model.ts'
