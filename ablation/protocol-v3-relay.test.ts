/**
 * PROTOCOL-mad-debate-variants v3 (draft), D9, in the relay: the version rules, the re-sent pre-body error
 * statuses and their waits, the chain's known-zero end, and the additive usage readings. Against a local fake
 * upstream with an injected sleep, so no wait is real and nothing is billed. Versions 1 and 2 are pinned to
 * their behaviour beside each case.
 */

import { afterEach, describe, expect, test } from "bun:test"

import { emptyTokenUsage } from "../core/domain/run-record.ts"
import type { AdmissionSettlement, AdmittedTurn, StepDecision, StepRetry } from "../core/ports/admission.ts"
import {
  IN_BODY_ERROR,
  PROTOCOL_V2_RATE_LIMIT_RETRY,
  PROTOCOL_V3_RESEND,
  PROTOCOL_V3_RESEND_STATUSES,
  StreamEventReader,
  servedByOf,
  startRequestMeter,
  usageFrom,
  type RateLimitRetryPolicy,
  type RequestMeter,
  type UsageReading,
} from "./request-meter.ts"
import { VARIANT_V3_TURN_TIMEOUT_MS, variantProtocolRules } from "./variants.ts"

const CREDENTIAL = "sk-test-relay-credential-0123456789"

/** One scripted upstream answer: an error status before any body (with optional headers), or a streamed success. */
type Answer = { status: number; headers?: Record<string, string> }

function fakeUpstream(script: Answer[]) {
  let requests = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      await request.text()
      requests += 1
      const answer = script.shift() ?? { status: 200 }
      if (answer.status !== 200) return Response.json({ error: { message: `upstream ${answer.status}` } }, { status: answer.status, headers: answer.headers ?? {} })
      const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, requests: () => requests, stop: () => server.stop(true) }
}

/** An admission handle that records the first request's settlement and every step's, re-sends included. */
function fakeTurn() {
  const first: AdmissionSettlement[] = []
  const steps: { retry: StepRetry | undefined; settlements: AdmissionSettlement[] }[] = []
  const turn: AdmittedTurn = {
    async admitStep(retry?: StepRetry): Promise<StepDecision> {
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

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function relay(upstream: ReturnType<typeof fakeUpstream>, policy: RateLimitRetryPolicy | undefined, waits: number[]): RequestMeter {
  const meter = startRequestMeter({
    upstream: upstream.url,
    credential: CREDENTIAL,
    closeWaitMs: 2_000,
    ...(policy === undefined ? {} : { rateLimitRetry: { ...policy, sleep: async (ms: number) => void waits.push(ms) } }),
  })
  cleanups.push(() => upstream.stop())
  cleanups.push(() => meter.stop())
  return meter
}

function hostRequest(meter: RequestMeter, session: string): Promise<Response> {
  return fetch(`${meter.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": session, "X-Session-Id": session },
    body: JSON.stringify({ model: "m1", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "x" }] }),
  })
}

const zeroFor = (status: number): AdmissionSettlement => ({ kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status } })

describe("the backend a response names", () => {
  test("servedByOf takes a top-level provider string, trimmed, and nothing else", () => {
    expect(servedByOf({ provider: " Chutes " })).toBe("Chutes")
    for (const value of [{}, { provider: 3 }, { provider: "" }, { provider: "  " }, { provider: "x".repeat(201) }, { provider: "(unnamed)" }, null, "provider"]) {
      expect(servedByOf(value)).toBeNull()
    }
    expect(servedByOf({ provider: "x".repeat(200) })).toBe("x".repeat(200))
  })

  test("the relay records the first backend a stream or a JSON body names, and none when it names none", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(request) {
        const body = (await request.json()) as { stream?: boolean; model: string }
        const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        if (body.model === "json") return Response.json({ provider: "DeepInfra", choices: [], usage })
        if (body.model === "broken") {
          // Names its backend, then breaks before any usage: the name is kept though the figure is unknown.
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ provider: "Parasail", choices: [] })}\n\n`))
              setTimeout(() => controller.error(new Error("reset")), 20)
            },
          })
          return new Response(stream, { headers: { "content-type": "text/event-stream" } })
        }
        const first = body.model === "named" ? { provider: "Chutes", choices: [] } : { choices: [] }
        const later = body.model === "named" ? { provider: "Other", choices: [], usage } : { choices: [], usage }
        return new Response(`data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(later)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
      },
    })
    cleanups.push(() => server.stop(true))
    for (const reading of [PROTOCOL_V3_RESEND, undefined]) {
      const meter = startRequestMeter({
        upstream: `http://127.0.0.1:${server.port}/v1`,
        credential: CREDENTIAL,
        ...(reading === undefined ? {} : { rateLimitRetry: { ...reading, sleep: async () => undefined } }),
      })
      cleanups.push(() => meter.stop())
      for (const model of ["named", "unnamed", "json", "broken"]) {
        const session = meter.open(`s-${model}`, fakeTurn().turn)
        await (
          await fetch(`${meter.baseURL}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${meter.hostKey}`, "x-session-affinity": `s-${model}`, "X-Session-Id": `s-${model}` },
            body: JSON.stringify(model === "json" ? { model } : { model, stream: true, stream_options: { include_usage: true } }),
          })
        ).text().catch(() => "")
        await session.close()
      }
      // The stream's first named backend is kept; under v1's line reader and v2/v3's event reader alike.
      expect(meter.events().map((event) => event.servedBy), String(reading === undefined)).toEqual(["Chutes", undefined, "DeepInfra", "Parasail"])
      expect(meter.events()[3]!.settlement?.kind).toBe("unknown")
    }
  })
})

describe("each forwarded request records its attempt and its times", () => {
  test("the attempt's journal id, when the turn names one, and sent <= responded <= settled", async () => {
    const upstream = fakeUpstream([{ status: 503 }, { status: 200 }])
    const meter = relay(upstream, PROTOCOL_V3_RESEND, [])
    const { turn } = fakeTurn()
    // The journal names each step it admits; the fake names the re-send request-42.
    const named41: AdmittedTurn = {
      physicalId: "request-41",
      settleFirst: turn.settleFirst,
      admitStep: async (retry) => {
        const decision = await turn.admitStep(retry)
        return decision.ok ? { ...decision, physicalId: "request-42" } : decision
      },
    }
    const session = meter.open("s-times", named41)
    expect((await hostRequest(meter, "s-times")).status).toBe(200)
    await session.close()
    const named = fakeTurn()
    const other = meter.open("s-none", named.turn)
    await (await hostRequest(meter, "s-none")).text()
    await other.close()
    const forwarded = meter.events().filter((event) => event.outcome === "forwarded")
    expect(forwarded.map((event) => [event.session, event.step, event.attempt, event.request])).toEqual([
      ["s-times", 1, "request-41", "request-41"],
      ["s-times", 2, "request-41", "request-42"],
      ["s-none", 1, undefined, undefined],
    ])
    for (const event of forwarded) {
      expect(event.respondedAt).toBeGreaterThanOrEqual(event.at)
      expect(event.settledAt).toBeGreaterThanOrEqual(event.respondedAt!)
    }
  })
})

describe("the version rules", () => {
  test("version 3 re-sends D9's list, reads usage additively and seals a 2,100 s turn deadline; versions 1 and 2 are unchanged", () => {
    expect(variantProtocolRules({ version: 3 })).toEqual({
      resend: "v3",
      usageReading: "additive",
      turnTimeoutMs: 2_100_000,
      caps: { findingsCarried: 5, toolSteps: 12 },
    })
    expect(VARIANT_V3_TURN_TIMEOUT_MS).toBe(600_000 + 5 * 300_000)
    expect(variantProtocolRules({ version: 2 })).toEqual({ resend: "v2", usageReading: "strict" })
    expect(variantProtocolRules({ version: 1 })).toEqual({ resend: "none", usageReading: "strict" })
    // A version the table does not name re-sends nothing.
    expect(variantProtocolRules({ version: 4 })).toEqual({ resend: "none", usageReading: "strict" })
  })

  test("v3's relay policy: D9's statuses, five default waits, a 300 s cap, a named wait over it ending the chain, the last a known zero", () => {
    expect([...PROTOCOL_V3_RESEND_STATUSES]).toEqual([408, 409, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529])
    expect(PROTOCOL_V3_RESEND).toMatchObject({ delaysMs: [10_000, 30_000, 60_000, 120_000, 240_000], capMs: 300_000, namedOverCapEndsChain: true, terminalKnownZero: true })
    expect(PROTOCOL_V2_RATE_LIMIT_RETRY.statuses).toBeUndefined()
    expect(PROTOCOL_V2_RATE_LIMIT_RETRY.terminalKnownZero).toBeUndefined()
  })
})

describe("v3 re-sends in the relay", () => {
  test("each listed pre-body status is a known zero marked with its status and re-sent; the answer settles its usage", async () => {
    for (const status of PROTOCOL_V3_RESEND_STATUSES) {
      const upstream = fakeUpstream([{ status }, { status: 200 }])
      const waits: number[] = []
      const meter = relay(upstream, PROTOCOL_V3_RESEND, waits)
      const turn = fakeTurn()
      const session = meter.open(`ses_${status}`, turn.turn)
      const response = await hostRequest(meter, `ses_${status}`)
      expect(response.status, String(status)).toBe(200)
      await response.text()
      expect(turn.first, String(status)).toEqual([zeroFor(status)])
      expect(turn.steps.map((step) => [step.retry, step.settlements[0]?.kind]), String(status)).toEqual([[{ retryOf: 1 }, "usage"]])
      expect(waits, String(status)).toEqual([10_000])
      expect(await session.close(), String(status)).toMatchObject({ kind: "usage", physicalRequests: 2 })
    }
  })

  test("five re-sends with the default waits; the sixth answer's error stays a known zero, reaches the host, and fails the attempt", async () => {
    const upstream = fakeUpstream(Array.from({ length: 6 }, () => ({ status: 503 })))
    const waits: number[] = []
    const meter = relay(upstream, PROTOCOL_V3_RESEND, waits)
    const turn = fakeTurn()
    const session = meter.open("ses_chain", turn.turn)
    const response = await hostRequest(meter, "ses_chain")
    expect(response.status).toBe(503)
    await response.text()
    expect(upstream.requests()).toBe(6)
    expect(waits).toEqual([10_000, 30_000, 60_000, 120_000, 240_000])
    expect(turn.first).toEqual([zeroFor(503)])
    expect(turn.steps.map((step) => step.retry)).toEqual([1, 2, 3, 4, 5].map((retryOf) => ({ retryOf })))
    // Every request of the chain, the last included, is a known zero: none is unknown, so nothing halts.
    expect(turn.steps.map((step) => step.settlements)).toEqual(Array.from({ length: 5 }, () => [zeroFor(503)]))
    // The attempt failed: the host's own retry is refused, as after any failed request.
    const retried = await hostRequest(meter, "ses_chain")
    expect(retried.status).toBe(400)
    expect(await retried.text()).toContain("MAD's retry policy is the only retry")
    expect(await session.close()).toEqual({ kind: "usage", tokens: emptyTokenUsage(), physicalRequests: 6 })
  })

  test("named waits are honoured up to 300 s; a named wait over 300 s is not waited for: the chain ends there as a known zero", async () => {
    const upstream = fakeUpstream([{ status: 429, headers: { "retry-after": "300" } }, { status: 503, headers: { "retry-after": "301" } }])
    const waits: number[] = []
    const meter = relay(upstream, PROTOCOL_V3_RESEND, waits)
    const turn = fakeTurn()
    const session = meter.open("ses_named", turn.turn)
    const response = await hostRequest(meter, "ses_named")
    expect(response.status).toBe(503)
    await response.text()
    expect(waits).toEqual([300_000])
    expect(upstream.requests()).toBe(2)
    expect(turn.first).toEqual([zeroFor(429)])
    expect(turn.steps.map((step) => step.settlements)).toEqual([[zeroFor(503)]])
    expect(await session.close()).toMatchObject({ kind: "usage", physicalRequests: 2 })
  })

  test("a status not on the list is unknown and is not re-sent, as under v2", async () => {
    for (const status of [400, 401, 402, 404, 413, 501]) {
      const upstream = fakeUpstream([{ status }])
      const waits: number[] = []
      const meter = relay(upstream, PROTOCOL_V3_RESEND, waits)
      const turn = fakeTurn()
      const session = meter.open(`ses_u${status}`, turn.turn)
      await (await hostRequest(meter, `ses_u${status}`)).text()
      expect(turn.first, String(status)).toEqual([{ kind: "unknown", why: `the provider answered HTTP ${status}, which carries no usage figure` }])
      expect(waits, String(status)).toEqual([])
      expect(await session.close(), String(status)).toMatchObject({ kind: "unknown" })
    }
  })

  test("under v2 a 503 stays unknown and a fourth 429 stays unknown: v2's behaviour is unchanged", async () => {
    const five03 = fakeUpstream([{ status: 503 }])
    const waits: number[] = []
    const v2 = relay(five03, PROTOCOL_V2_RATE_LIMIT_RETRY, waits)
    const turn = fakeTurn()
    v2.open("ses_v2", turn.turn)
    await (await hostRequest(v2, "ses_v2")).text()
    expect(turn.first[0]?.kind).toBe("unknown")
    const four29 = fakeUpstream(Array.from({ length: 4 }, () => ({ status: 429 })))
    const v2b = relay(four29, PROTOCOL_V2_RATE_LIMIT_RETRY, waits)
    const chain = fakeTurn()
    v2b.open("ses_v2b", chain.turn)
    await (await hostRequest(v2b, "ses_v2b")).text()
    expect(chain.steps.map((step) => step.settlements[0]?.kind)).toEqual(["usage", "usage", "unknown"])
  })
})

describe("v3's additive usage reading", () => {
  const read = (usage: unknown, reading: UsageReading) => usageFrom(usage, reading)

  test("a cached count over the prompt count, or a reasoning count over the completion count, is added, never refused", () => {
    const figure = { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 150 }, completion_tokens_details: { reasoning_tokens: 40 } }
    expect(read(figure, "additive")).toEqual({ input: 100, output: 10, reasoning: 40, cacheRead: 150, cacheWrite: 0 })
    expect(typeof read(figure, "strict")).toBe("string")
    // Within its totals it is read as strict reads it.
    const inside = { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 60 }, completion_tokens_details: { reasoning_tokens: 4 } }
    expect(read(inside, "additive")).toEqual(read(inside, "strict"))
  })

  test("every cache-write count is checked and the largest is counted, so no field is undercounted; strict still refuses them", () => {
    expect(read({ prompt_tokens: 10, completion_tokens: 1, cache_creation_input_tokens: 7 }, "additive")).toEqual({ input: 10, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 7 })
    expect(read({ prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cache_write_tokens: 5 } }, "additive")).toMatchObject({ cacheWrite: 5 })
    expect(read({ prompt_tokens: 10, completion_tokens: 1, cache_write_tokens: 3, prompt_tokens_details: { cache_write_tokens: 5 } }, "additive")).toMatchObject({ cacheWrite: 5 })
    expect(read({ prompt_tokens: 10, completion_tokens: 1, cache_creation_input_tokens: 9, cache_write_tokens: 4 }, "additive")).toMatchObject({ cacheWrite: 9 })
    // A later field that is not whole is refused, not skipped because an earlier one was usable.
    expect(typeof read({ prompt_tokens: 10, completion_tokens: 1, cache_creation_input_tokens: 3, cache_write_tokens: -2 }, "additive")).toBe("string")
    expect(typeof read({ prompt_tokens: 10, completion_tokens: 1, cache_creation_input_tokens: 3, prompt_tokens_details: { cache_write_tokens: 1.5 } }, "additive")).toBe("string")
    expect(typeof read({ prompt_tokens: 10, completion_tokens: 1, cache_creation_input_tokens: 7 }, "strict")).toBe("string")
  })

  test("a figure with no whole totals, or a detail that is not a whole number, is still unreadable", () => {
    expect(typeof read({ prompt_tokens: 10 }, "additive")).toBe("string")
    expect(typeof read({ prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 1.5 } }, "additive")).toBe("string")
    expect(typeof read({ prompt_tokens: 10, completion_tokens: 1, cache_write_tokens: -2 }, "additive")).toBe("string")
  })

  test("in a stream, the last readable figure is the request's under v3; under v2 the first unreadable one stands", () => {
    const event = (usage: unknown) => `data: ${JSON.stringify({ choices: [], usage })}\n\n`
    const unreadable = { prompt_tokens: "x" }
    const early = { prompt_tokens: 5, completion_tokens: 1 }
    const late = { prompt_tokens: 50, completion_tokens: 9 }
    const additive = new StreamEventReader(undefined, "additive")
    additive.push(event(unreadable) + event(early) + event(unreadable) + event(late))
    additive.end()
    expect(additive.unusable).toBeNull()
    expect(additive.usage).toEqual({ input: 50, output: 9, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    const strict = new StreamEventReader()
    strict.push(event(unreadable) + event(late))
    strict.end()
    expect(strict.unusable).not.toBeNull()
    // Only unreadable figures: still unknown under v3.
    const none = new StreamEventReader(undefined, "additive")
    none.push(event(unreadable))
    none.end()
    expect(none.usage).toBeNull()
    expect(none.unusable).not.toBeNull()
  })

  test("without a re-send policy the relay's line reader also keeps the last readable figure when additive", async () => {
    const stream = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: "x" } })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 9 } })}\n\ndata: [DONE]\n\n`
    for (const [reading, expected] of [
      ["additive", { kind: "usage", tokens: { input: 50, output: 9, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }],
      ["strict", { kind: "unknown" }],
    ] as const) {
      const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(stream, { headers: { "content-type": "text/event-stream" } }) })
      const meter = startRequestMeter({ upstream: `http://127.0.0.1:${server.port}/v1`, credential: CREDENTIAL, usageReading: reading })
      cleanups.push(() => server.stop(true))
      cleanups.push(() => meter.stop())
      const turn = fakeTurn()
      meter.open(`ses_line_${reading}`, turn.turn)
      await (await hostRequest(meter, `ses_line_${reading}`)).text()
      expect(turn.first[0], reading).toMatchObject(expected)
    }
  })

  test("the relay reads usage additively only when told to", async () => {
    const figure = { prompt_tokens: 100, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 40 } }
    for (const [reading, expected] of [
      ["additive", { kind: "usage" }],
      ["strict", { kind: "unknown" }],
    ] as const) {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(`data: ${JSON.stringify({ choices: [], usage: figure })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
      })
      const meter = startRequestMeter({ upstream: `http://127.0.0.1:${server.port}/v1`, credential: CREDENTIAL, usageReading: reading })
      cleanups.push(() => server.stop(true))
      cleanups.push(() => meter.stop())
      const turn = fakeTurn()
      meter.open(`ses_${reading}`, turn.turn)
      await (await hostRequest(meter, `ses_${reading}`)).text()
      expect(turn.first[0], reading).toMatchObject(expected)
    }
  })
})

describe("v3: an error reported after the response began is unknown, whatever usage came before it", () => {
  const serve = (body: string, contentType: string) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body, { headers: { "content-type": contentType } }) })
    cleanups.push(() => server.stop(true))
    return `http://127.0.0.1:${server.port}/v1`
  }
  const settle = async (url: string, policy: RateLimitRetryPolicy, reading: UsageReading, session: string) => {
    const meter = startRequestMeter({ upstream: url, credential: CREDENTIAL, rateLimitRetry: { ...policy, sleep: async () => undefined }, usageReading: reading })
    cleanups.push(() => meter.stop())
    const turn = fakeTurn()
    meter.open(session, turn.turn)
    await (await hostRequest(meter, session)).text()
    return turn.first[0]
  }

  test("a stream with a readable figure and then any error event settles unknown under v3; under v2 only a rate limit does", async () => {
    const stream =
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n` +
      `data: ${JSON.stringify({ error: { code: 503, message: "upstream died" } })}\n\ndata: [DONE]\n\n`
    expect(await settle(serve(stream, "text/event-stream"), PROTOCOL_V3_RESEND, "additive", "ses_se3")).toEqual({ kind: "unknown", why: IN_BODY_ERROR })
    expect(await settle(serve(stream, "text/event-stream"), PROTOCOL_V2_RATE_LIMIT_RETRY, "strict", "ses_se2")).toMatchObject({ kind: "usage" })
  })

  test("a success-status JSON body carrying any error is unknown under v3", async () => {
    const body = JSON.stringify({ error: { message: "model overloaded" }, usage: { prompt_tokens: 10, completion_tokens: 2 } })
    expect(await settle(serve(body, "application/json"), PROTOCOL_V3_RESEND, "additive", "ses_je3")).toEqual({ kind: "unknown", why: IN_BODY_ERROR })
    expect(await settle(serve(body, "application/json"), PROTOCOL_V2_RATE_LIMIT_RETRY, "strict", "ses_je2")).toMatchObject({ kind: "usage" })
  })

  test("the relay records where a chain ended and why, with the status settled zero", async () => {
    const exhausted = fakeUpstream(Array.from({ length: 6 }, () => ({ status: 529 })))
    const waits: number[] = []
    const meter = relay(exhausted, PROTOCOL_V3_RESEND, waits)
    meter.open("ses_end", fakeTurn().turn)
    await (await hostRequest(meter, "ses_end")).text()
    const ends = meter.events().filter((event) => event.chainEnd !== undefined)
    expect(ends.map((event) => [event.step, event.status, event.chainEnd])).toEqual([[6, 529, "re-sends exhausted"]])
    expect(meter.events().filter((event) => event.waitPlannedMs !== undefined).map((event) => event.status)).toEqual([529, 529, 529, 529, 529])
    const named = fakeUpstream([{ status: 503, headers: { "retry-after": "900" } }])
    const meter2 = relay(named, PROTOCOL_V3_RESEND, waits)
    meter2.open("ses_end2", fakeTurn().turn)
    await (await hostRequest(meter2, "ses_end2")).text()
    expect(meter2.events().map((event) => [event.step, event.status, event.chainEnd])).toEqual([[1, 503, "named wait over the cap"]])
  })
})
