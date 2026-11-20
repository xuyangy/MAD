/**
 * Debate-variants run 3's committed evidence: the bundle copy is the one its
 * `SHA256SUMS` names, holds no absolute path, records each file it changed
 * with that file's original hash, and agrees with the summary file and the
 * reservation on what ran under protocol v2 with two providers and why it
 * halted.
 */

import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join, relative } from "node:path"

import { readVariantBundle } from "./variant-read.ts"
import { variantEvaluationEvidencePattern, variantEvaluationReservation } from "./paired-gates.ts"

const EVIDENCE = join(import.meta.dir, "evidence")
const BUNDLE = join(EVIDENCE, "debate-variants-evaluation-run-3-bundle")
const SUMMARY = "debate-variants-evaluation-run-3-2026-11-20.json"

async function files(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await files(full)))
    else out.push(full)
  }
  return out
}

const lines = async (file: string) =>
  (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))

describe("debate-variants run 3's committed evidence", () => {
  test("every bundle file is the one SHA256SUMS names, and SHA256SUMS names every file", async () => {
    const sums = (await readFile(join(BUNDLE, "SHA256SUMS"), "utf8")).trim().split("\n").map((line) => line.split("  ") as [string, string])
    const listed = sums.map(([, path]) => path).sort()
    const present = (await files(BUNDLE)).map((file) => relative(BUNDLE, file)).filter((path) => path !== "SHA256SUMS").sort()
    expect(listed).toEqual(present)
    for (const [hash, path] of sums) {
      expect(createHash("sha256").update(await readFile(join(BUNDLE, path))).digest("hex"), path).toBe(hash)
    }
  })

  test("no committed file names an absolute path, and each changed file carries a placeholder and its original hash", async () => {
    const all = [
      ...(await files(BUNDLE)),
      join(import.meta.dir, "..", variantEvaluationReservation(3)),
      join(EVIDENCE, SUMMARY),
      join(EVIDENCE, "debate-variants-evaluation-run-3-console.txt"),
      join(EVIDENCE, "debate-variants-evaluation-run-3-eval-read.txt"),
    ]
    for (const file of all) expect(await readFile(file, "utf8"), file).not.toMatch(/\/(tmp|private|Users|var|opt)\//)
    const summary = JSON.parse(await readFile(join(EVIDENCE, SUMMARY), "utf8"))
    const changed = summary.bundle.changed.files as Record<string, { originalSha256: string; worktreePaths: number; outPaths: number }>
    expect(Object.keys(changed).length).toBe(11)
    for (const [path, record] of Object.entries(changed)) {
      const text = await readFile(join(BUNDLE, path), "utf8")
      expect(record.originalSha256, path).toMatch(/^[0-9a-f]{64}$/)
      expect(createHash("sha256").update(text).digest("hex"), path).not.toBe(record.originalSha256)
      expect(text.split("<labelled-change>").length - 1, path).toBe(record.worktreePaths)
      expect(text.split("<out>").length - 1, path).toBe(record.outPaths)
    }
  })

  test("the summary agrees with the journal, the halt record, the slots, the reservation and the v2 protocol", async () => {
    expect(variantEvaluationEvidencePattern(3).test(SUMMARY)).toBe(true)
    const summary = JSON.parse(await readFile(join(EVIDENCE, SUMMARY), "utf8"))
    const journal = await lines(join(BUNDLE, "paired-journal.jsonl"))
    const issued = journal.filter((entry) => entry.type === "issued")
    const settled = journal.filter((entry) => entry.type === "settled")
    expect(issued.length).toBe(summary.requests.journaled)
    expect(settled.filter((entry) => entry.settlement.kind === "usage").length).toBe(summary.requests.settledWithUsage)
    // Protocol v2 (D9): one request settled rate-limited, and its re-send is the next one, answered.
    const limited = settled.filter((entry) => entry.settlement.rateLimited !== undefined)
    expect(limited.length).toBe(summary.requests.rateLimited)
    expect(limited.map((entry) => entry.physicalId)).toEqual(["request-63"])
    const resends = issued.filter((entry) => entry.retryOf !== undefined)
    expect(resends.length).toBe(summary.requests.resent)
    expect(resends.map((entry) => [entry.physicalId, entry.retryOf])).toEqual([["request-64", "request-63"]])
    expect(settled.find((entry) => entry.physicalId === "request-64").settlement.kind).toBe("usage")
    const unknown = settled.filter((entry) => entry.settlement.kind === "unknown")
    expect(unknown.map((entry) => entry.physicalId)).toEqual([summary.halt.request])
    expect(unknown[0].settlement.why).toBe(summary.halt.why)
    const halted = issued.find((entry) => entry.physicalId === summary.halt.request)
    expect(halted).toMatchObject({ block: 2, phase: "open-questions", stage: "debate", slot: "discovery-2", attempt: 1, scope: "debate-variants" })
    const bySlot: Record<string, number> = {}
    for (const entry of issued) bySlot[entry.slot] = (bySlot[entry.slot] ?? 0) + 1
    expect(bySlot).toEqual(summary.requests.bySlot)
    const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    const byProvider: Record<string, number> = { router: 0, "gemini-api": 0 }
    for (const entry of settled) {
      if (entry.settlement.kind !== "usage") continue
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += entry.settlement.tokens[key]
      // discovery-2 is the roster's gemini-api slot; the other two are the router's.
      const slot = issued.find((candidate) => candidate.physicalId === entry.physicalId).slot
      byProvider[slot === "discovery-2" ? "gemini-api" : "router"]! += Object.values(entry.settlement.tokens as Record<string, number>).reduce((sum, value) => sum + value, 0)
    }
    expect(totals).toEqual(summary.requests.usageTokens)
    expect(Object.values(totals).reduce((sum, value) => sum + value, 0)).toBe(summary.requests.usageTokensTotal)
    expect(byProvider).toEqual(summary.requests.byProvider)
    expect(summary.roster.resolved[1]).toBe("discovery-2 gemini-api/gemini-3.5-flash-lite")
    const halt = JSON.parse(await readFile(join(BUNDLE, "unknown-usage-halt.json"), "utf8"))
    expect(halt).toMatchObject({ halted: true, scope: "debate-variants" })
    expect(halt.haltReason).toContain(summary.halt.request)
    expect(halt.haltReason).toContain("HTTP 503")
    const terminal = (await lines(join(BUNDLE, "paired-slots.jsonl"))).filter((slot) => slot.status !== "started")
    expect(terminal.filter((slot) => slot.status === "failed").map((slot) => `${slot.block} ${slot.arm}`)).toEqual(summary.slots.failed)
    expect(terminal.filter((slot) => slot.status === "not-attempted").map((slot) => `${slot.block} ${slot.arm}`)).toEqual(summary.slots.notAttempted)
    expect(terminal.length).toBe(9)
    const start = JSON.parse(await readFile(join(BUNDLE, "paired-start.json"), "utf8"))
    expect(start.scheduleHash).toBe(summary.schedule.hash)
    expect(start.startedAt).toBe(summary.schedule.startedAt)
    // Held to the archived schedule's protocol, not to whatever `VARIANT_PROTOCOL` pins later.
    const schedule = JSON.parse(await readFile(join(BUNDLE, "paired-schedule.json"), "utf8"))
    expect(schedule.protocol).toMatchObject({ id: "PROTOCOL-mad-debate-variants", version: 2 })
    expect(schedule.draw).toBe(summary.schedule.draw)
    expect(Object.fromEntries(schedule.order.map((arms: string[], index: number) => [String(index + 1), arms]))).toEqual(summary.schedule.order)
    // The sealed config records both providers, by their credential variables' names.
    expect(schedule.config.providers.map((provider: { id: string; keyEnv: string }) => [provider.id, provider.keyEnv])).toEqual([
      ["router", "OPENROUTER_API_KEY"],
      ["gemini-api", "GEMINI_API_KEY"],
    ])
    const reservation = JSON.parse(await readFile(join(import.meta.dir, "..", variantEvaluationReservation(3)), "utf8"))
    expect(reservation).toMatchObject({ run: 3, design: "debate-variants", route: "api-key", out: "<out>" })
    expect(reservation.protocol).toEqual(schedule.protocol)
    expect(reservation.providers).toEqual(schedule.config.providers)
    expect(reservation.createdAt).toBe(summary.reservation.createdAt)
    expect(summary.roster.resolved[0]).toBe(`discovery-1 ${reservation.pins[0]}`)
  })

  test("the debate-variants reader reads the archive under v2: both forked prefixes, six failed continuations, the rate limit, and no contrast", async () => {
    const read = await readVariantBundle(BUNDLE)
    if (read.kind !== "read") throw new Error(read.reason)
    expect(read.rateLimitRetries).toBe(true)
    expect(read.journalProblem).toBeNull()
    const [one, two, three] = read.blocks
    expect(one!.prefix.tokens).toEqual({ kind: "measured", value: { executedHere: 72271, floor: false } })
    expect(two!.prefix.tokens).toEqual({ kind: "measured", value: { executedHere: 50703, floor: false } })
    for (const block of [one!, two!]) {
      expect(block.continuations.map((slot) => (slot.status.kind === "read" ? slot.status.status : "missing"))).toEqual(["failed", "failed", "failed"])
      expect(block.continuations.every((slot) => !slot.completed)).toBe(true)
    }
    expect(three!.continuations.map((slot) => (slot.status.kind === "read" ? slot.status.status : "missing"))).toEqual(["not-attempted", "not-attempted", "not-attempted"])
    // The one re-send is in block 1's baseline, the halted request in block 2's open-questions.
    const baseline = one!.continuations.find((slot) => slot.slot.arm === "baseline")!
    expect(baseline.rateLimits).toEqual({ kind: "measured", value: { rateLimited: 1, resent: 1, resendsNotIssued: 0 } })
    for (const block of read.blocks) expect(block.contrasts.every((contrast) => !contrast.eligible), `block ${block.block}`).toBe(true)
  })
})
