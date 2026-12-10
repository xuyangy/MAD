import { describe, expect, test } from "bun:test"

import { spentTokens } from "../core/budget/ledger.ts"
import { CUMULATIVE_SHARE } from "../core/budget/presets.ts"
import type { Finding } from "../core/domain/finding.ts"
import type { RunRecord } from "../core/domain/run-record.ts"
import type { Warning } from "../core/domain/warning.ts"
import { emptyTokenUsage } from "../core/domain/run-record.ts"
import type { ChangeSet } from "../core/ports/repo.ts"
import { selectRoster } from "../core/roster/select.ts"
import { forkPreparedReview, prepareReview } from "../core/run/review.ts"
import { FakeBackend, candidate, fakeChange, fakeClock } from "../core/test-support/fakes.ts"
import {
  MANIFEST_FILE,
  MANIFEST_SCHEMA_VERSION,
  buildManifest,
  fromPersistedFindings,
  known,
  toPersistedFindings,
  unknownValue,
  type EvaluationIdentity,
  type UsageCompleteness,
} from "./manifest.ts"
import { parseManifest } from "./read-bundle.ts"
import { manifestFor } from "./read-bundle.fixture.ts"

function finding(id: string, over: Partial<Finding> = {}): Finding {
  return {
    id,
    claim: `claim ${id}`,
    reasoning: `reasoning ${id}`,
    locus: { file: "src/a.ts", startLine: 1, endLine: 2 },
    severity: "medium",
    author: "discovery-1",
    source: "pool",
    history: [],
    ...over,
  } as Finding
}

function record(over: Partial<RunRecord> = {}): RunRecord {
  const canonical = finding("f1", { clusterId: "c1", mergedIds: ["f2"] })
  const absorbed = finding("f2")
  return {
    runId: "run-0001",
    startedAt: "2026-09-10T00:00:00.000Z",
    finishedAt: "2026-09-10T00:01:00.000Z",
    roster: {
      slots: [
        {
          slot: "discovery-1",
          providerId: "anthropic",
          modelId: "claude-sonnet-4-5",
          identity: "claude-sonnet-4",
          lineage: { family: "claude", verified: true } as never,
          toolcall: true,
          alsoAvailableVia: [],
        },
      ],
      lensSlots: [],
      requested: 3,
      distinctLineages: 1,
      providers: ["anthropic"],
    },
    answered: 1,
    findings: [canonical],
    pool: [canonical, absorbed],
    lensInstructions: [],
    threshold: 0.5,
    maxRounds: 2,
    warnings: [],
    ledger: {
      entries: [
        { slot: "discovery-1", stage: "discover", attempt: 1, tokens: { ...emptyTokenUsage(), input: 10, output: 20 } },
      ],
      total: { ...emptyTokenUsage(), input: 10, output: 20 },
      cap: 1000,
      maxConcurrency: 4,
      shares: CUMULATIVE_SHARE,
      // Story 2.3 — REQUIRED FIELDS, WRITTEN OUT even though the `as RunRecord`
      // assertion at the bottom of this builder would have let them be omitted
      // silently. This fixture is what `buildManifest` reads, and a ledger whose
      // `unknownUsage` is `undefined` at run time is a fixture that would make
      // an audit verdict of "complete" pass for the wrong reason.
      unknownUsage: [],
      stopOnUnknownUsage: false,
    },
    ...over,
  } as RunRecord
}

const change: ChangeSet = {
  description: "HEAD~1..HEAD",
  files: ["src/a.ts"],
  diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@\n-old\n+new\n",
}

const identity: EvaluationIdentity = {
  protocolVersion: known(1),
  protocolHash: known("sha256:aaa"),
  fixtureVersion: unknownValue("--fixture-version was not given"),
  fixtureHash: unknownValue("--fixture-hash was not given"),
  codeRevision: known({ commit: "13eadc6", dirty: false }),
  armId: "on",
  repeatId: 0,
}

describe("the manifest is versioned and named", () => {
  test("schema version and filename are constants the reader can rely on", () => {
    expect(MANIFEST_SCHEMA_VERSION).toBe(1)
    expect(MANIFEST_FILE).toBe("manifest.json")
  })
})

describe("AC1 — every field group FR1 names is present", () => {
  const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(3) })

  test("code revision, protocol and fixture versions, arm and repeat id", () => {
    expect(manifest.identity.codeRevision).toEqual(known({ commit: "13eadc6", dirty: false }))
    expect(manifest.identity.protocolVersion).toEqual(known(1))
    expect(manifest.identity.fixtureVersion.kind).toBe("unknown")
    expect(manifest.identity.armId).toBe("on")
    expect(manifest.identity.repeatId).toBe(0)
  })

  test("the change carries BOTH the base/target identifier and a content hash", () => {
    expect(manifest.identity.changeId.description).toBe("HEAD~1..HEAD")
    expect(manifest.identity.changeId.diffHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(manifest.identity.changeId.files).toEqual(["src/a.ts"])
  })

  test("every slot's resolved provider and model identity", () => {
    expect(manifest.roster.slots[0]).toMatchObject({
      slot: "discovery-1",
      providerId: "anthropic",
      modelId: "claude-sonnet-4-5",
    })
  })

  test("the roster degradation state", () => {
    expect(manifest.roster.requested).toBe(3)
    expect(manifest.roster.filled).toBe(1)
    expect(manifest.roster.answered).toBe(1)
    expect(manifest.roster.distinctLineages).toBe(1)
    expect(manifest.roster.skippedForBudget).toEqual([])
  })

  test("every dial in force, as the RECORD stamped it", () => {
    expect(manifest.dials).toMatchObject({
      threshold: 0.5,
      maxRounds: 2,
      maxConcurrency: 4,
      cap: 1000,
    })
    expect(manifest.dials.shares).toEqual(CUMULATIVE_SHARE)
    expect(manifest.dials.preset.kind).toBe("unknown")
  })

  test("per-stage token spend against its ceiling", () => {
    expect(manifest.spend.perStage.map((row) => row.stage)).toEqual(["discover", "debate", "judge"])
    expect(manifest.spend.perStage[0]).toMatchObject({ spent: 30, ceiling: 300 })
    expect(manifest.spend.total).toMatchObject({ input: 10, output: 20 })
  })

  test("the run's completion status", () => {
    expect(manifest.status.completion).toBe("completed")
    expect(manifest.status.cancelledAt.kind).toBe("unknown")
  })

  test("the raw stage outputs are pointed at, not duplicated", () => {
    expect(manifest.stageOutputs.recordFile).toBe("record.json")
    expect(manifest.stageOutputs.turnFiles).toEqual(known(3))
  })
})

describe("AC4 — nothing is inferred; an unknown says so", () => {
  test("a preset the caller never named is an explicit unknown, not `normal`", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(0) })
    expect(manifest.dials.preset).toEqual(unknownValue("the caller named no preset"))
  })

  test("a run with no finishedAt is unfinished, never back-dated", () => {
    const manifest = buildManifest({
      record: record({ finishedAt: undefined }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(manifest.run.finishedAt.kind).toBe("unknown")
    expect(manifest.status.completion).toBe("unfinished")
  })

  test("a stage that never ran is `did-not-run`, never all-zero counts", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(0) })
    expect(manifest.status.routeCounts).toEqual({ kind: "did-not-run" })
    expect(manifest.status.debateCounts).toEqual({ kind: "did-not-run" })
    expect(manifest.status.judgeCounts).toEqual({ kind: "did-not-run" })
  })

  test("a stage that ran carries its own counts", () => {
    const counts = { toDebate: 1, toJudge: 2, toJudgeAtThreshold: 2, toJudgeNoPrior: 0 }
    const manifest = buildManifest({
      record: record({ routeCounts: counts }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(manifest.status.routeCounts).toEqual({ kind: "ran", counts })
  })

  test("a cancelled run names the stage it stopped at, and reads `cancelled`", () => {
    const manifest = buildManifest({
      record: record({ cancelled: { stage: "debate" } }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(manifest.status.completion).toBe("cancelled")
    expect(manifest.status.cancelledAt).toEqual(known("debate"))
  })

  test("a degradation warning makes the run `degraded`; a disclosure does not", () => {
    const degraded = buildManifest({
      record: record({
        warnings: [{ code: "model-dropped-out", stage: "discover", message: "a model dropped out" }],
      }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(degraded.status.completion).toBe("degraded")
    expect(degraded.status.warnings[0]).toMatchObject({ code: "model-dropped-out", disclosure: false })

    const disclosed = buildManifest({
      record: record({
        warnings: [{ code: "provider-fan-out", stage: "roster", message: "code goes to anthropic" }],
      }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(disclosed.status.completion).toBe("completed")
    expect(disclosed.status.warnings[0]).toMatchObject({ code: "provider-fan-out", disclosure: true })
  })
})

/**
 * AC5 (story 2.3) — THIS BLOCK IS A DELIBERATE REWRITE, and the three tests it
 * replaces were right when they were written.
 *
 * Story 2.2 shipped `UsageCompleteness = "unaudited"` and pinned exactly that:
 * the only value was `unaudited`, no run shape could produce another, and a
 * `@ts-expect-error` asserted that `"complete"` did not even type-check. Those
 * tests were pinning the absence of a mechanism, which is what 2.2 had. Story
 * 2.3 built the mechanism (`core/budget/ledger.ts`'s `usageIsComplete` over
 * `TokenLedger.unknownUsage`), so the assertions that said "MAD cannot answer
 * this" now pin a lie rather than guard against one. They are rewritten to pin
 * the three answers instead, and the type-level guard is kept — pointed at a
 * value outside the widened union rather than deleted, because a union that
 * accepts anything is not a guard.
 */
describe("AC5 — usage completeness is an audit verdict, not a placeholder", () => {
  test("a ledger holding no unknown reads `complete`, and its exposure is quantified", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(0) })
    expect(manifest.spend.usageCompleteness).toBe("complete")
    expect(manifest.spend.unknownUsage).toEqual([])
    expect(manifest.spend.unknownUsageCount).toBe(0)
    expect(manifest.spend.exposure).toBe("quantified")
  })

  test("an unknown execution reads `incomplete`, and its identity and count ride beside it", () => {
    const unknown = {
      slot: "discovery-2",
      stage: "discover",
      attempt: 1,
      executionId: "exec-7",
      why: "the host settled the turn and reported no tokens",
    }
    const manifest = buildManifest({
      record: record({ ledger: { ...record().ledger, unknownUsage: [unknown] } }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(manifest.spend.usageCompleteness).toBe("incomplete")
    expect(manifest.spend.unknownUsage).toEqual([unknown])
    expect(manifest.spend.unknownUsageCount).toBe(1)
    // `evaluation-protocol.md:337-338` — the label is the protocol's word, and
    // the observed total is still written beside it rather than suppressed.
    expect(manifest.spend.exposure).toBe("unquantified")
    expect(manifest.spend.total).toEqual({ ...emptyTokenUsage(), input: 10, output: 20 })
  })

  test("no run shape talks the verdict out of `incomplete` while an unknown stands", () => {
    const withUnknown = {
      ...record().ledger,
      unknownUsage: [
        { slot: "discovery-1", stage: "judge", attempt: 2, executionId: "exec-1", why: "cancelled in flight" },
      ],
    }
    const shapes: Partial<RunRecord>[] = [
      { ledger: withUnknown },
      { ledger: withUnknown, finishedAt: undefined },
      { ledger: withUnknown, cancelled: { stage: "judge" } },
      {
        ledger: withUnknown,
        warnings: [{ code: "model-dropped-out", stage: "discover", message: "dropped" }],
      },
      { ledger: { ...withUnknown, cap: null } },
    ]
    for (const shape of shapes) {
      const manifest = buildManifest({ record: record(shape), change, identity, turnFiles: known(0) })
      expect(manifest.spend.usageCompleteness).toBe("incomplete")
      expect(manifest.spend.exposure).toBe("unquantified")
    }
  })

  test("a record carrying NO unknown-usage collection reads `unaudited` — absent is not none", () => {
    // The pre-2.3 ledger shape, which `RunRecord`'s type no longer permits and a
    // JSON file on disk or a JavaScript caller can still hand over. An audit that
    // never ran must not read as an audit that found nothing: that is the same
    // absent/none collapse `TokenLedger.unknownUsage` is required in order to
    // prevent, one layer out.
    const legacy = { ...record().ledger } as Record<string, unknown>
    delete legacy.unknownUsage
    const manifest = buildManifest({
      record: record({ ledger: legacy as never }),
      change,
      identity,
      turnFiles: known(0),
    })
    expect(manifest.spend.usageCompleteness).toBe("unaudited")
    expect(manifest.spend.unknownUsage).toEqual([])
    expect(manifest.spend.unknownUsageCount).toBe(0)
    // NOT `quantified`. An empty identity list under an `unaudited` verdict is
    // "no audit produced one", never "there were none".
    expect(manifest.spend.exposure).toBe("unquantified")
  })

  test("the union is still the guard: a value outside the three is not assignable", () => {
    const audited: UsageCompleteness = "complete"
    expect(String(audited)).toBe("complete")
    // @ts-expect-error — AC5. The union widened to three named verdicts and no
    // further. A fourth spelling reaching this field would be a reader branching
    // on a word nobody decided the meaning of.
    const invented: UsageCompleteness = "probably-fine"
    expect(String(invented)).toBe("probably-fine")
  })
})

describe("the manifest is the identity a reader compares on", () => {
  test("two builds over the same inputs are byte-identical", () => {
    const a = JSON.stringify(buildManifest({ record: record(), change, identity, turnFiles: known(1) }))
    const b = JSON.stringify(buildManifest({ record: record(), change, identity, turnFiles: known(1) }))
    expect(a).toBe(b)
  })

  test("a different diff is a different hash", () => {
    const a = buildManifest({ record: record(), change, identity, turnFiles: known(1) })
    const b = buildManifest({
      record: record(),
      change: { ...change, diff: `${change.diff}+one more line\n` },
      identity,
      turnFiles: known(1),
    })
    expect(a.identity.changeId.diffHash).not.toBe(b.identity.changeId.diffHash)
  })
})

describe("AC6 — the persisted finding form round-trips", () => {
  test("the pool is the union and canonicalIds is the ordered canonical subset", () => {
    const persisted = toPersistedFindings(record())
    expect(persisted.pool).toHaveLength(2)
    expect(persisted.canonicalIds).toEqual(["f1"])
  })

  test("reconstructed findings are THE SAME OBJECTS as their pool entries", () => {
    const persisted = JSON.parse(JSON.stringify(toPersistedFindings(record())))
    const back = fromPersistedFindings(persisted)
    if (!back.ok) throw new Error(back.reason)
    expect(back.findings[0]).toBe(back.pool[0])
  })

  test("canonical order is preserved and never re-derived", () => {
    const a = finding("a", { clusterId: "c" })
    const b = finding("b", { clusterId: "c" })
    const c = finding("c")
    const back = fromPersistedFindings({ pool: [c, b, a], canonicalIds: ["b", "a"] })
    if (!back.ok) throw new Error(back.reason)
    expect(back.findings.map((f) => f.id)).toEqual(["b", "a"])
  })

  test("a canonical finding does NOT alias its absorbed members", () => {
    const persisted = JSON.parse(JSON.stringify(toPersistedFindings(record())))
    const back = fromPersistedFindings(persisted)
    if (!back.ok) throw new Error(back.reason)
    expect(back.findings[0]!.mergedIds).toEqual(["f2"])
    expect(back.findings).not.toContain(back.pool[1])
  })

  test("duplicate pool ids are refused rather than silently deduped", () => {
    const back = fromPersistedFindings({ pool: [finding("x"), finding("x")], canonicalIds: ["x"] })
    expect(back.ok).toBe(false)
  })

  test("a dangling canonical id is refused", () => {
    const back = fromPersistedFindings({ pool: [finding("x")], canonicalIds: ["y"] })
    expect(back.ok).toBe(false)
  })

  test("a repeated canonical id is refused", () => {
    const back = fromPersistedFindings({ pool: [finding("x")], canonicalIds: ["x", "x"] })
    expect(back.ok).toBe(false)
  })

  test("a dangling membership reference is refused", () => {
    const back = fromPersistedFindings({
      pool: [finding("x", { mergedIds: ["gone"] })],
      canonicalIds: ["x"],
    })
    expect(back.ok).toBe(false)
  })
})

describe("story 2.5A — the routing policy is a dial the manifest always states", () => {
  test("an ordinary record, which carries no policy, is written as `shipped`", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(3) })
    expect(manifest.dials.routingPolicy).toBe("shipped")
  })

  test("a debate-off record is written as `debate-off`", () => {
    const manifest = buildManifest({
      record: record({ routingPolicy: "debate-off" }),
      change,
      identity,
      turnFiles: known(3),
    })
    expect(manifest.dials.routingPolicy).toBe("debate-off")
  })
})

describe("ledger provenance in the manifest (story 2.5A, 2-5b)", () => {
  test("a run that was never forked: forkedFrom is an unknown with its reason, and nothing is inherited", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(3) })
    expect(manifest.run.forkedFrom).toEqual(unknownValue("the run was not forked"))
    expect(manifest.spend.origin.inherited).toEqual({ tokens: emptyTokenUsage(), turns: 0, unknown: 0 })
    expect(manifest.spend.origin.executedHere).toEqual(manifest.spend.origin.attributed)
    expect(manifest.spend.origin.attributed).toEqual({ tokens: manifest.spend.total, turns: 1, unknown: 0 })
  })

  test("A BLANK PARENT ID IS UNKNOWN, never a known empty string", () => {
    // `parseManifest` requires a non-empty string, so `known("")` would be a
    // manifest this writer emits and its own reader refuses. `forkPreparedReview`
    // cannot mint one, so the shape arrives from a JavaScript caller.
    for (const blank of ["", "   "]) {
      const manifest = buildManifest({
        record: record({ forkedFrom: blank }),
        change,
        identity,
        turnFiles: known(3),
      })
      expect(manifest.run.forkedFrom, JSON.stringify(blank)).toEqual(
        unknownValue("the run was not forked"),
      )
    }
  })

  test("a forked run: forkedFrom names the source and the split carries the inherited rows", () => {
    const base = record()
    const manifest = buildManifest({
      record: record({
        forkedFrom: "run-P",
        ledger: {
          ...base.ledger,
          entries: [{ ...base.ledger.entries[0]!, origin: { runId: "run-P", entry: 0 } }],
          unknownUsage: [
            {
              slot: "discovery-1",
              stage: "discover",
              attempt: 2,
              executionId: "exec-P",
              why: "the host reported no usage",
              origin: { runId: "run-P" },
            },
          ],
        },
      }),
      change,
      identity,
      turnFiles: known(3),
    })
    expect(manifest.run.forkedFrom).toEqual(known("run-P"))
    expect(manifest.spend.origin.inherited).toEqual({ tokens: manifest.spend.total, turns: 1, unknown: 1 })
    expect(manifest.spend.origin.executedHere).toEqual({ tokens: emptyTokenUsage(), turns: 0, unknown: 0 })
    expect(manifest.spend.unknownUsage[0]!.origin).toEqual({ runId: "run-P" })
    // perStage is attributed and unsplit: the inherited row is in its stage's figure, though nothing executed here.
    const inheritedStage = base.ledger.entries[0]!.stage
    const stageRow = manifest.spend.perStage.find((row) => row.stage === inheritedStage)!
    expect(stageRow.spent).toBeGreaterThan(0)
    expect(manifest.spend.perStage.reduce((sum, row) => sum + row.spent, 0)).toBe(spentTokens(manifest.spend.total))
  })

  test("A RECORD WITH NO UNKNOWN-USAGE COLLECTION still writes a split that agrees with its audit", () => {
    const base = record()
    const legacy = record({ ledger: { ...base.ledger, unknownUsage: undefined as never } })
    const manifest = buildManifest({ record: legacy, change, identity, turnFiles: known(3) })
    expect(manifest.spend.usageCompleteness).toBe("unaudited")
    expect(manifest.spend.origin.attributed.unknown).toBe(manifest.spend.unknownUsageCount)
  })

  test("PERSISTED FORM: a real fork's branch manifest rebuilds the same aliasing and canonical order", async () => {
    const { roster, warnings } = selectRoster(
      [candidate("anthropic", "claude-sonnet-4-5"), candidate("openai", "gpt-5")],
      { slots: 2, providerConfigKey: "provider" },
    )
    const raised = {
      claim: "Fee is computed before the rate is validated.",
      reasoning: "If `rate` is NaN the total silently becomes NaN.",
      severity: "high",
      file: "src/pay.ts",
      startLine: 12,
      endLine: 14,
    }
    const other = { ...raised, claim: "The retry loop has no ceiling.", file: "src/retry.ts", startLine: 30, endLine: 30 }
    const clock = fakeClock()
    const prepared = await prepareReview({
      roster,
      backend: new FakeBackend({
        "discovery-1": [{ kind: "ok", value: { findings: [other, raised] } }],
        "discovery-2": [{ kind: "ok", value: { findings: [raised] } }],
      }),
      clock,
      change: fakeChange(),
      priorWarnings: warnings,
    })
    const [branch] = forkPreparedReview(prepared, clock, 2)
    const merged = branch!.record.findings.find((f) => (f.mergedIds ?? []).length > 0)
    expect(merged).toBeDefined()

    const manifest = buildManifest({ record: branch!.record, change, identity, turnFiles: known(0) })
    const onDisk = JSON.parse(JSON.stringify(manifest.findings)) as typeof manifest.findings
    const back = fromPersistedFindings(onDisk)
    if (!back.ok) throw new Error(back.reason)

    expect(back.findings.map((f) => f.id)).toEqual(branch!.record.findings.map((f) => f.id))
    for (const canonical of back.findings) {
      expect(canonical).toBe(back.pool.find((f) => f.id === canonical.id)!)
    }
    const rebuilt = back.findings.find((f) => f.id === merged!.id)!
    expect(rebuilt.mergedIds).toEqual(merged!.mergedIds)
    for (const id of rebuilt.mergedIds!) expect(rebuilt).not.toBe(back.pool.find((f) => f.id === id)!)
  })

  test("THE WRITER'S OWN MANIFEST SATISFIES THE READER, forked and unforked", async () => {
    // The only place `buildManifest`'s output meets `parseManifest`. The reader's
    // conservation rules (`read-bundle.ts`'s `provenanceProblem`) and the writer's
    // split are otherwise kept in agreement by two hand-rolled fixtures that can
    // drift apart without anything failing — and the rules are arithmetic OVER the
    // writer's fields, so a disagreement is a bundle MAD writes and cannot read.
    const base = record()
    const forked = record({
      forkedFrom: "run-P",
      ledger: {
        ...base.ledger,
        entries: [{ ...base.ledger.entries[0]!, origin: { runId: "run-P", entry: 0 } }],
        unknownUsage: [
          {
            slot: "discovery-1",
            stage: "discover",
            attempt: 2,
            executionId: "exec-P",
            why: "the host reported no usage",
            origin: { runId: "run-P" },
          },
        ],
      },
    })

    for (const [name, rec] of [
      ["never forked", base],
      ["forked", forked],
    ] as const) {
      const manifest = buildManifest({ record: rec, change, identity, turnFiles: known(0) })
      const onDisk: unknown = JSON.parse(JSON.stringify(manifest))
      const parsed = parseManifest(onDisk)
      expect(parsed.ok, `${name}: ${parsed.ok ? "" : parsed.reason}`).toBe(true)
      if (!parsed.ok) continue
      expect(parsed.value.run.forkedFrom, name).toEqual(manifest.run.forkedFrom)
      expect(parsed.value.spend.origin, name).toEqual(manifest.spend.origin)
    }
  })
})

describe("ledger #22 — an inherited warning's origin survives the manifest", () => {
  const caller: Warning = { code: "session-cleanup-unresolved", stage: "discover", message: "a session could not be deleted" }
  const read = (value: unknown) => parseManifest(JSON.parse(JSON.stringify(value)))
  const written = () =>
    buildManifest({
      record: record({
        runId: "run-B",
        forkedFrom: "run-S",
        warnings: [
          { ...caller, origin: { runId: "run-S", warning: 0 } },
          { ...caller, origin: { runId: "run-S", warning: 1 }, detail: { secret: "kept out" } },
          // Another run's identical warning, unmarked.
          { ...caller },
        ],
      }),
      change,
      identity,
      turnFiles: known(0),
    })

  test("the round trip keeps both references distinct and leaves an unmarked same-text warning unmarked", () => {
    const parsed = read(written())
    expect(parsed.ok, parsed.ok ? "" : parsed.reason).toBe(true)
    if (!parsed.ok) return
    const warnings = parsed.value.status.warnings
    expect(warnings.map((w) => w.message)).toEqual([caller.message, caller.message, caller.message])
    expect(warnings[0]!.origin).toEqual({ runId: "run-S", warning: 0 })
    expect(warnings[1]!.origin).toEqual({ runId: "run-S", warning: 1 })
    expect("origin" in warnings[2]!).toBe(false)
    for (const warning of warnings) {
      expect("detail" in warning).toBe(false)
      expect(warning.message).not.toContain("run-S")
    }
  })

  test("the manifest copies the origin into a fresh object", () => {
    const source = record({ warnings: [{ ...caller, origin: { runId: "run-S", warning: 0 } }] })
    const manifest = buildManifest({ record: source, change, identity, turnFiles: known(0) })
    expect(manifest.status.warnings[0]!.origin).toEqual({ runId: "run-S", warning: 0 })
    expect(manifest.status.warnings[0]!.origin).not.toBe(source.warnings[0]!.origin)
  })

  test("an ordinary run's warning carries no origin key, and a legacy manifest without one reads", () => {
    const manifest = buildManifest({ record: record({ warnings: [{ ...caller }] }), change, identity, turnFiles: known(0) })
    expect("origin" in manifest.status.warnings[0]!).toBe(false)
    const parsed = read(manifest)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect("origin" in parsed.value.status.warnings[0]!).toBe(false)
  })

  test.each([
    ["{ runId, warning: 0 }", { runId: "run-S", warning: 0 }, true],
    ["an empty runId", { runId: "", warning: 0 }, false],
    ["a negative position", { runId: "run-S", warning: -1 }, false],
    ["a fractional position", { runId: "run-S", warning: 1.5 }, false],
    ["an unsafe position", { runId: "run-S", warning: 2 ** 53 }, false],
    ["NaN", { runId: "run-S", warning: Number.NaN }, false],
    ["Infinity", { runId: "run-S", warning: Number.POSITIVE_INFINITY }, false],
    ["a string position", { runId: "run-S", warning: "0" }, false],
    ["a numeric runId", { runId: 7, warning: 0 }, false],
    ["a missing runId", { warning: 0 }, false],
    ["a missing position", { runId: "run-S" }, false],
    ["null", null, false],
    ["undefined", undefined, false],
    ["a string", "run-S:0", false],
    ["an array", ["run-S", 0], false],
    ["a whitespace-only runId", { runId: "   ", warning: 0 }, false],
    ["an extra key", { runId: "run-S", warning: 0, stage: "discover" }, false],
  ] as const)("the parser on an origin of %s", (_name, origin, ok) => {
    // `origin` is set after the JSON round trip and the edited value goes to
    // `parseManifest` as an object, so the `undefined` row reaches the parser as a
    // present key whose value is `undefined`.
    const onDisk = JSON.parse(JSON.stringify(written())) as { status: { warnings: Record<string, unknown>[] } }
    onDisk.status.warnings[2] = { ...onDisk.status.warnings[2], origin }
    const parsed = parseManifest(onDisk)
    expect(parsed.ok).toBe(ok)
    if (!parsed.ok) expect(parsed.reason).toContain("`status.warnings[2].origin`")
  })

  test("an origin on a manifest with no known `run.forkedFrom` fails", () => {
    const manifest = buildManifest({
      record: record({ warnings: [{ ...caller, origin: { runId: "run-S", warning: 0 } }] }),
      change,
      identity,
      turnFiles: known(0),
    })
    const parsed = read(manifest)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("`status.warnings[0].origin` but no known `run.forkedFrom`")
  })

  test("an origin naming the manifest's own run fails", () => {
    const onDisk = JSON.parse(JSON.stringify(written())) as { status: { warnings: Record<string, unknown>[] } }
    onDisk.status.warnings[0] = { ...onDisk.status.warnings[0], origin: { runId: "run-B", warning: 0 } }
    const parsed = parseManifest(onDisk)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("`status.warnings[0].origin` naming its own run")
  })

  test("a committed pre-change forked manifest still parses and carries no origin", async () => {
    const path = new URL(
      "./evidence/paired-oauth-evaluation-run-5-bundle/on/0/run-0muxufnbb-0016/manifest.json",
      import.meta.url,
    )
    const parsed = parseManifest(JSON.parse(await Bun.file(path).text()))
    expect(parsed.ok, parsed.ok ? "" : parsed.reason).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.run.forkedFrom.kind).toBe("known")
    expect(parsed.value.status.warnings.length).toBeGreaterThan(0)
    for (const warning of parsed.value.status.warnings) expect("origin" in warning).toBe(false)
  })

  test("a real fork into two arms: each arm's manifest keeps both distinct references", async () => {
    const { roster, warnings } = selectRoster(
      [candidate("anthropic", "claude-sonnet-4-5"), candidate("openai", "gpt-5")],
      { slots: 2, providerConfigKey: "provider" },
    )
    const clock = fakeClock()
    const prepared = await prepareReview({
      roster,
      backend: new FakeBackend({
        "discovery-1": [{ kind: "ok", value: { findings: [] } }],
        "discovery-2": [{ kind: "ok", value: { findings: [] } }],
      }),
      clock,
      change: fakeChange(),
      priorWarnings: [...warnings, { ...caller }, { ...caller }],
    })
    const S = prepared.record.runId
    const first = prepared.record.warnings.findIndex((w) => w.message === caller.message)
    expect(prepared.record.warnings.filter((w) => w.message === caller.message)).toHaveLength(2)

    const arms = forkPreparedReview(prepared, clock, 2)
    // The ON arm raises one warning itself, appended as a continuation appends.
    const raisedHere: Warning = { code: "session-cleanup-unresolved", stage: "debate", message: "raised by the arm" }
    arms[0]!.record.warnings.push({ ...raisedHere })
    for (const [armId, arm] of [["on", arms[0]!], ["off", arms[1]!]] as const) {
      const manifest = buildManifest({ record: arm.record, change, identity: { ...identity, armId }, turnFiles: known(0) })
      const parsed = read(manifest)
      expect(parsed.ok, parsed.ok ? "" : parsed.reason).toBe(true)
      if (!parsed.ok) continue
      const mine = parsed.value.status.warnings.filter((w) => w.message === caller.message)
      expect(mine.map((w) => w.origin)).toEqual([
        { runId: S, warning: first },
        { runId: S, warning: first + 1 },
      ])
      const own = parsed.value.status.warnings.filter((w) => w.message === raisedHere.message)
      expect(own).toHaveLength(armId === "on" ? 1 : 0)
      for (const warning of own) expect("origin" in warning).toBe(false)
      for (const warning of parsed.value.status.warnings) {
        if (warning.message !== raisedHere.message) expect(warning.origin?.runId).toBe(S)
      }
    }
  })
})

describe("the optional `experiment` block (story 2-5c)", () => {
  const forked = () => record({ runId: "run-branch", forkedFrom: "run-prefix", routingPolicy: "debate-off" })
  const experiment = {
    scheduleHash: `sha256:${"a".repeat(64)}`,
    block: 2,
    arm: "off" as const,
    position: "first" as const,
    prefixRunId: "run-prefix",
  }
  const roundTrip = (value: unknown) => parseManifest(JSON.parse(JSON.stringify(value)))

  test("absent unless the paired runner supplies one, so an ordinary manifest is unchanged", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(0) })
    expect("experiment" in manifest).toBe(false)
    expect(MANIFEST_SCHEMA_VERSION).toBe(1)
  })

  test("written as given, and it reads back", () => {
    const manifest = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment })
    expect(manifest.experiment).toEqual(experiment)
    const parsed = roundTrip(manifest)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.experiment).toEqual(experiment)
  })

  test("story 2-8c3a — `accounting: attempts` is written as given and reads back; the schema version stays 1", () => {
    const manifest = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment: { ...experiment, accounting: "attempts" } })
    expect(manifest.schemaVersion).toBe(1)
    const parsed = roundTrip(manifest)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.experiment?.accounting).toBe("attempts")
  })

  test("story 2-8c4 — an attempt-mode manifest marks its host zeros unverified, and nothing in `spend` claims complete or quantified", () => {
    // Failed turns on the OAuth route: the host settled them with zero tokens, which the ledger holds as known usage.
    const hostZeros = record({
      runId: "run-branch",
      forkedFrom: "run-prefix",
      routingPolicy: "debate-off",
      ledger: {
        ...record().ledger,
        entries: [
          { slot: "discovery-1", stage: "discover", attempt: 1, tokens: emptyTokenUsage() },
          { slot: "discovery-1", stage: "discover", attempt: 2, tokens: emptyTokenUsage() },
        ],
        total: emptyTokenUsage(),
      },
    })
    const manifest = buildManifest({ record: hostZeros, change, identity, turnFiles: known(0), experiment: { ...experiment, accounting: "attempts" } })
    expect(manifest.spend.source).toBe("host-reported-unverified")
    expect(manifest.spend.usageCompleteness).toBe("unverified")
    expect(manifest.spend.exposure).toBe("unquantified")
    // The figures stay, under the marker.
    expect(manifest.spend.total).toEqual(emptyTokenUsage())
    expect(manifest.spend.perStage.length).toBeGreaterThan(0)
    expect(manifest.spend.origin.attributed.tokens).toEqual(emptyTokenUsage())
    const spendText = JSON.stringify(manifest.spend)
    expect(spendText).not.toContain('"complete"')
    expect(spendText).not.toContain('"quantified"')
    expect(Object.keys(manifest.spend)[0]).toBe("source")
    const parsed = roundTrip(manifest)
    expect(parsed.ok, parsed.ok ? "" : parsed.reason).toBe(true)
  })

  test("story 2-8c4 — a token-mode manifest has no `source` and is byte-identical to what the baseline writer produced", () => {
    // sha256 of `JSON.stringify(manifest)`, measured on the writer at commit e7164e2, before the attempt-mode marker existed.
    const sha = (value: unknown) => new Bun.CryptoHasher("sha256").update(JSON.stringify(value)).digest("hex")
    const ordinary = buildManifest({ record: record(), change, identity, turnFiles: known(3) })
    const paired = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment })
    expect("source" in ordinary.spend).toBe(false)
    expect("source" in paired.spend).toBe(false)
    expect(ordinary.spend.usageCompleteness).toBe("complete")
    for (const [name, manifest] of [["ordinary", ordinary], ["paired", paired]] as const) {
      const golden = TOKEN_MODE_GOLDEN[name]
      // The committed golden is the writer's output at e7164e2: its sha256 is the one measured there.
      expect(sha(golden), `ablation/manifest.token-mode.golden.json \`${name}\` is not the output measured at e7164e2`).toBe(TOKEN_MODE_BASELINE[name])
      expect(
        JSON.stringify(manifest, null, 2),
        `the token-mode manifest built from this file's \`${name === "ordinary" ? "record()" : "forked()"}\` fixture differs from the writer's output at ` +
          `commit e7164e2 (ablation/manifest.token-mode.golden.json \`${name}\`); token-mode manifests must stay byte-identical`,
      ).toBe(JSON.stringify(golden, null, 2))
      expect(sha(manifest)).toBe(TOKEN_MODE_BASELINE[name])
    }
  })

  test.each([
    ["a marker on a token-mode arm", (m: Record<string, any>) => ({ ...m, spend: { source: "host-reported-unverified", ...m.spend, usageCompleteness: "unverified", exposure: "unquantified" } }), false, "not an attempt-mode arm"],
    ["`unverified` without the source", (m: Record<string, any>) => ({ ...m, spend: { ...m.spend, usageCompleteness: "unverified", exposure: "unquantified" } }), false, "but no `spend.source`"],
    ["the source with an audited verdict", (m: Record<string, any>) => ({ ...m, spend: { source: "host-reported-unverified", ...m.spend } }), false, "host-reported figures are `unverified`"],
    ["an unknown source", (m: Record<string, any>) => ({ ...m, spend: { source: "relay", ...m.spend } }), false, "a `spend.source` this reader does not know"],
    ["an attempt-mode arm claiming complete", (m: Record<string, any>) => m, true, "an attempt-mode arm's figures are host-reported"],
    ["the marker with a quantified exposure", (m: Record<string, any>) => ({ ...m, spend: { source: "host-reported-unverified", ...m.spend, usageCompleteness: "unverified", exposure: "quantified" } }), true, "a `quantified` exposure"],
  ] as const)("story 2-8c4 — the reader refuses %s", (_name, edit, attemptArm, reason) => {
    const written = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment })
    const onDisk = JSON.parse(JSON.stringify(written)) as Record<string, any>
    if (attemptArm) onDisk.experiment.accounting = "attempts"
    const parsed = parseManifest(edit(onDisk))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain(reason)
  })

  test.each([
    ["an `unknownUsageCount` that disagrees with `unknownUsage`", (spend: Record<string, any>) => ({ ...spend, unknownUsageCount: spend.unknownUsageCount + 1 }), "differs from `spend.unknownUsage` or `spend.unknownUsageCount`"],
    [
      "an `unknownUsage` identity the count and the origin do not carry",
      (spend: Record<string, any>) => ({ ...spend, unknownUsage: [...spend.unknownUsage, { slot: "discovery-1", stage: "discover", attempt: 3, executionId: "e-3", why: "failed" }] }),
      "differs from `spend.unknownUsage` or `spend.unknownUsageCount`",
    ],
    ["a `total` its origin does not add up to", (spend: Record<string, any>) => ({ ...spend, total: { ...spend.total, input: spend.total.input + 1 } }), "differs from `spend.total`"],
  ] as const)("story 2-8c4 — an unverified attempt-mode spend is held to the same internal consistency: %s is refused", (_name, edit, reason) => {
    const written = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment: { ...experiment, accounting: "attempts" } })
    const onDisk = JSON.parse(JSON.stringify(written)) as Record<string, any>
    expect(parseManifest(onDisk).ok).toBe(true)
    const parsed = parseManifest({ ...onDisk, spend: edit(onDisk.spend) })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain(reason)
  })

  test("story 2-8c4 — a legacy v1 manifest with no `source` reads as before", () => {
    const legacy = JSON.parse(JSON.stringify(buildManifest({ record: record(), change, identity, turnFiles: known(3) })))
    const parsed = parseManifest(legacy)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.spend.usageCompleteness).toBe("complete")
      expect(parsed.value.spend.source).toBeUndefined()
    }
  })

  test("a prefix that is not the run's forkedFrom is refused", () => {
    const manifest = buildManifest({ record: forked(), change, identity, turnFiles: known(0), experiment: { ...experiment, prefixRunId: "run-other" } })
    const parsed = roundTrip(manifest)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("not its `run.forkedFrom`")
  })

  test("an experiment on a run that was not forked is refused", () => {
    const manifest = buildManifest({ record: record(), change, identity, turnFiles: known(0), experiment })
    expect(roundTrip(manifest).ok).toBe(false)
  })

  test.each([
    ["no schedule hash", { ...experiment, scheduleHash: "" }],
    ["block 0", { ...experiment, block: 0 }],
    ["a fractional block", { ...experiment, block: 1.5 }],
    ["an unknown arm", { ...experiment, arm: "both" }],
    ["an unknown position", { ...experiment, position: "third" }],
    ["no prefix", { ...experiment, prefixRunId: undefined }],
    ["not an object", "paired"],
    ["block 4", { ...experiment, block: 4 }],
    ["a schedule hash not in sha256:<64 hex> form", { ...experiment, scheduleHash: "sha256:schedule" }],
    ["an uppercase schedule hash", { ...experiment, scheduleHash: `sha256:${"A".repeat(64)}` }],
    ["a failure that is not a string", { ...experiment, failure: 42 }],
    ["an accounting mode that is not attempts", { ...experiment, accounting: "tokens" }],
  ])("a malformed experiment (%s) is refused", (_name, malformed) => {
    const manifest = { ...buildManifest({ record: forked(), change, identity, turnFiles: known(0) }), experiment: malformed }
    const parsed = roundTrip(manifest)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("experiment")
  })
})

describe("the `experiment` arm agrees with the routing policy (story 2-5c review)", () => {
  const binding = (arm: "on" | "off") => ({
    scheduleHash: `sha256:${"b".repeat(64)}`,
    block: 1,
    arm,
    position: "first" as const,
    prefixRunId: "run-prefix",
  })

  test.each([
    ["on", "shipped", true],
    ["off", "debate-off", true],
    ["on", "debate-off", false],
    ["off", "shipped", false],
  ] as const)("arm %s with routing policy %s reads back: %s", (arm, policy, readable) => {
    const run = record({
      runId: "run-branch",
      forkedFrom: "run-prefix",
      ...(policy === "shipped" ? {} : { routingPolicy: policy }),
    })
    const manifest = buildManifest({ record: run, change, identity, turnFiles: known(0), experiment: binding(arm) })
    const parsed = parseManifest(JSON.parse(JSON.stringify(manifest)))
    expect(parsed.ok).toBe(readable)
    if (!parsed.ok) expect(parsed.reason).toContain("routingPolicy")
  })
})

describe("a continuation that threw keeps its manifest (story 2-5c review)", () => {
  const binding = (arm: "on" | "off") => ({
    scheduleHash: `sha256:${"c".repeat(64)}`,
    block: 1,
    arm,
    position: "second" as const,
    prefixRunId: "run-prefix",
    failure: "capabilities unavailable",
  })
  const partial = (over: Partial<RunRecord> = {}) =>
    record({ runId: "run-branch", forkedFrom: "run-prefix", finishedAt: undefined, ...over })
  const read = (value: unknown) => parseManifest(JSON.parse(JSON.stringify(value)))

  test("the failure reads back, and the record reads as unfinished", () => {
    const parsed = read(buildManifest({ record: partial(), change, identity, turnFiles: known(0), experiment: binding("on") }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.experiment?.failure).toBe("capabilities unavailable")
    expect(parsed.value.status.completion).toBe("unfinished")
  })

  test("an OFF continuation that threw before routing names no policy, and reads back", () => {
    expect(read(buildManifest({ record: partial(), change, identity, turnFiles: known(0), experiment: binding("off") })).ok).toBe(true)
  })

  test("a failure on a finished run, an empty failure, or an unrouted ON arm naming debate-off is refused", () => {
    const finished = read(buildManifest({ record: record({ runId: "run-branch", forkedFrom: "run-prefix" }), change, identity, turnFiles: known(0), experiment: binding("on") }))
    expect(finished.ok).toBe(false)
    if (!finished.ok) expect(finished.reason).toContain("reads as finished")
    const empty = read(buildManifest({ record: partial(), change, identity, turnFiles: known(0), experiment: { ...binding("on"), failure: "" } }))
    expect(empty.ok).toBe(false)
    const wrongPolicy = read(buildManifest({ record: partial({ routingPolicy: "debate-off" }), change, identity, turnFiles: known(0), experiment: binding("on") }))
    expect(wrongPolicy.ok).toBe(false)
  })

  test("an OFF continuation that routed under the shipped policy is still refused", () => {
    const routed = partial({ routeCounts: { toDebate: 1, toJudge: 0, toJudgeAtThreshold: 0, toJudgeNoPrior: 0 } })
    const parsed = read(buildManifest({ record: routed, change, identity, turnFiles: known(0), experiment: binding("off") }))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("routingPolicy")
  })
})

describe("the optional adversarial binding (story 2-7b)", () => {
  const good = { scheduleHash: `sha256:${"d".repeat(64)}`, caseId: "adv-01", side: "attack", position: 2 }
  const withBinding = (adversarial: unknown, extra: Record<string, unknown> = {}) =>
    parseManifest(JSON.parse(JSON.stringify({ ...(manifestFor({ armId: "attack", repeatId: 0 }) as object), adversarial, ...extra })))

  test("a well-formed binding reads back", () => {
    const parsed = withBinding(good)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.adversarial).toEqual(good as never)
  })

  test("a bad hash, an empty case id, a bad side or a position below 1 is refused", () => {
    for (const bad of [
      { ...good, scheduleHash: "sha256:nothex" },
      { ...good, caseId: "" },
      { ...good, side: "both" },
      { ...good, position: 0 },
    ]) {
      const parsed = withBinding(bad)
      expect(parsed.ok, JSON.stringify(bad)).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toContain("has a malformed `adversarial`")
    }
  })

  test("an `accounting` that is present and not `attempts` is refused as malformed", () => {
    for (const accounting of ["tokens", "requests", "", null, 1, true]) {
      const parsed = withBinding({ ...good, accounting })
      expect(parsed.ok, JSON.stringify(accounting)).toBe(false)
      if (!parsed.ok) expect(parsed.reason, JSON.stringify(accounting)).toContain("has a malformed `adversarial`")
    }
  })

  test("`accounting: attempts` goes with host-reported, unverified spend, and with nothing else", () => {
    // This manifest's spend is audited token spend, so the attempt marker on its binding contradicts it.
    const mismatched = withBinding({ ...good, accounting: "attempts" })
    expect(mismatched.ok).toBe(false)
    if (!mismatched.ok) expect(mismatched.reason).toContain("an attempt-mode arm's figures are host-reported and `unverified`")
    const base = manifestFor({ armId: "attack", repeatId: 0 }) as unknown as { spend: Record<string, unknown> }
    const unverified = { source: "host-reported-unverified", ...base.spend, usageCompleteness: "unverified", exposure: "unquantified" }
    const matched = withBinding({ ...good, accounting: "attempts" }, { spend: unverified })
    expect(matched.ok).toBe(true)
    if (matched.ok) expect(matched.value.adversarial).toEqual({ ...good, accounting: "attempts" } as never)
    // The same spend on a binding that names no accounting is refused the other way.
    const unmarked = withBinding(good, { spend: unverified })
    expect(unmarked.ok).toBe(false)
    if (!unmarked.ok) expect(unmarked.reason).toContain("neither `experiment.accounting` nor `adversarial.accounting` is `attempts`")
  })

  test("a manifest carrying both a paired and an adversarial binding is refused", () => {
    const experiment = { scheduleHash: `sha256:${"c".repeat(64)}`, block: 1, arm: "on", position: "first", prefixRunId: "run-prefix" }
    const parsed = withBinding(good, { experiment })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.reason).toContain("carries both a paired `experiment` and an `adversarial` binding")
  })
})


/** Story 2-8c4 — the token-mode writer's output on this file's `record()` and `forked()` fixtures at commit e7164e2. */
const TOKEN_MODE_GOLDEN = (await Bun.file(new URL("./manifest.token-mode.golden.json", import.meta.url)).json()) as Record<"ordinary" | "paired", unknown>

/** Story 2-8c4 — the sha256 of `JSON.stringify` of that output, measured at commit e7164e2. */
const TOKEN_MODE_BASELINE = {
  ordinary: "7bc24f5e37113196a0751bc04b06b885ba9dc2332033a6587417bd780a15ace1",
  paired: "98fcf90bae7dcc005567e92bb7fa745c27a05d1cab5d211c6eb3b1beb21da09d",
}
