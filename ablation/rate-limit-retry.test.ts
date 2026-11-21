/**
 * PROTOCOL-mad-debate-variants v2, D9 — the relay's and the journal's
 * handling of a provider's HTTP 429, over fakes only: a local fake upstream, a
 * fake admission handle or a real debate-variants journal in a temporary
 * directory, and an injected sleep, so no wait is real and nothing is billed.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { emptyTokenUsage } from "../core/domain/run-record.ts"
import type { AdmissionSettlement, AdmittedTurn, StepDecision, StepRetry } from "../core/ports/admission.ts"
import { stageGatedTurn } from "../core/stages/settlement.ts"
import { acquireLock, JOURNAL_FILE, openJournal, RATE_LIMITED_UNKNOWN, replayPersistedJournal, type PairedJournal } from "./journal.ts"
import {
  httpDate,
  IN_BODY_RATE_LIMIT,
  namedWaitMs,
  OVERSIZED_STREAM_EVENT,
  PROTOCOL_V2_RATE_LIMIT_RETRY,
  StreamEventReader,
  startRequestMeter,
  type RateLimitRetryPolicy,
  type RequestMeter,
} from "./request-meter.ts"

const CREDENTIAL = "sk-test-relay-credential-0123456789"

/** One scripted upstream answer: a 429 (with optional headers), or a streamed success with usage. */
type Answer = { status: 429; headers?: Record<string, string> } | { status: 200; inStreamRateLimit?: true; jsonRateLimit?: true }

function fakeUpstream(script: Answer[]) {
  const bodies: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      bodies.push(await request.text())
      const answer = script.shift() ?? { status: 200 }
      if (answer.status === 429) return Response.json({ error: { message: "rate-limited upstream" } }, { status: 429, headers: answer.headers ?? {} })
      const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
      if (answer.jsonRateLimit === true) return Response.json({ error: { code: 429, message: "rate-limited" }, usage })
      if (answer.inStreamRateLimit === true) {
        return new Response(
          `data: ${JSON.stringify({ choices: [], usage })}\n\ndata: ${JSON.stringify({ error: { code: 429, metadata: { error_type: "rate_limit_exceeded" } } })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        )
      }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, bodies, stop: () => server.stop(true) }
}

/** An admission handle that records what the relay asked of it. */
function fakeTurn(refuse?: (retry: StepRetry | undefined) => string | null) {
  const first: AdmissionSettlement[] = []
  const steps: { retry: StepRetry | undefined; settlements: AdmissionSettlement[] }[] = []
  const turn: AdmittedTurn = {
    async admitStep(retry?: StepRetry): Promise<StepDecision> {
      const reason = refuse?.(retry) ?? null
      if (reason !== null) return { ok: false, cause: "budget", reason }
      const entry = { retry, settlements: [] as AdmissionSettlement[] }
      steps.push(entry)
      return { ok: true, step: steps.length + 1, settle: async (settlement) => void entry.settlements.push(settlement) }
    },
    async settleFirst(settlement) {
      first.push(settlement)
    },
  }
  return { turn, first, steps }
}

/** A sleep that records each wait and resolves at once. */
function recordedSleep() {
  const waits: number[] = []
  return { waits, sleep: async (ms: number) => void waits.push(ms) }
}

const cleanups: (() => unknown)[] = []
const scratch: string[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  while (scratch.length > 0) await rm(scratch.pop()!, { recursive: true, force: true })
})

function relay(upstream: { url: string; stop: () => unknown }, policy?: RateLimitRetryPolicy): RequestMeter {
  const meter = startRequestMeter({ upstream: upstream.url, credential: CREDENTIAL, closeWaitMs: 2_000, ...(policy === undefined ? {} : { rateLimitRetry: policy }) })
  cleanups.push(() => upstream.stop())
  cleanups.push(() => meter.stop())
  return meter
}

const BODY = JSON.stringify({ model: "nvidia/m1:free", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "x" }] })

function hostRequest(meter: RequestMeter, session: string): Promise<Response> {
  return fetch(`${meter.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": session, "X-Session-Id": session },
    body: BODY,
  })
}

const zero: AdmissionSettlement = { kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status: 429 } }

describe("namedWaitMs", () => {
  const now = 1_800_000_000_000
  test("Retry-After in seconds or as a date, X-RateLimit-Reset as epoch milliseconds, epoch seconds or seconds to wait", () => {
    expect(namedWaitMs(new Headers({ "retry-after": "7" }), now)).toBe(7_000)
    expect(namedWaitMs(new Headers({ "retry-after": new Date(now + 4_000).toUTCString() }), now)).toBe(4_000)
    expect(namedWaitMs(new Headers({ "x-ratelimit-reset": String(now + 2_500) }), now)).toBe(2_500)
    expect(namedWaitMs(new Headers({ "x-ratelimit-reset": String(now / 1000 + 3) }), now)).toBe(3_000)
    expect(namedWaitMs(new Headers({ "x-ratelimit-reset": "5" }), now)).toBe(5_000)
    expect(namedWaitMs(new Headers({ "x-ratelimit-reset": String(now - 9_000) }), now)).toBe(0)
    expect(namedWaitMs(new Headers({ "retry-after": "7", "x-ratelimit-reset": "5" }), now)).toBe(7_000)
    expect(namedWaitMs(new Headers({ "retry-after": "soon" }), now)).toBeNull()
    // A malformed Retry-After names no wait, so the reset header, or the default, decides.
    expect(namedWaitMs(new Headers({ "retry-after": "-1", "x-ratelimit-reset": "25" }), now)).toBe(25_000)
    expect(namedWaitMs(new Headers({ "retry-after": "1.5" }), now)).toBeNull()
    expect(namedWaitMs(new Headers({ "retry-after": "2026-11-20" }), now)).toBeNull()
  })

  test("Retry-After accepts each of RFC 9110's three HTTP-date formats, in UTC, and nothing looser", () => {
    // RFC 9110 section 5.6.7's three examples, read 37 seconds before their timestamp.
    const before = Date.UTC(1994, 10, 6, 8, 49, 0)
    for (const form of ["Sun, 06 Nov 1994 08:49:37 GMT", "Sunday, 06-Nov-94 08:49:37 GMT", "Sun Nov  6 08:49:37 1994"]) {
      expect(namedWaitMs(new Headers({ "retry-after": form, "x-ratelimit-reset": "25" }), before), form).toBe(37_000)
      expect(httpDate(form, before), form).toBe(Date.UTC(1994, 10, 6, 8, 49, 37))
    }
    // A two-digit year more than 50 years ahead is the most recent past year with those digits.
    expect(httpDate("Sunday, 06-Nov-94 08:49:37 GMT", Date.UTC(2026, 0, 1))).toBe(Date.UTC(1994, 10, 6, 8, 49, 37))
    expect(httpDate("Thursday, 01-Jan-26 00:00:10 GMT", Date.UTC(2026, 0, 1))).toBe(Date.UTC(2026, 0, 1, 0, 0, 10))
    for (const bad of ["Sun, 31 Feb 1994 08:49:37 GMT", "Sun, 06 Nov 1994 08:49:37 PST", "Sunday, 06 Nov 1994 08:49:37 GMT", "Sun Nov 6 08:49:37 1994", "Nov 6 1994"]) {
      expect(httpDate(bad, before), bad).toBeNull()
      expect(namedWaitMs(new Headers({ "retry-after": bad, "x-ratelimit-reset": "25" }), before), bad).toBe(25_000)
    }
    expect(namedWaitMs(new Headers(), now)).toBeNull()
  })

  test("protocol v2's rule is three re-sends at 10, 30 and 60 seconds, capped at 120", () => {
    expect(PROTOCOL_V2_RATE_LIMIT_RETRY).toMatchObject({ delaysMs: [10_000, 30_000, 60_000], capMs: 120_000 })
  })
})

describe("StreamEventReader (protocol v2, D9)", () => {
  const read = (chunks: string[], limit?: number) => {
    const reader = new StreamEventReader(limit)
    for (const chunk of chunks) reader.push(chunk)
    return reader
  }
  const limited = `{"error":{"code":429}}`

  test("an event is read at its blank line, under LF, CR or CRLF framing, a CRLF split across chunks included", () => {
    for (const end of ["\n", "\r", "\r\n"]) {
      const open = read([`data: ${limited}${end}`])
      expect(open.rateLimited, JSON.stringify(end)).toBe(false)
      open.push(end)
      expect(open.rateLimited, JSON.stringify(end)).toBe(true)
      expect(read([`data: {"error":${end}data: {"code":429}}${end}${end}`]).rateLimited, JSON.stringify(end)).toBe(true)
    }
    // CR then LF in the next chunk is one line end, not a blank line: the event is still whole.
    const split = read([`data: {"error":\r`, `\ndata: {"code":429}}\r`, `\n\r\n`])
    expect(split.rateLimited).toBe(true)
    const notYet = read([`data: {"error":\r`, `\ndata: {"code":429}}\r`, `\n`])
    expect(notYet.rateLimited).toBe(false)
  })

  test("the event's data is read whole: a nested rate-limit object, comments, other fields, `data:` without a space and non-JSON data", () => {
    expect(read([`data: {"metadata":\ndata: ${limited}\ndata: }\n\n`]).rateLimited).toBe(false)
    expect(read([`: keep-alive\nevent: error\nid: 7\ndata:${limited}\n\n`]).rateLimited).toBe(true)
    expect(read([`data: not json\n\ndata: [DONE]\n\n`]).rateLimited).toBe(false)
    expect(read([`data: ${JSON.stringify({ error: { code: 500 } })}\n\n`]).rateLimited).toBe(false)
  })

  test("usage is read from whole events under any framing, the last figure kept; an event naming usage that is not JSON makes it unusable", () => {
    const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
    for (const end of ["\n", "\r", "\r\n"]) {
      const reader = read([`data: {"choices":[]}${end}${end}data: {"choices":[],${end}data: "usage":${JSON.stringify(usage)}}${end}${end}data: [DONE]${end}${end}`])
      reader.end()
      expect(reader.usage, JSON.stringify(end)).toMatchObject({ input: 100, output: 7 })
      expect(reader.unusable, JSON.stringify(end)).toBeNull()
    }
    const broken = read([`data: {"usage": nope}\n\n`])
    expect(broken.unusable).toContain("was not JSON")
  })

  test("it reads in one forward pass: four megabytes of short LF-framed events in one chunk take well under a second", () => {
    const chunk = ": keep-alive\n\n".repeat(300_000)
    const began = performance.now()
    const reader = read([chunk])
    expect(performance.now() - began).toBeLessThan(1_000)
    expect(reader.oversized).toBe(false)
  })

  test("an event the stream did not end is read at end(); one past the limit is oversized and nothing more is read", () => {
    const tail = read([`data: ${limited}`])
    expect(tail.rateLimited).toBe(false)
    tail.end()
    expect(tail.rateLimited).toBe(true)
    // The limit is per event: many small events pass, one large event does not.
    const many = read(Array.from({ length: 50 }, () => `data: {"n":1}\n\n`), 32)
    expect(many.oversized).toBe(false)
    const large = read([`data: {"pad":"${"x".repeat(40)}"}\n`, `data: {"code":429}}\n\n`], 32)
    expect(large.oversized).toBe(true)
    expect(large.rateLimited).toBe(false)
    // An unterminated line counts toward the limit too.
    expect(read(["data: ", "x".repeat(40)], 32).oversized).toBe(true)
  })

  test("once the figure is unknown it reads nothing more: no buffer grows, and later events change nothing", () => {
    const over = read(["data: ", "x".repeat(40)], 32)
    over.push("y".repeat(10_000))
    over.push(`\n\ndata: {"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n`)
    over.end()
    expect([over.oversized, over.rateLimited, over.usage]).toEqual([true, false, null])
    expect((over as unknown as { line: string }).line).toBe("")
    const limitedFirst = read([`data: ${limited}\n\n`, `${"z".repeat(10_000)}\n`, "z".repeat(10_000)], 32)
    expect([limitedFirst.rateLimited, limitedFirst.oversized]).toEqual([true, false])
  })
})

describe("the relay under protocol v2's rate-limit rule (fake upstream, fake admission)", () => {
  test("a pre-body 429 settles zero, the same body is re-sent after the default wait as a retry step, and the host sees only the success", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { waits, sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake = fakeTurn()
    const session = meter.open("ses-1", fake.turn)
    const response = await hostRequest(meter, "ses-1")
    expect(response.status).toBe(200)
    await response.text()
    const usage = await session.close()
    expect(fake.first).toEqual([zero])
    expect(fake.steps.map((step) => step.retry)).toEqual([{ retryOf: 1 }])
    expect(fake.steps[0]!.settlements).toEqual([{ kind: "usage", tokens: { input: 100, output: 7, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }])
    expect(waits).toEqual([10_000])
    expect(upstream.bodies).toEqual([BODY, BODY])
    expect(usage).toEqual({ kind: "usage", tokens: { input: 100, output: 7, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, physicalRequests: 2 })
    expect(meter.events().map((event) => [event.outcome, event.step, event.status, event.retryOf, event.waitPlannedMs, event.waitOutcome])).toEqual([
      ["forwarded", 1, 429, undefined, 10_000, "completed"],
      ["forwarded", 2, 200, 1, undefined, undefined],
    ])
  })

  test("a named wait is honoured and capped at 120 seconds; the defaults run 10, 30, 60; a fourth 429 settles unknown and reaches the host", async () => {
    const upstream = fakeUpstream([{ status: 429, headers: { "retry-after": "3" } }, { status: 429, headers: { "retry-after": "900" } }, { status: 429 }, { status: 429 }])
    const { waits, sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake = fakeTurn()
    const session = meter.open("ses-2", fake.turn)
    const response = await hostRequest(meter, "ses-2")
    expect(response.status).toBe(429)
    await response.text()
    await session.close()
    expect(waits).toEqual([3_000, 120_000, 60_000])
    expect(fake.first).toEqual([zero])
    expect(fake.steps.map((step) => step.retry)).toEqual([{ retryOf: 1 }, { retryOf: 2 }, { retryOf: 3 }])
    expect(fake.steps.map((step) => step.settlements)).toEqual([[zero], [zero], [{ kind: "unknown", why: RATE_LIMITED_UNKNOWN }]])
    expect(upstream.bodies.length).toBe(4)
  })

  test("without the option a 429 settles unknown and nothing is re-sent, as under protocol v1", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const meter = relay(upstream)
    const fake = fakeTurn()
    const session = meter.open("ses-3", fake.turn)
    const response = await hostRequest(meter, "ses-3")
    expect(response.status).toBe(429)
    await response.text()
    await session.close()
    expect(fake.first).toEqual([{ kind: "unknown", why: RATE_LIMITED_UNKNOWN }])
    expect(fake.steps).toEqual([])
    expect(upstream.bodies.length).toBe(1)
  })

  test("a re-send the allowances refuse is not forwarded, and the host gets the relay's refusal", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake = fakeTurn(() => "the Blocks allowance is exhausted")
    const session = meter.open("ses-4", fake.turn)
    const response = await hostRequest(meter, "ses-4")
    expect(response.status).toBe(400)
    expect(await response.text()).toContain("the re-send of a rate-limited request was refused: the Blocks allowance is exhausted")
    await session.close()
    expect(fake.first).toEqual([zero])
    expect(upstream.bodies.length).toBe(1)
  })

  test("the stage's ledger gate is asked before a re-send, and passes the retry through", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake = fakeTurn()
    let allowed = false
    const gated = stageGatedTurn(fake.turn, () => allowed, "discover")!
    const session = meter.open("ses-5", gated)
    const refused = await hostRequest(meter, "ses-5")
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain("the run's own ledger refused a further discover request")
    await session.close()
    expect(fake.steps).toEqual([])
    allowed = true
    const again = fakeUpstream([{ status: 429 }])
    const meter2 = relay(again, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake2 = fakeTurn()
    const session2 = meter2.open("ses-6", stageGatedTurn(fake2.turn, () => true, "discover")!)
    const ok = await hostRequest(meter2, "ses-6")
    expect(ok.status).toBe(200)
    await ok.text()
    await session2.close()
    expect(fake2.steps.map((step) => step.retry)).toEqual([{ retryOf: 1 }])
  })

  test("an attempt that ends during the wait is not re-sent", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    let release!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    const meter = relay(upstream, {
      ...PROTOCOL_V2_RATE_LIMIT_RETRY,
      sleep: (_ms, signal) =>
        new Promise<void>((resolve) => {
          release()
          signal.addEventListener("abort", () => resolve())
        }),
    })
    const fake = fakeTurn()
    const session = meter.open("ses-7", fake.turn)
    const pending = hostRequest(meter, "ses-7")
    await waiting
    await session.close()
    const response = await pending
    expect(response.status).toBe(400)
    expect(await response.text()).toContain("its attempt ended while a rate-limited request waited to be re-sent")
    expect(fake.first).toEqual([zero])
    expect(fake.steps).toEqual([])
    expect(upstream.bodies.length).toBe(1)
  })
})

/** A promise and its resolver, for holding a fake at a chosen moment. */
function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

describe("the relay holds the attempt through a re-send chain (deferred fakes)", () => {
  test("while the 429's settlement is still being recorded, another request of the attempt is refused, and only the re-send follows the original upstream", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const held = deferred()
    const entered = deferred()
    const fake = fakeTurn()
    const turn: AdmittedTurn = {
      admitStep: (retry) => fake.turn.admitStep(retry),
      async settleFirst(settlement) {
        entered.resolve()
        await held.promise
        await fake.turn.settleFirst(settlement)
      },
    }
    const session = meter.open("ses-o", turn)
    const original = hostRequest(meter, "ses-o")
    await entered.promise
    const overlapping = await hostRequest(meter, "ses-o")
    expect(overlapping.status).toBe(400)
    expect(await overlapping.text()).toContain("another request of the same attempt is still open")
    held.resolve()
    const response = await original
    expect(response.status).toBe(200)
    await response.text()
    await session.close()
    expect(upstream.bodies.length).toBe(2)
  })

  test("an attempt closed while the 429 is being settled is not re-sent, and its next request is refused", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { waits, sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const held = deferred()
    const entered = deferred()
    const fake = fakeTurn()
    const session = meter.open("ses-c", {
      admitStep: (retry) => fake.turn.admitStep(retry),
      async settleFirst(settlement) {
        entered.resolve()
        await held.promise
        await fake.turn.settleFirst(settlement)
      },
    })
    const pending = hostRequest(meter, "ses-c")
    await entered.promise
    const closing = session.close()
    held.resolve()
    const response = await pending
    await closing
    expect(response.status).toBe(400)
    expect(await response.text()).toContain("its attempt ended before a rate-limited request was re-sent")
    expect(waits).toEqual([])
    expect(fake.steps).toEqual([])
    expect(upstream.bodies.length).toBe(1)
  })

  test("a host that abandons its request during the wait ends the chain: the wait is recorded as cut short and nothing is re-sent", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const sleeping = deferred()
    const meter = relay(upstream, {
      ...PROTOCOL_V2_RATE_LIMIT_RETRY,
      sleep: (_ms, signal) =>
        new Promise<void>((resolve) => {
          sleeping.resolve()
          signal.addEventListener("abort", () => resolve())
        }),
    })
    const fake = fakeTurn()
    const session = meter.open("ses-h", fake.turn)
    const host = new AbortController()
    const pending = fetch(`${meter.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": "ses-h", "X-Session-Id": "ses-h" },
      body: BODY,
      signal: host.signal,
    }).catch((error: unknown) => error)
    await sleeping.promise
    host.abort()
    await pending
    for (let i = 0; i < 50 && meter.events().find((event) => event.waitOutcome !== undefined) === undefined; i += 1) await Bun.sleep(10)
    await session.close()
    expect(meter.events()[0]).toMatchObject({ waitPlannedMs: 10_000, waitOutcome: "cancelled" })
    expect(fake.steps).toEqual([])
    expect(upstream.bodies.length).toBe(1)
  })

  test("a re-send admitted after its attempt closed is settled not-issued and not forwarded", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const asked = deferred()
    const release = deferred<StepDecision>()
    const settled: AdmissionSettlement[] = []
    const fake = fakeTurn()
    const session = meter.open("ses-a", {
      admitStep: () => {
        asked.resolve()
        return release.promise
      },
      settleFirst: (settlement) => fake.turn.settleFirst(settlement),
    })
    const pending = hostRequest(meter, "ses-a")
    await asked.promise
    const closing = session.close()
    release.resolve({ ok: true, step: 2, settle: async (settlement) => void settled.push(settlement) })
    const response = await pending
    await closing
    expect(response.status).toBe(400)
    expect(settled).toEqual([{ kind: "not-issued" }])
    expect(upstream.bodies.length).toBe(1)
  })

  test("a close queued just after the re-send's admission resolves cannot slip between the last check and the send: the re-send is aborted with its attempt, never billed as usage", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const asked = deferred()
    const release = deferred<StepDecision>()
    const settled: AdmissionSettlement[] = []
    const fake = fakeTurn()
    const session = meter.open("ses-q", {
      admitStep: () => {
        asked.resolve()
        return release.promise
      },
      settleFirst: (settlement) => fake.turn.settleFirst(settlement),
    })
    const pending = hostRequest(meter, "ses-q")
    await asked.promise
    release.resolve({ ok: true, step: 2, settle: async (settlement) => void settled.push(settlement) })
    let closing!: Promise<unknown>
    queueMicrotask(() => {
      closing = session.close()
    })
    const response = await pending.catch(() => null)
    await closing
    expect(response?.status).not.toBe(200)
    expect(settled.length).toBe(1)
    expect(settled[0]!.kind).not.toBe("usage")
  })

  test("a close queued before the admission resolves: the re-send is settled not-issued before close returns, and is never sent", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const asked = deferred()
    const release = deferred<StepDecision>()
    const settled: AdmissionSettlement[] = []
    const fake = fakeTurn()
    const session = meter.open("ses-p", {
      admitStep: () => {
        asked.resolve()
        return release.promise
      },
      settleFirst: (settlement) => fake.turn.settleFirst(settlement),
    })
    const pending = hostRequest(meter, "ses-p")
    await asked.promise
    const closing = session.close()
    release.resolve({ ok: true, step: 2, settle: async (settlement) => void settled.push(settlement) })
    await closing
    expect(settled).toEqual([{ kind: "not-issued" }])
    const response = await pending
    expect(response.status).toBe(400)
    expect(upstream.bodies.length).toBe(1)
  })

  test("a 429 whose body never finishes disposing is still recorded zero at once, and a close during the wait does not turn it unknown", async () => {
    let calls = 0
    const sleeping = deferred()
    const meter = startRequestMeter({
      upstream: "http://127.0.0.1:9/v1",
      credential: CREDENTIAL,
      closeWaitMs: 200,
      fetch: async () => {
        calls += 1
        const stuck = new ReadableStream<Uint8Array>({ cancel: () => new Promise<void>(() => undefined) })
        return new Response(stuck, { status: 429 })
      },
      rateLimitRetry: {
        ...PROTOCOL_V2_RATE_LIMIT_RETRY,
        sleep: (_ms, signal) =>
          new Promise<void>((resolve) => {
            sleeping.resolve()
            signal.addEventListener("abort", () => resolve())
          }),
      },
    })
    cleanups.push(() => meter.stop())
    const fake = fakeTurn()
    const session = meter.open("ses-b", fake.turn)
    const pending = hostRequest(meter, "ses-b")
    await sleeping.promise
    await session.close()
    const response = await pending
    expect(response.status).toBe(400)
    expect(fake.first).toEqual([zero])
    expect(calls).toBe(1)
  })

  /** Resolves once `ready` holds, or fails the test after two seconds. */
  async function until(ready: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 2_000
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  /** A provider whose bodies stay open until the relay aborts or cancels them; each request's signal is kept. */
  function heldUpstream(answer: (call: number, open: ReadableStreamDefaultController<Uint8Array>) => Response | ((controller: ReadableStreamDefaultController<Uint8Array>) => Response)) {
    const signals: AbortSignal[] = []
    const fetch = async (request: Request): Promise<Response> => {
      signals.push(request.signal)
      let made: Response | undefined
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          request.signal.addEventListener("abort", () => controller.error(new Error("aborted upstream")))
          const result = answer(signals.length, controller)
          made = typeof result === "function" ? result(controller) : result
        },
      })
      return made === undefined ? new Response(body) : new Response(body, { status: made.status, headers: made.headers })
    }
    return { signals, fetch }
  }

  /** The host's request on a session, abortable, never rejecting. */
  function hostCall(meter: RequestMeter, session: string) {
    const host = new AbortController()
    const response = fetch(`${meter.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": session, "X-Session-Id": session },
      body: BODY,
      signal: host.signal,
    }).catch(() => null)
    return { host, response }
  }

  test("a 429 to the third re-send is settled unknown, and the real journal's halt latches, while its body is still open; closing the attempt then aborts that upstream request", async () => {
    const upstream = heldUpstream(() => new Response(null, { status: 429 }))
    const meter = startRequestMeter({ upstream: "http://127.0.0.1:9/v1", credential: CREDENTIAL, closeWaitMs: 200, fetch: upstream.fetch, rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } })
    cleanups.push(() => meter.stop())
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    const session = meter.open("ses-t", decision.turn)
    const call = hostCall(meter, "ses-t")
    await until(() => journal.bill().halt !== null, "the halt")
    expect(upstream.signals.length).toBe(4)
    expect(journal.bill().requests.map((request) => [request.state, request.rateLimited, request.why])).toEqual([
      ["usage", { status: 429 }, undefined],
      ["usage", { status: 429 }, undefined],
      ["usage", { status: 429 }, undefined],
      ["unknown", undefined, "the provider answered HTTP 429, which carries no usage figure"],
    ])
    // The fourth body is still open; the attempt's close still reaches it.
    expect(upstream.signals[3]!.aborted).toBe(false)
    await session.close()
    expect(upstream.signals[3]!.aborted).toBe(true)
    call.host.abort()
    await call.response
    await journal.close()
  })

  test("once the early-settled 429's body ends, the session is released: the host's next request is refused as a retry, not as one still open", async () => {
    const opened: ReadableStreamDefaultController<Uint8Array>[] = []
    const upstream = heldUpstream((_call, controller) => {
      opened.push(controller)
      return new Response(null, { status: 429 })
    })
    const meter = startRequestMeter({ upstream: "http://127.0.0.1:9/v1", credential: CREDENTIAL, closeWaitMs: 200, fetch: upstream.fetch, rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } })
    cleanups.push(() => meter.stop())
    const fake = fakeTurn()
    const session = meter.open("ses-r", fake.turn)
    const call = hostCall(meter, "ses-r")
    await until(() => fake.steps[2]?.settlements.length === 1, "the third re-send's settlement")
    const whileOpen = await hostRequest(meter, "ses-r")
    expect(await whileOpen.text()).toContain("another request of the same attempt is still open")
    opened[3]!.close()
    expect((await call.response)?.status).toBe(429)
    const after = await hostRequest(meter, "ses-r")
    expect(await after.text()).toContain("it follows a failed request of the same attempt")
    await session.close()
  })

  test("any other error status keeps protocol v1's timing under v2: a held-open HTTP 500 is settled only once its body ends", async () => {
    let open: ReadableStreamDefaultController<Uint8Array> | undefined
    const upstream = heldUpstream((_call, controller) => {
      open = controller
      return new Response(null, { status: 500 })
    })
    const meter = startRequestMeter({ upstream: "http://127.0.0.1:9/v1", credential: CREDENTIAL, closeWaitMs: 200, fetch: upstream.fetch, rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } })
    cleanups.push(() => meter.stop())
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    const session = meter.open("ses-5", decision.turn)
    const call = hostCall(meter, "ses-5")
    await until(() => upstream.signals.length === 1, "the request")
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(journal.bill().halt).toBeNull()
    expect(journal.bill().requests[0]!.state).toBe("in-flight")
    open!.close()
    await call.response
    await until(() => journal.bill().halt !== null, "the halt")
    expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: "the provider answered HTTP 500, which carries no usage figure" })
    await session.close()
    await journal.close()
  })

  for (const [label, event, contentType] of [
    ["on one data line", `data: ${JSON.stringify({ error: { code: 429, metadata: { error_type: "rate_limit_exceeded" } } })}\n\n`],
    ["across two data lines of one event", `data: {"error":\ndata: {"code":429}}\n\n`],
    ["in an event framed by CR alone", `data: {"error":\rdata: {"code":429,"message":"rate limited"}}\r\r`],
    ["under a mixed-case media type with a parameter", `data: ${JSON.stringify({ error: { code: 429 } })}\n\n`, "Text/Event-Stream; charset=UTF-8"],
  ] as [string, string, string?][]) {
    test(`a rate limit reported inside a stream ${label} is settled unknown, and the halt latches, while the stream is open; closing the attempt then aborts the stream upstream`, async () => {
      const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
      const upstream = heldUpstream((_call, controller) => {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [], usage })}\n\n${event}`))
        return new Response(null, { headers: { "content-type": contentType ?? "text/event-stream" } })
      })
      const meter = startRequestMeter({ upstream: "http://127.0.0.1:9/v1", credential: CREDENTIAL, closeWaitMs: 200, fetch: upstream.fetch, rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } })
      cleanups.push(() => meter.stop())
      const { journal } = await journalIn({ rateLimitRetry: true })
      const decision = await journal.admission(binding).admit(discover)
      if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
      const session = meter.open("ses-u", decision.turn)
      const response = await hostRequest(meter, "ses-u")
      const reader = response.body!.getReader()
      await reader.read()
      await until(() => journal.bill().halt !== null, "the halt")
      // Usage arrived before the error, and the figure is still unknown.
      expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: IN_BODY_RATE_LIMIT })
      expect(upstream.signals[0]!.aborted).toBe(false)
      await session.close()
      expect(upstream.signals[0]!.aborted).toBe(true)
      await reader.cancel().catch(() => undefined)
      expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: IN_BODY_RATE_LIMIT })
      await journal.close()
    })
  }

  /** A v2 relay whose provider streams `text` after a usage chunk and ends; the journal's bill once the host has read it all. */
  async function streamed(text: string, policy: boolean) {
    const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
    const meter = startRequestMeter({
      upstream: "http://127.0.0.1:9/v1",
      credential: CREDENTIAL,
      closeWaitMs: 200,
      fetch: async () => new Response(`data: ${JSON.stringify({ choices: [], usage })}\n\n${text}`, { headers: { "content-type": "text/event-stream" } }),
      ...(policy ? { rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } } : {}),
    })
    cleanups.push(() => meter.stop())
    const { journal } = await journalIn(policy ? { rateLimitRetry: true } : undefined)
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    const session = meter.open("ses-e", decision.turn)
    await (await hostRequest(meter, "ses-e")).text()
    await session.close()
    const bill = journal.bill()
    await journal.close()
    return bill
  }

  test("under v2 a CR-framed stream with valid usage settles that usage, with no halt", async () => {
    const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
    const bill = await streamed(`data: {"choices":[{"delta":{"content":"hi"}}]}\r\rdata: ${JSON.stringify({ choices: [], usage })}\r\rdata: [DONE]\r\r`, true)
    expect(bill.requests[0]).toMatchObject({ state: "usage", tokens: { input: 100, output: 7 } })
    expect(bill.halt).toBeNull()
  })

  test("under v2 an oversized event held open is settled unknown, and the halt latches, before the stream ends; closing the attempt aborts it upstream", async () => {
    const upstream = heldUpstream((_call, controller) => {
      controller.enqueue(new TextEncoder().encode(`data: ${"x".repeat(1_048_600)}`))
      return new Response(null, { headers: { "content-type": "text/event-stream" } })
    })
    const meter = startRequestMeter({ upstream: "http://127.0.0.1:9/v1", credential: CREDENTIAL, closeWaitMs: 200, fetch: upstream.fetch, rateLimitRetry: { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep: async () => undefined } })
    cleanups.push(() => meter.stop())
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    const session = meter.open("ses-o", decision.turn)
    const response = await hostRequest(meter, "ses-o")
    const reader = response.body!.getReader()
    await reader.read()
    await until(() => journal.bill().halt !== null, "the halt")
    expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: OVERSIZED_STREAM_EVENT })
    expect(upstream.signals[0]!.aborted).toBe(false)
    await session.close()
    expect(upstream.signals[0]!.aborted).toBe(true)
    await reader.cancel().catch(() => undefined)
    await journal.close()
  })

  test("a rate-limit object nested inside a larger event is not a rate limit, though one of its lines alone would read as one", async () => {
    const bill = await streamed(`data: {"metadata":\ndata: {"error":{"code":429}}\ndata: }\n\ndata: [DONE]\n\n`, true)
    expect(bill.requests[0]).toMatchObject({ state: "usage", tokens: { input: 100, output: 7 } })
    expect(bill.halt).toBeNull()
  })

  test("under v2 an event too large to read for a rate limit makes the figure unknown; without the option the stream is not read for one", async () => {
    const huge = `data: ${"x".repeat(1_048_600)}\n\n`
    const v2 = await streamed(huge, true)
    expect(v2.requests[0]).toMatchObject({ state: "unknown", why: OVERSIZED_STREAM_EVENT })
    expect(v2.halt).toContain(OVERSIZED_STREAM_EVENT)
    const v1 = await streamed(`${huge}data: {"error":\rdata: {"code":429}}\r\r`, false)
    expect(v1.requests[0]).toMatchObject({ state: "usage", tokens: { input: 100, output: 7 } })
  })

  test("a re-send that admission refuses ends the chain: the host's next request on the attempt is refused as a retry", async () => {
    const upstream = fakeUpstream([{ status: 429 }])
    const { sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const fake = fakeTurn(() => "the Blocks allowance is exhausted")
    const session = meter.open("ses-r", fake.turn)
    const first = await hostRequest(meter, "ses-r")
    expect(first.status).toBe(400)
    await first.text()
    const next = await hostRequest(meter, "ses-r")
    expect(next.status).toBe(400)
    expect(await next.text()).toContain("it follows a failed request of the same attempt")
    await session.close()
    expect(upstream.bodies.length).toBe(1)
  })
})

describe("a rate limit reported after the response began", () => {
  for (const [label, answer] of [
    ["inside a stream, after a usage chunk", { status: 200, inStreamRateLimit: true }],
    ["in a JSON body with a success status", { status: 200, jsonRateLimit: true }],
  ] as const) {
    test(`${label}: unknown under v2, never re-sent, and the real journal's halt latches; unchanged without the option`, async () => {
      const upstream = fakeUpstream([answer])
      const { sleep } = recordedSleep()
      const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
      const { journal } = await journalIn({ rateLimitRetry: true })
      const decision = await journal.admission(binding).admit(discover)
      if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
      const session = meter.open("ses-s", decision.turn)
      const response = await hostRequest(meter, "ses-s")
      await response.text()
      await session.close()
      expect(upstream.bodies.length).toBe(1)
      const bill = journal.bill()
      expect(bill.requests[0]).toMatchObject({ state: "unknown", why: IN_BODY_RATE_LIMIT })
      expect(bill.halt).toContain(IN_BODY_RATE_LIMIT)
      await journal.close()

      const v1 = fakeUpstream([answer])
      const plain = relay(v1)
      const fake = fakeTurn()
      const plainSession = plain.open("ses-v1", fake.turn)
      const plainResponse = await hostRequest(plain, "ses-v1")
      await plainResponse.text()
      await plainSession.close()
      expect(fake.first[0]).toMatchObject({ kind: "usage" })
    })
  }
})

// ---------------------------------------------------------------------------
// The journal
// ---------------------------------------------------------------------------

const now = () => "2026-11-20T00:00:00.000Z"

async function journalIn(policy?: { rateLimitRetry: true }, root?: string): Promise<{ root: string; journal: PairedJournal }> {
  const dir = root ?? (await mkdtemp(join(tmpdir(), "mad-rate-limit-")))
  if (root === undefined) scratch.push(dir)
  const lock = await acquireLock(dir, now())
  if (!lock.ok) throw new Error(lock.reason)
  const opened = await openJournal(dir, lock.lock, now, undefined, "tokens", "debate-variants", undefined, policy ?? {})
  if (!opened.ok) {
    await lock.lock.release()
    throw new Error(opened.reason)
  }
  return { root: dir, journal: opened.journal }
}

async function lines(root: string): Promise<Record<string, unknown>[]> {
  return (await readFile(join(root, JOURNAL_FILE), "utf8")).split("\n").filter((row) => row.length > 0).map((row) => JSON.parse(row) as Record<string, unknown>)
}

const binding = { block: 1, phase: "prefix" as const, runId: () => "run-1" }
const discover = { stage: "discover" as const, slot: "discovery-2", attempt: 1 }

describe("the journal under protocol v2's rate-limit rule", () => {
  test("opened to accept them, a pre-body 429 is a known zero marked rateLimited, its re-send a step marked retryOf, and no halt latches", async () => {
    const { root, journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    await decision.turn.settleFirst(zero)
    const retry = await decision.turn.admitStep({ retryOf: 1 })
    if (!retry.ok) throw new Error(retry.reason)
    await retry.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 50, output: 5 } })
    await decision.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 50, output: 5 } })
    const bill = journal.bill()
    expect(bill.halt).toBeNull()
    expect(bill.stop).toBeNull()
    expect(bill.integrity).toEqual([])
    expect(bill.requests.map((request) => [request.physicalId, request.state, request.rateLimited, request.retryOf])).toEqual([
      ["request-1", "usage", { status: 429 }, undefined],
      ["request-2", "usage", undefined, "request-1"],
    ])
    expect(bill.known).toMatchObject({ input: 50, output: 5 })
    await journal.close()
    const written = await lines(root)
    expect(written.map((line) => [line.type, line.physicalId, line.retryOf, (line.settlement as { rateLimited?: unknown } | undefined)?.rateLimited])).toEqual([
      ["issued", "request-1", undefined, undefined],
      ["settled", "request-1", undefined, { status: 429 }],
      ["issued", "request-2", "request-1", undefined],
      ["settled", "request-2", undefined, undefined],
    ])
    // Reopened with the same policy, the file replays; without it, it refuses.
    const reopened = await journalIn({ rateLimitRetry: true }, root)
    expect(reopened.journal.bill().requests.filter((request) => request.rateLimited !== undefined).length).toBe(1)
    await reopened.journal.close()
    const lock = await acquireLock(root, now())
    if (!lock.ok) throw new Error(lock.reason)
    const refused = await openJournal(root, lock.lock, now, undefined, "tokens", "debate-variants")
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.reason).toContain("records a rate-limit retry (protocol v2, D9), and the journal was read without accepting them")
    await lock.lock.release()
  })

  test("not opened to accept them, a rate-limited settlement is the unknown protocol v1 bills a 429 as, the halt latches, and a retry is refused", async () => {
    const { journal } = await journalIn()
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    await decision.turn.settleFirst(zero)
    const bill = journal.bill()
    expect(bill.requests[0]).toMatchObject({ state: "unknown", why: RATE_LIMITED_UNKNOWN })
    expect(bill.halt).toContain(RATE_LIMITED_UNKNOWN)
    const retry = await decision.turn.admitStep({ retryOf: 1 })
    expect(retry.ok).toBe(false)
    await journal.close()
  })

  test("a retry of a request that did not settle rate-limited, or of a step the attempt does not have, stops the runner", async () => {
    for (const [first, retryOf, expected] of [
      [{ kind: "usage", tokens: { ...emptyTokenUsage(), input: 3 } }, 1, "did not settle rate-limited"],
      [zero, 5, "this attempt has no step 5"],
    ] as const) {
      const { journal } = await journalIn({ rateLimitRetry: true })
      const decision = await journal.admission(binding).admit(discover)
      if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
      await decision.turn.settleFirst(first as AdmissionSettlement)
      const retry = await decision.turn.admitStep({ retryOf })
      expect(retry.ok).toBe(false)
      expect(journal.bill().stop).toContain(expected)
      await journal.close()
    }
  })

  test("a rate-limited settlement carrying tokens is unknown, and only a debate-variants journal may be opened to accept them", async () => {
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    await decision.turn.settleFirst({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 9 }, rateLimited: { status: 429 } })
    expect(journal.bill().requests[0]).toMatchObject({ state: "unknown", why: "a rate-limited settlement carried a figure other than zero" })
    await journal.close()
    const dir = await mkdtemp(join(tmpdir(), "mad-rate-limit-"))
    scratch.push(dir)
    const lock = await acquireLock(dir, now())
    if (!lock.ok) throw new Error(lock.reason)
    const opened = await openJournal(dir, lock.lock, now, undefined, "tokens", "paired", undefined, { rateLimitRetry: true })
    expect(opened.ok).toBe(false)
    if (!opened.ok) expect(opened.reason).toContain("only a debate-variants journal accepts rate-limit retries")
    await lock.lock.release()
  })

  test("two re-sends asked for one 429 at once: the duplicate stops the runner, so neither branch is forwarded; a 429 to the third re-send is unknown, so no fourth is admitted", async () => {
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    await decision.turn.settleFirst(zero)
    const [a, b] = await Promise.all([decision.turn.admitStep({ retryOf: 1 }), decision.turn.admitStep({ retryOf: 1 })])
    // The duplicate is refused before either admission is queued, and its runner stop refuses the other too.
    expect([a.ok, b.ok]).toEqual([false, false])
    expect(journal.bill().stop).toContain("request `request-1` was already re-sent")
    await journal.close()

    const deep = await journalIn({ rateLimitRetry: true })
    const attempt = await deep.journal.admission(binding).admit(discover)
    if (!attempt.ok || attempt.turn === undefined) throw new Error("not admitted")
    await attempt.turn.settleFirst(zero)
    let parent = 1
    for (let resend = 1; resend <= 3; resend += 1) {
      const step = await attempt.turn.admitStep({ retryOf: parent })
      if (!step.ok) throw new Error(step.reason)
      await step.settle(zero)
      parent = step.step
    }
    // The terminal exception: the third re-send's 429 is settled unknown, and the halt latches.
    const third = deep.journal.bill().requests.find((request) => request.step === parent)!
    expect([third.state, third.rateLimited, third.why]).toEqual(["unknown", undefined, RATE_LIMITED_UNKNOWN])
    expect(deep.journal.bill().halt).not.toBeNull()
    const fourth = await attempt.turn.admitStep({ retryOf: parent })
    expect(fourth.ok).toBe(false)
    expect(deep.journal.bill().stop).toContain("did not settle rate-limited")
    await deep.journal.close()
  })

  test("on replay a broken chain is an integrity failure: an unknown parent, a second re-send, another attempt's parent, a parent not rate-limited, or a third re-send settled rate-limited", async () => {
    const issued = (id: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "issued", physicalId: id, category: "blocks", block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, runId: "run-1", scope: "debate-variants", ...extra })
    const limited = (id: string) => JSON.stringify({ type: "settled", physicalId: id, settlement: zero })
    const plain = (id: string) => JSON.stringify({ type: "settled", physicalId: id, settlement: { kind: "usage", tokens: { ...emptyTokenUsage(), input: 1 } } })
    const cases: [string, string[], string][] = [
      ["an unknown parent", [issued("request-1"), limited("request-1"), issued("request-2", { step: 2, retryOf: "request-9" }), plain("request-2")], "which no earlier line issued"],
      ["a second re-send", [issued("request-1"), limited("request-1"), issued("request-2", { step: 2, retryOf: "request-1" }), plain("request-2"), issued("request-3", { step: 3, retryOf: "request-1" }), plain("request-3")], "which an earlier line already re-sent"],
      ["another attempt's parent", [issued("request-1", { slot: "discovery-1" }), limited("request-1"), issued("request-2", { step: 2, retryOf: "request-1" }), plain("request-2")], "a request of another attempt"],
      ["a parent not rate-limited", [issued("request-1"), plain("request-1"), issued("request-2", { step: 2, retryOf: "request-1" }), plain("request-2")], "which had not settled rate-limited"],
      [
        "a third re-send settled rate-limited",
        [
          issued("request-1"), limited("request-1"),
          issued("request-2", { step: 2, retryOf: "request-1" }), limited("request-2"),
          issued("request-3", { step: 3, retryOf: "request-2" }), limited("request-3"),
          issued("request-4", { step: 4, retryOf: "request-3" }), limited("request-4"),
        ],
        "line 8 settles `request-4`, re-send number 3, rate-limited, and protocol v2 settles a 429 to it `unknown`",
      ],
    ]
    for (const [label, rows, expected] of cases) {
      const dir = await mkdtemp(join(tmpdir(), "mad-rate-limit-"))
      scratch.push(dir)
      const file = join(dir, JOURNAL_FILE)
      await writeFile(file, `${rows.join("\n")}\n`)
      const replayed = await replayPersistedJournal(file, "tokens", "debate-variants", undefined, { rateLimitRetry: true })
      expect(replayed.ok, label).toBe(false)
      if (!replayed.ok) expect(replayed.reason, label).toContain(expected)
    }
  })

  test("on replay a request carries only its issued line's own fields: a stray rateLimited on an issued line marks nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mad-rate-limit-"))
    scratch.push(dir)
    const file = join(dir, JOURNAL_FILE)
    const line = { type: "issued", physicalId: "request-1", category: "blocks", block: 1, phase: "prefix", stage: "discover", slot: "discovery-2", attempt: 1, runId: "run-1", scope: "debate-variants", rateLimited: true, why: "planted" }
    await writeFile(file, `${JSON.stringify(line)}\n${JSON.stringify({ type: "settled", physicalId: "request-1", settlement: { kind: "usage", tokens: { ...emptyTokenUsage(), input: 7 } } })}\n`)
    const replayed = await replayPersistedJournal(file, "tokens", "debate-variants", undefined, { rateLimitRetry: true })
    if (!replayed.ok) throw new Error(replayed.reason)
    expect(replayed.bill.requests[0]!.rateLimited).toBeUndefined()
    expect(replayed.bill.requests[0]!.why).toBeUndefined()
    expect(replayed.bill.requests[0]!.state).toBe("usage")
  })

  test("the public replay reads rate-limit lines only when asked to; a valid chain then reads, and a v1 journal reads either way", async () => {
    const { root, journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    await decision.turn.settleFirst(zero)
    const retry = await decision.turn.admitStep({ retryOf: 1 })
    if (!retry.ok) throw new Error(retry.reason)
    await retry.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 4 } })
    await decision.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 4 } })
    await journal.close()
    const file = join(root, JOURNAL_FILE)
    const refused = await replayPersistedJournal(file, "tokens", "debate-variants")
    expect(refused.ok).toBe(false)
    const accepted = await replayPersistedJournal(file, "tokens", "debate-variants", undefined, { rateLimitRetry: true })
    expect(accepted.ok).toBe(true)
    const v1 = await journalIn()
    const plainDecision = await v1.journal.admission(binding).admit(discover)
    if (!plainDecision.ok) throw new Error(plainDecision.reason)
    await plainDecision.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 2 } })
    await v1.journal.close()
    expect((await replayPersistedJournal(join(v1.root, JOURNAL_FILE), "tokens", "debate-variants")).ok).toBe(true)
    expect((await replayPersistedJournal(join(v1.root, JOURNAL_FILE), "tokens", "debate-variants", undefined, { rateLimitRetry: true })).ok).toBe(true)
  })

  test("a rate-limit line in any journal but a debate-variants one does not replay", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mad-rate-limit-"))
    scratch.push(dir)
    const file = join(dir, JOURNAL_FILE)
    const issued = { type: "issued", physicalId: "request-1", category: "blocks", block: 1, phase: "on", stage: "discover", slot: "discovery-1", attempt: 1, runId: "run-1" }
    await writeFile(file, `${JSON.stringify(issued)}\n${JSON.stringify({ type: "settled", physicalId: "request-1", settlement: zero })}\n`)
    const replayed = await replayPersistedJournal(file, "tokens", "paired")
    expect(replayed.ok).toBe(false)
    if (!replayed.ok) expect(replayed.reason).toContain("records a rate-limit retry, which only a debate-variants journal holds")
  })

  test("the relay and the journal together: a 429 then a success is two physical requests, zero and the success's figure, with no halt", async () => {
    const upstream = fakeUpstream([{ status: 429, headers: { "retry-after": "1" } }])
    const { waits, sleep } = recordedSleep()
    const meter = relay(upstream, { ...PROTOCOL_V2_RATE_LIMIT_RETRY, sleep })
    const { journal } = await journalIn({ rateLimitRetry: true })
    const decision = await journal.admission(binding).admit(discover)
    if (!decision.ok || decision.turn === undefined) throw new Error("not admitted")
    const session = meter.open("ses-j", decision.turn)
    const response = await hostRequest(meter, "ses-j")
    expect(response.status).toBe(200)
    await response.text()
    const usage = await session.close()
    if (usage.kind !== "usage") throw new Error(usage.why)
    await decision.settle({ kind: "usage", tokens: usage.tokens })
    const bill = journal.bill()
    expect(waits).toEqual([1_000])
    expect(bill.halt).toBeNull()
    expect(bill.integrity).toEqual([])
    expect(bill.requests.map((request) => [request.state, request.rateLimited, request.retryOf])).toEqual([
      ["usage", { status: 429 }, undefined],
      ["usage", undefined, "request-1"],
    ])
    expect(bill.known).toMatchObject({ input: 100, output: 7 })
    await journal.close()
  })
})
