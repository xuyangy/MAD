/**
 * PROTOCOL-mad-debate-variants v3 (draft), D5b: which findings are carried into
 * a continuation, and how the choice is recorded.
 */
import { describe, expect, test } from "bun:test"

import type { Finding, Severity } from "../core/domain/finding.ts"
import type { RunRecord } from "../core/domain/run-record.ts"
import { carriedOrder, carryFindings, chooseCarried, NOT_CARRIED_REASON } from "./carry.ts"

function finding(id: string, severity: Severity, raised?: number, clusterSeverity?: Severity): Finding {
  return {
    id,
    severity,
    ...(raised === undefined ? {} : { coDiscovery: { raised, answered: 3 } }),
    ...(clusterSeverity === undefined ? {} : { clusterSeverity }),
  } as unknown as Finding
}

describe("carriedOrder (D5b)", () => {
  test("effective severity first, the cluster's severity counting; then co-discovery, most first, absent counting one; then id in code-unit order", () => {
    const ordered = [
      finding("a", "low", 3),
      finding("b", "medium", 1, "critical"),
      finding("c", "high", 2),
      finding("d", "high", 3),
      finding("e", "high"),
      finding("f", "high", 1),
      finding("Z", "high", 1),
    ].sort(carriedOrder)
    // "Z" (0x5A) sorts before "e" (0x65) and "f" (0x66) in code-unit order; "e" has no co-discovery, so one model.
    expect(ordered.map((entry) => entry.id)).toEqual(["b", "d", "c", "Z", "e", "f", "a"])
  })
})

describe("chooseCarried and carryFindings (D5b)", () => {
  test("the first five in that order are carried and the rest are not; fewer than five are all carried", () => {
    const pool = ["p", "q", "r", "s", "t", "u", "v"].map((id, index) => finding(id, index < 2 ? "low" : "high", 1))
    expect(chooseCarried(pool, 5)).toEqual({ carried: ["r", "s", "t", "u", "v"], notCarried: ["p", "q"] })
    expect(chooseCarried(pool.slice(0, 3), 5)).toEqual({ carried: ["r", "p", "q"], notCarried: [] })
    expect(chooseCarried(pool, 0)).toEqual({ carried: [], notCarried: ["r", "s", "t", "u", "v", "p", "q"] })
    for (const cap of [-1, 1.5, Number.NaN]) expect(() => chooseCarried(pool, cap)).toThrow("is not a whole number from 0")
  })

  test("a finding whose order keys are malformed, or a repeated id, refuses the choice instead of mis-ordering it", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ id: "", severity: "high" }, "a finding has no id"],
      [{ id: "m", severity: "severe" }, '`m` has the severity "severe"'],
      [{ id: "m", severity: "high", clusterSeverity: 3 }, "`m` has the cluster severity 3"],
      [{ id: "m", severity: "high", coDiscovery: { raised: "2", answered: 3 } }, '`m` has the co-discovery count "2"'],
      [{ id: "m", severity: "high", coDiscovery: { raised: 0, answered: 3 } }, "`m` has the co-discovery count 0"],
      [{ id: "m", severity: "high", coDiscovery: null }, "`m` has the co-discovery count undefined"],
    ]
    for (const [bad, reason] of cases) {
      expect(() => chooseCarried([finding("ok", "low", 1), bad as unknown as Finding], 5), reason).toThrow(reason)
    }
    expect(() => chooseCarried([finding("d", "low", 1), finding("d", "high", 1)], 5)).toThrow("a finding id is repeated")
  })

  test("carryFindings removes the findings not carried, keeps the others' order and the pool, and records the choice", () => {
    const findings = [finding("x1", "low", 1), finding("x2", "critical", 1), finding("x3", "medium", 2), finding("x4", "high", 1)]
    const record = { findings: [...findings], pool: [...findings] } as unknown as RunRecord
    carryFindings(record, 2)
    expect(record.findings.map((entry) => entry.id)).toEqual(["x2", "x4"])
    expect(record.pool.map((entry) => entry.id)).toEqual(["x1", "x2", "x3", "x4"])
    expect(record.findingsCarried).toEqual({ cap: 2, carried: ["x2", "x4"], notCarried: ["x3", "x1"], reason: NOT_CARRIED_REASON })
  })

  test("a pool no larger than the cap is recorded with nothing not carried", () => {
    const findings = [finding("y1", "low", 1)]
    const record = { findings: [...findings], pool: [...findings] } as unknown as RunRecord
    carryFindings(record, 5)
    expect(record.findings).toHaveLength(1)
    expect(record.findingsCarried).toMatchObject({ cap: 5, carried: ["y1"], notCarried: [] })
  })
})
