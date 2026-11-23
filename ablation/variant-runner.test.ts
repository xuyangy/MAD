/**
 * `runVariantBlocks` end to end, through the real `prepareReview`,
 * `forkPreparedReview` and `continueReview`, the debate-variants journal, the
 * sealed schedule and the manifest writer. Fakes only: this proves the
 * runner's semantics over port calls and nothing about a real host.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ZodType } from "zod"

import { emptyTokenUsage } from "../core/domain/run-record.ts"
import type { Clock } from "../core/ports/clock.ts"
import { CODING_DISCOVERY_GENERALIST } from "../core/instructions/coding/discovery.ts"
import type { LateUsageReporter } from "../core/ports/late-usage.ts"
import type { BackendCapabilities, Envelope, ModelBackend } from "../core/ports/model-backend.ts"
import { selectRoster } from "../core/roster/select.ts"
import { candidate, DEFAULT_JUDGE_ANSWERS, fakeChange, fakeClock, judgeRoleOf } from "../core/test-support/fakes.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import type { RunRecord } from "../core/domain/run-record.ts"
import { JOURNAL_FILE, RATE_LIMITED_UNKNOWN, type BilledRequest } from "./journal.ts"
import { readVariantBundle } from "./variant-read.ts"
import type { AdmittedTurn } from "../core/ports/admission.ts"
import { writeArmDump } from "./bundle.ts"
import { buildManifest, known, MANIFEST_FILE, type RunManifest } from "./manifest.ts"
import { deniedWork, identityOf, runPairedBlocks, unknownUsageOf, type PairedPhaseContext } from "./paired.ts"
import { parseManifest } from "./read-bundle.ts"
import { configDigestOf, readSlotStatuses, SCHEDULE_FILE, sha256, START_MARKER_FILE } from "./schedule.ts"
import { forkPreparedReview } from "../core/run/review.ts"
import { NOT_CARRIED_REASON } from "./carry.ts"
import { variantBindingProblem, runVariantBlocks, type RunVariantBlocksInput, type VariantBlocksOutcome } from "./variant-runner.ts"
import { createVariantSchedule, variantScheduleHashOf, type VariantSchedule } from "./variant-schedule.ts"
import { VARIANT_ARM_OPTIONS, VARIANT_PROTOCOL_ID } from "./variants.ts"

const WORKTREE = new URL("..", import.meta.url).pathname
const ROUTING_PROTOCOL = new URL("../_bmad-output/specs/spec-mad-orchestrator/evaluation-protocol.md", import.meta.url).pathname

const scratch: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mad-variant-runner-"))
  scratch.push(dir)
  return dir
}
afterEach(async () => {
  while (scratch.length > 0) await rm(scratch.pop()!, { recursive: true, force: true })
})

const CRITICAL = {
  findings: [
    {
      claim: "The fee is applied before the rate is validated.",
      reasoning: "A NaN rate silently yields a NaN total.",
      severity: "critical",
      file: "src/pay.ts",
      startLine: 1,
      endLine: 1,
    },
  ],
}

type Stage = "discover" | "debate" | "judge"
interface Call extends PairedPhaseContext {
  stage: Stage
  slot: string
  prompt: string
}

/**
 * Discovery raises one critical finding (debated at any threshold), debate
 * abstains, each judge role gives the shared defaults. Every call is logged
 * with its phase and prompt.
 */
function scripted(fail?: (call: Call) => boolean) {
  const calls: Call[] = []
  const backendFor = (context: PairedPhaseContext, _reporter: LateUsageReporter): ModelBackend => ({
    capabilities: (): BackendCapabilities => ({ tools: true }),
    async runTurn<T>(slot: string, instructions: string, prompt: string, schema: ZodType<T>): Promise<Envelope<T>> {
      const role = judgeRoleOf(instructions)
      const stage: Stage = role !== undefined ? "judge" : instructions === CODING_DISCOVERY_GENERALIST.text ? "discover" : "debate"
      const call: Call = { ...context, stage, slot, prompt }
      calls.push(call)
      if (fail?.(call) === true) throw new Error("socket closed")
      const payload = role !== undefined ? DEFAULT_JUDGE_ANSWERS[role] : stage === "discover" ? CRITICAL : { turns: [] }
      const parsed = schema.safeParse(payload)
      if (!parsed.success) throw new Error(`fake payload for ${stage} did not parse`)
      return { ok: true, slot, value: parsed.data, tokens: { ...emptyTokenUsage(), input: 10, output: 20 } }
    },
  })
  return { calls, backendFor }
}

async function variantProtocol(version = 1): Promise<string> {
  const dir = await tempDir()
  const pending = `---\nid: ${VARIANT_PROTOCOL_ID}\nstatus: frozen\nversion: ${version}\nfrozen_hash: PENDING\n---\n\n# test\n`
  const file = join(dir, "protocol.md")
  await writeFile(file, pending.replace("frozen_hash: PENDING", `frozen_hash: ${sha256(pending)}`))
  return file
}

async function sealed(options: { draw?: number; fail?: (call: Call) => boolean; clock?: Clock; version?: number } = {}) {
  const root = await tempDir()
  const resolved = selectRoster([candidate("anthropic", "claude-sonnet-4-5"), candidate("openai", "gpt-5")], {
    slots: 2,
    providerConfigKey: "provider",
  })
  const base = {
    bundleRoot: root,
    protocolFile: await variantProtocol(options.version),
    fixture: LABELLED_CHANGE_SEAL,
    codeRevision: known({ commit: "abc123", dirty: false }),
    roster: resolved.roster,
    change: fakeChange(),
    config: { provenance: "scripted" as const },
  }
  const created = await createVariantSchedule({ ...base, createdAt: "2026-11-19T00:00:00.000Z", draw: () => options.draw ?? 5 })
  if (!created.ok) throw new Error(created.reason)
  const backend = scripted(options.fail)
  const input: RunVariantBlocksInput = {
    ...base,
    worktree: WORKTREE,
    priorWarnings: resolved.warnings,
    clock: options.clock ?? fakeClock(),
    backendFor: backend.backendFor,
  }
  return { root, input, calls: backend.calls, schedule: created.schedule }
}

async function manifestOf(directory: string): Promise<RunManifest> {
  const parsed = parseManifest(JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8")))
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.value
}

const REFERENCES_REQUEST = "list in `references`"
const OPEN_QUESTIONS_REQUEST = "list it in `missingEvidence`"

describe("runVariantBlocks — the happy path", () => {
  test("nine slots in the sealed order, one shared prefix per block, each arm with its own options", async () => {
    const { root, input, calls, schedule } = await sealed({ draw: 5 })
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)

    expect(outcome.slots.map((slot) => `${slot.block}:${slot.arm}:${slot.position}:${slot.status}`)).toEqual(
      schedule.slots.map((slot) => `${slot.block}:${slot.arm}:${slot.position}:completed`),
    )
    expect(outcome.complete).toBe(true)

    // Scheduled order is execution order: each block's prefix, then its arms first to third.
    const phases = calls.map((call) => `${call.block}:${call.phase}`).filter((value, index, all) => all[index - 1] !== value)
    expect(phases).toEqual(schedule.order.flatMap((arms, index) => [`${index + 1}:prefix`, ...arms.map((arm) => `${index + 1}:${arm}`)]))

    // Each arm's debate requests carry exactly its options' instructions.
    for (const arm of ["baseline", "references", "open-questions"] as const) {
      const debate = calls.filter((call) => call.phase === arm && call.stage === "debate")
      expect(debate.length).toBeGreaterThan(0)
      const options = VARIANT_ARM_OPTIONS[arm]
      for (const call of debate) {
        expect(call.prompt.includes(REFERENCES_REQUEST)).toBe(options.debateReferences)
        expect(call.prompt.includes(OPEN_QUESTIONS_REQUEST)).toBe(options.debateMissingEvidence)
      }
    }

    // One prefix per block, forked, and every arm of the block names it.
    expect(outcome.prefixes.map((prefix) => [prefix.block, prefix.forked])).toEqual([
      [1, true],
      [2, true],
      [3, true],
    ])
    for (const slot of outcome.slots) {
      if (slot.manifest?.kind !== "written") throw new Error(`no manifest for ${slot.block} ${slot.arm}`)
      const manifest = await manifestOf(slot.manifest.directory)
      const prefix = outcome.prefixes.find((entry) => entry.block === slot.block)!
      expect(manifest.variant).toEqual({
        scheduleHash: schedule.scheduleHash,
        block: slot.block,
        arm: slot.arm,
        position: slot.position,
        prefixRunId: prefix.runId!,
        options: VARIANT_ARM_OPTIONS[slot.arm],
      })
      expect("experiment" in manifest).toBe(false)
      expect(manifest.dials.routingPolicy).toBe("shipped")
      expect(manifest.identity.armId).toBe(slot.arm)
    }

    // The journal is the debate-variants scope's, every issued line marked.
    const lines = (await readFile(join(root, JOURNAL_FILE), "utf8")).split("\n").filter(Boolean).map((row) => JSON.parse(row))
    const issued = lines.filter((line) => line.type === "issued")
    expect(issued.every((line) => line.scope === "debate-variants")).toBe(true)
    expect(new Set(issued.map((line) => line.phase))).toEqual(new Set(["prefix", "baseline", "references", "open-questions"]))
    expect(outcome.bill.scope).toBe("debate-variants")
    expect((await readSlotStatuses(root)).filter((line) => line.status === "completed")).toHaveLength(9)
  })
})

describe("runVariantBlocks — failures", () => {
  test("a prefix that throws with its requests settled leaves all three of its slots not attempted, and the next block runs", async () => {
    const base = fakeClock()
    let broken = false
    const clock: Clock = {
      now: base.now,
      id: (prefix) => {
        if (prefix === "finding" && !broken) {
          broken = true
          throw new Error("the clock broke")
        }
        return base.id(prefix)
      },
    }
    const { input, schedule } = await sealed({ clock })
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    const first = outcome.slots.filter((slot) => slot.block === 1)
    expect(first.map((slot) => slot.status)).toEqual(["not-attempted", "not-attempted", "not-attempted"])
    expect(first.map((slot) => slot.arm)).toEqual(schedule.order[0]!)
    expect(first.every((slot) => slot.reason.includes("the clock broke"))).toBe(true)
    expect(outcome.prefixes[0]).toMatchObject({ block: 1, forked: false })
    expect(outcome.slots.filter((slot) => slot.block !== 1).every((slot) => slot.status === "completed")).toBe(true)
    expect(outcome.complete).toBe(false)
  })

  test("a request that throws in one arm halts: that arm fails with its manifest, every later slot is not attempted", async () => {
    const { input, schedule } = await sealed({ fail: (call) => call.block === 2 && call.phase === "references" && call.stage === "judge" })
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    const at = schedule.slots.findIndex((slot) => slot.block === 2 && slot.arm === "references")
    const failed = outcome.slots[at]!
    expect(failed.status).toBe("failed")
    expect(failed.reason).toContain("the references continuation of block 2")
    expect(failed.manifest?.kind).toBe("written")
    expect(outcome.slots.slice(0, at).every((slot) => slot.status === "completed")).toBe(true)
    expect(outcome.slots.slice(at + 1).every((slot) => slot.status === "not-attempted" && slot.reason.includes("halted"))).toBe(true)
  })
})

describe("runVariantBlocks — refusals before the start marker", () => {
  async function refused(input: RunVariantBlocksInput, root: string, reason: string) {
    const outcome = await runVariantBlocks(input)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toContain(reason)
    await expect(readFile(join(root, START_MARKER_FILE))).rejects.toThrow()
  }

  test("a schedule whose sealed arm options were changed and rehashed", async () => {
    const { root, input } = await sealed()
    const file = join(root, SCHEDULE_FILE)
    const schedule = JSON.parse(await readFile(file, "utf8")) as VariantSchedule
    ;(schedule.config.arms as Record<string, Record<string, unknown>>).baseline!.debateReferences = true
    schedule.configDigest = configDigestOf(schedule.config)
    schedule.scheduleHash = variantScheduleHashOf(schedule)
    await writeFile(file, JSON.stringify(schedule))
    await refused(input, root, "seals arm options")
  })

  test("attempt accounting, and a routing protocol", async () => {
    const one = await sealed()
    await refused({ ...one.input, config: { provenance: "scripted", accounting: "attempts", route: "oauth" } }, one.root, "runs in tokens")
    const two = await sealed()
    await refused({ ...two.input, protocolFile: ROUTING_PROTOCOL }, two.root, "binds the frozen protocol PROTOCOL-mad-debate-variants")
  })

  test("the routing runner refuses a debate-variants schedule, and this runner a routing one", async () => {
    const { root, input } = await sealed()
    const routing = await runPairedBlocks({ ...input, protocolFile: ROUTING_PROTOCOL })
    expect(!routing.ok && routing.reason).toContain("has schedule version 2")
    await expect(readFile(join(root, START_MARKER_FILE))).rejects.toThrow()
  })

  test("an expected schedule hash or protocol that is not the sealed one refuses under the lock, before the start marker and any model turn", async () => {
    for (const expected of [
      { scheduleHash: `sha256:${"e".repeat(64)}` },
      { protocol: { id: VARIANT_PROTOCOL_ID, version: 1, hash: `sha256:${"f".repeat(64)}` } },
    ]) {
      const { root, input, calls } = await sealed()
      const outcome = await runVariantBlocks({ ...input, expected })
      expect(!outcome.ok && outcome.reason).toContain("not the expected")
      expect(calls).toEqual([])
      await expect(readFile(join(root, START_MARKER_FILE))).rejects.toThrow()
    }
    const { input, schedule } = await sealed()
    expect((await runVariantBlocks({ ...input, expected: { scheduleHash: schedule.scheduleHash, protocol: schedule.protocol } })).ok).toBe(true)
  })

  test("the expectation is the one supplied at the call: correcting the caller's object afterwards still refuses", async () => {
    const { root, input, calls, schedule } = await sealed()
    const expected = { scheduleHash: `sha256:${"e".repeat(64)}`, protocol: { ...schedule.protocol } }
    const pending = runVariantBlocks({ ...input, expected })
    expected.scheduleHash = schedule.scheduleHash
    const outcome = await pending
    expect(!outcome.ok && outcome.reason).toContain("not the expected")
    expect(calls).toEqual([])
    await expect(readFile(join(root, START_MARKER_FILE))).rejects.toThrow()
  })

  test("a started schedule is never run again", async () => {
    const { input } = await sealed()
    expect((await runVariantBlocks(input)).ok).toBe(true)
    const again = await runVariantBlocks(input)
    expect(!again.ok && again.reason).toContain("already started")
  })
})

describe("runVariantBlocks — what it binds", () => {
  test("arm options sealed with their keys in another order verify, run and write every manifest", async () => {
    const { root, input } = await sealed()
    const file = join(root, SCHEDULE_FILE)
    const schedule = JSON.parse(await readFile(file, "utf8")) as VariantSchedule
    const arms = schedule.config.arms as Record<string, Record<string, unknown>>
    for (const arm of Object.keys(arms)) {
      const { policy, debateReferences, debateMissingEvidence } = arms[arm]!
      arms[arm] = { debateMissingEvidence, debateReferences, policy }
    }
    // Canonical JSON ignores key order, so neither hash changes.
    expect(variantScheduleHashOf(schedule)).toBe(schedule.scheduleHash)
    expect(configDigestOf(schedule.config)).toBe(schedule.configDigest)
    await writeFile(file, JSON.stringify(schedule))
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(outcome.slots.every((slot) => slot.status === "completed" && slot.manifest?.kind === "written")).toBe(true)
  })

  test("the caller's objects changed during the run change neither the dials, the run cap nor the manifests", async () => {
    let changed = false
    const holder: { input?: RunVariantBlocksInput } = {}
    const { input } = await sealed({
      fail: () => {
        if (!changed && holder.input !== undefined) {
          changed = true
          const config = holder.input.config as { maxRounds?: number; accounting?: string; route?: string; provenance: string }
          config.maxRounds = 1
          config.accounting = "attempts"
          config.route = "oauth"
          config.provenance = "live"
          ;(holder.input.roster.slots as unknown[]).pop()
        }
        return false
      },
    })
    holder.input = input
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(changed).toBe(true)
    expect(outcome.slots.every((slot) => slot.status === "completed")).toBe(true)
    const manifests = await Promise.all(
      outcome.slots.map((slot) => {
        if (slot.manifest?.kind !== "written") throw new Error("no manifest")
        return manifestOf(slot.manifest.directory)
      }),
    )
    expect(new Set(manifests.map((manifest) => manifest.dials.maxRounds)).size).toBe(1)
    expect(manifests.every((manifest) => manifest.dials.maxRounds !== 1)).toBe(true)
    expect(manifests.every((manifest) => manifest.dials.cap === 255_000)).toBe(true)
    expect(manifests.every((manifest) => manifest.roster.filled === 2)).toBe(true)
  })
})

describe("the variant manifest binding", () => {
  test("the writer refuses, and the builder throws on, a manifest given two bindings", async () => {
    const { input } = await sealed()
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    const run = outcome.runs[0]!
    const variant = {
      scheduleHash: outcome.schedule.scheduleHash,
      block: run.slot.block,
      arm: run.slot.arm,
      position: run.slot.position,
      prefixRunId: run.prefixRunId,
      options: { ...VARIANT_ARM_OPTIONS[run.slot.arm] },
    }
    const experiment = { scheduleHash: variant.scheduleHash, block: 1, arm: "on" as const, position: "first" as const, prefixRunId: run.prefixRunId }
    const root = await tempDir()
    const written = await writeArmDump({
      bundleRoot: root,
      run: run.run,
      change: fakeChange(),
      identity: identityOf(outcome.schedule),
      worktree: WORKTREE,
      variant,
      experiment,
    })
    expect(written).toEqual({ kind: "refused", reason: "a manifest carries at most one binding, and this one was given experiment and variant" })
    expect(() =>
      buildManifest({
        record: run.run.record,
        change: fakeChange(),
        identity: { ...identityOf(outcome.schedule), armId: "a", repeatId: 0 },
        turnFiles: known(0),
        variant,
        adversarial: { scheduleHash: variant.scheduleHash, caseId: "c", side: "clean", position: 1 },
      }),
    ).toThrow("at most one binding")
  })

  test("variantBindingProblem: an unplanned slot, foreign options and a wrong prefix", async () => {
    const { schedule } = await sealed({ draw: 0 })
    const record = { forkedFrom: "prefix-1" } as never
    const ok = {
      scheduleHash: schedule.scheduleHash,
      block: 1,
      arm: "baseline" as const,
      position: "first" as const,
      prefixRunId: "prefix-1",
      options: { ...VARIANT_ARM_OPTIONS.baseline },
    }
    expect(variantBindingProblem(schedule, ok, record)).toBeNull()
    expect(variantBindingProblem(schedule, { ...ok, position: "second" }, record)).toContain("is not a slot")
    expect(variantBindingProblem(schedule, { ...ok, options: { ...ok.options, debateReferences: true } }, record)).toContain("not the ones")
    expect(variantBindingProblem(schedule, { ...ok, prefixRunId: "other" }, record)).toContain("forkedFrom")
    // Before version 3 a binding carries no caps; under it, exactly the sealed ones.
    expect(variantBindingProblem(schedule, { ...ok, caps: { findingsCarried: 5, toolSteps: 12 } }, record)).toContain("work caps")
    const v3 = (await sealed({ draw: 0, version: 3 })).schedule
    const v3ok = { ...ok, scheduleHash: v3.scheduleHash, caps: { findingsCarried: 5, toolSteps: 12 } }
    expect(variantBindingProblem(v3, v3ok, record)).toBeNull()
    expect(variantBindingProblem(v3, { ...v3ok, caps: { findingsCarried: 4, toolSteps: 12 } }, record)).toContain("are not the ones the schedule sealed")
    const { caps: _caps, ...uncapped } = v3ok
    expect(variantBindingProblem(v3, uncapped, record)).toContain("work caps undefined")
  })

  test("parseManifest refuses a variant binding beside an experiment binding, foreign options and a debate-off policy", async () => {
    const { input } = await sealed()
    const outcome = await runVariantBlocks(input)
    if (!outcome.ok) throw new Error(outcome.reason)
    const slot = outcome.slots.find((entry) => entry.arm === "references")!
    if (slot.manifest?.kind !== "written") throw new Error("no manifest")
    const raw = JSON.parse(await readFile(join(slot.manifest.directory, MANIFEST_FILE), "utf8")) as Record<string, unknown>
    expect(parseManifest(raw).ok).toBe(true)
    const variant = raw.variant as Record<string, unknown>
    const cases: [Record<string, unknown>, string][] = [
      [{ ...raw, experiment: { ...variant, arm: "on", position: "first" } }, "beside a paired `experiment`"],
      [{ ...raw, adversarial: {} }, "beside an `adversarial`"],
      [{ ...raw, variant: { ...variant, options: { ...VARIANT_ARM_OPTIONS.baseline } } }, "which are not arm references's"],
      [{ ...raw, variant: { ...variant, arm: "on" } }, "malformed `variant`"],
      [{ ...raw, variant: { ...variant, position: "fourth" } }, "malformed `variant`"],
      [{ ...raw, dials: { ...(raw.dials as object), routingPolicy: "debate-off" } }, "every debate-variants arm runs shipped"],
      [{ ...raw, variant: { ...variant, prefixRunId: "elsewhere" } }, "not its `run.forkedFrom`"],
    ]
    for (const [value, reason] of cases) {
      const parsed = parseManifest(value)
      expect(parsed.ok, reason).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toContain(reason)
    }
  })
})

describe("runVariantBlocks — rate limits follow the sealed protocol (protocol v2, D9)", () => {
  /**
   * The first physical request of block 1's first prefix attempt is answered `status` (429 when absent)
   * before any body, as the relay settles it; the backend then asks for its re-send, as the relay does,
   * and that re-send carries the attempt's whole figure.
   */
  function rateLimitedOnce(input: RunVariantBlocksInput, status = 429) {
    const asked: { ok: boolean; reason?: string }[] = []
    // Discovery slots run concurrently: the first call claims the 429 before any await.
    let claimed = false
    const inner = input.backendFor
    const backendFor: RunVariantBlocksInput["backendFor"] = (context, reporter) => {
      const backend = inner(context, reporter)
      return {
        ...backend,
        async runTurn<T>(slot: string, instructions: string, prompt: string, schema: ZodType<T>, signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
          if (!claimed && context.block === 1 && context.phase === "prefix" && admitted !== undefined) {
            claimed = true
            await admitted.settleFirst({ kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status } })
            const step = await admitted.admitStep({ retryOf: 1 })
            asked.push(step.ok ? { ok: true } : { ok: false, reason: step.reason })
            if (!step.ok) throw new Error(`the re-send was refused: ${step.reason}`)
            await step.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 10, output: 20 } })
          }
          return backend.runTurn(slot, instructions, prompt, schema, signal, admitted)
        },
      }
    }
    return { asked, input: { ...input, backendFor } }
  }
  const journalLines = async (root: string) =>
    (await readFile(join(root, JOURNAL_FILE), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>)

  test("under version 2 the journal accepts the re-send: the 429 is a known zero, the run completes, and the reader counts it", async () => {
    const { root, input } = await sealed({ version: 2 })
    const scripted = rateLimitedOnce(input)
    const outcome = await runVariantBlocks(scripted.input)
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(scripted.asked).toEqual([{ ok: true }])
    expect(outcome.complete).toBe(true)
    const lines = await journalLines(root)
    expect(lines.filter((line) => line.type === "settled" && line.settlement.rateLimited !== undefined)).toHaveLength(1)
    expect(lines.filter((line) => line.type === "issued" && line.retryOf !== undefined)).toHaveLength(1)
    const read = await readVariantBundle(root)
    if (read.kind !== "read") throw new Error(read.reason)
    expect(read.blocks[0]!.prefix.rateLimits).toEqual({ kind: "measured", value: { rateLimited: 1, resent: 1, resendsNotIssued: 0 } })
  })

  test("under version 1 the same 429 is an unknown: the re-send is refused, nothing is re-sent, and the run halts", async () => {
    const { root, input } = await sealed({ version: 1 })
    const scripted = rateLimitedOnce(input)
    const outcome = await runVariantBlocks(scripted.input)
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(scripted.asked).toEqual([{ ok: false, reason: expect.any(String) }])
    expect(outcome.complete).toBe(false)
    expect(outcome.slots.every((slot) => slot.status === "not-attempted")).toBe(true)
    const lines = await journalLines(root)
    expect(lines.some((line) => line.type === "issued" && line.retryOf !== undefined)).toBe(false)
    expect(lines.find((line) => line.type === "settled" && line.settlement.kind === "unknown")?.settlement.why).toBe(RATE_LIMITED_UNKNOWN)
  })

  test("under version 3 the journal accepts a pre-body 503 as a known zero and its re-send, and the run completes; under version 2 the same 503 halts it", async () => {
    const v3 = await sealed({ version: 3 })
    const under3 = rateLimitedOnce(v3.input, 503)
    const outcome = await runVariantBlocks(under3.input)
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(under3.asked).toEqual([{ ok: true }])
    expect(outcome.complete).toBe(true)
    const lines = await journalLines(v3.root)
    expect(lines.filter((line) => line.type === "settled" && line.settlement.rateLimited !== undefined).map((line) => line.settlement.rateLimited)).toEqual([{ status: 503 }])
    const v2 = await sealed({ version: 2 })
    const under2 = rateLimitedOnce(v2.input, 503)
    const halted = await runVariantBlocks(under2.input)
    if (!halted.ok) throw new Error(halted.reason)
    expect(under2.asked).toEqual([{ ok: false, reason: expect.any(String) }])
    expect(halted.complete).toBe(false)
  })
})

describe("protocol v3 (draft): the sealed v3 allowances govern the run", () => {
  /** Every continuation turn bills 100,000 tokens, so one continuation passes v2's 195,000 well before v3's 1,500,000. */
  const heavy = (input: RunVariantBlocksInput): RunVariantBlocksInput => ({
    ...input,
    backendFor: (context, reporter) => {
      const inner = input.backendFor!(context, reporter)
      return {
        ...inner,
        async runTurn<T>(slot: string, instructions: string, prompt: string, schema: ZodType<T>): Promise<Envelope<T>> {
          const envelope = await inner.runTurn(slot, instructions, prompt, schema)
          return context.phase === "prefix" || !envelope.ok ? envelope : { ...envelope, tokens: { ...emptyTokenUsage(), input: 100_000 } }
        },
      }
    },
  })

  test("a continuation spending past 195,000 completes under v3 and is failed by its allowance under v2", async () => {
    const v3 = await sealed({ version: 3 })
    expect(v3.schedule.config).toMatchObject({ allowances: { continuation: 1_500_000, runCap: 1_800_000 }, tokenCap: 1_800_000, turnTimeoutMs: 2_100_000 })
    const under3 = await runVariantBlocks(heavy(v3.input))
    if (!under3.ok) throw new Error(under3.reason)
    expect(under3.complete).toBe(true)
    const v2 = await sealed({ version: 2 })
    const under2 = await runVariantBlocks(heavy(v2.input))
    if (!under2.ok) throw new Error(under2.reason)
    expect(under2.complete).toBe(false)
    expect(under2.slots.some((slot) => slot.status === "failed")).toBe(true)
  })
})

describe("protocol v3 (draft): an unknown amount is contained (D9)", () => {
  /** The first turn of each listed (block, phase) reports no usage figure, so its request is settled unknown. */
  const unknownOnce = (input: RunVariantBlocksInput, at: readonly string[]): RunVariantBlocksInput => {
    const done = new Set<string>()
    return {
      ...input,
      backendFor: (context, reporter) => {
        const inner = input.backendFor!(context, reporter)
        return {
          ...inner,
          async runTurn<T>(slot: string, instructions: string, prompt: string, schema: ZodType<T>, signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
            const envelope = await inner.runTurn(slot, instructions, prompt, schema, signal, admitted)
            const key = `${context.block}:${context.phase}`
            if (!at.includes(key) || done.has(key)) return envelope
            done.add(key)
            const { tokens: _tokens, ...rest } = envelope as Envelope<T> & { tokens?: unknown }
            return { ...rest, usageUnknown: { executionId: `exec-unknown-${key}`, why: "the stream broke" } } as Envelope<T>
          },
        }
      },
    }
  }
  const statusOf = (outcome: Extract<VariantBlocksOutcome, { ok: true }>, block: number, arm?: string) =>
    outcome.slots.filter((slot) => slot.block === block && (arm === undefined || slot.arm === arm))

  test("a continuation with a request settled unknown is failed, naming it; every other slot completes and no halt latches", async () => {
    const { input } = await sealed({ version: 3 })
    const outcome = await runVariantBlocks(unknownOnce(input, ["1:baseline"]))
    if (!outcome.ok) throw new Error(outcome.reason)
    const [failed] = statusOf(outcome, 1, "baseline")
    expect(failed!.status).toBe("failed")
    expect(failed!.reason).toMatch(/its usage is incomplete: 1 request\(s\) were settled unknown, beginning with `request-\d+` \(\w+\/[\w-]+ attempt \d+\): the stream broke$/)
    expect(outcome.slots.filter((slot) => slot !== failed).every((slot) => slot.status === "completed")).toBe(true)
    expect(outcome.bill.halt).toBeNull()
    expect(outcome.complete).toBe(false)
  })

  test("a prefix with a request settled unknown leaves its block unforked and not attempted, and the next blocks run", async () => {
    const { input } = await sealed({ version: 3 })
    const outcome = await runVariantBlocks(unknownOnce(input, ["1:prefix"]))
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(outcome.prefixes[0]).toMatchObject({ block: 1, forked: false, reason: expect.stringContaining("block 1's shared prefix is not forked, because its usage is incomplete: 1 request(s) were settled unknown") })
    for (const slot of statusOf(outcome, 1)) expect(slot).toMatchObject({ status: "not-attempted", reason: expect.stringContaining("the next block runs") })
    expect([...statusOf(outcome, 2), ...statusOf(outcome, 3)].every((slot) => slot.status === "completed")).toBe(true)
    expect(outcome.bill.halt).toBeNull()
    expect(outcome.complete).toBe(false)
  })

  test("the third unknown latches the halt: the three continuations of block 1 fail, and blocks 2 and 3 are not attempted", async () => {
    const { input } = await sealed({ version: 3 })
    const outcome = await runVariantBlocks(unknownOnce(input, ["1:baseline", "1:references", "1:open-questions"]))
    if (!outcome.ok) throw new Error(outcome.reason)
    for (const slot of statusOf(outcome, 1)) expect(slot).toMatchObject({ status: "failed", reason: expect.stringContaining("its usage is incomplete") })
    for (const slot of [...statusOf(outcome, 2), ...statusOf(outcome, 3)]) {
      expect(slot).toMatchObject({ status: "not-attempted", reason: expect.stringContaining("protocol v3 halts at 3") })
    }
    expect(outcome.bill.halt).toContain("request number 3")
  })

  test("unknownUsageOf names the phase's own unknown request first, else an incomplete or unaudited ledger, else nothing", () => {
    const record = (unknownUsage: unknown) => ({ ledger: { unknownUsage } }) as unknown as RunRecord
    const request = (block: number, phase: string, physicalId: string) =>
      ({ physicalId, block, phase, stage: "judge", slot: "judge", attempt: 1, state: "unknown", why: "lost" }) as unknown as BilledRequest
    const others = [request(2, "baseline", "request-1"), request(1, "references", "request-2")]
    expect(unknownUsageOf(record([]), others, 1, "baseline")).toBeNull()
    expect(unknownUsageOf(record([]), [...others, request(1, "baseline", "request-3")], 1, "baseline")).toBe(
      "1 request(s) were settled unknown, beginning with `request-3` (judge/judge attempt 1): lost",
    )
    expect(unknownUsageOf(record([{ executionId: "exec-1" }]), others, 1, "baseline")).toBe("the run's own ledger does not account for all of its usage")
    expect(unknownUsageOf(record(undefined), others, 1, "baseline")).toBe("the run's own ledger does not account for all of its usage")
  })

  test("under version 2 the same unknown in a continuation halts the run: every later slot is not attempted", async () => {
    const { input } = await sealed({ version: 2 })
    const outcome = await runVariantBlocks(unknownOnce(input, ["1:baseline"]))
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(outcome.bill.halt).toContain("the stream broke")
    expect([...statusOf(outcome, 2), ...statusOf(outcome, 3)].every((slot) => slot.status === "not-attempted")).toBe(true)
    // Version 2 does not contain unknowns, so no slot is failed for one.
    expect(outcome.slots.some((slot) => slot.reason.includes("its usage is incomplete"))).toBe(false)
  })
})

describe("protocol v3 (draft): at most five findings are carried into each continuation (D5b)", () => {
  /** The prefix's pool gains six more canonical findings before the fork: two low, four high, so seven in all. */
  const widened: RunVariantBlocksInput["fork"] = (prepared, clock, branches) => {
    const base = prepared.record.findings[0]!
    const extra = Array.from({ length: 6 }, (_, index) => ({
      ...structuredClone(base),
      id: `extra-${index}`,
      clusterId: `cluster-extra-${index}`,
      severity: index < 2 ? ("low" as const) : ("high" as const),
      history: [],
    }))
    prepared.record.findings.push(...extra)
    prepared.record.pool.push(...extra)
    return forkPreparedReview(prepared, clock, branches)
  }

  test("under v3 every continuation of a block carries the same five, records the two not carried, and routes only the five", async () => {
    const { input } = await sealed({ version: 3 })
    const outcome = await runVariantBlocks({ ...input, fork: widened })
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(outcome.complete).toBe(true)
    expect(outcome.runs).toHaveLength(9)
    for (const { run } of outcome.runs) {
      const record = run.record
      expect(record.findings).toHaveLength(5)
      expect(record.findingsCarried).toMatchObject({ cap: 5, notCarried: ["extra-0", "extra-1"], reason: NOT_CARRIED_REASON })
      expect([...record.findingsCarried!.carried].sort()).toEqual(record.findings.map((finding) => finding.id).sort())
      expect(record.pool.map((finding) => finding.id)).toEqual(expect.arrayContaining(["extra-0", "extra-1"]))
      const routed = record.routeCounts!
      expect(routed.toDebate + routed.toJudge).toBe(5)
    }
    // The choice is in the record dump beside each manifest, and the manifest's canonical ids are the five carried.
    const written = outcome.slots[0]!.manifest
    if (written?.kind !== "written") throw new Error("no manifest")
    const dumped = JSON.parse(await readFile(join(written.directory, "record.json"), "utf8")) as RunRecord
    expect(dumped.findingsCarried).toMatchObject({ cap: 5, notCarried: ["extra-0", "extra-1"] })
    expect((await manifestOf(written.directory)).findings.canonicalIds).toHaveLength(5)
  })

  test("under v2 nothing is capped: all seven findings are routed and no choice is recorded", async () => {
    const { input } = await sealed({ version: 2 })
    const outcome = await runVariantBlocks({ ...input, fork: widened })
    if (!outcome.ok) throw new Error(outcome.reason)
    for (const { run } of outcome.runs) {
      expect(run.record.findings).toHaveLength(7)
      expect(run.record.findingsCarried).toBeUndefined()
    }
  })
})

describe("protocol v3 (draft): a stop by the tool-step cap is denied work only when its turn was left without an answer (D5b)", () => {
  const recordWith = (stepCapStops?: { stage: "judge" | "debate" | "discover"; slot: string; attempt: number; answered: boolean }[]) =>
    ({ findings: [], ledger: { unknownUsage: [], entries: [], ...(stepCapStops === undefined ? {} : { stepCapStops }) } }) as unknown as RunRecord
  const journalStop = { block: 1, phase: "baseline" as const, stage: "judge", slot: "judge", attempt: 1, cause: "step-cap" as const, reason: "stopped by the step cap" }

  test("the journal's step-cap refusals are not counted; the record's unanswered stops are, and its answered ones are not", () => {
    expect(deniedWork(recordWith(), [journalStop], 1, "baseline")).toBeNull()
    expect(deniedWork(recordWith([{ stage: "judge", slot: "judge", attempt: 1, answered: true }]), [journalStop], 1, "baseline")).toBeNull()
    expect(
      deniedWork(
        recordWith([
          { stage: "judge", slot: "judge", attempt: 1, answered: true },
          { stage: "debate", slot: "discovery-2", attempt: 2, answered: false },
        ]),
        [journalStop],
        1,
        "baseline",
      ),
    ).toBe("1 tool step(s) were stopped by the step cap and their turn was left without an answer, beginning in debate/discovery-2 attempt 2")
    // Another cause on the same attempt still counts.
    expect(deniedWork(recordWith(), [journalStop, { ...journalStop, attempt: 2, cause: "budget", reason: "allowance" }], 1, "baseline")).toContain("1 admission(s) were refused")
  })

  /** The first `attempts` attempts of the first slot to run in the (block, phase) ask for thirteen tool steps, so the cap stops them. */
  const stageOf = (instructions: string): Stage =>
    judgeRoleOf(instructions) !== undefined ? "judge" : instructions === CODING_DISCOVERY_GENERALIST.text ? "discover" : "debate"
  const capped = (input: RunVariantBlocksInput, at: string, attempts: number, thenFail = 0, stage: Stage = "debate"): RunVariantBlocksInput => {
    let stopped = 0
    let failed = 0
    let target: string | undefined
    return {
      ...input,
      backendFor: (context, reporter) => {
        const inner = input.backendFor!(context, reporter)
        return {
          ...inner,
          async runTurn<T>(slot: string, instructions: string, prompt: string, schema: ZodType<T>, signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
            if (`${context.block}:${context.phase}` === at && admitted !== undefined && stageOf(instructions) === stage) target ??= `${slot}\n${instructions}`
            if (`${context.block}:${context.phase}` === at && admitted !== undefined && target === `${slot}\n${instructions}` && stopped < attempts) {
              stopped += 1
              await admitted.settleFirst({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 1 } })
              for (let step = 1; step <= 13; step += 1) {
                const decision = await admitted.admitStep()
                // As the relay does: the refused step is not forwarded, the host ends the attempt without an answer,
                // and the envelope carries what the meter measured for the requests that went out.
                if (!decision.ok) {
                  return { ok: false, slot, failure: "model-error", message: `the host ended the attempt: ${decision.reason}`, tokens: { ...emptyTokenUsage(), input: step } } as Envelope<T>
                }
                await decision.settle({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 1 } })
              }
            } else if (`${context.block}:${context.phase}` === at && admitted !== undefined && target === `${slot}\n${instructions}` && failed < thenFail) {
              // The retry fails as a model error that has nothing to do with the cap.
              failed += 1
              await admitted.settleFirst({ kind: "usage", tokens: { ...emptyTokenUsage(), input: 1 } })
              return { ok: false, slot, failure: "model-error", message: "the provider answered 400", tokens: { ...emptyTokenUsage(), input: 1 } } as Envelope<T>
            }
            return inner.runTurn(slot, instructions, prompt, schema, signal, admitted)
          },
        }
      },
    }
  }

  test("a run whose stopped attempt is answered by its retry completes; one whose retry is stopped too fails its continuation", async () => {
    const once = await sealed({ version: 3 })
    const answered = await runVariantBlocks(capped(once.input, "1:baseline", 1))
    if (!answered.ok) throw new Error(answered.reason)
    expect(answered.bill.refused.map((refusal) => refusal.cause)).toEqual(["step-cap"])
    expect(answered.complete).toBe(true)

    const twice = await sealed({ version: 3 })
    const unanswered = await runVariantBlocks(capped(twice.input, "1:baseline", 2))
    if (!unanswered.ok) throw new Error(unanswered.reason)
    expect(unanswered.bill.refused.map((refusal) => [refusal.cause, refusal.attempt])).toEqual([["step-cap", 1], ["step-cap", 2]])
    expect(new Set(unanswered.bill.refused.map((refusal) => `${refusal.stage}/${refusal.slot}`)).size).toBe(1)
    const failed = unanswered.slots.find((slot) => slot.block === 1 && slot.arm === "baseline")!
    expect(failed.status).toBe("failed")
    expect(failed.reason).toContain("2 tool step(s) were stopped by the step cap and their turn was left without an answer")
    expect(unanswered.slots.filter((slot) => slot !== failed).every((slot) => slot.status === "completed")).toBe(true)
  })

  for (const [stage, at] of [["discover", "1:prefix"], ["debate", "1:baseline"], ["judge", "1:baseline"]] as const) {
    test(`in ${stage}: a stop answered by its retry is recorded answered and denies nothing; one whose retry fails is denied work`, async () => {
      const once = await sealed({ version: 3 })
      const answered = await runVariantBlocks(capped(once.input, at, 1, 0, stage))
      if (!answered.ok) throw new Error(answered.reason)
      const stops = answered.runs.find((run) => run.slot.block === 1 && run.slot.arm === "baseline")!.run.record.ledger.stepCapStops
      // A prefix's stop reaches each branch marked with the prefix as its origin.
      const origin = stage === "discover" ? { origin: { runId: expect.any(String) } } : {}
      expect(stops).toEqual([{ stage, slot: expect.any(String), attempt: 1, answered: true, ...origin }])
      expect(answered.complete).toBe(true)

      const twice = await sealed({ version: 3 })
      const unanswered = await runVariantBlocks(capped(twice.input, at, 1, 1, stage))
      if (!unanswered.ok) throw new Error(unanswered.reason)
      const record = unanswered.runs.find((run) => run.slot.block === 1 && run.slot.arm === "baseline")!.run.record
      expect(record.ledger.stepCapStops).toEqual([{ stage, slot: expect.any(String), attempt: 1, answered: false, ...origin }])
      // A prefix stop is inherited by all three branches; a continuation's only by its own.
      const failed = unanswered.slots.filter((slot) => slot.status === "failed")
      expect(failed.map((slot) => `${slot.block}:${slot.arm}`).sort()).toEqual(
        stage === "discover" ? ["1:baseline", "1:open-questions", "1:references"] : ["1:baseline"],
      )
      for (const slot of failed) expect(slot.reason).toContain("stopped by the step cap and their turn was left without an answer")
    })
  }

  test("a stopped attempt whose retry fails as a model error leaves the turn without an answer: denied work", async () => {
    const { input } = await sealed({ version: 3 })
    const outcome = await runVariantBlocks(capped(input, "1:baseline", 1, 1))
    if (!outcome.ok) throw new Error(outcome.reason)
    expect(outcome.bill.refused.map((refusal) => [refusal.cause, refusal.attempt])).toEqual([["step-cap", 1]])
    const failed = outcome.slots.find((slot) => slot.block === 1 && slot.arm === "baseline")!
    expect(failed.status).toBe("failed")
    expect(failed.reason).toContain("1 tool step(s) were stopped by the step cap and their turn was left without an answer, beginning in")
  })
})
