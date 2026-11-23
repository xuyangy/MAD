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

import { effectiveSeverity, SEVERITIES, severityRank, type Finding } from "../core/domain/finding.ts"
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

/**
 * Why a finding cannot be placed in D5b's order, or `null`: a non-empty id, a
 * known severity, a known cluster severity when present, and a whole
 * co-discovery count from 1 when present. A record read from disk may hold
 * anything, and a malformed key would mis-order the pool silently.
 */
export function carryKeyProblem(finding: Finding): string | null {
  const value = finding as unknown as Record<string, unknown>
  if (typeof value.id !== "string" || value.id.length === 0) return "a finding has no id"
  if (!(SEVERITIES as readonly unknown[]).includes(value.severity)) return `\`${value.id}\` has the severity ${JSON.stringify(value.severity)}`
  if (value.clusterSeverity !== undefined && !(SEVERITIES as readonly unknown[]).includes(value.clusterSeverity)) {
    return `\`${value.id}\` has the cluster severity ${JSON.stringify(value.clusterSeverity)}`
  }
  if (value.coDiscovery !== undefined) {
    const raised = (value.coDiscovery as Record<string, unknown> | null)?.raised
    if (!Number.isInteger(raised) || (raised as number) < 1) return `\`${value.id}\` has the co-discovery count ${JSON.stringify(raised)}`
  }
  return null
}

/**
 * The canonical ids carried, in the order chosen, and the ids not carried, in
 * that same order. Throws on a cap that is not a whole number from 0, on a
 * finding `carryKeyProblem` refuses, and on a repeated id.
 */
export function chooseCarried(findings: readonly Finding[], cap: number): { carried: string[]; notCarried: string[] } {
  if (!Number.isInteger(cap) || cap < 0) throw new Error(`the findings cap ${String(cap)} is not a whole number from 0`)
  for (const finding of findings) {
    const problem = carryKeyProblem(finding)
    if (problem !== null) throw new Error(problem)
  }
  if (new Set(findings.map((finding) => finding.id)).size !== findings.length) throw new Error("a finding id is repeated")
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
