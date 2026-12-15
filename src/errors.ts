/**
 * Typed SOP failures. Codes are stable so tools and callers route on `code`, never on messages.
 * @module dsh-sop/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Machine-routable failure kinds. */
export type SopErrorCode =
  | 'SOP_TEMPLATE_INVALID'
  | 'SOP_TEMPLATE_NOT_FOUND'
  | 'SOP_RUN_NOT_FOUND'
  | 'SOP_PROVIDER_UNAVAILABLE'
  | 'SOP_CAPABILITY_UNAVAILABLE'
  | 'SOP_TEMPLATE_ARCHIVED'
  | 'SOP_CONFIRMATION_UNAVAILABLE'
  | 'SOP_CONFIRMATION_DECLINED'
  | 'SOP_RUN_CONFLICT'
  | 'SOP_RUN_NOT_RESUMABLE'
  | 'SOP_GATE_NOT_OPEN'
  | 'SOP_GATE_TARGET_INVALID'
  | 'SOP_GATE_UNSETTLED'
  | 'SOP_REFERENCE_INVALID'
  | 'SOP_OWNER_INVALID'
  | 'SOP_TEMPLATE_FILE_ERROR'
  | 'SOP_FILE_OPEN_FAILED'

/** Typed error for SOP failures. */
export class SopError extends HarnessError {
  override readonly code: SopErrorCode
  /**
   * Every violation behind this failure, in walk order, path-qualified.
   *
   * The message joins them, but the list is what a caller relays verbatim: a
   * conversational authoring loop shows all of them at once so one revision can
   * fix them all, and a joined string would force it to split prose.
   */
  readonly violations: readonly string[]

  /**
   * @param message - actionable description naming the offending template, run, or provider.
   * @param code - stable failure kind.
   * @param options - optional cause and the violations behind the failure.
   */
  constructor(message: string, code: SopErrorCode, options?: ErrorOptions & { violations?: readonly string[] }) {
    super(message, code, options)
    this.name = 'SopError'
    this.code = code
    this.violations = options?.violations ?? [message]
  }
}
