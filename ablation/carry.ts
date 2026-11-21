/**
 * PROTOCOL-mad-debate-variants v3 (draft), D5b: the findings carried into a
 * continuation.
 *
 * After a block's shared prefix clusters its findings, at most `cap` of the
 * canonical findings are carried into each continuation, chosen by effective
 * severity (highest first), then co-discovery count (most first), then the
 * canonical id (ascending in code-unit order). The pool is the same for every
 * branch of a block, so every arm carries the same findings.
 *
 * Every other canonical finding is **not carried**: it is removed from the
 * continuation's `findings` before routing, so it is never routed, debated or
 * judged and appears in no route, debate or judge count. It stays in `pool`,
 * the pre-cluster union, so the prefix's whole pool is still on the record.
 * The choice is recorded on the record as `findingsCarried`. A finding not
 * carried is not a finding left unresolved and not denied work.
 *
 * AD-1: this tree may import from `core/`. Nothing under `core/` imports it.
 */

import { effectiveSeverity, severityRank, type Finding } from "../core/domain/finding.ts"
import type { RunRecord } from "../core/domain/run-record.ts"

/** The reason every finding not carried is recorded with. */
export const NOT_CARRIED_REASON = "not carried: the protocol carries at most a fixed number of the prefix's findings into each continuation (D5b)"

/**
 * The models that raised a finding: its co-discovery count. A finding clustering
 * gave no `coDiscovery` (a lens finding alone) was raised by the one model whose
 * slot reported it.
 */
function raisedBy(finding: Finding): number {
  return finding.coDiscovery?.raised ?? 1
}

/** D5b's order: effective severity, highest first; co-discovery count, most first; id ascending in code-unit order. */
export function carriedOrder(a: Finding, b: Finding): number {
  const severity = severityRank(effectiveSeverity(b)) - severityRank(effectiveSeverity(a))
  if (severity !== 0) return severity
  const raised = raisedBy(b) - raisedBy(a)
  if (raised !== 0) return raised
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** The canonical ids carried, in the order chosen, and the ids not carried, in that same order. */
export function chooseCarried(findings: readonly Finding[], cap: number): { carried: string[]; notCarried: string[] } {
  if (!Number.isInteger(cap) || cap < 0) throw new Error(`the findings cap ${String(cap)} is not a whole number from 0`)
  const ordered = [...findings].sort(carriedOrder).map((finding) => finding.id)
  return { carried: ordered.slice(0, cap), notCarried: ordered.slice(cap) }
}

/**
 * Carry at most `cap` of a continuation's canonical findings into it, before it
 * is routed: the others are removed from `record.findings`, which keeps its
 * order, and the choice is recorded as `record.findingsCarried`. Issues no
 * request and bills nothing.
 */
export function carryFindings(record: RunRecord, cap: number): void {
  const { carried, notCarried } = chooseCarried(record.findings, cap)
  const kept = new Set(carried)
  record.findings = record.findings.filter((finding) => kept.has(finding.id))
  record.findingsCarried = { cap, carried, notCarried, reason: NOT_CARRIED_REASON }
}
