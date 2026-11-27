/**
 * PROTOCOL-mad-debate-variants v3, D9, in the journal: a journal opened
 * with `protocolV3` settles every listed pre-body status as a known zero marked
 * with it, holds chains up to five re-sends deep whose last request stays a known
 * zero, and latches the halt only at the third request settled unknown. Versions
 * 1 and 2 keep their rules. Fakes only: the journal is driven through its own
 * admission handle, and replay reads hand-written files.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { emptyTokenUsage } from "../core/domain/run-record.ts"
import type { AdmissionSettlement } from "../core/ports/admission.ts"
import {
  acquireLock,
  JOURNAL_FILE,
  MAX_V3_RESENDS,
  openJournal,
  replayPersistedJournal,
  V3_UNKNOWNS_TO_HALT,
  variantJournalPolicy,
  type JournalPolicy,
  type PairedJournal,
} from "./journal.ts"
import { PROTOCOL_V3_RESEND_STATUSES } from "./request-meter.ts"
import { VARIANT_V3_TOOL_STEPS } from "./variants.ts"

const scratch: string[] = []
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true })
})

const now = () => "2026-11-20T00:00:00.000Z"
const V3: JournalPolicy = { rateLimitRetry: true, protocolV3: true }
const V2: JournalPolicy = { rateLimitRetry: true }
const binding = { block: 1, phase: "prefix" as const, runId: () => "run-1" }
const marked = (status: number): AdmissionSettlement => ({ kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status } })
const unknown = (why: string): AdmissionSettlement => ({ kind: "unknown", why })

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mad-v3-journal-"))
  scratch.push(dir)
  return dir
}

async function journalIn(policy: JournalPolicy, root?: string): Promise<{ root: string; journal: PairedJournal }> {
  const dir = root ?? (await tempDir())
  const lock = await acquireLock(dir, now())
  if (!lock.ok) throw new Error(lock.reason)
  const opened = await openJournal(dir, lock.lock, now, undefined, "tokens", "debate-variants", undefined, policy)
  if (!opened.ok) {
    await lock.lock.release()
    throw new Error(opened.reason)
  }
  return { root: dir, journal: opened.journal }
}

async function admitted(journal: PairedJournal, attempt: number) {
  const decision = await journal.admission(binding).admit({ stage: "discover", slot: "discovery-2", attempt })
  if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
  return { settle: decision.settle, turn: decision.turn }
}

describe("a metered attempt names its first physical request", () => {
  test("the turn's physicalId is the attempt's first request in the journal", async () => {
    const { journal } = await journalIn(V3)
    const first = await admitted(journal, 1)
    const second = await admitted(journal, 2)
    const ids = journal.bill().requests.map((request) => request.physicalId)
    expect([first.turn.physicalId, second.turn.physicalId]).toEqual(ids)
    // A step's decision names the step's own row.
    await first.turn.settleFirst(marked(503))
    const resend = await first.turn.admitStep({ retryOf: 1 })
    const tool = await second.turn.admitStep()
    if (!resend.ok || !tool.ok) throw new Error("not admitted")
    const rows = journal.bill().requests
    expect([resend.physicalId, tool.physicalId]).toEqual([rows[2]!.physicalId, rows[3]!.physicalId])
    expect(rows[2]!.retryOf).toBe(first.turn.physicalId)
    await journal.close()
  })
})

describe("variantJournalPolicy", () => {
  test("version 1 accepts no re-send, version 2 its 429s, version 3 every listed status with containment, and any other version none", () => {
    expect([1, 2, 3, 4].map((version) => variantJournalPolicy({ version }))).toEqual([{}, V2, V3, {}])
  })
})

describe("the journal under protocol v3 (D9)", () => {
  test("every listed pre-body status is a known zero marked with it, and none latches the halt; under v2 a 503 mark is unknown and latches it", async () => {
    const { journal } = await journalIn(V3)
    for (const [index, status] of PROTOCOL_V3_RESEND_STATUSES.entries()) {
      const { settle } = await admitted(journal, index + 1)
      await settle(marked(status))
    }
    const bill = journal.bill()
    expect(bill.halt).toBeNull()
    expect(bill.integrity).toEqual([])
    expect(bill.requests.map((request) => [request.state, request.rateLimited?.status])).toEqual(PROTOCOL_V3_RESEND_STATUSES.map((status) => ["usage", status]))
    await journal.close()

    const v2 = await journalIn(V2)
    await (await admitted(v2.journal, 1)).settle(marked(503))
    expect(v2.journal.bill().requests[0]).toMatchObject({ state: "unknown", why: "a settlement was marked with HTTP 503, which protocol v2 does not settle as a known zero" })
    expect(v2.journal.bill().halt).toContain("HTTP 503")
    await v2.journal.close()
  })

  test("a status v3 does not list (401) marked as a known zero is unknown", async () => {
    const { journal } = await journalIn(V3)
    await (await admitted(journal, 1)).settle(marked(401))
    expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: "a settlement was marked with HTTP 401, which protocol v3 does not settle as a known zero" })
    await journal.close()
  })

  test("a chain holds five re-sends; the fifth, answered 529, stays a known zero with no halt; a sixth is refused", async () => {
    const { root, journal } = await journalIn(V3)
    const { turn } = await admitted(journal, 1)
    await turn.settleFirst(marked(503))
    let parent = 1
    for (let resend = 1; resend <= MAX_V3_RESENDS; resend += 1) {
      const step = await turn.admitStep({ retryOf: parent })
      if (!step.ok) throw new Error(step.reason)
      await step.settle(marked(resend === MAX_V3_RESENDS ? 529 : 429))
      parent = step.step
    }
    const bill = journal.bill()
    expect(bill.halt).toBeNull()
    expect(bill.stop).toBeNull()
    expect(bill.requests.map((request) => [request.state, request.rateLimited?.status, request.retryOf])).toEqual([
      ["usage", 503, undefined],
      ["usage", 429, "request-1"],
      ["usage", 429, "request-2"],
      ["usage", 429, "request-3"],
      ["usage", 429, "request-4"],
      ["usage", 529, "request-5"],
    ])
    const sixth = await turn.admitStep({ retryOf: parent })
    expect(sixth.ok).toBe(false)
    expect(journal.bill().stop).toContain("is re-send number 5, and protocol v3 allows 5")
    await journal.close()
    // The file replays under v3, and not under v2 (a 503 is no known zero there).
    const replayed = await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", undefined, V3)
    expect(replayed.ok).toBe(true)
    if (replayed.ok) expect(replayed.bill.halt).toBeNull()
    const underV2 = await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", undefined, V2)
    expect(underV2.ok).toBe(false)
    if (!underV2.ok) expect(underV2.reason).toContain("for HTTP 503, which protocol v2 does not")
  })

  test("two requests settled unknown latch no halt; the third does, naming its count; under v2 the first does", async () => {
    const { root, journal } = await journalIn(V3)
    for (const attempt of [1, 2]) await (await admitted(journal, attempt)).settle(unknown(`stream broke ${attempt}`))
    expect(journal.bill().halt).toBeNull()
    expect(journal.bill().requests.map((request) => request.state)).toEqual(["unknown", "unknown"])
    // Admission goes on after a contained unknown.
    const third = await admitted(journal, 3)
    await third.settle(unknown("stream broke 3"))
    expect(journal.bill().halt).toContain("billed an UNKNOWN amount: stream broke 3; it is request number 3 the journal settled unknown, and protocol v3 halts at 3")
    const refused = await journal.admission(binding).admit({ stage: "discover", slot: "discovery-2", attempt: 4 })
    expect(refused.ok).toBe(false)
    await journal.close()
    expect(V3_UNKNOWNS_TO_HALT).toBe(3)

    const v2 = await journalIn(V2)
    await (await admitted(v2.journal, 1)).settle(unknown("stream broke"))
    expect(v2.journal.bill().halt).toContain("billed an UNKNOWN amount: stream broke")
    expect(v2.journal.bill().halt).not.toContain("request number")
    await v2.journal.close()
    // Replayed under v3, the file's three unknowns latch the halt again.
    const replayed = await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", undefined, V3)
    if (!replayed.ok) throw new Error(replayed.reason)
    expect(replayed.bill.halt).toContain("request number 3")
  })

  test("the count of unknowns survives a reopen: two before, one after, and the halt latches", async () => {
    const first = await journalIn(V3)
    for (const attempt of [1, 2]) await (await admitted(first.journal, attempt)).settle(unknown(`lost ${attempt}`))
    await first.journal.close()
    const again = await journalIn(V3, first.root)
    expect(again.journal.bill().halt).toBeNull()
    await (await admitted(again.journal, 3)).settle(unknown("lost 3"))
    expect(again.journal.bill().halt).toContain("request number 3")
    await again.journal.close()
  })

  test("on replay under v3: a five-deep chain ending in a known zero reads; a sixth re-send, an unlisted status or a mark that is no status does not", async () => {
    const issued = (id: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "issued", physicalId: id, category: "blocks", block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, runId: "run-1", scope: "debate-variants", ...extra })
    const settled = (id: string, status: unknown) => JSON.stringify({ type: "settled", physicalId: id, settlement: { kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status } } })
    const chain = (depth: number, last: unknown = 503) =>
      Array.from({ length: depth + 1 }, (_, index) => [
        issued(`request-${index + 1}`, index === 0 ? {} : { step: index + 1, retryOf: `request-${index}` }),
        settled(`request-${index + 1}`, index === depth ? last : 429),
      ]).flat()
    const replay = async (rows: string[], policy: JournalPolicy) => {
      const file = join(await tempDir(), JOURNAL_FILE)
      await writeFile(file, `${rows.join("\n")}\n`)
      return replayPersistedJournal(file, "tokens", "debate-variants", undefined, policy)
    }
    const five = await replay(chain(5), V3)
    expect(five.ok).toBe(true)
    if (five.ok) expect(five.bill.requests.every((request) => request.state === "usage")).toBe(true)
    const v2 = await replay(chain(5, 429), V2)
    expect(v2.ok).toBe(false)
    if (!v2.ok) expect(v2.reason).toContain("re-send number 3, rate-limited, and protocol v2 settles a 429 to it `unknown`")
    const six = await replay(chain(6), V3)
    expect(six.ok).toBe(false)
    if (!six.ok) expect(six.reason).toContain("its re-send number 6, past the 5 protocol v3 allows")
    const unlisted = await replay(chain(1, 401), V3)
    expect(unlisted.ok).toBe(false)
    if (!unlisted.ok) expect(unlisted.reason).toContain("for HTTP 401, which protocol v3 does not")
    for (const status of [600, 418]) {
      const outside = await replay(chain(0, status), V3)
      expect(outside.ok, String(status)).toBe(false)
      if (!outside.ok) expect(outside.reason, String(status)).toContain(`for HTTP ${status}, which protocol v3 does not`)
    }
    // A mark whose status is not a whole number from 100 is no valid line, before any protocol reads it.
    for (const status of ["503", 503.5, 99]) {
      const malformed = await replay(chain(0, status), V3)
      expect(malformed.ok, String(status)).toBe(false)
      if (!malformed.ok) expect(malformed.reason, String(status)).not.toContain("which protocol v3 does not")
    }
  })

  test("protocolV3 without rateLimitRetry is refused, on open and on replay", async () => {
    const dir = await tempDir()
    const lock = await acquireLock(dir, now())
    if (!lock.ok) throw new Error(lock.reason)
    const opened = await openJournal(dir, lock.lock, now, undefined, "tokens", "debate-variants", undefined, { protocolV3: true })
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.reason).toContain("a protocol v3 journal policy must also accept rate-limit retries")
    await lock.lock.release()
    const replayed = await replayPersistedJournal(join(dir, JOURNAL_FILE), "tokens", "debate-variants", undefined, { protocolV3: true })
    expect(replayed.ok).toBe(false)
  })
})

describe("the tool-step cap under protocol v3 (D5b)", () => {
  const usage = (input: number): AdmissionSettlement => ({ kind: "usage", tokens: { ...emptyTokenUsage(), input } })

  test("an attempt forwards twelve tool steps; the thirteenth is refused as step-cap and recorded; re-sends are not counted", async () => {
    const { root, journal } = await journalIn(V3)
    const { turn } = await admitted(journal, 1)
    await turn.settleFirst(usage(1))
    for (let step = 1; step <= VARIANT_V3_TOOL_STEPS; step += 1) {
      const decision = await turn.admitStep()
      if (!decision.ok) throw new Error(decision.reason)
      // A rate-limited sixth step and its re-send: the re-send is no tool step.
      if (step === 6) {
        await decision.settle(marked(503))
        const resend = await turn.admitStep({ retryOf: decision.step })
        if (!resend.ok) throw new Error(resend.reason)
        await resend.settle(usage(1))
      } else {
        await decision.settle(usage(1))
      }
    }
    const thirteenth = await turn.admitStep()
    expect(thirteenth).toEqual({ ok: false, cause: "step-cap", reason: expect.stringContaining("tool step 13 of this attempt is past the 12 tool steps protocol v3 forwards") })
    const bill = journal.bill()
    expect(bill.refused).toEqual([expect.objectContaining({ block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, cause: "step-cap" })])
    expect(bill.halt).toBeNull()
    expect(bill.stop).toBeNull()
    // Fourteen requests went out: the first, twelve tool steps and one re-send.
    expect(bill.requests).toHaveLength(14)
    await journal.close()
    // On replay the re-send is no tool step either: twelve tool steps and a re-send read.
    const replayed = await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", undefined, V3)
    expect(replayed.ok).toBe(true)
  })

  test("two concurrent asks for the twelfth tool step: one is admitted and the other stopped by the cap", async () => {
    const { journal } = await journalIn(V3)
    const { turn } = await admitted(journal, 1)
    await turn.settleFirst(usage(1))
    for (let step = 1; step < VARIANT_V3_TOOL_STEPS; step += 1) {
      const decision = await turn.admitStep()
      if (!decision.ok) throw new Error(decision.reason)
      await decision.settle(usage(1))
    }
    const both = await Promise.all([turn.admitStep(), turn.admitStep()])
    expect(both.map((decision) => (decision.ok ? "ok" : decision.cause))).toEqual(["ok", "step-cap"])
    await journal.close()
  })

  test("under v2 no step cap applies: a fourteenth step is admitted", async () => {
    const { journal } = await journalIn(V2)
    const { turn } = await admitted(journal, 1)
    await turn.settleFirst(usage(1))
    for (let step = 1; step <= 14; step += 1) {
      const decision = await turn.admitStep()
      if (!decision.ok) throw new Error(decision.reason)
      await decision.settle(usage(1))
    }
    expect(journal.bill().refused).toEqual([])
    await journal.close()
  })

  test("turns of one stage and slot that share an attempt number and overlap are capped apart live, and their journal replays", async () => {
    // Debate-variants run 4's shape (block 2, references judge, discovery-3): a second turn starts while the first is
    // open, both journaled as attempt 1, and the first turn's later steps follow the second's start.
    const { root, journal } = await journalIn(V3)
    const one = await admitted(journal, 1)
    await one.turn.settleFirst(usage(1))
    const stepOf = async (turn: (typeof one)["turn"]) => {
      const decision = await turn.admitStep()
      if (!decision.ok) throw new Error(decision.reason)
      await decision.settle(usage(1))
    }
    for (let step = 0; step < 7; step += 1) await stepOf(one.turn)
    const two = await admitted(journal, 1)
    await two.turn.settleFirst(usage(1))
    for (let step = 0; step < VARIANT_V3_TOOL_STEPS; step += 1) {
      await stepOf(two.turn)
      if (step < 5) await stepOf(one.turn)
    }
    // Each turn reached the cap on its own; together they forwarded 24 tool steps under one attempt number.
    for (const { turn } of [one, two]) expect(await turn.admitStep()).toMatchObject({ ok: false, cause: "step-cap" })
    expect(journal.bill().requests).toHaveLength(2 + 2 * VARIANT_V3_TOOL_STEPS)
    await journal.close()
    expect((await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", undefined, V3)).ok).toBe(true)
  })

  test("on replay no tool-step count is asserted: thirteen steps under one attempt number read under v3 and v2", async () => {
    // An issued line does not name its turn, so the journal cannot tell one turn's thirteenth step from two turns'
    // steps; the relay's events are where the cap is checked (ablation/variant-read.ts).
    const rows = [
      JSON.stringify({ type: "issued", physicalId: "request-1", category: "blocks", block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, runId: "run-1", scope: "debate-variants" }),
      JSON.stringify({ type: "settled", physicalId: "request-1", settlement: usage(1) }),
      ...Array.from({ length: 13 }, (_, index) => [
        JSON.stringify({ type: "issued", physicalId: `request-${index + 2}`, category: "blocks", block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, step: index + 2, runId: "run-1", scope: "debate-variants" }),
        JSON.stringify({ type: "settled", physicalId: `request-${index + 2}`, settlement: usage(1) }),
      ]).flat(),
    ]
    const file = join(await tempDir(), JOURNAL_FILE)
    await writeFile(file, `${rows.join("\n")}\n`)
    expect((await replayPersistedJournal(file, "tokens", "debate-variants", undefined, V3)).ok).toBe(true)
    expect((await replayPersistedJournal(file, "tokens", "debate-variants", undefined, V2)).ok).toBe(true)
  })
})
