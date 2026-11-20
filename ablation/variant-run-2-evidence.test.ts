/**
 * Debate-variants run 2's committed evidence: the bundle copy is the one its
 * `SHA256SUMS` names, holds no absolute path, and agrees with the summary file
 * and the reservation on what ran under protocol v2 and why it halted.
 */

import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join, relative } from "node:path"

import { readVariantBundle } from "./variant-read.ts"
import { variantEvaluationEvidencePattern, variantEvaluationReservation } from "./paired-gates.ts"

const EVIDENCE = join(import.meta.dir, "evidence")
const BUNDLE = join(EVIDENCE, "debate-variants-evaluation-run-2-bundle")
const SUMMARY = "debate-variants-evaluation-run-2-2026-11-20.json"

async function files(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await files(full)))
    else out.push(full)
  }
  return out
}

describe("debate-variants run 2's committed evidence", () => {
  test("every bundle file is the one SHA256SUMS names, and SHA256SUMS names every file", async () => {
    const sums = (await readFile(join(BUNDLE, "SHA256SUMS"), "utf8")).trim().split("\n").map((line) => line.split("  ") as [string, string])
    const listed = sums.map(([, path]) => path).sort()
    const present = (await files(BUNDLE)).map((file) => relative(BUNDLE, file)).filter((path) => path !== "SHA256SUMS").sort()
    expect(listed).toEqual(present)
    for (const [hash, path] of sums) {
      expect(createHash("sha256").update(await readFile(join(BUNDLE, path))).digest("hex"), path).toBe(hash)
    }
  })

  test("no committed file names an absolute path", async () => {
    const all = [
      ...(await files(BUNDLE)),
      join(import.meta.dir, "..", variantEvaluationReservation(2)),
      join(EVIDENCE, SUMMARY),
      join(EVIDENCE, "debate-variants-evaluation-run-2-console.txt"),
      join(EVIDENCE, "debate-variants-evaluation-run-2-eval-read.txt"),
    ]
    for (const file of all) expect(await readFile(file, "utf8"), file).not.toMatch(/\/(tmp|private|Users|var|opt)\//)
  })

  test("the summary agrees with the journal, the halt record, the slots, the reservation and the v2 protocol", async () => {
    expect(variantEvaluationEvidencePattern(2).test(SUMMARY)).toBe(true)
    const summary = JSON.parse(await readFile(join(EVIDENCE, SUMMARY), "utf8"))
    const journal = (await readFile(join(BUNDLE, "paired-journal.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    const issued = journal.filter((entry) => entry.type === "issued")
    const settled = journal.filter((entry) => entry.type === "settled")
    expect(issued.length).toBe(summary.requests.journaled)
    expect(settled.filter((entry) => entry.settlement.kind === "usage").length).toBe(summary.requests.settledWithUsage)
    // Protocol v2 (D9): no request settled rate-limited and none was a re-send.
    expect(settled.filter((entry) => entry.settlement.rateLimited !== undefined).length).toBe(summary.requests.rateLimited)
    expect(issued.filter((entry) => entry.retryOf !== undefined).length).toBe(summary.requests.resent)
    const unknown = settled.filter((entry) => entry.settlement.kind === "unknown")
    expect(unknown.map((entry) => entry.physicalId)).toEqual([summary.halt.request])
    expect(unknown[0].settlement.why).toBe(summary.halt.why)
    const halted = issued.find((entry) => entry.physicalId === summary.halt.request)
    expect(halted).toMatchObject({ block: 1, phase: "prefix", slot: "discovery-3", attempt: 1, scope: "debate-variants" })
    expect(halted.step).toBeUndefined()
    const bySlot: Record<string, string[]> = {}
    for (const entry of issued) (bySlot[entry.slot] ??= []).push(entry.physicalId)
    expect(bySlot).toEqual(summary.requests.bySlot)
    const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    for (const entry of settled) if (entry.settlement.kind === "usage") for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += entry.settlement.tokens[key]
    expect(totals).toEqual(summary.requests.usageTokens)
    const halt = JSON.parse(await readFile(join(BUNDLE, "unknown-usage-halt.json"), "utf8"))
    expect(halt).toMatchObject({ halted: true, scope: "debate-variants" })
    expect(halt.haltReason).toContain(summary.halt.request)
    const slots = (await readFile(join(BUNDLE, "paired-slots.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line))
    expect(slots.length).toBe(9)
    expect(slots.every((slot) => slot.status === "not-attempted")).toBe(true)
    const start = JSON.parse(await readFile(join(BUNDLE, "paired-start.json"), "utf8"))
    expect(start.scheduleHash).toBe(summary.schedule.hash)
    expect(start.startedAt).toBe(summary.schedule.startedAt)
    // Held to the archived schedule's protocol, not to whatever `VARIANT_PROTOCOL` pins later.
    const schedule = JSON.parse(await readFile(join(BUNDLE, "paired-schedule.json"), "utf8"))
    expect(schedule.protocol).toMatchObject({ id: "PROTOCOL-mad-debate-variants", version: 2 })
    expect(schedule.draw).toBe(summary.schedule.draw)
    const reservation = JSON.parse(await readFile(join(import.meta.dir, "..", variantEvaluationReservation(2)), "utf8"))
    expect(reservation).toMatchObject({ run: 2, design: "debate-variants", route: "api-key", out: "<out>" })
    expect(reservation.protocol).toEqual(schedule.protocol)
    expect(reservation.createdAt).toBe(summary.reservation.createdAt)
    expect(summary.roster.resolved[0]).toBe(`discovery-1 ${reservation.pins[0]}`)
  })

  test("the debate-variants reader reads the archive under v2: block 1's prefix as the summary records it, no rate limit", async () => {
    const read = await readVariantBundle(BUNDLE)
    if (read.kind !== "read") throw new Error(read.reason)
    expect(read.rateLimitRetries).toBe(true)
    expect(read.journalProblem).toBeNull()
    const prefix = read.blocks[0]!.prefix
    expect(prefix.attempts).toEqual({ kind: "measured", value: 3 })
    expect(prefix.tokens).toEqual({ kind: "measured", value: { executedHere: 46994, floor: true } })
    expect(prefix.unknownTurns).toEqual({ kind: "measured", value: 1 })
    expect(prefix.rateLimits).toEqual({ kind: "measured", value: { rateLimited: 0, resent: 0, resendsNotIssued: 0 } })
  })
})
