/**
 * The arms of the debate-variants design (`ablation/DEBATE-VARIANTS.md`): a
 * baseline and the two opt-in debate variants, each a continuation of the same
 * prepared review under the shipped routing policy. They differ only in the
 * two debate options `continueReview` takes.
 *
 * The mapping below is sealed into a debate-variants schedule's config and
 * checked against this table when the schedule is read or verified, so an arm
 * is identified by the options it runs with, not by its label alone.
 *
 * AD-1: this tree may import from `core/`. Nothing under `core/` imports it.
 */

import type { RoutingPolicy } from "../core/domain/run-record.ts"

/**
 * The id of the frozen protocol a debate-variants schedule binds. No routing
 * schedule may bind it, and a debate-variants schedule binds no other.
 */
export const VARIANT_PROTOCOL_ID = "PROTOCOL-mad-debate-variants"

/**
 * Protocol v2 (D9): the debate-variants protocol version whose journal accepts
 * rate-limit re-sends. Under any other version a 429 is an unknown; a later
 * version accepts them only once this rule names it.
 */
export const VARIANT_RATE_LIMIT_RETRY_VERSION = 2

/** Whether a debate-variants protocol of this version defines rate-limit re-sends. */
export function variantProtocolRetriesRateLimits(protocol: { version: number }): boolean {
  return protocol.version === VARIANT_RATE_LIMIT_RETRY_VERSION
}

/** Protocol v3 (D9): the debate-variants protocol version whose rules `variantProtocolRules` gives as `v3`. */
export const VARIANT_V3_VERSION = 3

/** Protocol v3 (D9): the sealed turn deadline, 600 s of the turn's own work plus five re-send waits at their 300 s cap. */
export const VARIANT_V3_TURN_TIMEOUT_MS = 2_100_000

/** Protocol v3 (D5b): the most canonical findings carried into a continuation. */
export const VARIANT_V3_FINDINGS_CARRIED = 5

/** Protocol v3 (D5b): the most tool steps one attempt forwards after its first request; re-sends are not counted. */
export const VARIANT_V3_TOOL_STEPS = 12

/** Protocol v3 (D5b): the work caps a version 3 schedule seals as `caps`. */
export interface VariantWorkCaps {
  readonly findingsCarried: number
  readonly toolSteps: number
}

/**
 * What a debate-variants protocol version sets for the relay and the adapter: which pre-body errors are re-sent
 * (`none`: an error status is unknown, version 1; `v2`: a 429, three times; `v3`: D9's list, five times, the last a
 * known zero), how usage figures are read, and the turn deadline (absent: the adapter's own default). A version this
 * table does not name gets version 1's rules, which re-send nothing.
 */
export interface VariantProtocolRules {
  readonly resend: "none" | "v2" | "v3"
  readonly usageReading: "strict" | "additive"
  readonly turnTimeoutMs?: number
  /** Protocol v3 (D5b): the work caps; absent before version 3. */
  readonly caps?: VariantWorkCaps
}

export function variantProtocolRules(protocol: { version: number }): VariantProtocolRules {
  if (protocol.version === VARIANT_V3_VERSION) {
    return {
      resend: "v3",
      usageReading: "additive",
      turnTimeoutMs: VARIANT_V3_TURN_TIMEOUT_MS,
      caps: { findingsCarried: VARIANT_V3_FINDINGS_CARRIED, toolSteps: VARIANT_V3_TOOL_STEPS },
    }
  }
  if (variantProtocolRetriesRateLimits(protocol)) return { resend: "v2", usageReading: "strict" }
  return { resend: "none", usageReading: "strict" }
}

export type VariantArm = "baseline" | "references" | "open-questions"

/** The arms, in the order their options are listed. */
export const VARIANT_ARMS: readonly VariantArm[] = ["baseline", "references", "open-questions"]

/** What one arm's continuation runs with. */
export interface VariantArmOptions {
  readonly policy: RoutingPolicy
  readonly debateReferences: boolean
  readonly debateMissingEvidence: boolean
}

export const VARIANT_ARM_OPTIONS: Readonly<Record<VariantArm, VariantArmOptions>> = {
  baseline: { policy: "shipped", debateReferences: false, debateMissingEvidence: false },
  references: { policy: "shipped", debateReferences: true, debateMissingEvidence: false },
  "open-questions": { policy: "shipped", debateReferences: false, debateMissingEvidence: true },
}

/** A fresh copy of the mapping, for sealing. */
export function variantArmOptions(): Record<VariantArm, VariantArmOptions> {
  return Object.fromEntries(VARIANT_ARMS.map((arm) => [arm, { ...VARIANT_ARM_OPTIONS[arm] }])) as Record<
    VariantArm,
    VariantArmOptions
  >
}
