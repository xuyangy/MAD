import { afterEach, describe, expect, test } from "bun:test"

import type { ZodType } from "zod"

import { createLimiter } from "../budget/limiter.ts"
import { emptyLedger, emptyTokenUsage, recordUnknownTurn } from "../domain/run-record.ts"
import { CODING_DISCOVERY_GENERALIST as DISCOVERY_INSTRUCTIONS } from "../instructions/coding/discovery.ts"
import type { BackendCapabilities, Envelope, ModelBackend } from "../ports/model-backend.ts"
import { selectRoster } from "../roster/select.ts"
import { candidate, fakeAdmission, fakeClock, settleAudit, FakeBackend, tokens, type SlotScript } from "../test-support/fakes.ts"
import { discover } from "./discover.ts"

// Story 2-5c — every admitted request in this file was settled exactly once by the stage.
afterEach(() => {
  expect(settleAudit()).toEqual([])
})

function rosterOf(slots: number, models: [string, string][], lenses: readonly string[] = []) {
  return selectRoster(
    models.map(([provider, model]) => candidate(provider, model)),
    { slots, lenses, providerConfigKey: "provider" },
  ).roster
}

const ONE_FINDING = {
  findings: [
    {
      claim: "Fee is computed before the rate is validated.",
      reasoning: "If `rate` is NaN the total silently becomes NaN and is written to the ledger.",
      severity: "high",
      file: "src/pay.ts",
      startLine: 12,
      endLine: 14,
    },
  ],
}

function run(roster: ReturnType<typeof rosterOf>, script: Record<string, SlotScript>) {
  const backend = new FakeBackend(script)
  const ledger = emptyLedger()
  return {
    backend,
    ledger,
    result: discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger,
    }),
  }
}

describe("discover — happy path", () => {
  test("a single model answering yields findings and a denominator of 1", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, backend, ledger } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
    })
    const discovered = await result

    expect(discovered.answered).toBe(1)
    expect(discovered.findings).toHaveLength(1)
    expect(discovered.warnings).toHaveLength(0)
    expect(backend.calls).toHaveLength(1) // no retry when the first turn works
    expect(ledger.entries).toHaveLength(1)
    expect(ledger.total.input).toBeGreaterThan(0)
  })

  test("discovery writes only the fields it owns (AD-8)", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const discovered = await run(roster, { "discovery-1": [{ kind: "ok", value: ONE_FINDING }] })
      .result
    const finding = discovered.findings[0]!

    expect(finding.claim).toBe(ONE_FINDING.findings[0]!.claim)
    expect(finding.severity).toBe("high")
    expect(finding.locus).toEqual({ file: "src/pay.ts", startLine: 12, endLine: 14 })
    expect(finding.author).toBe("discovery-1")
    // AD-8 / AD-9 amended — `source` is discovery's, required, and `lens` is
    // absent on a pool finding rather than empty-stringed.
    expect(finding.source).toBe("pool")
    expect(finding.lens).toBeUndefined()
    // fields owned by later stages stay unset
    expect(finding.coDiscovery).toBeUndefined()
    expect(finding.clusterId).toBeUndefined()
    expect(finding.verdict).toBeUndefined()
    expect(finding.rank).toBeUndefined()
    // AD-7 — history got its first, appended, entry
    expect(finding.history).toHaveLength(1)
    expect(finding.history[0]!.stage).toBe("discover")
  })

  test("prose passes through unparsed (AD-11)", async () => {
    const prose = "Line 12 does `total * rate`; see the JSON blob {not: parsed} — verbatim."
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const discovered = await run(roster, {
      "discovery-1": [
        {
          kind: "ok",
          value: { findings: [{ ...ONE_FINDING.findings[0]!, reasoning: prose }] },
        },
      ],
    }).result
    expect(discovered.findings[0]!.reasoning).toBe(prose)
  })

  test("locus normalizes to the spine convention", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const discovered = await run(roster, {
      "discovery-1": [
        {
          kind: "ok",
          value: {
            findings: [
              // single line: endLine omitted
              { ...ONE_FINDING.findings[0]!, file: "./src\\pay.ts", startLine: 7, endLine: undefined },
              // architectural claim: no site at all
              {
                ...ONE_FINDING.findings[0]!,
                file: "src/pay.ts",
                startLine: undefined,
                endLine: undefined,
              },
            ],
          },
        },
      ],
    }).result

    expect(discovered.findings[0]!.locus).toEqual({ file: "src/pay.ts", startLine: 7, endLine: 7 })
    expect(discovered.findings[1]!.locus).toEqual({ file: "src/pay.ts" })
  })

  test("an empty findings list is a valid answer and still counts in the denominator", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const discovered = await run(roster, {
      "discovery-1": [{ kind: "ok", value: { findings: [] } }],
    }).result
    expect(discovered.answered).toBe(1)
    expect(discovered.findings).toHaveLength(0)
  })
})

describe("discover — drop-out (AD-6a, AD-6b, AD-12)", () => {
  test("matrix: model drops out — exactly one retry, then a warning naming it", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, backend } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "model-error", message: "429 overloaded" }],
    })
    const discovered = await result

    expect(backend.calls).toHaveLength(2) // exactly one retry — not zero, not two
    expect(discovered.answered).toBe(0)
    expect(discovered.droppedOut).toEqual(["discovery-1"])

    const dropped = discovered.warnings.find((w) => w.code === "model-dropped-out")
    expect(dropped).toBeDefined()
    expect(dropped!.message).toContain("anthropic/claude-sonnet-4-5")
    expect(dropped!.message).toContain("429 overloaded")
  })

  test("the retry is used and a recovered model counts normally", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, backend } = run(roster, {
      "discovery-1": [
        { kind: "fail", failure: "transport-error", message: "socket hang up" },
        { kind: "ok", value: ONE_FINDING },
      ],
    })
    const discovered = await result

    expect(backend.calls).toHaveLength(2)
    expect(discovered.answered).toBe(1)
    expect(discovered.warnings).toHaveLength(0)
  })

  test("matrix: malformed envelope — retried once, then recorded as a drop-out (AD-12)", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, backend } = run(roster, {
      // Fails the real schema: severity is off-scale (AD-10).
      "discovery-1": [
        {
          kind: "ok",
          value: { findings: [{ ...ONE_FINDING.findings[0]!, severity: "blocker" }] },
        },
      ],
    })
    const discovered = await result

    expect(backend.calls).toHaveLength(2)
    expect(discovered.answered).toBe(0)
    const dropped = discovered.warnings.find((w) => w.code === "model-dropped-out")
    expect(dropped!.detail!.failure).toBe("schema-invalid")
  })

  test("the denominator excludes the drop-out and says so", async () => {
    const roster = rosterOf(3, [
      ["anthropic", "claude-sonnet-4-5"],
      ["openai", "gpt-5"],
      ["google", "gemini-2.5-pro"],
    ])
    const discovered = await run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
      "discovery-2": [{ kind: "ok", value: ONE_FINDING }],
      "discovery-3": [{ kind: "fail", failure: "model-error", message: "timeout" }],
    }).result

    expect(discovered.answered).toBe(2) // not 3
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")
    expect(reduced).toBeDefined()
    expect(reduced!.detail).toMatchObject({ answered: 2, requested: 3 })
  })

  test("one bad item does not cost the model, its findings, or the denominator", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, backend } = run(roster, {
      "discovery-1": [
        {
          kind: "ok",
          value: {
            findings: [
              ONE_FINDING.findings[0]!,
              { ...ONE_FINDING.findings[0]!, severity: "blocker" }, // off-scale (AD-10)
              { ...ONE_FINDING.findings[0]!, file: "src/other.ts" },
            ],
          },
        },
      ],
    })
    const discovered = await result

    expect(backend.calls).toHaveLength(2) // AD-12's retry still happens first
    expect(discovered.answered).toBe(1) // the model is NOT dropped
    expect(discovered.droppedOut).toEqual([])
    expect(discovered.findings).toHaveLength(2) // the two valid items survive

    const partial = discovered.warnings.find((w) => w.code === "partial-envelope")
    expect(partial).toBeDefined()
    expect(partial!.detail).toMatchObject({ kept: 2, dropped: 1 })
    expect(partial!.message).toContain("openai/gpt-5")
  })

  test("an envelope with nothing salvageable is still a drop-out", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const discovered = await run(roster, {
      "discovery-1": [
        { kind: "ok", value: { findings: [{ ...ONE_FINDING.findings[0]!, severity: "blocker" }] } },
      ],
    }).result

    expect(discovered.answered).toBe(0)
    expect(discovered.droppedOut).toEqual(["discovery-1"])
    expect(discovered.warnings.some((w) => w.code === "partial-envelope")).toBe(false)
  })

  test("a backend that THROWS takes down its own slot and no other", async () => {
    const roster = rosterOf(2, [
      ["anthropic", "claude-sonnet-4-5"],
      ["openai", "gpt-5"],
    ])
    const inner = new FakeBackend({ "discovery-2": [{ kind: "ok", value: ONE_FINDING }] })
    const exploding = {
      capabilities: () => ({ tools: false }),
      runTurn: async (
        slot: string,
        i: string,
        input: string,
        schema: never,
        signal?: AbortSignal,
      ) => {
        if (slot === "discovery-1") throw new Error("backend exploded")
        // FORWARDED (code review 2026-08-31). A wrapper that drops the signal
        // makes the run it wraps uncancellable, so a future cancellation test
        // routed through it would observe "no turns were stopped" and pass for
        // exactly the wrong reason.
        return inner.runTurn(slot, i, input, schema, signal)
      },
    }

    const discovered = await discover({
      roster,
      backend: exploding as never,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
    })

    expect(discovered.answered).toBe(1) // slot 2 survived
    expect(discovered.findings).toHaveLength(1)
    expect(discovered.droppedOut).toEqual(["discovery-1"])
    expect(
      discovered.warnings.find((w) => w.code === "model-dropped-out")!.message,
    ).toContain("backend exploded")
  })

  test("every attempt is billed to the ledger, including failed ones (AD-15)", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, ledger } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "model-error" }],
    })
    await result
    expect(ledger.entries).toHaveLength(2)
    expect(ledger.entries.map((e) => e.attempt)).toEqual([1, 2])
  })
})

// ---------------------------------------------------------------------------
// N > 1 — the pooling contract in the stage header. These only mean anything at
// a fan-out wider than one, which is what story 2 turns on by default.
// ---------------------------------------------------------------------------

const THREE_LINEAGES: [string, string][] = [
  ["anthropic", "claude-sonnet-4-5"],
  ["openai", "gpt-5"],
  ["google", "gemini-2.5-pro"],
]

function findingFor(slot: string, file = `src/${slot}.ts`) {
  return {
    claim: `${slot} says the fee is computed before the rate is validated.`,
    reasoning: `${slot}: if \`rate\` is NaN the total silently becomes NaN.`,
    severity: "high",
    file,
    startLine: 12,
    endLine: 14,
  }
}

function deferred(): { promise: Promise<void>; open: () => void } {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

/**
 * Peak concurrency, observed with NO wall-clock at all.
 *
 * `Promise.all` over `roster.slots.map(async …)` starts every callback
 * synchronously, so each turn runs up to its first `await` before any of them
 * resumes. One yield is therefore enough: a parallel stage has all N turns
 * inside `runTurn` at once and peaks at N; a stage that awaited each slot in a
 * loop enters, yields, finishes and decrements before the next begins, and
 * peaks at 1. The earlier version raced a 25 ms fallback timer against the
 * fan-out, which could report 2 instead of 3 on a loaded runner and fail a
 * correct implementation.
 */
class ConcurrencyProbe implements ModelBackend {
  peak = 0
  private inFlight = 0

  constructor(private readonly inner: FakeBackend) {}

  capabilities(slot: string): BackendCapabilities {
    return this.inner.capabilities(slot)
  }

  async runTurn<T>(
    slot: string,
    instructions: string,
    input: string,
    schema: ZodType<T>,
    // FORWARDED (code review 2026-08-31): a wrapper that drops the signal makes
    // the run it wraps uncancellable, and a cancellation test routed through it
    // would pass for exactly the wrong reason.
    signal?: AbortSignal,
  ): Promise<Envelope<T>> {
    this.inFlight += 1
    this.peak = Math.max(this.peak, this.inFlight)
    try {
      // One yield, so every concurrently-started turn is counted before any
      // completes. A `finally` owns the decrement: a throwing inner turn would
      // otherwise leave `inFlight` permanently inflated and `peak` meaningless.
      await Promise.resolve()
      return await this.inner.runTurn(slot, instructions, input, schema, signal)
    } finally {
      this.inFlight -= 1
    }
  }
}

/**
 * Forces an exact completion order through explicit gates rather than sleeps,
 * so inverting arrival against roster order is deterministic instead of a race
 * between 0/15/30 ms timers that a loaded runner can reorder.
 *
 * Each slot waits for its predecessor in `order` to finish. A stage that ran the
 * roster sequentially would deadlock here rather than fail cleanly — which is
 * why `ConcurrencyProbe` above is the test that diagnoses sequential execution;
 * this one assumes it and pins the ordering instead.
 */
class SequencedBackend implements ModelBackend {
  readonly completed: string[] = []
  private readonly gates: Map<string, { promise: Promise<void>; open: () => void }>

  constructor(
    private readonly inner: FakeBackend,
    private readonly order: readonly string[],
  ) {
    this.gates = new Map(order.map((slot) => [slot, deferred()]))
    this.gates.get(order[0]!)!.open()
  }

  capabilities(slot: string): BackendCapabilities {
    return this.inner.capabilities(slot)
  }

  async runTurn<T>(
    slot: string,
    instructions: string,
    input: string,
    schema: ZodType<T>,
    // FORWARDED (code review 2026-08-31): a wrapper that drops the signal makes
    // the run it wraps uncancellable, and a cancellation test routed through it
    // would pass for exactly the wrong reason.
    signal?: AbortSignal,
  ): Promise<Envelope<T>> {
    await this.gates.get(slot)!.promise
    this.completed.push(slot)
    const next = this.order[this.order.indexOf(slot) + 1]
    if (next) this.gates.get(next)!.open()
    return this.inner.runTurn(slot, instructions, input, schema, signal)
  }
}

/** Records exactly what each slot was given. */
class RecordingBackend implements ModelBackend {
  readonly seen: { slot: string; instructions: string; input: string }[] = []

  constructor(private readonly inner: FakeBackend) {}

  capabilities(slot: string): BackendCapabilities {
    return this.inner.capabilities(slot)
  }

  async runTurn<T>(
    slot: string,
    instructions: string,
    input: string,
    schema: ZodType<T>,
    // FORWARDED (code review 2026-08-31): a wrapper that drops the signal makes
    // the run it wraps uncancellable, and a cancellation test routed through it
    // would pass for exactly the wrong reason.
    signal?: AbortSignal,
  ): Promise<Envelope<T>> {
    this.seen.push({ slot, instructions, input })
    return this.inner.runTurn(slot, instructions, input, schema, signal)
  }
}

function threeSlotScript(): Record<string, SlotScript> {
  return {
    "discovery-1": [{ kind: "ok", value: { findings: [findingFor("discovery-1")] } }],
    "discovery-2": [{ kind: "ok", value: { findings: [findingFor("discovery-2")] } }],
    "discovery-3": [{ kind: "ok", value: { findings: [findingFor("discovery-3")] } }],
  }
}

/** The one change every slot reviews. Named so identity can be asserted. */
const THE_INPUT = "the one diff under review"

function discoverWith(backend: ModelBackend, roster: ReturnType<typeof rosterOf>) {
  return discover({
    roster,
    backend,
    instructions: DISCOVERY_INSTRUCTIONS,
    input: THE_INPUT,
    clock: fakeClock(),
    ledger: emptyLedger(),
  })
}

describe("discover — the pooling contract at N>1 (CAP-1)", () => {
  test("matrix: parallel fan-out — peak concurrency equals the slot count", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const backend = new ConcurrencyProbe(new FakeBackend(threeSlotScript()))

    const discovered = await discoverWith(backend, roster)

    // All three turns were in flight at once. A sequential stage peaks at 1.
    expect(backend.peak).toBe(3)
    expect(discovered.answered).toBe(3)
    expect(discovered.findings).toHaveLength(3)
  })

  test("matrix: completion order — the pool is ordered by roster slot, not by arrival", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    // Completion order is forced to the exact inverse of roster order, by gates
    // rather than by racing timers.
    const backend = new SequencedBackend(new FakeBackend(threeSlotScript()), [
      "discovery-3",
      "discovery-2",
      "discovery-1",
    ])

    const discovered = await discoverWith(backend, roster)

    // Slot 3 answered first and slot 1 last...
    expect(backend.completed).toEqual(["discovery-3", "discovery-2", "discovery-1"])
    // ...and the pool is in roster order regardless.
    expect(discovered.findings.map((f) => f.author)).toEqual([
      "discovery-1",
      "discovery-2",
      "discovery-3",
    ])
    // Ids are allocated in that same order, so they are a function of the roster
    // and not of the network (spine, Ids).
    expect(discovered.findings.map((f) => f.id)).toEqual(["finding-1", "finding-2", "finding-3"])
  })

  test("matrix: independence — every slot gets the identical input and sees no other's findings", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const backend = new RecordingBackend(new FakeBackend(threeSlotScript()))

    const discovered = await discoverWith(backend, roster)

    expect(backend.seen.map((s) => s.slot).sort()).toEqual([
      "discovery-1",
      "discovery-2",
      "discovery-3",
    ])
    // Every slot got EXACTLY the strings the caller passed — not a per-slot
    // variant, not something augmented on the way through.
    //
    // The previous version of this test looped over `discovered.findings` and
    // asserted no turn's input contained another slot's claim. That could not
    // fail: the claims originate in the FakeBackend script and `input` is a
    // constant built once before any turn, so the two strings were unrelated by
    // construction and the assertion held whatever the stage did. Identity
    // against the caller's own values is falsifiable — a stage that appended a
    // "previously reported" section per slot fails here, and that is the leak
    // this row exists to catch (`pipeline-stages.md` §1).
    for (const turn of backend.seen) {
      expect(turn.input).toBe(THE_INPUT)
      expect(turn.instructions).toBe(DISCOVERY_INSTRUCTIONS.text)
    }
    expect(new Set(backend.seen.map((s) => s.input)).size).toBe(1)
    expect(new Set(backend.seen.map((s) => s.instructions)).size).toBe(1)

    // And the findings really were distinct per author, so "identical input"
    // above is not hiding a stage that simply produced nothing.
    expect(new Set(discovered.findings.map((f) => f.claim)).size).toBe(3)
  })

  test("independence is asserted against a leak the stage could actually make", async () => {
    // A backend that ANSWERS FIRST and then inspects what later slots received.
    // Sequenced so slot 1 completes before slots 2 and 3 are handed their input,
    // which is the only ordering in which a leak is even possible.
    const seen: string[] = []
    const inner = new FakeBackend(threeSlotScript())
    const order = ["discovery-1", "discovery-2", "discovery-3"]
    const backend = new SequencedBackend(inner, order)
    const recorder: ModelBackend = {
      capabilities: (slot: string) => backend.capabilities(slot),
      runTurn: async (slot, instructions, input, schema) => {
        const envelope = await backend.runTurn(slot, instructions, input, schema)
        seen.push(input)
        return envelope
      },
    }

    const discovered = await discoverWith(recorder, rosterOf(3, THREE_LINEAGES))

    // Slot 1's claim exists by the time slots 2 and 3 are read, and it is in
    // none of their inputs.
    const first = discovered.findings.find((f) => f.author === "discovery-1")!
    expect(first.claim.length).toBeGreaterThan(0)
    for (const input of seen) expect(input).not.toContain(first.claim)
  })

  test("finding ids are unique across the whole pool", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const twoEach = (slot: string) => ({
      findings: [findingFor(slot), findingFor(slot, `src/${slot}-other.ts`)],
    })
    const discovered = await discoverWith(
      new FakeBackend({
        "discovery-1": [{ kind: "ok", value: twoEach("discovery-1") }],
        "discovery-2": [{ kind: "ok", value: twoEach("discovery-2") }],
        "discovery-3": [{ kind: "ok", value: twoEach("discovery-3") }],
      }),
      roster,
    )

    const ids = discovered.findings.map((f) => f.id)
    expect(ids).toHaveLength(6)
    expect(new Set(ids).size).toBe(6)
  })

  test("the pool is a UNION, not a merge — one defect appears once per model", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    // All three report the SAME defect, at the same locus.
    const same = { findings: [findingFor("shared", "src/pay.ts")] }
    const discovered = await discoverWith(
      new FakeBackend({
        "discovery-1": [{ kind: "ok", value: same }],
        "discovery-2": [{ kind: "ok", value: same }],
        "discovery-3": [{ kind: "ok", value: same }],
      }),
      roster,
    )

    // Nothing merged, nothing deduplicated: that is story 3's job (AD-14).
    expect(discovered.findings).toHaveLength(3)
    expect(discovered.findings.every((f) => f.clusterId === undefined)).toBe(true)
    expect(discovered.findings.every((f) => f.coDiscovery === undefined)).toBe(true)
  })

  test("matrix: mixed degradation at N=3 — one clean, one partial, one dead", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const discovered = await discoverWith(
      new FakeBackend({
        "discovery-1": [{ kind: "ok", value: { findings: [findingFor("discovery-1")] } }],
        // Answers, but one item is off-scale on the AD-10 severity scale.
        "discovery-2": [
          {
            kind: "ok",
            value: {
              findings: [
                findingFor("discovery-2"),
                { ...findingFor("discovery-2", "src/bad.ts"), severity: "blocker" },
              ],
            },
          },
        ],
        "discovery-3": [{ kind: "fail", failure: "model-error", message: "gone" }],
      }),
      roster,
    )

    // AD-6a — the partial answer keeps its place in the denominator; the dead
    // model does not.
    expect(discovered.answered).toBe(2)
    expect(discovered.droppedOut).toEqual(["discovery-3"])
    // The partial model keeps its valid item, and slot 1's findings are untouched
    // by slot 2's defect or slot 3's death (AD-6b).
    expect(discovered.findings.map((f) => f.author)).toEqual(["discovery-1", "discovery-2"])

    const codes = discovered.warnings.map((w) => w.code)
    expect(codes).toContain("partial-envelope")
    expect(codes).toContain("model-dropped-out")
    expect(codes).toContain("denominator-reduced")
    expect(
      discovered.warnings.find((w) => w.code === "denominator-reduced")!.detail,
    ).toMatchObject({ answered: 2, requested: 3 })
  })
})

// ---------------------------------------------------------------------------
// CAP-11 — the additive lens segment. Everything here is about ONE rule: a lens
// buys coverage and claims nothing else (AD-17). The denominator assertions are
// the ones that catch the expensive mistake, because an inflated `answered`
// shrinks every co-discovery fraction in the run and nothing else fails.
// ---------------------------------------------------------------------------

const LENS_INSTRUCTIONS: Record<string, string> = {
  security: "LENS security — look hardest at injection and authz.",
  performance: "LENS performance — look hardest at N+1s and hot paths.",
  tests: "LENS tests — look hardest at what is untested.",
}

/** Injected so the stage's wiring is tested without pinning the shipped prose. */
const fakeResolveLens = (lens: string) => ({
  taskType: "coding" as const,
  role: "discovery",
  lens,
  version: "1",
  origin: (LENS_INSTRUCTIONS[lens] ? "shipped" : "generated") as "shipped" | "generated",
  text: LENS_INSTRUCTIONS[lens] ?? `LENS ${lens} — generated at run time.`,
})

function discoverLensed(
  roster: ReturnType<typeof rosterOf>,
  script: Record<string, SlotScript>,
  backend: ModelBackend = new FakeBackend(script),
) {
  return discover({
    roster,
    backend,
    instructions: DISCOVERY_INSTRUCTIONS,
    resolveLens: fakeResolveLens,
    input: THE_INPUT,
    clock: fakeClock(),
    ledger: emptyLedger(),
  })
}

/** 3 pool slots + 2 lens slots, everyone answering with one finding. */
function lensedScript(): Record<string, SlotScript> {
  return {
    ...threeSlotScript(),
    "discovery-lens-security": [
      { kind: "ok", value: { findings: [findingFor("lens-security", "src/auth.ts")] } },
    ],
    "discovery-lens-performance": [
      { kind: "ok", value: { findings: [findingFor("lens-performance", "src/hot.ts")] } },
    ],
  }
}

describe("discover — the lens segment (CAP-11, AD-17)", () => {
  test("`answered` EXCLUDES LENS SLOTS: 3 pool + 2 lens answering is answered: 3", async () => {
    // AD-6a / AD-17d, and the single most consequential assertion in this file.
    // A lens slot in the denominator makes every pool fraction read x/5 over a
    // 3-model pool — quietly wrong on the number the whole pipeline divides by.
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const discovered = await discoverLensed(roster, lensedScript())

    expect(roster.lensSlots).toHaveLength(2)
    expect(discovered.answered).toBe(3)
    expect(discovered.findings).toHaveLength(5)
    expect(discovered.warnings.some((w) => w.code === "denominator-reduced")).toBe(false)
  })

  test("pool findings precede lens findings, whatever the completion order", async () => {
    // Pooling contracts 3 and 5: two ordered segments over positional outcomes.
    // Completion order is forced to the exact inverse.
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const backend = new SequencedBackend(new FakeBackend(lensedScript()), [
      "discovery-lens-performance",
      "discovery-lens-security",
      "discovery-3",
      "discovery-2",
      "discovery-1",
    ])

    const discovered = await discoverLensed(roster, lensedScript(), backend)

    expect(backend.completed[0]).toBe("discovery-lens-performance")
    expect(discovered.findings.map((f) => f.author)).toEqual([
      "discovery-1",
      "discovery-2",
      "discovery-3",
      "discovery-lens-security",
      "discovery-lens-performance",
    ])
    expect(discovered.findings.map((f) => f.source)).toEqual([
      "pool",
      "pool",
      "pool",
      "lens",
      "lens",
    ])
  })

  test("pool findings keep exactly the ids they get with no lenses configured", async () => {
    // Ids are allocated in the sequential pass, and the lens segment runs
    // strictly after the pool's — so turning lenses on moves nothing a
    // transcript might already reference (spine, Ids).
    const bare = await discoverLensed(rosterOf(3, THREE_LINEAGES), threeSlotScript())
    const lensed = await discoverLensed(
      rosterOf(3, THREE_LINEAGES, ["security", "performance"]),
      lensedScript(),
    )

    const poolIds = (r: { findings: { id: string; source: string }[] }) =>
      r.findings.filter((f) => f.source === "pool").map((f) => f.id)
    expect(poolIds(lensed)).toEqual(poolIds(bare))
    // ...and every id in the run is still unique.
    expect(new Set(lensed.findings.map((f) => f.id)).size).toBe(lensed.findings.length)
  })

  test("lens findings carry `source: 'lens'` and their lens id; pool findings carry neither", async () => {
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const discovered = await discoverLensed(roster, lensedScript())

    const pool = discovered.findings.filter((f) => f.source === "pool")
    const lens = discovered.findings.filter((f) => f.source === "lens")

    expect(pool).toHaveLength(3)
    expect(pool.every((f) => f.lens === undefined)).toBe(true)
    expect(lens.map((f) => f.lens)).toEqual(["security", "performance"])
    // AD-17d — discovery writes no prior for anyone; clustering owns that field.
    expect(discovered.findings.every((f) => f.coDiscovery === undefined)).toBe(true)
  })

  test("matrix: lenses on, diverse host — 3 pool + 3 lens is SIX discovery turns", async () => {
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance", "tests"])
    const backend = new FakeBackend({
      ...threeSlotScript(),
      "discovery-lens-security": [{ kind: "ok", value: { findings: [findingFor("l1", "src/a.ts")] } }],
      "discovery-lens-performance": [{ kind: "ok", value: { findings: [findingFor("l2", "src/b.ts")] } }],
      "discovery-lens-tests": [{ kind: "ok", value: { findings: [findingFor("l3", "src/c.ts")] } }],
    })
    const discovered = await discoverLensed(roster, {}, backend)

    // Six billed turns, no retries — the cost the lens count actually buys.
    expect(backend.calls).toHaveLength(6)
    expect(discovered.findings).toHaveLength(6)
    // ...and the diversity claim is untouched by three of them (AD-17c).
    expect(roster.distinctLineages).toBe(3)
    expect(discovered.answered).toBe(3)
  })

  test("matrix: lens drop-out — warns, and costs the pool nothing", async () => {
    // AD-6b still applies to a lens slot — it is a real billed turn that really
    // failed — but AD-6a's denominator never knew about it.
    const roster = rosterOf(3, THREE_LINEAGES, ["security"])
    const discovered = await discoverLensed(roster, {
      ...threeSlotScript(),
      "discovery-lens-security": [{ kind: "fail", failure: "model-error", message: "overloaded" }],
    })

    expect(discovered.answered).toBe(3)
    expect(discovered.droppedOut).toEqual(["discovery-lens-security"])
    const dropped = discovered.warnings.find((w) => w.code === "model-dropped-out")
    expect(dropped!.message).toContain("discovery-lens-security")
    expect(dropped!.message).toContain("overloaded")
    // The comparison is against the POOL, so a dead lens cannot make it fire.
    expect(discovered.warnings.some((w) => w.code === "denominator-reduced")).toBe(false)
    // Every pool finding survives untouched — one slot's failure never costs
    // another slot's findings, and that holds across the segment boundary too.
    expect(discovered.findings.map((f) => f.author)).toEqual([
      "discovery-1",
      "discovery-2",
      "discovery-3",
    ])
    expect(discovered.findings.every((f) => f.source === "pool")).toBe(true)
  })

  test("a pool drop-out still reduces the denominator with lenses on", async () => {
    // The other direction: a filled lens roster must not paper over a pool model
    // that died, which is what comparing against pool + lens would do.
    const roster = rosterOf(3, THREE_LINEAGES, ["security"])
    const discovered = await discoverLensed(roster, {
      ...lensedScript(),
      "discovery-3": [{ kind: "fail", failure: "model-error", message: "gone" }],
    })

    expect(discovered.answered).toBe(2)
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")
    expect(reduced!.detail).toMatchObject({ answered: 2, filled: 3, requested: 3 })
  })

  test("every slot gets the identical input; only the INSTRUCTIONS differ by lens", async () => {
    // Pooling contract 2, extended: the lens instruction is the one difference
    // the whole capability consists of. Every pool slot still gets the exact
    // generalist text, so the pool's independence is untouched.
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const backend = new RecordingBackend(new FakeBackend(lensedScript()))

    await discoverLensed(roster, lensedScript(), backend)

    expect(backend.seen).toHaveLength(5)
    for (const turn of backend.seen) expect(turn.input).toBe(THE_INPUT)
    expect(new Set(backend.seen.map((s) => s.input)).size).toBe(1)

    const byslot = new Map(backend.seen.map((s) => [s.slot, s.instructions]))
    for (const slot of ["discovery-1", "discovery-2", "discovery-3"]) {
      expect(byslot.get(slot)).toBe(DISCOVERY_INSTRUCTIONS.text)
    }
    expect(byslot.get("discovery-lens-security")).toBe(LENS_INSTRUCTIONS.security)
    expect(byslot.get("discovery-lens-performance")).toBe(LENS_INSTRUCTIONS.performance)
  })

  test("peak concurrency is pool + lens: the lens pass costs no extra round", async () => {
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const backend = new ConcurrencyProbe(new FakeBackend(lensedScript()))
    await discoverLensed(roster, lensedScript(), backend)
    expect(backend.peak).toBe(5)
  })

  test("AD-11 amended — shipped and generated origins are recorded per lens slot", async () => {
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "threat-model"])
    const discovered = await discoverLensed(roster, {
      ...threeSlotScript(),
      "discovery-lens-security": [
        { kind: "ok", value: { findings: [findingFor("lens-security", "src/auth.ts")] } },
      ],
      "discovery-lens-threat-model": [
        { kind: "ok", value: { findings: [findingFor("lens-threat", "src/auth.ts")] } },
      ],
    })

    expect(discovered.lensInstructions).toEqual([
      { lens: "security", origin: "shipped" },
      { lens: "threat-model", origin: "generated" },
    ])
  })

  test("origin is recorded even for a lens slot that dropped out", async () => {
    // It is a fact about the instruction, resolved before the turn. A reader who
    // sees a lens slot named in a drop-out warning can still tell which kind of
    // instruction it was handed.
    const roster = rosterOf(3, THREE_LINEAGES, ["threat-model"])
    const discovered = await discoverLensed(roster, {
      ...threeSlotScript(),
      "discovery-lens-threat-model": [{ kind: "fail", failure: "model-error" }],
    })
    expect(discovered.lensInstructions).toEqual([{ lens: "threat-model", origin: "generated" }])
  })

  test("with no lenses the stage is byte-for-byte what it was (AD-3, AD-15 amended)", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const backend = new FakeBackend(threeSlotScript())
    const discovered = await discoverLensed(roster, threeSlotScript(), backend)

    expect(roster.lensSlots).toEqual([])
    expect(discovered.lensInstructions).toEqual([])
    // The cost regression check, mechanically: one backend call per pool slot
    // and not one more.
    expect(backend.calls).toHaveLength(3)
    expect(discovered.findings.every((f) => f.source === "pool")).toBe(true)
  })

  test("the shipped registry is the default when no resolver is injected", async () => {
    // The stage falls back to `core/instructions/registry.ts` rather than
    // requiring every caller to wire one up.
    const roster = rosterOf(1, [["openai", "gpt-5"]], ["security"])
    const backend = new RecordingBackend(
      new FakeBackend({
        "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
        "discovery-lens-security": [{ kind: "ok", value: ONE_FINDING }],
      }),
    )
    const discovered = await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: THE_INPUT,
      clock: fakeClock(),
      ledger: emptyLedger(),
    })

    expect(discovered.lensInstructions).toEqual([{ lens: "security", origin: "shipped" }])
    const lensTurn = backend.seen.find((s) => s.slot === "discovery-lens-security")!
    expect(lensTurn.instructions).toContain("The Security Sentinel")
    // The lens instruction still carries the generalist's contract verbatim.
    expect(lensTurn.instructions).toContain(DISCOVERY_INSTRUCTIONS.text)
  })
})

// ---------------------------------------------------------------------------
// Story 8 — the budget gate, at the stage that never had one.
//
// Every fake turn bills 30 tokens. `createLimiter(1)` serialises the fan-out so
// a slot asks AFTER the slots before it recorded — at the default peak the whole
// wave passes the gate at spend 0, which is the documented overshoot and not
// what these tests measure.
// ---------------------------------------------------------------------------

function runCapped(
  roster: ReturnType<typeof rosterOf>,
  script: Record<string, SlotScript>,
  cap: number | null,
) {
  const backend = new FakeBackend(script)
  const ledger = emptyLedger(cap)
  return {
    backend,
    ledger,
    result: discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger,
      limiter: createLimiter(1),
    }),
  }
}

const THREE_MODELS: [string, string][] = [
  ["anthropic", "claude-sonnet-4-5"],
  ["openai", "gpt-5"],
  ["google", "gemini-2-5-pro"],
]

const answering = (slots: string[]) =>
  Object.fromEntries(slots.map((slot) => [slot, [{ kind: "ok" as const, value: ONE_FINDING }]]))

describe("discover — AD-15 / CAP-7: the budget gate (story 8)", () => {
  test("THE FIRST ATTEMPT IS GATED, not only the retry", async () => {
    // Gating only the retry leaves the widest stage in the run effectively
    // unmetered, because a retry only happens after a failure. `cap: 0` must
    // therefore bill nothing at all.
    const { backend, result } = runCapped(
      rosterOf(3, THREE_MODELS),
      answering(["discovery-1", "discovery-2", "discovery-3"]),
      0,
    )
    const out = await result

    expect(backend.calls).toHaveLength(0)
    expect(out.answered).toBe(0)
    expect(out.skippedForBudget).toEqual(["discovery-1", "discovery-2", "discovery-3"])
  })

  test("A REFUSED SLOT RAISES NO WARNING NAMING IT, and is not in `droppedOut`", async () => {
    // cap 100 -> ceiling floor(100 * 0.3) = 30 = exactly one turn.
    const { result } = runCapped(
      rosterOf(3, THREE_MODELS),
      answering(["discovery-1", "discovery-2", "discovery-3"]),
      100,
    )
    const out = await result

    expect(out.answered).toBe(1)
    expect(out.droppedOut).toEqual([])
    expect(out.skippedForBudget).toEqual(["discovery-2", "discovery-3"])
    expect(out.warnings.map((w) => w.code)).not.toContain("model-dropped-out")
    // A budget skip is one of the causes `answered-lineages-reduced` names: the
    // two skipped slots carried the selection's other two verified lineages, so
    // the pool that answered holds one of three.
    const reduced = out.warnings.filter((w) => w.code === "answered-lineages-reduced")
    expect(reduced).toHaveLength(1)
    expect(reduced[0]!.detail).toEqual({
      initialLineages: 3,
      answeredLineages: 1,
      lineages: ["claude"],
      replacements: 0,
    })
  })

  test("under the unknown-usage stop, unasked slots are blamed on that stop, never on a budget nobody spent", async () => {
    const ledger = { ...emptyLedger(1_000_000), stopOnUnknownUsage: true }
    recordUnknownTurn(ledger, { slot: "discovery-9", stage: "discover", attempt: 1, executionId: "exec-0", why: "HTTP 503" })
    const out = await discover({
      roster: rosterOf(2, THREE_MODELS),
      backend: new FakeBackend(answering(["discovery-1", "discovery-2"])),
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger,
    })
    expect(out.skippedForBudget).toEqual(["discovery-1", "discovery-2"])
    const truncated = out.warnings.find((w) => w.code === "discovery-truncated")!
    expect(truncated.message.startsWith("UNKNOWN-USAGE STOP TRUNCATED DISCOVERY: 2 pool slot(s)")).toBe(true)
    expect(truncated.message).toContain("because the unknown-usage stop refused them, because an earlier turn's usage was not reported")
    expect(truncated.message).not.toContain("would have taken the run past")
    const reduced = out.warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("2 were never asked: the unknown-usage stop refused their turn, because an earlier turn's usage was not reported.")
    expect(reduced.message).not.toContain("budget ran out")
  })

  test("`discovery-truncated` is raised ONCE, and counts pool and lens slots apart", async () => {
    // An unasked POOL slot costs the co-discovery denominator every later
    // fraction divides by; an unasked LENS slot costs only that lens's vantage
    // (AD-17d). Same price, different loss, so they are reported separately.
    const { result } = runCapped(
      rosterOf(3, THREE_MODELS, ["security"]),
      answering(["discovery-1", "discovery-2", "discovery-3", "lens-1"]),
      100,
    )
    const out = await result

    const truncated = out.warnings.filter((w) => w.code === "discovery-truncated")
    expect(truncated).toHaveLength(1)
    expect(truncated[0]!.detail).toMatchObject({ poolSkipped: 2, lensSkipped: 1 })
    // AND THE SENTENCE, NOT ONLY THE DETAIL (epic-1 retrospective ledger triage,
    // entry 64). The detail assertion above is real — swapping the two fields
    // fails it. The rendered SENTENCE was not pinned by anything, so swapping
    // `${poolSkipped}` and `${lensSkipped}` in the message left the whole suite
    // green while the warning told the reader the exact opposite of the truth.
    // The detail object is machine-read; this sentence is what a human acts on.
    expect(truncated[0]!.message).toContain("2 pool slot(s) and 1 lens slot(s)")
    // SCOPED TO ITS OWN SLOTS (code review 2026-09-06). A model can drop out
    // elsewhere in the same run — and its retry is a plausible reason discovery's
    // share ran out at all — so a run-level "no model failed" would be false.
    expect(truncated[0]!.message).toContain("THOSE SLOTS were not skipped because a model failed")
  })

  test("A REFUSED RETRY IS NOT 'failed twice' — the count in the warning is the real one", async () => {
    // The model failed ONCE and was not asked again. Saying "twice" would bill
    // it for a turn nobody ran and overstate its unreliability in the one report
    // a reader uses to judge it.
    //
    // TO REFUSE A RETRY, THE CEILING MUST FALL BETWEEN THE TWO ATTEMPTS. cap 100
    // -> discovery's ceiling is floor(100 * 0.3) = 30, which is exactly one
    // turn: slot 1 fails its first attempt and bills 30, then the retry is asked
    // for at spend 30 and refused. A wider ceiling would let the retry run and
    // the warning under test would never be reached.
    const { result } = runCapped(
      rosterOf(1, [["anthropic", "claude-sonnet-4-5"]]),
      { "discovery-1": [{ kind: "fail", failure: "transport-error", message: "boom" }] },
      100, // ceiling 30 = one turn: attempt 1 bills it, the retry is refused
    )
    const out = await result

    const dropped = out.warnings.find((w) => w.code === "model-dropped-out")
    expect(dropped?.message).toContain("failed once, and the budget refused the retry")
    expect(dropped?.message).not.toContain("failed twice")
    expect(dropped?.detail).toMatchObject({ attempts: 1 })
    // It IS still a drop-out: the model was asked and did not deliver.
    expect(out.droppedOut).toEqual(["discovery-1"])
    expect(out.skippedForBudget).toEqual([])
  })

  test("`denominator-reduced` carries BOTH clauses when both causes are true", async () => {
    // A run can lose slots to a drop-out AND to the budget at once, which is why
    // the budget clause is a second sentence rather than a branch.
    const { result } = runCapped(
      rosterOf(3, THREE_MODELS),
      {
        "discovery-1": [{ kind: "fail", failure: "transport-error", message: "boom" }],
        "discovery-2": [{ kind: "ok", value: ONE_FINDING }],
        "discovery-3": [{ kind: "ok", value: ONE_FINDING }],
      },
      200, // ceiling 60 = two turns: slot 1 burns both on its failure and retry
    )
    const out = await result

    const reduced = out.warnings.find((w) => w.code === "denominator-reduced")
    expect(reduced?.message).toContain("the budget ran out before their turn")
    expect(out.droppedOut).toEqual(["discovery-1"])
    expect(out.skippedForBudget.length).toBeGreaterThan(0)
  })

  test("AN UNCAPPED RUN IS UNCHANGED — no skips, no new warning", async () => {
    const { result } = runCapped(
      rosterOf(3, THREE_MODELS),
      answering(["discovery-1", "discovery-2", "discovery-3"]),
      null,
    )
    const out = await result

    expect(out.answered).toBe(3)
    expect(out.skippedForBudget).toEqual([])
    expect(out.warnings.map((w) => w.code)).not.toContain("discovery-truncated")
  })
})

// ---------------------------------------------------------------------------
// Story 2.3 — the turns MAD could not count, and the sessions it could not close
// ---------------------------------------------------------------------------

describe("discover — an unknown bill is recorded as unknown (story 2.3, AC1)", () => {
  test("a SETTLED turn whose host reported no usage writes an unknown and NO entry", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, ledger } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING, usageUnknown: "the host reported no usage" }],
    })
    const discovered = await result

    // The model ANSWERED. An unknown bill is not a failed turn, and nothing
    // here may turn it into one.
    expect(discovered.answered).toBe(1)
    expect(discovered.findings).toHaveLength(1)
    expect(discovered.droppedOut).toEqual([])

    // The fabricated zero is gone: no entry, and the total is untouched rather
    // than incremented by nothing.
    expect(ledger.entries).toHaveLength(0)
    expect(ledger.total).toEqual(emptyTokenUsage())
    expect(ledger.unknownUsage).toEqual([
      {
        slot: "discovery-1",
        stage: "discover",
        attempt: 1,
        executionId: "exec-1",
        why: "the host reported no usage",
      },
    ])
  })

  test("EVERY billed attempt is recorded, so a retried unknown is TWO unknowns", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, ledger } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "model-error", usageUnknown: "cancelled in flight" }],
    })
    await result

    // The mirror of `every attempt is billed to the ledger, including failed
    // ones` above: the attempt that cannot be counted is recorded twice too,
    // because both attempts billed.
    expect(ledger.entries).toHaveLength(0)
    expect(ledger.unknownUsage.map((entry) => entry.attempt)).toEqual([1, 2])
    // Two PHYSICAL executions, two ids. `stage + slot + attempt` is not one
    // (`evaluation-protocol.md:504-507`), which is why the id is minted per call.
    expect(ledger.unknownUsage.map((entry) => entry.executionId)).toEqual(["exec-1", "exec-2"])
  })

  test("AC4 — with the stop dial set, the retry after an unknown is REFUSED, not billed", async () => {
    // THE TEST THE STORY'S CENTRAL CLAIM RESTS ON, added at the wave-3 review
    // (2026-09-11) because the dial was pinned in `core/budget/ledger.test.ts`
    // and never once exercised THROUGH a stage.
    //
    // The protocol is flat about it: "Cancellation, budget refusal and
    // unquantified usage never authorize a retry"
    // (`evaluation-protocol.md:311-327`). The test above shows a retried unknown
    // becoming TWO unknowns, which is the ordinary-run behaviour and correct
    // there — an ordinary review reports the unknown and keeps working (*Dev
    // Notes → Why the stop rule is a dial*).
    //
    // Under an EVALUATION the dial is set, and then the second attempt must
    // never be issued: the retry is a new billable request, and admitting one
    // after MAD has lost count is exactly the exposure the stop rule exists to
    // bound. The mechanism is `mayISpend`, asked before EVERY attempt including
    // the retry, so the refusal comes from the ONE accountant rather than from a
    // second gate in the stage (AD-15).
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const backend = new FakeBackend({
      "discovery-1": [{ kind: "fail", failure: "model-error", usageUnknown: "cancelled in flight" }],
    })
    const ledger = { ...emptyLedger(), stopOnUnknownUsage: true }
    const discovered = await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger,
    })

    // ONE physical execution, not two. This is the assertion that would fail if
    // the retry were gated on anything other than the accountant.
    expect(backend.calls).toHaveLength(1)
    expect(ledger.unknownUsage.map((entry) => entry.attempt)).toEqual([1])
    expect(ledger.unknownUsage.map((entry) => entry.executionId)).toEqual(["exec-1"])

    // And nothing was invented to fill the gap: no entry, no zero, no total.
    expect(ledger.entries).toEqual([])
    expect(ledger.total).toEqual(emptyTokenUsage())
    // The retry was refused by the unknown-usage stop, with the budget unreached, so the drop-out names that stop.
    const droppedOut = discovered.warnings.find((w) => w.code === "model-dropped-out")
    expect(droppedOut?.message).toContain("failed once, and the unknown-usage stop (an earlier turn's usage was not reported) refused the retry")
    expect(droppedOut?.message).not.toContain("the budget refused the retry")

    // The slot still reports as a drop-out, because it IS one — the model
    // failed. What changed is only that MAD did not ask it a second time.
    expect(discovered.answered).toBe(0)
  })

  test("the unknown marker WINS over a `tokens` field on the same envelope", async () => {
    // The ORDER, pinned. A backend that sends both has told MAD two things about
    // one turn, and the honest reading is the one that does not put a number
    // where MAD cannot defend it — recording the tokens instead would be the
    // pre-2.3 behaviour arriving through a different door.
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const inner = new FakeBackend({
      "discovery-1": [{ kind: "ok", value: ONE_FINDING, usageUnknown: "the host reported no usage" }],
    })
    const both: ModelBackend = {
      capabilities: (slot) => inner.capabilities(slot),
      async runTurn(slot, instructions, input, schema, signal) {
        const envelope = await inner.runTurn(slot, instructions, input, schema, signal)
        return { ...envelope, tokens: tokens() }
      },
    }
    const ledger = emptyLedger()
    await discover({
      roster,
      backend: both,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger,
    })

    expect(ledger.entries).toHaveLength(0)
    expect(ledger.total).toEqual(emptyTokenUsage())
    expect(ledger.unknownUsage).toHaveLength(1)
  })

  test("the stage raises `usage-unquantified`, blaming no model and naming no number", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING, usageUnknown: "the host reported no usage" }],
    })
    const discovered = await result

    const unquantified = discovered.warnings.find((w) => w.code === "usage-unquantified")
    expect(unquantified).toBeDefined()
    expect(unquantified!.stage).toBe("discover")
    expect(unquantified!.message).toContain("the host reported no usage")
    // A settled, successful turn whose host omitted `tokens` is a WORKING model
    // and a working provider. The gap is MAD's own instrumentation, so no
    // provider or model name appears in it (AD-6).
    expect(unquantified!.message).not.toContain("anthropic")
    expect(unquantified!.message).not.toContain("claude-sonnet-4-5")
    expect(discovered.warnings.map((w) => w.code)).not.toContain("model-dropped-out")
    expect(unquantified!.detail).toMatchObject({ turns: 1 })
  })

  test("A RUN WHOSE USAGE IS COMPLETE RAISES NOTHING — the assertion above is not vacuous", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, ledger } = run(roster, { "discovery-1": [{ kind: "ok", value: ONE_FINDING }] })
    const discovered = await result

    expect(ledger.unknownUsage).toEqual([])
    expect(ledger.entries).toHaveLength(1)
    expect(discovered.warnings.map((w) => w.code)).not.toContain("usage-unquantified")
  })
})

describe("discover — a session MAD could not delete (story 2.3, AC3)", () => {
  test("it is DISCLOSED, and the turn it rides on still counts", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, ledger } = run(roster, {
      "discovery-1": [
        { kind: "ok", value: ONE_FINDING, cleanupUnresolved: "session.delete did not answer in 2000ms" },
      ],
    })
    const discovered = await result

    // Untidy on the host, not a failure of the review: the finding is kept, the
    // slot answered, and the turn was billed exactly as it would have been.
    expect(discovered.answered).toBe(1)
    expect(discovered.findings).toHaveLength(1)
    expect(discovered.droppedOut).toEqual([])
    expect(ledger.entries).toHaveLength(1)

    const cleanup = discovered.warnings.find((w) => w.code === "session-cleanup-unresolved")
    expect(cleanup).toBeDefined()
    expect(cleanup!.stage).toBe("discover")
    expect(cleanup!.message).toContain("session.delete did not answer in 2000ms")
    expect(cleanup!.detail).toMatchObject({ sessions: 1 })
    // It must never grow a degradation's voice, and least of all this one.
    expect(discovered.warnings.map((w) => w.code)).not.toContain("model-dropped-out")
  })

  test("a cleanup on the attempt the RETRY replaced is still disclosed", async () => {
    // The envelope carrying it is discarded by the retry loop, so a stage that
    // only read the LAST envelope would drop a session still sitting on the
    // host — the silent swallow AC3 exists to end.
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result } = run(roster, {
      "discovery-1": [
        { kind: "fail", failure: "model-error", cleanupUnresolved: "session.delete threw: ECONNRESET" },
        { kind: "ok", value: ONE_FINDING },
      ],
    })
    const discovered = await result

    expect(discovered.answered).toBe(1)
    const cleanup = discovered.warnings.find((w) => w.code === "session-cleanup-unresolved")
    expect(cleanup).toBeDefined()
    expect(cleanup!.message).toContain("ECONNRESET")
  })

  test("A RUN THAT CLOSED EVERY SESSION RAISES NOTHING", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result } = run(roster, { "discovery-1": [{ kind: "ok", value: ONE_FINDING }] })
    const discovered = await result

    expect(discovered.warnings.map((w) => w.code)).not.toContain("session-cleanup-unresolved")
  })
})

describe("discover — the per-request admission seam (story 2-5c)", () => {
  test("story 2-8c2 — each turn is handed its attempt's handle, wrapped in the stage's ledger gate", async () => {
    const admission = fakeAdmission(undefined, undefined, true)
    const { result, backend, ledger } = admitted({ "discovery-1": [{ kind: "ok", value: ONE_FINDING }] }, admission)
    await result
    expect(backend.admittedTurns).toHaveLength(1)
    const handle = backend.admittedTurns[0]!
    expect(await handle.admitStep()).toMatchObject({ ok: true, step: 2 })
    expect(admission.steps).toEqual([{ stage: "discover", slot: "discovery-1", attempt: 1, step: 2 }])
    // Once the run's own ledger refuses, a step is refused before the experiment is asked.
    ledger.cap = 1
    ledger.total = { ...ledger.total, input: ledger.total.input + 10 }
    const refused = await handle.admitStep()
    expect(refused).toMatchObject({ ok: false, cause: "budget" })
    expect(refused.ok ? "" : refused.reason).toContain("the run's own ledger refused a further discover request")
    expect(admission.steps).toHaveLength(1)
    // No journal line is written for it, so the ledger keeps the only record.
    expect(ledger.refusedSteps).toEqual([{ stage: "discover", reason: "the run's own ledger refused a further discover request inside this attempt" }])
  })

  test("story 2-8c2 — an admission that hands out no handle passes none to the backend", async () => {
    const admission = fakeAdmission()
    const { result, backend } = admitted({ "discovery-1": [{ kind: "ok", value: ONE_FINDING }] }, admission)
    await result
    expect(backend.admittedTurns).toEqual([undefined])
  })

  function admitted(
    script: Record<string, SlotScript>,
    admission: ReturnType<typeof fakeAdmission>,
    extra: { signal?: AbortSignal; slots?: number } = {},
  ) {
    const roster = rosterOf(extra.slots ?? 1, [
      ["anthropic", "claude-sonnet-4-5"],
      ["openai", "gpt-5"],
    ])
    const backend = new FakeBackend(script)
    const ledger = emptyLedger()
    return {
      backend,
      ledger,
      result: discover({
        roster,
        backend,
        instructions: DISCOVERY_INSTRUCTIONS,
        input: "diff",
        clock: fakeClock(),
        ledger,
        admission: admission.admission,
        ...(extra.signal === undefined ? {} : { signal: extra.signal }),
      }),
    }
  }

  test("every attempt asks, the retry included, and each is settled with its usage", async () => {
    const admission = fakeAdmission()
    const { result, backend } = admitted(
      { "discovery-1": [{ kind: "fail", failure: "model-error" }, { kind: "ok", value: ONE_FINDING }] },
      admission,
    )
    const discovered = await result
    expect(discovered.answered).toBe(1)
    expect(backend.calls).toHaveLength(2)
    expect(admission.asked).toEqual([
      { stage: "discover", slot: "discovery-1", attempt: 1 },
      { stage: "discover", slot: "discovery-1", attempt: 2 },
    ])
    expect(admission.settlements.map((entry) => entry.settlement)).toEqual([
      { kind: "usage", tokens: tokens() },
      { kind: "usage", tokens: tokens() },
    ])
  })

  test("a refused first attempt is a budget skip: never issued, never a drop-out", async () => {
    const admission = fakeAdmission(() => true)
    const { result, backend, ledger } = admitted({ "discovery-1": [{ kind: "ok", value: ONE_FINDING }] }, admission)
    const discovered = await result
    expect(backend.calls).toHaveLength(0)
    expect(discovered.skippedForBudget).toEqual(["discovery-1"])
    expect(discovered.droppedOut).toEqual([])
    expect(discovered.warnings.map((warning) => warning.code)).not.toContain("model-dropped-out")
    expect(ledger.entries).toHaveLength(0)
    expect(admission.settlements).toHaveLength(0)
  })

  test("a retry refused after the first attempt settled is not issued", async () => {
    const admission = fakeAdmission((request) => request.attempt === 2)
    const { result, backend } = admitted(
      { "discovery-1": [{ kind: "fail", failure: "model-error" }, { kind: "ok", value: ONE_FINDING }] },
      admission,
    )
    const discovered = await result
    expect(backend.calls).toHaveLength(1)
    expect(admission.settlements).toHaveLength(1)
    const dropped = discovered.warnings.find((warning) => warning.code === "model-dropped-out")
    expect(dropped?.message).toContain(
      "failed once, and the experiment's admission refused the retry (refused by the fake admission)",
    )
    expect(dropped?.message).not.toContain("the budget refused the retry")
  })

  test("the ledger's gate is asked first: a refused ledger never reaches admission", async () => {
    const admission = fakeAdmission()
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const backend = new FakeBackend({ "discovery-1": [{ kind: "ok", value: ONE_FINDING }] })
    await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: { ...emptyLedger(), cap: 0 },
      admission: admission.admission,
    })
    expect(admission.asked).toHaveLength(0)
    expect(backend.calls).toHaveLength(0)
  })

  test("a stop that lands while admission waits settles the request as never issued", async () => {
    const controller = new AbortController()
    const admission = fakeAdmission(undefined, () => controller.abort())
    const { result, backend, ledger } = admitted(
      { "discovery-1": [{ kind: "ok", value: ONE_FINDING }] },
      admission,
      { signal: controller.signal },
    )
    const discovered = await result
    expect(backend.calls).toHaveLength(0)
    expect(discovered.cancelled).toBe(true)
    expect(admission.settlements.map((entry) => entry.settlement)).toEqual([{ kind: "not-issued" }])
    expect(ledger.unknownUsage).toHaveLength(0)
  })

  test("unknown wins over tokens; neither field and a throw both settle unknown", async () => {
    const admission = fakeAdmission()
    const envelopes: Envelope<unknown>[] = [
      { ok: true, slot: "discovery-1", value: ONE_FINDING, tokens: tokens(), usageUnknown: { executionId: "exec-9", why: "host said so" } },
      { ok: true, slot: "discovery-2", value: ONE_FINDING },
    ]
    let call = 0
    const backend: ModelBackend = {
      capabilities: (): BackendCapabilities => ({ tools: true }),
      async runTurn<T>(slot: string, _i: string, _input: string, _schema: ZodType<T>): Promise<Envelope<T>> {
        call += 1
        if (slot === "discovery-3") throw new Error("socket closed")
        return envelopes[call - 1] as Envelope<T>
      },
    }
    const roster = rosterOf(3, [
      ["anthropic", "claude-sonnet-4-5"],
      ["openai", "gpt-5"],
      ["google", "gemini-2.5-pro"],
    ])
    await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
      limiter: createLimiter(1),
      admission: admission.admission,
    })
    const bySlot = (slot: string) => admission.settlements.filter((entry) => entry.request.slot === slot).map((entry) => entry.settlement)
    expect(bySlot("discovery-1")).toEqual([{ kind: "unknown", why: "host said so", executionId: "exec-9" }])
    expect(bySlot("discovery-2")[0]).toMatchObject({ kind: "unknown" })
    expect(bySlot("discovery-3").every((settlement) => settlement.kind === "unknown")).toBe(true)
    expect(bySlot("discovery-3").length).toBeGreaterThan(0)
  })

  test("absent, nothing is asked and the stage is what it was", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, backend } = run(roster, { "discovery-1": [{ kind: "ok", value: ONE_FINDING }] })
    expect((await result).answered).toBe(1)
    expect(backend.calls).toHaveLength(1)
  })
})

describe("discover — an admission refusal names its cause (story 2-5c review)", () => {
  test("the truncation warning names the admission's reason, not the run's ceiling", async () => {
    const admission = fakeAdmission(() => true)
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const discovered = await discover({
      roster,
      backend: new FakeBackend({ "discovery-1": [{ kind: "ok", value: ONE_FINDING }] }),
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: { ...emptyLedger(), cap: 255_000 },
      admission: admission.admission,
    })
    const truncated = discovered.warnings.find((warning) => warning.code === "discovery-truncated")
    expect(truncated?.message).toContain("the experiment's admission refused them (refused by the fake admission)")
    expect(truncated?.message).not.toContain("taken the run past")
    expect(truncated?.detail?.["admission"]).toEqual({ "discovery-1": "refused by the fake admission" })
    const reduced = discovered.warnings.find((warning) => warning.code === "denominator-reduced")
    expect(reduced?.message).toContain("the experiment's admission refused their turn")
  })

  test("a refused retry after a real failure records the admission's reason in the drop-out detail", async () => {
    const admission = fakeAdmission((request) => request.attempt === 2)
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const discovered = await discover({
      roster,
      backend: new FakeBackend({ "discovery-1": [{ kind: "fail", failure: "model-error" }] }),
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
      admission: admission.admission,
    })
    const dropped = discovered.warnings.find((warning) => warning.code === "model-dropped-out")
    expect(dropped?.detail?.["admission"]).toBe("refused by the fake admission")
  })
})

describe("discover — a host-reported abort (ledger #7)", () => {
  test("one call, its usage recorded, a turn-host-aborted warning, no drop-out, not cancelled", async () => {
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const { result, backend, ledger } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "host-aborted", message: "MessageAbortedError: aborted" }],
    })
    const discovered = await result

    expect(backend.calls).toHaveLength(1)
    expect(ledger.entries).toHaveLength(1)
    expect(ledger.entries[0]!.tokens).toEqual(tokens())
    expect(discovered.answered).toBe(0)
    expect(discovered.droppedOut).toEqual([])
    expect(discovered.cancelled).toBe(false)
    expect(discovered.warnings.some((w) => w.code === "model-dropped-out")).toBe(false)

    const aborted = discovered.warnings.filter((w) => w.code === "turn-host-aborted")
    expect(aborted).toHaveLength(1)
    expect(aborted[0]!.stage).toBe("discover")
    expect(aborted[0]!.detail).toEqual({
      slot: "discovery-1",
      model: "anthropic/claude-sonnet-4-5",
      attempts: 1,
      failure: "host-aborted",
      error: "MessageAbortedError: aborted",
    })
    expect(aborted[0]!.message).not.toMatch(/dropped out|failed|you stopped/i)
  })

  test("not retried when its usage is unknown either: one attempt, one unknown", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, backend, ledger } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "host-aborted", usageUnknown: "the host reported no usage" }],
    })
    await result
    expect(backend.calls).toHaveLength(1)
    expect(ledger.unknownUsage.map((entry) => entry.attempt)).toEqual([1])
  })

  test("the model-error control is still retried once", async () => {
    const roster = rosterOf(1, [["openai", "gpt-5"]])
    const { result, backend } = run(roster, {
      "discovery-1": [{ kind: "fail", failure: "model-error", message: "MessageAbortedError lookalike" }],
    })
    const discovered = await result
    expect(backend.calls).toHaveLength(2)
    expect(discovered.droppedOut).toEqual(["discovery-1"])
  })

  test("denominator-reduced names the host abort as its cause", async () => {
    const roster = rosterOf(2, [
      ["anthropic", "claude-sonnet-4-5"],
      ["openai", "gpt-5"],
    ])
    const { result } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
      "discovery-2": [{ kind: "fail", failure: "host-aborted" }],
    })
    const discovered = await result
    expect(discovered.answered).toBe(1)
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("1 did not answer: the host reported its turn aborted.")
    expect(reduced.message).not.toContain("you stopped")
    expect(reduced.detail).toMatchObject({ answered: 1, cancelled: false, hostAborted: 1 })
  })

  test("a cancelled run with a host abort counts each slot once: asked-and-aborted is not never-asked", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const { result } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
      "discovery-2": [{ kind: "fail", failure: "host-aborted" }],
      "discovery-3": [{ kind: "fail", failure: "cancelled" }],
    })
    const discovered = await result
    expect(discovered.cancelled).toBe(true)
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("Only 1 of 3 roster model(s) answered.")
    // The cancelled turn was issued, so it is not "never asked".
    expect(reduced.message).toContain("1 did not answer because the run was cancelled.")
    expect(reduced.message).not.toContain("never asked")
    expect(reduced.message).toContain("1 did not answer: the host reported its turn aborted.")
  })

  test("host abort + budget skip + cancellation: each cause has its own count, none is folded into another", async () => {
    // cap 200 -> discovery ceiling floor(200 * 0.3) = 60 = two billed turns, one
    // slot at a time: the abort and the cancelled turn bill, the third is refused.
    const { result } = runCapped(
      rosterOf(3, THREE_MODELS),
      {
        "discovery-1": [{ kind: "fail", failure: "host-aborted" }],
        "discovery-2": [{ kind: "fail", failure: "cancelled" }],
        "discovery-3": [{ kind: "ok", value: ONE_FINDING }],
      },
      200,
    )
    const discovered = await result
    expect(discovered.skippedForBudget).toEqual(["discovery-3"])
    expect(discovered.cancelled).toBe(true)
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("Only 0 of 3 roster model(s) answered.")
    expect(reduced.message).toContain("1 did not answer because the run was cancelled.")
    expect(reduced.message).toContain("1 were never asked: the budget ran out before their turn.")
    expect(reduced.message).toContain("1 did not answer: the host reported its turn aborted.")
    expect(reduced.message).not.toContain("you stopped the run")
    expect(reduced.message).not.toContain("The remaining")
  })

  test("a stop before a slot was asked is still 'never asked', beside a host abort", async () => {
    const roster = rosterOf(2, THREE_MODELS)
    const controller = new AbortController()
    // discovery-1's turn settles host-aborted and the user stops the run while
    // it is out; with one slot at a time, discovery-2 is then never issued.
    const backend: ModelBackend = {
      capabilities: () => ({ tools: true }),
      async runTurn(slot) {
        controller.abort()
        return { ok: false, slot, failure: "host-aborted", message: "MessageAbortedError: aborted", tokens: tokens() }
      },
    }
    const discovered = await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
      limiter: createLimiter(1),
      signal: controller.signal,
    })
    const reduced = discovered.warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("1 were never asked: you stopped the run.")
    // Not "the remaining": the aborted slot is not one of the stop's.
    expect(reduced.message).not.toContain("The remaining")
    expect(reduced.message).toContain("1 did not answer: the host reported its turn aborted.")
  })

  test("two pool aborts read in the plural", async () => {
    const roster = rosterOf(3, THREE_LINEAGES)
    const { result } = run(roster, {
      "discovery-1": [{ kind: "ok", value: ONE_FINDING }],
      "discovery-2": [{ kind: "fail", failure: "host-aborted" }],
      "discovery-3": [{ kind: "fail", failure: "host-aborted" }],
    })
    const reduced = (await result).warnings.find((w) => w.code === "denominator-reduced")!
    expect(reduced.message).toContain("2 did not answer: the host reported their turns aborted.")
    expect(reduced.message).not.toContain("never asked")
  })

  test("a lens abort does not move the pool denominator and is not a drop-out", async () => {
    const roster = rosterOf(3, THREE_LINEAGES, ["security", "performance"])
    const script = lensedScript()
    script["discovery-lens-security"] = [{ kind: "fail", failure: "host-aborted" }]
    const backend = new FakeBackend(script)
    const discovered = await discoverLensed(roster, script, backend)
    expect(backend.calls.filter((c) => c.slot === "discovery-lens-security")).toHaveLength(1)
    expect(discovered.answered).toBe(3)
    expect(discovered.droppedOut).toEqual([])
    expect(discovered.warnings.some((w) => w.code === "denominator-reduced")).toBe(false)
    const aborted = discovered.warnings.find((w) => w.code === "turn-host-aborted")!
    expect(aborted.detail!.slot).toBe("discovery-lens-security")
  })
})

// CAP-5 (#160) — what the record keeps, and does not keep, about a failure.
describe("discover — a failure the record does not keep, and what a budget skip proves", () => {
  test("A FAILED FIRST ATTEMPT WHOSE RETRY THE STOP CANCELLED leaves no drop-out behind", async () => {
    const controller = new AbortController()
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]])
    const backend = new FakeBackend(
      { "discovery-1": [{ kind: "fail", failure: "model-error", message: "provider error" }, { kind: "ok", value: ONE_FINDING }] },
      {},
      {},
      () => controller.abort(),
    )
    const discovered = await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
      signal: controller.signal,
    })
    // The first attempt was issued and failed; the retry was never issued.
    expect(backend.calls).toHaveLength(1)
    expect(discovered.cancelled).toBe(true)
    expect(discovered.answered).toBe(0)
    expect(discovered.droppedOut).toEqual([])
    expect(discovered.skippedForBudget).toEqual([])
    // Nothing on the stage's result records that a model failed.
    expect(discovered.warnings.some((warning) => warning.code === "model-dropped-out")).toBe(false)
  })

  test("A BUDGET SKIP ISSUED NO TURN: a slot is listed only when its first attempt was refused", async () => {
    // The refused-retry half is pinned above ("failed once, and the budget
    // refused the retry"): a slot whose retry is refused is a drop-out, never a
    // skip. Here every pool slot is refused at its first attempt.
    const admission = fakeAdmission((request) => !request.slot.startsWith("discovery-lens-"))
    const roster = rosterOf(1, [["anthropic", "claude-sonnet-4-5"]], ["security"])
    const backend = new FakeBackend({
      "discovery-lens-security": [{ kind: "ok", value: { findings: [] } }],
    })
    const discovered = await discover({
      roster,
      backend,
      instructions: DISCOVERY_INSTRUCTIONS,
      resolveLens: fakeResolveLens,
      input: "diff",
      clock: fakeClock(),
      ledger: emptyLedger(),
      admission: admission.admission,
    })
    expect(discovered.skippedForBudget).toEqual(["discovery-1"])
    expect(backend.calls.map((call) => call.slot)).not.toContain("discovery-1")
    // BUT A LENS SLOT CAN STILL BE ASKED on this run: the admission is asked per
    // slot. The pool answered nothing and nothing dropped out, which is the
    // output's budget-only branch, so its headline cannot say no model was asked.
    expect(backend.calls.map((call) => call.slot)).toEqual(["discovery-lens-security"])
    expect(discovered.answered).toBe(0)
    expect(discovered.droppedOut).toEqual([])
  })
})
