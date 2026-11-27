/**
 * PROTOCOL-mad-debate-variants v3: the fault-injection rehearsal.
 *
 * A whole nine-slot debate-variants schedule, sealed under version 3, run end to
 * end through the real relay (`startRequestMeter`), the real journal and runner
 * (`runVariantBlocks`) and read back by the real reader (`readVariantBundle`).
 * Only the two ends are stand-ins: a host that sends each attempt's physical
 * requests to the relay as OpenCode does, and an upstream that answers them,
 * injecting one audited failure per scripted turn:
 *
 * - block 1's prefix: a pre-body 503 twice, then success (two re-sends); and a
 *   429 naming a 900 s wait (the chain ends a known zero, the host gets the
 *   error, MAD's retry answers);
 * - block 1's first arm: a stream that ends without a usage figure (an unknown,
 *   contained: that continuation fails, the run goes on);
 * - block 1's second arm: a figure whose cached and reasoning counts exceed
 *   their totals, with a cache write (read additively, counted);
 * - block 1's third arm: an attempt asking for thirteen tool steps (the step cap
 *   stops it, its retry answers);
 * - block 2's prefix: a stream that breaks (the second unknown: the block is not
 *   forked, the next block runs);
 * - block 3's prefix: six 529s (five re-sends, the chain's last a known zero,
 *   the retry answers);
 * - block 3's first arm: an unreadable figure, then a readable one (the last
 *   readable figure is kept);
 * - block 3's second arm: an HTTP 400 (the third unknown: the halt latches, the
 *   third arm is not attempted).
 *
 * Every discovery answer raises seven findings, two of them low, so D5b carries
 * five into each continuation. Waits are recorded, not slept. Nothing here
 * reaches a real provider or host.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ZodType } from "zod"

import { CODING_DISCOVERY_GENERALIST } from "../core/instructions/coding/discovery.ts"
import type { AdmittedTurn } from "../core/ports/admission.ts"
import type { BackendCapabilities, Envelope, ModelBackend } from "../core/ports/model-backend.ts"
import { selectRoster } from "../core/roster/select.ts"
import { candidate, DEFAULT_JUDGE_ANSWERS, fakeClock, judgeRoleOf } from "../core/test-support/fakes.ts"
import { SEEDED_CHANGE } from "../fixtures/seeded-defects/material.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import { JOURNAL_FILE } from "./journal.ts"
import { known } from "./manifest.ts"
import type { PairedPhaseContext } from "./paired.ts"
import { PROTOCOL_V3_RESEND, RELAY_EVENTS_FILE, startRequestMeter, type RequestMeter } from "./request-meter.ts"
import { sha256 } from "./schedule.ts"
import { evaluatePromotion, readVariantPrecision } from "./variant-promotion.ts"
import { readVariantBundle } from "./variant-read.ts"
import { renderVariantReport } from "./variant-render.ts"
import { runVariantBlocks } from "./variant-runner.ts"
import { createVariantSchedule } from "./variant-schedule.ts"
import { VARIANT_PROTOCOL_ID, variantProtocolRules } from "./variants.ts"

const WORKTREE = new URL("..", import.meta.url).pathname
const CREDENTIAL = "sk-test-relay-credential-0123456789"

const scratch: string[] = []
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  while (scratch.length > 0) await rm(scratch.pop()!, { recursive: true, force: true })
})
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mad-v3-rehearsal-"))
  scratch.push(dir)
  return dir
}

/** Seven findings far apart in one file, worded apart so clustering keeps them distinct; two are low. */
const DISCOVERY = {
  findings: [
    ["The fee is applied before the rate is validated.", "critical", 10],
    ["Retry loop never terminates under persistent failure.", "high", 40],
    ["Currency rounding truncates instead of rounding half even.", "high", 70],
    ["Negative amounts bypass the refund guard entirely.", "high", 100],
    ["Timestamps compare local clocks across zones.", "high", 130],
    ["Variable naming obscures intent in helper.", "low", 160],
    ["Comment typo in module header.", "low", 190],
  ].map(([claim, severity, line]) => ({ claim, reasoning: `${claim} Seen at line ${line}.`, severity, file: "src/pay.ts", startLine: line, endLine: line })),
}

type Fault =
  | { kind: "ok" }
  | { kind: "status"; status: number; times: number; headers?: Record<string, string> }
  | { kind: "no-usage" }
  | { kind: "break" }
  | { kind: "additive" }
  | { kind: "bad-then-good" }

/** A stand-in upstream: each request names its attempt and its fault, and the upstream counts the attempt's requests. */
function faultyUpstream() {
  const hits = new Map<string, number>()
  const sse = (events: unknown[]) =>
    new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  // Successful answers name the backend that served them, as OpenRouter's do; the additive one names another.
  const content = { provider: "Backend-A", choices: [{ delta: { content: "ok" } }] }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const body = (await request.json()) as { mad_attempt: string; mad_fault: Fault }
      const hit = (hits.get(body.mad_attempt) ?? 0) + 1
      hits.set(body.mad_attempt, hit)
      const fault = body.mad_fault
      if (fault.kind === "status" && hit <= fault.times) {
        return Response.json({ error: { message: `upstream ${fault.status}` } }, { status: fault.status, headers: fault.headers ?? {} })
      }
      if (fault.kind === "no-usage") return sse([content])
      if (fault.kind === "break") {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(content)}\n\n`))
            controller.error(new Error("connection reset"))
          },
        })
        return new Response(stream, { headers: { "content-type": "text/event-stream" } })
      }
      if (fault.kind === "additive") {
        const usage = {
          prompt_tokens: 100,
          completion_tokens: 10,
          total_tokens: 110,
          prompt_tokens_details: { cached_tokens: 150 },
          completion_tokens_details: { reasoning_tokens: 20 },
          cache_creation_input_tokens: 5,
        }
        return sse([{ ...content, provider: "Backend-B" }, { choices: [], usage }])
      }
      if (fault.kind === "bad-then-good") {
        return sse([content, { choices: [], usage: { prompt_tokens: "many" } }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }])
      }
      return sse([content, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }])
    },
  })
  cleanups.push(() => server.stop(true))
  return { url: `http://127.0.0.1:${server.port}/v1` }
}

type Stage = "discover" | "debate" | "judge"
const stageOf = (instructions: string): Stage =>
  judgeRoleOf(instructions) !== undefined ? "judge" : instructions === CODING_DISCOVERY_GENERALIST.text ? "discover" : "debate"

/** One scripted attempt: its fault, and how many tool steps it asks for after its first request. */
interface Script {
  fault: Fault
  toolSteps?: number
}

/**
 * A stand-in host: each attempt opens a metered session and sends its first
 * request and tool steps to the relay, as OpenCode does; a refused or failed
 * request ends the attempt without an answer. The answer's figure is the
 * meter's, as the real backend's is.
 */
function hostBackend(meter: RequestMeter, script: (call: { block: number; phase: string; stage: Stage; slot: string; call: number }) => Script) {
  const calls = new Map<string, number>()
  let attempts = 0
  return (context: PairedPhaseContext): ModelBackend => ({
    capabilities: (): BackendCapabilities => ({ tools: true }),
    async runTurn<T>(slot: string, instructions: string, _prompt: string, schema: ZodType<T>, _signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
      if (admitted === undefined) throw new Error("the rehearsal runs metered turns only")
      const stage = stageOf(instructions)
      const key = `${context.block}:${context.phase}:${stage}:${slot}`
      const call = calls.get(key) ?? 0
      calls.set(key, call + 1)
      const { fault, toolSteps = 0 } = script({ block: context.block, phase: context.phase, stage, slot, call })
      attempts += 1
      const session = `session-${attempts}`
      const metered = meter.open(session, admitted)
      let failure: string | undefined
      for (let request = 0; request <= toolSteps && failure === undefined; request += 1) {
        try {
          const response = await fetch(`${meter.baseURL}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": session, "X-Session-Id": session },
            body: JSON.stringify({ model: "m", stream: true, stream_options: { include_usage: true }, mad_attempt: session, mad_fault: fault }),
          })
          const text = await response.text()
          if (!response.ok) failure = `HTTP ${response.status}: ${text.slice(0, 200)}`
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error)
        }
      }
      const usage = await metered.close()
      const billing =
        usage.kind === "usage" ? { tokens: usage.tokens } : { usageUnknown: { executionId: `exec-${session}`, why: usage.why } }
      if (failure !== undefined) return { ok: false, slot, failure: "model-error", message: failure, ...billing } as Envelope<T>
      const role = judgeRoleOf(instructions)
      const payload = role !== undefined ? DEFAULT_JUDGE_ANSWERS[role] : stage === "discover" ? DISCOVERY : { turns: [] }
      return { ok: true, slot, value: schema.parse(payload), ...billing } as Envelope<T>
    },
  })
}

async function v3Schedule(root: string) {
  const dir = await tempDir()
  const pending = `---\nid: ${VARIANT_PROTOCOL_ID}\nstatus: frozen\nversion: 3\nfrozen_hash: PENDING\n---\n\n# test\n`
  const protocolFile = join(dir, "protocol.md")
  await writeFile(protocolFile, pending.replace("frozen_hash: PENDING", `frozen_hash: ${sha256(pending)}`))
  const resolved = selectRoster([candidate("anthropic", "claude-sonnet-4-5"), candidate("openai", "gpt-5")], { slots: 2, providerConfigKey: "provider" })
  const base = {
    bundleRoot: root,
    protocolFile,
    fixture: LABELLED_CHANGE_SEAL,
    codeRevision: known({ commit: "abc123", dirty: false }),
    roster: resolved.roster,
    change: SEEDED_CHANGE,
    config: { provenance: "scripted" as const },
  }
  const created = await createVariantSchedule({ ...base, createdAt: "2026-11-23T00:00:00.000Z", draw: () => 0 })
  if (!created.ok) throw new Error(created.reason)
  return { base, warnings: resolved.warnings, schedule: created.schedule }
}

describe("the protocol v3 fault-injection rehearsal", () => {
  test("every audited failure, injected into one nine-slot run, ends as v3 says it must, and the reader reads it back", async () => {
    const root = await tempDir()
    const { base, warnings, schedule } = await v3Schedule(root)
    const waits: number[] = []
    const upstream = faultyUpstream()
    const meter = startRequestMeter({
      upstream: upstream.url,
      credential: CREDENTIAL,
      rateLimitRetry: { ...PROTOCOL_V3_RESEND, sleep: async (ms) => void waits.push(ms) },
      usageReading: variantProtocolRules(schedule.protocol).usageReading,
    })
    cleanups.push(() => meter.stop())
    // Each block's arms in their scheduled order.
    const arm = (block: number, position: number) => schedule.order[block - 1]![position]!
    const script = (call: { block: number; phase: string; stage: Stage; slot: string; call: number }): Script => {
      const first = call.call === 0
      const at = (block: number, phase: string, stage: Stage) => call.block === block && call.phase === phase && call.stage === stage && first
      if (at(1, "prefix", "discover") && call.slot === "discovery-1") return { fault: { kind: "status", status: 503, times: 2 } }
      if (at(1, "prefix", "discover") && call.slot === "discovery-2") return { fault: { kind: "status", status: 429, times: 1, headers: { "retry-after": "900" } } }
      if (at(1, arm(1, 0), "judge")) return { fault: { kind: "no-usage" } }
      if (at(1, arm(1, 1), "judge")) return { fault: { kind: "additive" } }
      if (at(1, arm(1, 2), "judge")) return { fault: { kind: "ok" }, toolSteps: 13 }
      // A later turn of the same judge slot (call 1 is the capped turn's retry, attempt 2) forwards one tool step: a
      // sibling of the capped turn under its attempt number.
      if (call.block === 1 && call.phase === arm(1, 2) && call.stage === "judge" && call.call === 2) return { fault: { kind: "ok" }, toolSteps: 1 }
      if (at(2, "prefix", "discover") && call.slot === "discovery-1") return { fault: { kind: "break" } }
      if (at(3, "prefix", "discover") && call.slot === "discovery-1") return { fault: { kind: "status", status: 529, times: 6 } }
      if (at(3, arm(3, 0), "judge")) return { fault: { kind: "bad-then-good" } }
      if (at(3, arm(3, 1), "judge")) return { fault: { kind: "status", status: 400, times: 1 } }
      return { fault: { kind: "ok" } }
    }
    const outcome = await runVariantBlocks({
      ...base,
      worktree: WORKTREE,
      priorWarnings: warnings,
      clock: fakeClock(),
      backendFor: hostBackend(meter, script),
    })
    if (!outcome.ok) throw new Error(outcome.reason)

    // ---- the run ----
    const status = (block: number, position: number) => outcome.slots.find((slot) => slot.block === block && slot.arm === arm(block, position))!
    expect(status(1, 0).status).toBe("failed")
    expect(status(1, 0).reason).toContain("its usage is incomplete")
    expect(status(1, 1).status).toBe("completed")
    expect(status(1, 2).status).toBe("completed")
    for (const position of [0, 1, 2]) {
      expect(status(2, position).status).toBe("not-attempted")
      expect(status(2, position).reason).toContain("block 2's shared prefix is not forked, because its usage is incomplete")
    }
    expect(status(3, 0).status).toBe("completed")
    expect(status(3, 1).status).toBe("failed")
    expect(status(3, 2).status).toBe("not-attempted")
    expect(status(3, 2).reason).toContain("protocol v3 halts at 3")
    expect(outcome.complete).toBe(false)
    expect(outcome.bill.halt).toContain("request number 3")
    expect(outcome.bill.unknown).toHaveLength(3)
    expect(outcome.bill.refused.map((refusal) => [refusal.block, refusal.cause])).toEqual([[1, "step-cap"]])
    // Five capped findings in every continuation that ran.
    for (const { run } of outcome.runs) {
      expect(run.record.findings.length).toBeLessThanOrEqual(5)
      expect(run.record.findingsCarried!.cap).toBe(5)
      expect(run.record.findingsCarried!.notCarried).toHaveLength(2)
    }

    // ---- the relay ----
    const events = meter.events()
    const chainEnds = events.filter((event) => event.chainEnd !== undefined).map((event) => [event.status, event.chainEnd])
    expect(chainEnds).toEqual([
      [429, "named wait over the cap"],
      [529, "re-sends exhausted"],
    ])
    // Two 503 re-sends at 10 and 30 s; five 529 re-sends at 10, 30, 60, 120 and 240 s. The 900 s wait is not waited.
    expect(waits).toEqual([10_000, 30_000, 10_000, 30_000, 60_000, 120_000, 240_000])
    // The additive figure: cache read 150 and reasoning 20 beside the totals, and the cache write counted.
    const additive = events.find((event) => event.settlement?.kind === "usage" && event.settlement.tokens.cacheRead === 150)
    expect(additive?.settlement).toMatchObject({ kind: "usage", tokens: { cacheRead: 150, reasoning: 20, cacheWrite: 5 } })

    // ---- the reader ----
    const read = await readVariantBundle(root)
    if (read.kind !== "read") throw new Error(read.reason)
    expect(read.journalProblem).toBeNull()
    const [one, , three] = read.blocks
    expect(one!.prefix.rateLimits).toEqual({ kind: "measured", value: { rateLimited: 3, resent: 2, resendsNotIssued: 0 } })
    expect(three!.prefix.rateLimits).toEqual({ kind: "measured", value: { rateLimited: 6, resent: 5, resendsNotIssued: 0 } })
    const cont = (block: (typeof read.blocks)[number], position: number) => block.continuations.find((entry) => entry.slot.arm === arm(block.block, position))!
    expect(cont(one!, 2).measures!.stepCapStops).toEqual({ kind: "measured", value: { stopped: 1, unanswered: 0 } })
    for (const entry of [cont(one!, 0), cont(one!, 1), cont(one!, 2), cont(three!, 0), cont(three!, 1)]) {
      expect(entry.measures!.notCarried).toEqual({ kind: "measured", value: 2 })
    }
    expect(cont(one!, 0).measures!.unknownTurns).toEqual({ kind: "measured", value: 1 })
    expect(read.blocks[1]!.prefix.evidence.problem).not.toBeNull()
    expect(one!.prefix.carriedRecall.kind).toBe("measured")
    // The journal on disk replays to the same three unknowns.
    const lines = (await readFile(join(root, JOURNAL_FILE), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { type: string; settlement?: { kind: string } })
    expect(lines.filter((line) => line.type === "settled" && line.settlement!.kind === "unknown")).toHaveLength(3)

    // ---- recorded work (D6), joined from the journal to the relay's events ----
    // Without the relay's events nothing about them is guessed: both are missing.
    expect(cont(one!, 0).measures!.timings.kind).toBe("missing")
    expect(cont(one!, 0).measures!.toolSteps.kind).toBe("missing")
    // Written as the launcher writes them when the relay stops, every phase's timings read.
    const eventsFile = join(root, RELAY_EVENTS_FILE)
    // Fixed times, so an attempt's span and a request's are told apart: the nth event is sent at 10n ms and settles 5 ms later.
    const written = meter.events().map((event, index) => `${JSON.stringify({ ...event, at: index * 10, respondedAt: index * 10 + 1, settledAt: index * 10 + 5 })}\n`)
    await writeFile(eventsFile, written.join(""))
    const timed = await readVariantBundle(root)
    if (timed.kind !== "read") throw new Error(timed.reason)
    const timedOne = timed.blocks[0]!
    const timedCont = (position: number) => timedOne.continuations.find((entry) => entry.slot.arm === arm(1, position))!
    expect(timedCont(2).measures!.toolSteps).toEqual({ kind: "measured", value: { most: 12, cap: 12, overCap: [] } })
    // Its stopped attempt forwarded 13 requests in a row: 12 × 10 ms apart plus the last one's 5 ms.
    expect(timedCont(2).measures!.timings).toEqual({ kind: "measured", value: { longestAttemptMs: 125, longestRequestMs: 5 } })
    for (const position of [0, 1]) expect(timedCont(position).measures!.toolSteps).toEqual({ kind: "measured", value: { most: 0, cap: 12, overCap: [] } })
    // Re-sends are not tool steps: block 1's prefix re-sent twice and forwarded none.
    expect(timedOne.prefix.toolSteps).toEqual({ kind: "measured", value: { most: 0, cap: 12, overCap: [] } })
    // Backends, as each response named them: the second arm met Backend-B once; error answers named none.
    const served = (measure: (typeof timedOne.prefix)["servedBy"]) => {
      if (measure.kind !== "measured") throw new Error(JSON.stringify(measure))
      return measure.value
    }
    expect(served(timedCont(1).measures!.servedBy)["Backend-B"]).toBe(1)
    expect(served(timedCont(1).measures!.servedBy)["Backend-A"]).toBeGreaterThan(0)
    expect(served(timedCont(0).measures!.servedBy)["Backend-B"]).toBeUndefined()
    expect(served(timedOne.prefix.servedBy)["(unnamed)"]).toBe(3)
    // Names are counted as names, whatever they are: Object.prototype's included.
    const odd = meter.events().map((event, index) => {
      const named = event.request !== undefined && event.servedBy !== undefined ? { ...event, servedBy: index % 2 === 0 ? "constructor" : "__proto__" } : event
      return `${JSON.stringify({ ...named, at: index * 10, respondedAt: index * 10 + 1, settledAt: index * 10 + 5 })}\n`
    })
    await writeFile(eventsFile, odd.join(""))
    const oddRead = await readVariantBundle(root)
    if (oddRead.kind !== "read") throw new Error(oddRead.reason)
    const oddCounts = served(oddRead.blocks[0]!.continuations.find((entry) => entry.slot.arm === arm(1, 1))!.measures!.servedBy)
    expect(Object.keys(oddCounts).sort()).toEqual(["__proto__", "constructor"])
    expect(Object.values(oddCounts).every((n) => Number.isInteger(n) && n > 0)).toBe(true)
    // ---- the tool-step cap (D5b), checked per turn as the relay's events name turns ----
    // Block 1's arm(1, 2) judge slot holds the capped turn (12 tool steps) and, after it, a sibling turn of the same
    // stage, slot and attempt number with one tool step of its own.
    const journalFile = join(root, JOURNAL_FILE)
    const journalText = await readFile(journalFile, "utf8")
    type Issued = { type: string; physicalId: string; phase: string | null; stage: string; slot: string; attempt: number; step?: number; retryOf?: string }
    const issuedRows = new Map(
      journalText
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Issued)
        .filter((row) => row.type === "issued")
        .map((row) => [row.physicalId, row]),
    )
    type Event = { outcome: string; request?: string; attempt?: string; session?: string; step?: number; retryOf?: number; at?: number }
    const parsedEvents = written.map((line) => JSON.parse(line) as Event)
    const isToolStep = (event: Event) => event.outcome === "forwarded" && (event.step ?? 1) > 1 && event.retryOf === undefined
    const stepsPerTurn = new Map<string, number>()
    for (const event of parsedEvents.filter(isToolStep)) stepsPerTurn.set(event.attempt!, (stepsPerTurn.get(event.attempt!) ?? 0) + 1)
    const capped = [...stepsPerTurn].find(([turn, steps]) => steps === 12 && issuedRows.get(turn)!.phase === arm(1, 2))![0]
    const cappedRow = issuedRows.get(capped)!
    const sibling = parsedEvents.findIndex((event) => {
      const row = isToolStep(event) && event.attempt !== capped ? issuedRows.get(event.request!) : undefined
      return row !== undefined && row.phase === cappedRow.phase && row.stage === cappedRow.stage && row.slot === cappedRow.slot && row.attempt === cappedRow.attempt
    })
    expect(sibling).toBeGreaterThanOrEqual(0)
    const cappedLast = parsedEvents.filter((event) => event.attempt === capped).at(-1)!
    expect(cappedLast.step).toBe(13)
    const lastAt = Math.max(...parsedEvents.map((event) => event.at ?? 0))
    const toolStepsOfArm = async () => {
      const read = await readVariantBundle(root)
      if (read.kind !== "read") throw new Error(read.reason)
      return { read, measure: read.blocks[0]!.continuations.find((entry) => entry.slot.arm === arm(1, 2))!.measures!.toolSteps }
    }
    // A 13th tool step of the capped turn, recorded consistently in both files after the sibling turn started: the next
    // step of the turn's own session, issued and settled in the journal under the turn's own attempt.
    const extraRow = { ...cappedRow, physicalId: "request-extra", step: 14 }
    await writeFile(journalFile, `${journalText}${JSON.stringify(extraRow)}\n${JSON.stringify({ type: "settled", physicalId: "request-extra", settlement: { kind: "usage", tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } } })}\n`)
    const extraEvent = { ...cappedLast, request: "request-extra", step: 14, at: lastAt + 10, respondedAt: lastAt + 11, settledAt: lastAt + 15 }
    await writeFile(eventsFile, `${written.join("")}${JSON.stringify(extraEvent)}\n`)
    const breached = await toolStepsOfArm()
    expect(breached.measure).toEqual({ kind: "measured", value: { most: 13, cap: 12, overCap: [{ turn: capped, steps: 13 }] } })
    const breachedPrecision = await readVariantPrecision(breached.read)
    const breachText = renderVariantReport(breached.read, breachedPrecision, evaluatePromotion(breached.read, breachedPrecision))
    expect(breachText).toContain(`work: most tool steps in one turn 13; PAST THE 12-STEP CAP (D5b): turn \`${capped}\` forwarded 13;`)
    // The same forward in the relay's events alone, with no journal row: the cap is unverified, not passed.
    await writeFile(journalFile, journalText)
    const unjournaled = await toolStepsOfArm()
    expect(unjournaled.measure).toEqual({ kind: "missing", reason: `the relay forwarded \`request-extra\` for turn \`${capped}\`, which the journal does not hold as issued in this phase` })
    // A sibling's step claimed for the capped turn: its session is the sibling's, then (given the turn's session) its
    // step is one the turn already forwarded. Either contradiction leaves the cap unverified.
    const claimed = (change: Partial<Event>) => written.map((line, index) => (index === sibling ? `${JSON.stringify({ ...parsedEvents[index], attempt: capped, ...change })}\n` : line)).join("")
    await writeFile(eventsFile, claimed({}))
    expect((await toolStepsOfArm()).measure).toEqual({ kind: "missing", reason: `journal row \`${parsedEvents[sibling]!.request}\` was forwarded for another session than its turn \`${capped}\`'s first request` })
    await writeFile(eventsFile, claimed({ session: cappedLast.session }))
    expect((await toolStepsOfArm()).measure).toEqual({ kind: "missing", reason: `turn \`${capped}\` forwarded step ${parsedEvents[sibling]!.step} twice` })
    // A re-send must re-send its journal parent's step, in its own turn: block 3's prefix chain re-sends step 5 as step 6.
    const resend = parsedEvents.findIndex((event) => event.retryOf !== undefined && event.step! >= 3)
    expect(resend).toBeGreaterThanOrEqual(0)
    await writeFile(eventsFile, written.map((line, index) => (index === resend ? `${JSON.stringify({ ...parsedEvents[index], retryOf: parsedEvents[index]!.retryOf! - 1 })}\n` : line)).join(""))
    const misparented = await readVariantBundle(root)
    if (misparented.kind !== "read") throw new Error(misparented.reason)
    const resendPhase = misparented.blocks.flatMap((block) => [block.prefix.toolSteps, ...block.continuations.flatMap((entry) => (entry.measures === undefined ? [] : [entry.measures.toolSteps]))])
    expect(resendPhase.some((measure) => measure.kind === "missing" && measure.reason.startsWith(`the re-send \`${parsedEvents[resend]!.request}\` does not re-send a step of its own turn`))).toBe(true)
    await writeFile(eventsFile, written.join(""))
    expect((await toolStepsOfArm()).measure).toEqual({ kind: "measured", value: { most: 12, cap: 12, overCap: [] } })
    for (const measure of [timedOne.prefix.timings, ...timedOne.continuations.map((entry) => entry.measures!.timings), timed.blocks[2]!.prefix.timings]) {
      if (measure.kind !== "measured") throw new Error(JSON.stringify(measure))
      expect(measure.value.longestAttemptMs).toBeGreaterThanOrEqual(measure.value.longestRequestMs)
      expect(measure.value.longestRequestMs).toBeGreaterThanOrEqual(0)
    }
    // A forwarded request missing from the file, a repeated one, or a malformed line makes the timings missing.
    const firstForwarded = written.findIndex((line) => (JSON.parse(line) as { outcome: string }).outcome === "forwarded")
    /**
     * The written events with the first re-send (block 1's prefix, a step of its attempt) naming as its attempt
     * another attempt's first request in the same prefix: a real first request, of another turn.
     */
    const stepNamingOtherAttempt = () => {
      const parsed = written.map((line) => JSON.parse(line) as { outcome: string; step?: number; attempt?: string; request?: string })
      const resend = parsed.findIndex((event) => event.outcome === "forwarded" && (event.step ?? 1) > 1)
      const other = parsed.find((event, index) => index < resend + 5 && event.outcome === "forwarded" && event.step === 1 && event.attempt !== parsed[resend]!.attempt)
      if (other === undefined) throw new Error("no other attempt in the prefix")
      return written.map((line, index) => (index === resend ? `${JSON.stringify({ ...parsed[resend], attempt: other.request })}\n` : line))
    }
    /** The written events with block 1's prefix's first forwarded event changed by `change`. */
    const rewrite = (change: (event: { at: number; step: number; [key: string]: unknown }) => Record<string, unknown>) =>
      written.map((line, index) => (index === firstForwarded ? `${JSON.stringify(change(JSON.parse(line)))}\n` : line))
    const firstToolStep = written.findIndex((line) => {
      const event = JSON.parse(line) as { outcome: string; step?: number; retryOf?: number }
      return event.outcome === "forwarded" && (event.step ?? 1) > 1 && event.retryOf === undefined
    })
    const cases: [string[], string][] = [
      [written.filter((_, index) => index !== firstForwarded), "has no relay event"],
      [[...written, written[firstForwarded]!], "repeats journal request"],
      [[...written, "{not json\n"], "is not JSON"],
      [rewrite((event) => ({ ...event, settledAt: event.at - 1 })), "records times out of order"],
      [rewrite((event) => ({ ...event, respondedAt: event.at - 1 })), "records times out of order"],
      [rewrite((event) => ({ ...event, respondedAt: "late" })), "without its journal id, attempt, session, step or times"],
      [rewrite((event) => ({ ...event, step: event.step + 1 })), "disagrees with it on its step, its re-send or its attempt"],
      // A first request cannot re-send a step; a tool step marked as a re-send disagrees with its journal row.
      [rewrite((event) => ({ ...event, retryOf: 1 })), "without its journal id, attempt, session, step or times"],
      [
        written.map((line, index) => (index === firstToolStep ? `${JSON.stringify({ ...JSON.parse(line), retryOf: 1 })}\n` : line)),
        "disagrees with it on its step, its re-send or its attempt",
      ],
      [rewrite((event) => ({ ...event, attempt: "request-9999" })), "disagrees with it on its step, its re-send or its attempt"],
      [rewrite((event) => ({ ...event, respondedAt: event.at + 3, settledAt: event.at + 1 })), "records times out of order"],
      [stepNamingOtherAttempt(), "disagrees with it on its step, its re-send or its attempt"],
      [rewrite((event) => ({ ...event, session: undefined })), "without its journal id, attempt, session, step or times"],
      [rewrite((event) => ({ ...event, servedBy: "" })), "without its journal id, attempt, session, step or times"],
      [rewrite((event) => ({ ...event, servedBy: "(unnamed)" })), "without its journal id, attempt, session, step or times"],
      [rewrite((event) => ({ ...event, servedBy: " Backend-A" })), "without its journal id, attempt, session, step or times"],
      [rewrite((event) => ({ ...event, servedBy: "x".repeat(201) })), "without its journal id, attempt, session, step or times"],
    ]
    for (const [lines, reason] of cases) {
      await writeFile(eventsFile, lines.join(""))
      const broken = await readVariantBundle(root)
      if (broken.kind !== "read") throw new Error(broken.reason)
      const all = [broken.blocks[0]!.prefix.timings, ...broken.blocks[0]!.continuations.map((entry) => entry.measures!.timings)]
      expect(all.some((measure) => measure.kind === "missing" && measure.reason.includes(reason)), reason).toBe(true)
      expect(all.every((measure) => measure.kind !== "measured" || reason === "has no relay event" || reason.startsWith("disagrees")), reason).toBe(true)
    }
  })
})
