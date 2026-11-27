/**
 * Debate-variants run 4's committed evidence: the bundle copy is the one its
 * `SHA256SUMS` names, holds no absolute path, records each file it changed
 * with that file's original hash, and agrees with the summary file, the relay's
 * events and the reservation on what ran under protocol v3 with two providers
 * and completed. The archived eval-read output is the reader's at the summary's
 * named revision, and the reader reads the archive back under v3, with every
 * turn's tool steps within the cap.
 */

import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join, relative } from "node:path"

import { readVariantBundle } from "./variant-read.ts"
import { variantEvaluationEvidencePattern, variantEvaluationReservation } from "./paired-gates.ts"

const EVIDENCE = join(import.meta.dir, "evidence")
const BUNDLE = join(EVIDENCE, "debate-variants-evaluation-run-4-bundle")
const SUMMARY = "debate-variants-evaluation-run-4-2026-11-27.json"
const EVAL_READ = join(EVIDENCE, "debate-variants-evaluation-run-4-eval-read.txt")
const CONSOLE = join(EVIDENCE, "debate-variants-evaluation-run-4-console.txt")
/** The launcher's console as it printed it, before its paths were replaced. */
const LIVE_CONSOLE_SHA256 = "af1b6282c9a5f97a7ad569db5167fcaa0761d2ebaffa2beb6ed86d69fa2a5601"
/** The first eval-read output, at 15c6a66, which could not replay the journal; not committed. */
const FIRST_READ_SHA256 = "1f76b9277a1d75a4e4fcff6e822f5d1bc1d3e2d157e91921bc37d9ecb123fb14"
/** The output directory the run was given, which the committed files name as `<out>`. */
const RUN_4_OUT = "/tmp/mad-variants-run-4"
const RESERVATION_AS_WRITTEN_SHA256 = "08792158bcf24322a6f17d5d634d3f6a89d70836180e446b660a81144c6d48d7"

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

const sha256 = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex")
const summaryOf = async () => JSON.parse(await readFile(join(EVIDENCE, SUMMARY), "utf8"))

describe("debate-variants run 4's committed evidence", () => {
  test("every bundle file is the one SHA256SUMS names, and SHA256SUMS names every file", async () => {
    const sums = (await readFile(join(BUNDLE, "SHA256SUMS"), "utf8")).trim().split("\n").map((line) => line.split("  ") as [string, string])
    const listed = sums.map(([, path]) => path).sort()
    const present = (await files(BUNDLE)).map((file) => relative(BUNDLE, file)).filter((path) => path !== "SHA256SUMS").sort()
    expect(listed).toEqual(present)
    expect(present).not.toContain("paired.lock")
    for (const [hash, path] of sums) expect(await sha256(join(BUNDLE, path)), path).toBe(hash)
  })

  test("no committed file names an absolute path, and each changed file carries a placeholder and its original hash", async () => {
    const all = [...(await files(BUNDLE)), join(import.meta.dir, "..", variantEvaluationReservation(4)), join(EVIDENCE, SUMMARY), CONSOLE, EVAL_READ]
    for (const file of all) expect(await readFile(file, "utf8"), file).not.toMatch(/\/(tmp|private|Users|var|opt)\//)
    const summary = await summaryOf()
    const changed = summary.bundle.changed.files as Record<string, { originalSha256: string; worktreePaths: number; outPaths: number }>
    expect(Object.keys(changed).length).toBe(27)
    for (const [path, record] of Object.entries(changed)) {
      const text = await readFile(join(BUNDLE, path), "utf8")
      expect(record.originalSha256, path).toMatch(/^[0-9a-f]{64}$/)
      expect(record.worktreePaths + record.outPaths, path).toBeGreaterThan(0)
      expect(await sha256(join(BUNDLE, path)), path).not.toBe(record.originalSha256)
      expect(text.split("<labelled-change>").length - 1, path).toBe(record.worktreePaths)
      expect(text.split("<out>").length - 1, path).toBe(record.outPaths)
    }
    // Every other bundle file names no placeholder: it is as written.
    for (const file of await files(BUNDLE)) {
      const path = relative(BUNDLE, file)
      if (path in changed || path === "SHA256SUMS") continue
      expect(await readFile(file, "utf8"), path).not.toMatch(/<labelled-change>|<out>/)
    }
    // The files beside the bundle, each with the digest of its own source. The console's and the first read's
    // sources are not committed, so their digests are pinned as verified when the record was made.
    expect((await readFile(CONSOLE, "utf8")).split("`<opencode binary>`").length - 1).toBe(1)
    expect(summary.console.redacted).toContain(`sha256 ${LIVE_CONSOLE_SHA256}`)
    expect(await sha256(CONSOLE)).not.toBe(LIVE_CONSOLE_SHA256)
    expect(summary.read.firstRead).toContain(`sha256 ${FIRST_READ_SHA256}`)
    // The reservation as the launcher wrote it is the committed file with its output directory back in place.
    const reservationText = await readFile(join(import.meta.dir, "..", variantEvaluationReservation(4)), "utf8")
    expect(reservationText.split('"<out>"').length - 1).toBe(1)
    const asWritten = createHash("sha256").update(reservationText.replace('"<out>"', `"${RUN_4_OUT}"`)).digest("hex")
    expect(asWritten).toBe(RESERVATION_AS_WRITTEN_SHA256)
    expect(summary.reservation.redacted).toContain(`sha256 ${RESERVATION_AS_WRITTEN_SHA256}`)
    const archived = await sha256(EVAL_READ)
    expect(summary.read.source).toContain(`sha256 ${archived}`)
    expect(archived).not.toBe(FIRST_READ_SHA256)
    expect(summary.read.source).toContain("run at 3d2d350")
  })

  test("the summary agrees with the journal, the relay's events, the slots, the reservation and the v3 protocol", async () => {
    expect(variantEvaluationEvidencePattern(4).test(SUMMARY)).toBe(true)
    const summary = await summaryOf()
    const journal = await lines(join(BUNDLE, "paired-journal.jsonl"))
    const issued = journal.filter((entry) => entry.type === "issued")
    const settled = journal.filter((entry) => entry.type === "settled")
    expect(issued.length).toBe(summary.requests.journaled)
    expect(settled.length).toBe(issued.length)
    expect(settled.filter((entry) => entry.settlement.kind === "usage").length).toBe(summary.requests.settledWithUsage)
    expect(settled.filter((entry) => entry.settlement.kind === "unknown").length).toBe(summary.requests.settledUnknown)
    expect(summary.halt).toBeNull()
    // Protocol v3 (D9): every rate-limited request is re-sent by the next link of its chain, and every chain ends answered.
    const limited = settled.filter((entry) => entry.settlement.rateLimited !== undefined)
    expect(limited.length).toBe(summary.requests.rateLimited)
    expect(limited.every((entry) => entry.settlement.rateLimited.status === 429)).toBe(true)
    const resends = issued.filter((entry) => entry.retryOf !== undefined)
    expect(resends.length).toBe(summary.requests.resent)
    const chains = summary.requests.resendChains as string[][]
    expect(chains.flatMap((chain) => chain.slice(1)).sort()).toEqual(resends.map((entry) => entry.physicalId).sort())
    const byId = new Map(settled.map((entry) => [entry.physicalId, entry]))
    for (const chain of chains) {
      for (const [index, id] of chain.slice(1).entries()) expect(issued.find((entry) => entry.physicalId === id).retryOf).toBe(chain[index])
      for (const id of chain.slice(0, -1)) expect(byId.get(id).settlement.rateLimited, id).toEqual({ status: 429 })
      expect(byId.get(chain.at(-1)!).settlement.rateLimited, chain.at(-1)).toBeUndefined()
    }
    const count = (key: string) => {
      const out: Record<string, number> = {}
      for (const entry of issued) out[entry[key]] = (out[entry[key]] ?? 0) + 1
      return out
    }
    expect(count("slot")).toEqual(summary.requests.bySlot)
    expect(count("stage")).toEqual(summary.requests.byStage)
    const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
    const byProvider: Record<string, number> = { router: 0, "gemini-api": 0 }
    const slotOf = new Map(issued.map((entry) => [entry.physicalId, entry.slot]))
    for (const entry of settled) {
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += entry.settlement.tokens[key]
      // discovery-2 is the roster's gemini-api slot; the other two are the router's.
      byProvider[slotOf.get(entry.physicalId) === "discovery-2" ? "gemini-api" : "router"]! += Object.values(entry.settlement.tokens as Record<string, number>).reduce((sum, value) => sum + value, 0)
    }
    expect(totals).toEqual(summary.requests.usageTokens)
    expect(Object.values(totals).reduce((sum, value) => sum + value, 0)).toBe(summary.requests.usageTokensTotal)
    expect(byProvider).toEqual(summary.requests.byProvider)
    // The relay forwarded every journaled request, refused none, and sent each slot to its own provider.
    const events = await lines(join(BUNDLE, "relay-events.jsonl"))
    expect(events.every((event) => event.outcome === "forwarded")).toBe(true)
    expect(events.map((event) => event.request).sort()).toEqual(issued.map((entry) => entry.physicalId).sort())
    for (const event of events) expect(event.provider, String(event.request)).toBe(slotOf.get(event.request) === "discovery-2" ? "gemini-api" : "router")
    expect(events.filter((event) => event.status === 429).length).toBe(summary.requests.rateLimited)
    const served: Record<string, number> = {}
    for (const event of events) served[event.servedBy ?? "(unnamed)"] = (served[event.servedBy ?? "(unnamed)"] ?? 0) + 1
    expect(served).toEqual({ Baidu: 230, Nvidia: 132, "(unnamed)": 77 })
    expect(summary.requests.servedBy).toContain("Baidu 230 times and Nvidia 132 times")
    const terminal = (await lines(join(BUNDLE, "paired-slots.jsonl"))).filter((slot) => slot.status !== "started")
    expect(terminal.map((slot) => `${slot.block} ${slot.arm}`)).toEqual(summary.slots.completed)
    expect(terminal.every((slot) => slot.status === "completed")).toBe(true)
    const start = JSON.parse(await readFile(join(BUNDLE, "paired-start.json"), "utf8"))
    expect(start.scheduleHash).toBe(summary.schedule.hash)
    expect(start.startedAt).toBe(summary.schedule.startedAt)
    // Held to the archived schedule's protocol, not to whatever `VARIANT_PROTOCOL` pins later.
    const schedule = JSON.parse(await readFile(join(BUNDLE, "paired-schedule.json"), "utf8"))
    expect(schedule.protocol).toEqual({ id: "PROTOCOL-mad-debate-variants", version: 3, hash: "sha256:efa867c6e611022c4f4eb425cb9142521ce3b48c34227d9933cac5a2c02a48f0" })
    expect(summary.authorization).toContain(schedule.protocol.hash)
    expect(schedule.draw).toBe(summary.schedule.draw)
    expect(Object.fromEntries(schedule.order.map((arms: string[], index: number) => [String(index + 1), arms]))).toEqual(summary.schedule.order)
    expect(schedule.config.providers.map((provider: { id: string; keyEnv: string }) => [provider.id, provider.keyEnv])).toEqual([
      ["router", "OPENROUTER_API_KEY"],
      ["gemini-api", "GEMINI_API_KEY"],
    ])
    const reservation = JSON.parse(await readFile(join(import.meta.dir, "..", variantEvaluationReservation(4)), "utf8"))
    expect(reservation).toMatchObject({ run: 4, design: "debate-variants", route: "api-key", out: "<out>" })
    expect(reservation.protocol).toEqual(schedule.protocol)
    expect(reservation.providers).toEqual(schedule.config.providers)
    expect(reservation.createdAt).toBe(summary.reservation.createdAt)
    expect(summary.roster.resolved[0]).toBe(`discovery-1 ${reservation.pins[0]}`)
    expect(summary.roster.resolved[1]).toBe("discovery-2 gemini-api/gemini-3.5-flash-lite")
  })

  test("the debate-variants reader reads the archive under v3: nine completed continuations, every contrast eligible, the rate limits, and no turn past the tool-step cap", async () => {
    const read = await readVariantBundle(BUNDLE)
    if (read.kind !== "read") throw new Error(read.reason)
    expect(read.rateLimitRetries).toBe(true)
    expect(read.journalProblem).toBeNull()
    const prefixes = read.blocks.map((block) => block.prefix.tokens)
    expect(prefixes).toEqual([46646, 103597, 42563].map((executedHere) => ({ kind: "measured", value: { executedHere, floor: false } })))
    let rateLimited = 0
    let most = 0
    for (const block of read.blocks) {
      expect(block.continuations.map((slot) => (slot.status.kind === "read" ? slot.status.status : "missing")), `block ${block.block}`).toEqual(["completed", "completed", "completed"])
      expect(block.continuations.every((slot) => slot.completed)).toBe(true)
      expect(block.contrasts.every((contrast) => contrast.eligible), `block ${block.block}`).toBe(true)
      for (const phase of [{ rateLimits: block.prefix.rateLimits, toolSteps: block.prefix.toolSteps }, ...block.continuations.map((slot) => ({ rateLimits: slot.rateLimits, toolSteps: slot.measures!.toolSteps }))]) {
        if (phase.rateLimits.kind !== "measured" || phase.toolSteps.kind !== "measured") throw new Error(JSON.stringify(phase))
        rateLimited += phase.rateLimits.value.rateLimited
        expect(phase.rateLimits.value.resent).toBe(phase.rateLimits.value.rateLimited)
        expect(phase.toolSteps.value.cap).toBe(12)
        expect(phase.toolSteps.value.overCap).toEqual([])
        most = Math.max(most, phase.toolSteps.value.most)
      }
    }
    expect(rateLimited).toBe(20)
    expect(most).toBe(9)
    // Block 2's references judge, where turns of one slot overlapped under one attempt number: six at most, per turn.
    const references = read.blocks[1]!.continuations.find((slot) => slot.slot.arm === "references")!
    expect(references.measures!.toolSteps).toEqual({ kind: "measured", value: { most: 6, cap: 12, overCap: [] } })
  })
})
