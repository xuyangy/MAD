/**
 * THE DEBATE-VARIANTS READER, part one: the measures `ablation/DEBATE-VARIANTS.md`
 * defines, read from a bundle `runVariantBlocks` wrote, per block and per
 * continuation, and which variant-to-baseline contrasts each block supports.
 *
 * It bills nothing, runs no model, writes nothing and never throws. It
 * computes no precision and applies no promotion gate; those read these
 * measures later.
 *
 * ## THE FRAME IS THE NINE SEALED SLOTS
 *
 * The sealed schedule (`readVariantSchedule`, its own self-check) names nine
 * slots. Every slot is reported, whatever the bundle holds for it: a slot
 * with no manifest, an unreadable one, or one bound to another slot is
 * reported with the reason, never dropped.
 *
 * ## BINDING
 *
 * An arm's evidence counts for its slot only when all of it agrees: the
 * manifest's `variant` binding names this schedule, block, arm and position;
 * its prefix is the block's prefix evidence's run id, and the prefix evidence
 * is this schedule's, this block's, and records a fork; its protocol, fixture,
 * code revision, change and roster are the schedule's. The arm's `record.json`
 * must name the manifest's run. Anything else is a binding problem, and an
 * unbound arm has no measures.
 *
 * ## THREE KINDS OF RESULT
 *
 * Each measure is `measured`, `missing` (it could not be read; never filled in,
 * never carried from another block) or `not-applicable` (it does not exist for
 * this arm, or its denominator is zero). Measures are read for every bound arm,
 * whether or not it completed, so they can be reported as observed.
 *
 * - **Planted-defect recall**: `scoreUpheld` on the arm's upheld findings,
 *   only once the schedule and the arm are bound to the committed labelled
 *   change (`LABELLED_CHANGE_SEAL`).
 * - **Unresolved findings and verdict counts**, by `verdictState`.
 * - **Observed tokens**: `spentTokens(usageByOrigin(ledger).executedHere.tokens)`
 *   from the arm's own `record.json`, never `ledger.total`, which includes the
 *   inherited prefix. With any unknown-usage turn, or an unaudited ledger, the
 *   figure is a floor.
 * - **Turns with unknown usage**: `executedHere.unknown`, only when
 *   `usageIsAudited`; otherwise missing.
 * - **Newly issued attempts**: from the continuation's own journal rows, the
 *   Blocks rows of its block and phase with no `step` (a step is a further
 *   physical request inside one attempt) and not settled `not-issued`. Every
 *   such row must name the arm's run; a row naming another run makes the
 *   measure missing rather than filtering it away. A journal that does not
 *   replay in the debate-variants scope, or holds an integrity failure or an
 *   uncertain request, makes it missing for every slot.
 * - **Rate limits** (protocol v2 and v3, D9), from the same rows by the same rules:
 *   the requests settled as a `rateLimited` known zero, the re-sends
 *   (`retryOf`) forwarded, and the re-sends admitted but settled `not-issued`.
 *   A re-send is a step, so it is never a newly issued attempt. The journal is
 *   read accepting rate-limit lines only when the sealed schedule's protocol
 *   version defines them (`variantJournalPolicy`). Under any other
 *   version the measure is not applicable for every prefix and slot, bound or
 *   not, and a journal holding such lines does not replay. Under that version
 *   it is reported for every slot: missing, with the reason, for a slot whose
 *   evidence is not bound.
 * - **The shared prefix** is reported once per block, with its own tokens and
 *   attempts by the same rules, and is never part of a continuation's figures.
 * - **Work caps** (protocol v3, D5b), not applicable under any earlier version:
 *   each continuation's findings not carried, from its record's
 *   `findingsCarried` held to the sealed cap and the manifest's canonical
 *   findings; and each run's own step-cap stops and those left unanswered, from
 *   its ledger's `stepCapStops`, a stop inherited from the prefix (its
 *   `origin`) counted only for the prefix. Each prefix also reports the planted
 *   labels its whole canonical pool matches and those the carried findings
 *   match (D6), whatever their verdict; a manifest's `variant.caps` must be the
 *   sealed caps for the arm to be bound.
 * - **Recorded work** (protocol v3, D6), not applicable before version 3: per
 *   prefix and continuation, each issued journal row joined to its own relay event
 *   in `relay-events.jsonl` by its journal id; from them, the most tool steps any
 *   one turn forwarded (re-sends not counted), each turn past the sealed tool-step
 *   cap (a breach of D5b, named by its first request), the longest attempt and
 *   the longest physical request. The journal's replay does not check the cap:
 *   only the events name the turn each step belongs to. A row with no event, or an event that disagrees with
 *   its row on step, re-send or attempt, makes both missing; times out of order
 *   make the file unreadable; a request the relay never settled makes the
 *   timings missing. From the same join, how many
 *   requests each backend served, by the name each response gave (`servedBy`,
 *   the provider an aggregator such as OpenRouter reports), counting those that
 *   named none apart, so a reader can see whether the arms met the same backends.
 * - **references arm**: position changes, those citing at least one valid
 *   entry, those flagged `shiftWithoutValidReference`, and the cited share,
 *   not applicable when no position changed.
 * - **open-questions arm**: questions recorded. Questions that reached a
 *   Fact-Checker prompt are missing: the bundle holds no issued-prompt
 *   evidence, and a recorded question does not establish delivery.
 *
 * ## CONTRASTS
 *
 * Each variant is compared only with the baseline of its own block. A block
 * supports a variant's contrast when both continuations are bound and
 * completed: their slot's terminal status is `completed` and the manifest
 * reads as finished. A baseline that did not complete withholds both of its
 * block's contrasts; a variant that did not complete withholds only its own.
 *
 * AD-1: this tree may import from `core/` and `fixtures/`. Nothing under `core/`
 * imports it.
 */

import { readFile, realpath } from "node:fs/promises"
import { RELAY_EVENTS_FILE, servedByOf, UNNAMED_BACKEND } from "./request-meter.ts"
import { join, sep } from "node:path"

import { spentTokens, usageByOrigin, usageIsAudited } from "../core/budget/ledger.ts"
import type { Finding } from "../core/domain/finding.ts"
import type { TokenLedger } from "../core/domain/run-record.ts"
import { SEEDED_DEFECTS } from "../fixtures/seeded-defects/labels.ts"
import { SEEDED_CHANGE } from "../fixtures/seeded-defects/material.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import { lexicalDefectMatcher, type DefectMatcher } from "../fixtures/recall.ts"
import { verdictState, type VerdictState } from "./compare.ts"
import { sealedVariantAllowances } from "./governor.ts"
import { JOURNAL_FILE, replayPersistedJournal, variantJournalPolicy, type BilledRequest } from "./journal.ts"
import { changeIdFor } from "./manifest.ts"
import { loadPrefixRecord, scoreFindings, scoreUpheld } from "./labelled-read.ts"
import { chooseCarried } from "./carry.ts"
import { readPrefixEvidence, type PrefixReport } from "./paired-read.ts"
import { readBundle, type ArmRow, type BundleReadOutcome } from "./read-bundle.ts"
import { canonicalJson, readStatusLines, SLOT_STATUS_FILE, type SlotStatus } from "./schedule.ts"
import { readVariantSchedule, type VariantSchedule, type VariantScheduleRead, type VariantSlot } from "./variant-schedule.ts"
import { variantProtocolRules, type VariantArm, type VariantWorkCaps } from "./variants.ts"

export type Measure<T> =
  | { kind: "measured"; value: T }
  | { kind: "missing"; reason: string }
  | { kind: "not-applicable"; reason: string }

export interface ContinuationMeasures {
  recall: Measure<{ found: number; of: number; defectIds: string[] }>
  unresolved: Measure<number>
  verdicts: Measure<Record<VerdictState, number>>
  /** `floor` is true when the turns' usage is not completely known. */
  tokens: Measure<{ executedHere: number; floor: boolean }>
  unknownTurns: Measure<number>
  attempts: Measure<number>
  references: Measure<{ changes: number; withValidCitation: number; flagged: number; citedShare: Measure<number> }>
  openQuestions: Measure<number>
  questionsDelivered: Measure<number>
  /** Protocol v3 (D5b): the prefix's findings this continuation did not carry; not applicable before version 3. */
  notCarried: Measure<number>
  /** Protocol v3 (D5b): the tool steps the step cap stopped in this run's own turns; not applicable before version 3. */
  stepCapStops: Measure<StepCapCounts>
  /** Protocol v3 (D5b, D6): the most tool steps any one turn of this phase forwarded, and the turns past the cap; not applicable before version 3. */
  toolSteps: Measure<ToolStepCounts>
  /** Protocol v3 (D6, recorded): this phase's longest attempt and longest physical request; not applicable before version 3. */
  timings: Measure<PhaseTimings>
  /** Protocol v3 (D6, recorded): how many of this phase's requests each backend served (`servedBy`), unnamed ones under `null`'s key; not applicable before version 3. */
  servedBy: Measure<ServedByCounts>
}

/** Requests per backend a response named; `UNNAMED_BACKEND` counts those that named none. */
export type ServedByCounts = Record<string, number>

/** The key `ServedByCounts` gives the requests whose response named no backend. */
export { UNNAMED_BACKEND }

/** Protocol v3 (D6): from the relay's events, in milliseconds. */
export interface PhaseTimings {
  /** First request sent to last request settled, over the phase's attempts. */
  longestAttemptMs: number
  /** Sent to settled, over the phase's physical requests. */
  longestRequestMs: number
}

/**
 * Protocol v3 (D5b, D6): from the relay's events, the tool steps (forwarded steps
 * that re-send nothing) of each turn, a turn being the requests whose events name
 * the same first request (`attempt`). `overCap` lists every turn that forwarded
 * more than the sealed `cap`, by its first request: a breach of D5b, which the
 * live admission refuses.
 */
export interface ToolStepCounts {
  most: number
  cap: number
  overCap: { turn: string; steps: number }[]
}

/** Protocol v3 (D5b): one run's own step-cap stops, and those whose turn was left without an answer. */
export interface StepCapCounts {
  stopped: number
  unanswered: number
}

/** One phase's rate-limit figures under protocol v2 (D9). */
export interface RateLimitCounts {
  /** Requests settled as a known zero because the provider answered HTTP 429 before any response body. */
  rateLimited: number
  /** Re-sends (`retryOf`) that were forwarded, whatever they settled as. */
  resent: number
  /** Re-sends admitted but settled `not-issued`: the chain ended before they were forwarded. */
  resendsNotIssued: number
}

export interface ContinuationRead {
  slot: VariantSlot
  /** The slot's last terminal status line, or why none could be read. */
  status: { kind: "read"; status: SlotStatus; reason: string; runId?: string } | { kind: "missing"; reason: string }
  /** The run id of the bound manifest. */
  runId?: string
  /** Every reason this slot's evidence is not bound to it; empty when bound. */
  problems: string[]
  /** Bound, its slot `completed`, and its manifest finished. */
  completed: boolean
  /** Read for every slot: not applicable whenever the sealed protocol defines no re-sends, missing for an unbound slot. */
  rateLimits: Measure<RateLimitCounts>
  /** Present only for a bound slot. */
  measures?: ContinuationMeasures
  /** The bound manifest's canonical findings, for a later reader of the same binding. Present only for a bound slot. */
  findings?: readonly Finding[]
}

export interface PrefixRead {
  block: number
  evidence: PrefixReport
  runId?: string
  tokens: Measure<{ executedHere: number; floor: boolean }>
  unknownTurns: Measure<number>
  attempts: Measure<number>
  rateLimits: Measure<RateLimitCounts>
  /** Protocol v3 (D5b): the prefix's own step-cap stops; not applicable before version 3. */
  stepCapStops: Measure<StepCapCounts>
  /** Protocol v3 (D5b, D6): as `ContinuationMeasures.toolSteps`, for the prefix. */
  toolSteps: Measure<ToolStepCounts>
  /** Protocol v3 (D6, recorded): as `ContinuationMeasures.timings`, for the prefix. */
  timings: Measure<PhaseTimings>
  /** Protocol v3 (D6, recorded): as `ContinuationMeasures.servedBy`, for the prefix. */
  servedBy: Measure<ServedByCounts>
  /**
   * Protocol v3 (D6): the planted labels matched by the prefix's whole canonical
   * pool and by the findings D5b carries from it, whatever their verdict; not
   * applicable before version 3.
   */
  carriedRecall: Measure<{ pool: RecallValue; carried: RecallValue }>
}

export interface RecallValue {
  found: number
  of: number
  defectIds: string[]
}

export type Contrast =
  | { variant: "references" | "open-questions"; eligible: true }
  | { variant: "references" | "open-questions"; eligible: false; reason: string }

export interface VariantBlockRead {
  block: number
  prefix: PrefixRead
  /** The three slots, in scheduled order. */
  continuations: ContinuationRead[]
  contrasts: Contrast[]
}

export type VariantReadOutcome =
  | {
      kind: "read"
      root: string
      schedule: VariantSchedule
      /** Why planted-defect recall is missing everywhere, or `null` when the schedule binds the labelled change. */
      sealProblem: string | null
      /** Why the journal gave no attempt counts, or `null`. */
      journalProblem: string | null
      /** Whether the sealed protocol defines rate-limit re-sends, so the journal was read accepting them. */
      rateLimitRetries: boolean
      blocks: VariantBlockRead[]
    }
  | { kind: "refused"; reason: string }

export interface VariantReadOptions {
  /** Defaults to the shipped lexical matcher. */
  matcher?: DefectMatcher
  /**
   * The schedule the caller already validated (`validateVariantSchedule`), so
   * the read binds the very document the caller classified. Read from the
   * bundle root when absent.
   */
  schedule?: VariantScheduleRead
  /** The bundle the caller already read, or its error, so it is not read again. Read from the bundle root when absent. */
  bundle?: BundleReadOutcome
}

/** The record file every run dump holds beside its manifest. */
const RECORD_FILE = "record.json"

const missing = (reason: string) => ({ kind: "missing" as const, reason })
const notApplicable = (reason: string) => ({ kind: "not-applicable" as const, reason })
const measured = <T>(value: T) => ({ kind: "measured" as const, value })

export async function readVariantBundle(root: string, options: VariantReadOptions = {}): Promise<VariantReadOutcome> {
  try {
    return await read(root, options.matcher ?? lexicalDefectMatcher, options.schedule, options.bundle)
  } catch (error) {
    return { kind: "refused", reason: `the debate-variants reader failed: ${messageOf(error)}` }
  }
}

async function read(
  root: string,
  matcher: DefectMatcher,
  given: VariantScheduleRead | undefined,
  loaded: BundleReadOutcome | undefined,
): Promise<VariantReadOutcome> {
  const scheduled = given ?? (await readVariantSchedule(root))
  if (!scheduled.ok) return { kind: "refused", reason: scheduled.reason }
  const schedule = scheduled.schedule

  const sealProblem = sealProblemOf(schedule)
  const statuses = await slotStatuses(root, schedule)
  const journal = await journalRows(root, schedule)
  const bundle = loaded ?? (await readBundle(root))
  const rows = "error" in bundle ? null : bundle
  const bundleProblem = "error" in bundle ? `the bundle could not be read: ${bundle.error}` : null

  const blocks: VariantBlockRead[] = []
  for (const [index, order] of schedule.order.entries()) {
    const block = index + 1
    const evidence = await readPrefixEvidence(root, schedule, block)
    // Identity and fork are two questions. The evidence is this schedule's and
    // this block's when it parsed and names both; only then are the prefix's own
    // figures read. Only a prefix that also forked binds a continuation
    // (`bindingProblems` refuses any arm while the evidence has a problem).
    const own = evidence.evidence !== null && evidence.evidence.scheduleHash === schedule.scheduleHash && evidence.evidence.block === block
    const prefixRunId = own && evidence.evidence!.prefixRunId.kind === "known" ? evidence.evidence!.prefixRunId.value : undefined
    const [prefix, choice] = await readPrefix(root, schedule, block, evidence, own, prefixRunId, journal, sealProblem, matcher)

    const continuations: ContinuationRead[] = []
    for (const arm of order) {
      const slot = schedule.slots.find((entry) => entry.block === block && entry.arm === arm)!
      const status = statuses.get(`${block}:${arm}`) ?? missing("no slot status line names this slot")
      continuations.push(await readContinuation(slot, status, schedule, evidence, prefixRunId, rows, bundleProblem, journal, sealProblem, matcher, choice))
    }
    blocks.push({ block, prefix, continuations, contrasts: contrastsOf(continuations) })
  }
  return {
    kind: "read",
    root,
    schedule,
    sealProblem,
    journalProblem: journal.ok ? null : journal.reason,
    rateLimitRetries: journal.rateLimitRetries,
    blocks,
  }
}

// ---------------------------------------------------------------------------
// The labelled change, slot statuses and the journal
// ---------------------------------------------------------------------------

/**
 * Why the schedule is not bound to the committed labelled change, or `null`.
 * The fixture's seal fields and the change are checked apart: the seal is what
 * the schedule claims, and the change's diff hash is what was reviewed, which
 * must be the shipped seeded change's.
 */
function sealProblemOf(schedule: VariantSchedule): string | null {
  const fixture = schedule.fixture as unknown as Record<string, unknown> | null
  for (const field of ["version", "materialHash", "labelsHash"] as const) {
    if (fixture === null || typeof fixture !== "object" || fixture[field] !== LABELLED_CHANGE_SEAL[field]) {
      return (
        `the schedule's fixture.${field} is ${JSON.stringify(fixture?.[field] ?? null)}, not the committed labelled ` +
        `change's ${JSON.stringify(LABELLED_CHANGE_SEAL[field])}, so its findings are not scored against the planted labels`
      )
    }
  }
  const seeded = changeIdFor(SEEDED_CHANGE).diffHash
  if (schedule.config.changeDiffHash !== seeded) {
    return (
      `the schedule's change has diff hash ${JSON.stringify(schedule.config.changeDiffHash)}, not the shipped seeded ` +
      `change's ${seeded}, so its findings are not scored against the planted labels`
    )
  }
  return null
}

const SLOT_STATUSES: readonly SlotStatus[] = ["started", "completed", "cancelled", "failed", "not-attempted"]

/**
 * Each planned slot's last terminal status line. A line that names no planned
 * slot, or names one at another position, or carries an unknown status, makes
 * the slot it names (or every slot, when it names none) missing.
 */
async function slotStatuses(root: string, schedule: VariantSchedule): Promise<Map<string, ContinuationRead["status"]>> {
  const result = new Map<string, ContinuationRead["status"]>()
  let lines: unknown[]
  try {
    lines = await readStatusLines<unknown>(join(root, SLOT_STATUS_FILE))
  } catch (error) {
    const why = missing(`the slot status file could not be read (${messageOf(error)})`)
    for (const slot of schedule.slots) result.set(`${slot.block}:${slot.arm}`, why)
    return result
  }
  const broken = new Set<string>()
  const last = new Map<string, { status: SlotStatus; reason: string; runId?: string }>()
  for (const [index, line] of lines.entries()) {
    const value = line as Record<string, unknown> | null
    const planned =
      value !== null && typeof value === "object"
        ? schedule.slots.find((slot) => slot.block === value.block && slot.arm === value.arm)
        : undefined
    if (planned === undefined) {
      const why = missing(`slot status line ${index + 1} names no planned slot`)
      for (const slot of schedule.slots) result.set(`${slot.block}:${slot.arm}`, why)
      return result
    }
    const key = `${planned.block}:${planned.arm}`
    if (value!.position !== planned.position || !SLOT_STATUSES.includes(value!.status as SlotStatus) || typeof value!.reason !== "string") {
      broken.add(key)
      result.set(key, missing(`slot status line ${index + 1} for this slot is malformed or names another position`))
      continue
    }
    if (value!.runId !== undefined && typeof value!.runId !== "string") {
      broken.add(key)
      result.set(key, missing(`slot status line ${index + 1} for this slot carries a run id that is not a string`))
      continue
    }
    if (value!.status !== "started") {
      last.set(key, {
        status: value!.status as SlotStatus,
        reason: value!.reason as string,
        ...(typeof value!.runId === "string" ? { runId: value!.runId } : {}),
      })
    } else last.delete(key)
  }
  for (const slot of schedule.slots) {
    const key = `${slot.block}:${slot.arm}`
    if (broken.has(key)) continue
    const terminal = last.get(key)
    result.set(key, terminal === undefined ? missing("no terminal status line names this slot") : { kind: "read", ...terminal })
  }
  return result
}

type JournalRows = ({ ok: true; requests: BilledRequest[] } | { ok: false; reason: string }) & { rateLimitRetries: boolean; relay: RelayEvents }

/**
 * The relay's forwarded requests from the bundle's `relay-events.jsonl`, each
 * keyed by its own journal id (`request`), with the attempt it belongs to, or
 * why they cannot be read.
 */
interface RelayRequest {
  attempt: string
  /** The host session the relay forwarded it for: every request of one turn shares its first request's. */
  session: string
  step: number
  retry: boolean
  /** For a re-send, the step it re-sends. */
  retryOf?: number
  at: number
  settledAt?: number
  servedBy?: string
}

type RelayEvents =
  | { ok: true; byRequest: Map<string, RelayRequest> }
  | { ok: false; reason: string }

/**
 * The bundle root's `relay-events.jsonl`, held to the root: every line an object
 * with an `outcome`, and every forwarded one naming its own journal id, its
 * attempt, its session, its step and its sending time (and a re-send the step it
 * re-sends), each journal id at most once.
 */
async function relayEventsOf(root: string): Promise<RelayEvents> {
  const file = join(root, RELAY_EVENTS_FILE)
  let text: string
  try {
    const realRoot = await realpath(root)
    const realFile = await realpath(file)
    if (!inside(realRoot, realFile)) return { ok: false, reason: `\`${file}\` resolves outside the bundle root` }
    text = await readFile(realFile, "utf8")
  } catch (error) {
    return { ok: false, reason: `\`${file}\` could not be read (${messageOf(error)})` }
  }
  const byRequest = new Map<string, RelayRequest>()
  for (const [index, row] of text.split("\n").filter((line) => line.length > 0).entries()) {
    let event: Record<string, unknown> | null
    try {
      event = JSON.parse(row) as Record<string, unknown> | null
    } catch {
      return { ok: false, reason: `line ${index + 1} of \`${file}\` is not JSON` }
    }
    if (event === null || typeof event !== "object" || (event.outcome !== "forwarded" && event.outcome !== "refused")) {
      return { ok: false, reason: `line ${index + 1} of \`${file}\` is not a relay event` }
    }
    if (event.outcome !== "forwarded") continue
    const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value)
    if (
      typeof event.request !== "string" ||
      typeof event.attempt !== "string" ||
      typeof event.session !== "string" ||
      !Number.isSafeInteger(event.step) ||
      (event.step as number) < 1 ||
      (event.retryOf !== undefined && (!Number.isSafeInteger(event.retryOf) || (event.retryOf as number) < 1 || (event.retryOf as number) >= (event.step as number))) ||
      !finite(event.at) ||
      (event.respondedAt !== undefined && !finite(event.respondedAt)) ||
      // A recorded name must be one the relay could have recorded: `servedByOf`'s rule, applied to it again.
      (event.servedBy !== undefined && servedByOf({ provider: event.servedBy }) !== event.servedBy) ||
      (event.settledAt !== undefined && !finite(event.settledAt))
    ) {
      return { ok: false, reason: `line ${index + 1} of \`${file}\` is a forwarded request without its journal id, attempt, session, step or times` }
    }
    // Sent, then answered, then settled: times out of that order are not a record of one request.
    const answered = (event.respondedAt ?? event.at) as number
    if (answered < (event.at as number) || (event.settledAt !== undefined && (event.settledAt as number) < answered)) {
      return { ok: false, reason: `line ${index + 1} of \`${file}\` records times out of order (sent, answered, settled)` }
    }
    if (byRequest.has(event.request)) return { ok: false, reason: `line ${index + 1} of \`${file}\` repeats journal request \`${event.request}\`` }
    byRequest.set(event.request, {
      attempt: event.attempt,
      session: event.session,
      step: event.step as number,
      retry: event.retryOf !== undefined,
      ...(event.retryOf === undefined ? {} : { retryOf: event.retryOf as number }),
      at: event.at as number,
      ...(event.settledAt === undefined ? {} : { settledAt: event.settledAt as number }),
      ...(event.servedBy === undefined ? {} : { servedBy: event.servedBy as string }),
    })
  }
  return { ok: true, byRequest }
}

/**
 * A phase's issued journal rows, each joined to its own relay event, or why
 * they cannot be: the events unreadable, a row with no event or one that
 * disagrees with it, or events that do not hold together as turns. A turn is the
 * requests whose events name the same first request; every forwarded event that
 * names a first request of this phase must be one of the phase's issued rows,
 * every request of a turn must be forwarded for its first request's session, no
 * two of a turn's requests may share a step, and a re-send must re-send a step of
 * its own turn, the step of its journal parent. So a step cannot be moved to
 * another turn, or added to one, without the read saying so.
 */
function phaseEvents(journal: JournalRows, block: number, phase: string, runId: string | undefined) {
  const rows = phaseRows(journal, block, phase, runId)
  if (!Array.isArray(rows)) return rows
  if (!journal.relay.ok) return missing(`the relay's events cannot be read: ${journal.relay.reason}`)
  const joined: { row: BilledRequest; event: RelayRequest }[] = []
  const firstRows = new Map(rows.filter((entry) => entry.step === undefined).map((entry) => [entry.physicalId, entry]))
  for (const row of rows.filter((entry) => entry.state !== "not-issued")) {
    const event = journal.relay.byRequest.get(row.physicalId)
    if (event === undefined) return missing(`journal row \`${row.physicalId}\` has no relay event`)
    // The event must say what its row says: its step, whether it re-sends, and its attempt's first request.
    const first = firstRows.get(event.attempt)
    const sameAttempt =
      row.step === undefined
        ? event.attempt === row.physicalId
        : first !== undefined && first.stage === row.stage && first.slot === row.slot && first.attempt === row.attempt
    if (event.step !== (row.step ?? 1) || event.retry !== (row.retryOf !== undefined) || !sameAttempt) {
      return missing(`the relay event of journal row \`${row.physicalId}\` disagrees with it on its step, its re-send or its attempt`)
    }
    joined.push({ row, event })
  }
  const joinedIds = new Set(joined.map(({ row }) => row.physicalId))
  for (const [request, event] of journal.relay.byRequest) {
    if (firstRows.has(event.attempt) && !joinedIds.has(request)) {
      return missing(`the relay forwarded \`${request}\` for turn \`${event.attempt}\`, which the journal does not hold as issued in this phase`)
    }
  }
  const eventOf = new Map(joined.map(({ row, event }) => [row.physicalId, event]))
  const turns = new Map<string, { session: string; steps: Set<number> }>()
  for (const { row, event } of joined) {
    const first = eventOf.get(event.attempt)
    if (first === undefined) return missing(`turn \`${event.attempt}\` of journal row \`${row.physicalId}\` has no forwarded first request in this phase`)
    if (event.session !== first.session) {
      return missing(`journal row \`${row.physicalId}\` was forwarded for another session than its turn \`${event.attempt}\`'s first request`)
    }
    const turn = turns.get(event.attempt) ?? { session: first.session, steps: new Set<number>() }
    if (turn.steps.has(event.step)) return missing(`turn \`${event.attempt}\` forwarded step ${event.step} twice`)
    turn.steps.add(event.step)
    turns.set(event.attempt, turn)
  }
  for (const { row, event } of joined) {
    if (row.retryOf === undefined) continue
    const parent = eventOf.get(row.retryOf)
    if (parent === undefined || parent.attempt !== event.attempt || parent.step !== event.retryOf) {
      return missing(`the re-send \`${row.physicalId}\` does not re-send a step of its own turn \`${event.attempt}\`, its journal parent \`${row.retryOf}\``)
    }
  }
  return joined
}

/** Protocol v3 (D6): how many of a phase's forwarded requests each backend served, by the name each response gave. */
function servedByOfPhase(journal: JournalRows, block: number, phase: string, runId: string | undefined): Measure<ServedByCounts> {
  const joined = phaseEvents(journal, block, phase, runId)
  if (!Array.isArray(joined)) return joined
  // A Map, so a name such as `constructor` or `__proto__` is counted as any other.
  const counts = new Map<string, number>()
  for (const { event } of joined) {
    const name = event.servedBy ?? UNNAMED_BACKEND
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return measured(Object.fromEntries(counts))
}

/**
 * Protocol v3 (D5b, D6): the tool steps (forwarded steps that re-send nothing)
 * of each turn of a phase, grouped by the turn the relay's events name, and the
 * turns past the sealed cap. The journal cannot group them: turns of one stage
 * and slot share an attempt number and may run at once. Missing when the
 * events cannot be joined to the journal, so the cap is then unverified.
 */
function toolStepsOf(journal: JournalRows, schedule: VariantSchedule, block: number, phase: string, runId: string | undefined): Measure<ToolStepCounts> {
  const cap = capsOf(schedule)?.toolSteps
  if (cap === undefined) return notApplicable("the sealed protocol sets no work caps (D5b is version 3's)")
  const joined = phaseEvents(journal, block, phase, runId)
  if (!Array.isArray(joined)) return joined
  const perTurn = new Map<string, number>()
  for (const { event } of joined) {
    perTurn.set(event.attempt, (perTurn.get(event.attempt) ?? 0) + (event.step > 1 && !event.retry ? 1 : 0))
  }
  const overCap = [...perTurn].filter(([, steps]) => steps > cap).map(([turn, steps]) => ({ turn, steps }))
  return measured({ most: Math.max(0, ...perTurn.values()), cap, overCap })
}

/**
 * Protocol v3 (D6): a phase's longest attempt (its first request sent to its
 * last settled) and longest request (sent to settled). A request the relay
 * never settled makes them missing.
 */
function timingsOf(journal: JournalRows, block: number, phase: string, runId: string | undefined): Measure<PhaseTimings> {
  const joined = phaseEvents(journal, block, phase, runId)
  if (!Array.isArray(joined)) return joined
  if (joined.length === 0) return notApplicable("this phase forwarded no request")
  let longestRequestMs = 0
  const spans = new Map<string, { start: number; end: number }>()
  for (const { row, event } of joined) {
    if (event.settledAt === undefined) return missing(`the relay never settled journal row \`${row.physicalId}\``)
    longestRequestMs = Math.max(longestRequestMs, event.settledAt - event.at)
    const span = spans.get(event.attempt)
    spans.set(event.attempt, span === undefined ? { start: event.at, end: event.settledAt } : { start: Math.min(span.start, event.at), end: Math.max(span.end, event.settledAt) })
  }
  return measured({ longestAttemptMs: Math.max(...[...spans.values()].map((span) => span.end - span.start)), longestRequestMs })
}

/**
 * The journal replayed in the debate-variants scope against the sealed
 * allowances, accepting rate-limit lines exactly when the sealed protocol
 * defines them, or why its rows cannot be counted.
 */
async function journalRows(root: string, schedule: VariantSchedule): Promise<JournalRows> {
  const policy = variantJournalPolicy(schedule.protocol)
  const rateLimitRetries = policy.rateLimitRetry === true
  // Read for every bundle; only a version 3 schedule's measures use them (D6).
  const relay = await relayEventsOf(root)
  const refuse = (reason: string): JournalRows => ({ ok: false, reason, rateLimitRetries, relay })
  const limits = sealedVariantAllowances(schedule.config.allowances)
  if (!limits.ok) return refuse(`the schedule's allowances cannot be read: ${limits.reason}`)
  const replayed = await replayPersistedJournal(join(root, JOURNAL_FILE), "tokens", "debate-variants", limits.allowances, policy)
  if (!replayed.ok) return refuse(`the journal does not replay: ${replayed.reason}`)
  if (!replayed.existed) return refuse("the journal does not exist")
  const bill = replayed.bill
  if (bill.integrity.length > 0) return refuse(`the journal records ${bill.integrity.length} integrity failure(s): ${bill.integrity[0]!.reason}`)
  if (bill.uncertain.length > 0) return refuse(`the journal holds ${bill.uncertain.length} request(s) issued and never settled, so no count is final`)
  return { ok: true, requests: bill.requests, rateLimitRetries, relay }
}

/** One phase's Blocks rows, every row naming `runId`, or why they cannot be counted. */
function phaseRows(journal: JournalRows, block: number, phase: string, runId: string | undefined): BilledRequest[] | { kind: "missing"; reason: string } {
  if (!journal.ok) return missing(journal.reason)
  if (runId === undefined) return missing("no run id is bound to this phase")
  const rows = journal.requests.filter((request) => request.category === "blocks" && request.block === block && request.phase === phase)
  const foreign = rows.find((request) => request.runId !== runId)
  if (foreign !== undefined) {
    return missing(`journal row \`${foreign.physicalId}\` of block ${block} ${phase} names run \`${foreign.runId}\`, not \`${runId}\``)
  }
  return rows
}

/** One phase's newly issued attempts: its rows with no step and not `not-issued`. */
function attemptsOf(journal: JournalRows, block: number, phase: string, runId: string | undefined): Measure<number> {
  const rows = phaseRows(journal, block, phase, runId)
  if (!Array.isArray(rows)) return rows
  return measured(rows.filter((request) => request.step === undefined && request.state !== "not-issued").length)
}

const NO_RATE_LIMIT_RESENDS = notApplicable("the sealed protocol defines no rate-limit re-sends, so a 429 is an unknown")

/** Not applicable when the sealed protocol defines no rate-limit re-sends, otherwise `why`. */
function rateLimitsOr(journal: JournalRows, why: { kind: "missing"; reason: string }): Measure<RateLimitCounts> {
  return journal.rateLimitRetries ? why : NO_RATE_LIMIT_RESENDS
}

/** One phase's rate-limited requests and re-sends, or not applicable when the sealed protocol defines none. */
function rateLimitsOf(journal: JournalRows, block: number, phase: string, runId: string | undefined): Measure<RateLimitCounts> {
  if (!journal.rateLimitRetries) return NO_RATE_LIMIT_RESENDS
  const rows = phaseRows(journal, block, phase, runId)
  if (!Array.isArray(rows)) return rows
  const resends = rows.filter((request) => request.retryOf !== undefined)
  return measured({
    rateLimited: rows.filter((request) => request.rateLimited !== undefined).length,
    resent: resends.filter((request) => request.state !== "not-issued").length,
    resendsNotIssued: resends.filter((request) => request.state === "not-issued").length,
  })
}

// ---------------------------------------------------------------------------
// Ledgers
// ---------------------------------------------------------------------------

/** `child` is a strict descendant of `parent`. Both are real paths. */
function inside(parent: string, child: string): boolean {
  const base = parent.endsWith(sep) ? parent : `${parent}${sep}`
  return child !== parent && child.startsWith(base)
}

/**
 * A run's `record.json`, read only when the directory and the file resolve,
 * by real path, inside the real bundle root: its run id, and its ledger or why
 * the ledger cannot be used. `inheritFrom` is the run whose rows the ledger may
 * hold as inherited: the block's prefix for a continuation, none for a prefix.
 */
type RecordRead =
  | { ok: true; runId: string; ledger: { ok: true; ledger: TokenLedger } | { ok: false; reason: string }; raw: Record<string, unknown> }
  | { ok: false; reason: string }

async function readRecord(root: string, directory: string, inheritFrom: string | null): Promise<RecordRead> {
  let realRoot: string
  let realFile: string
  const file = join(directory, RECORD_FILE)
  try {
    realRoot = await realpath(root)
    const realDirectory = await realpath(directory)
    realFile = await realpath(file)
    if (!inside(realRoot, realDirectory) || !inside(realDirectory, realFile)) {
      return { ok: false, reason: `\`${file}\` resolves to \`${realFile}\`, which is not inside the bundle root \`${realRoot}\`` }
    }
  } catch (error) {
    return { ok: false, reason: `\`${file}\` could not be resolved (${messageOf(error)})` }
  }
  return parseRecordFile(realFile, inheritFrom)
}

/** The record at exactly `file`, already resolved and contained by the caller: its run id and its ledger, or why not. */
async function parseRecordFile(file: string, inheritFrom: string | null): Promise<RecordRead> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    return { ok: false, reason: `\`${file}\` could not be read (${messageOf(error)})` }
  }
  const record = raw as Record<string, unknown> | null
  if (record === null || typeof record !== "object" || typeof record.runId !== "string" || record.runId.length === 0) {
    return { ok: false, reason: `\`${file}\` names no run` }
  }
  const problem = ledgerProblem(record.ledger, inheritFrom)
  return {
    ok: true,
    runId: record.runId,
    ledger: problem === null ? { ok: true, ledger: record.ledger as TokenLedger } : { ok: false, reason: `\`${file}\`'s ledger ${problem}` },
    raw: record,
  }
}

function isTokens(value: unknown): boolean {
  const tokens = value as Record<string, unknown> | null
  return (
    tokens !== null &&
    typeof tokens === "object" &&
    ["input", "output", "reasoning", "cacheRead", "cacheWrite"].every(
      (key) => typeof tokens[key] === "number" && Number.isFinite(tokens[key]) && (tokens[key] as number) >= 0,
    )
  )
}

/**
 * Why a ledger cannot be counted, or `null`. Every field `usageByOrigin` and
 * `usageIsAudited` read is checked: each entry's tokens, and each origin,
 * which may only name `inheritFrom` (a prefix inherits nothing); an
 * unknown-usage collection, when present, must hold well-formed rows with the
 * same origin rule. An absent collection is an unaudited ledger, not an error.
 */
function ledgerProblem(value: unknown, inheritFrom: string | null): string | null {
  const ledger = value as Record<string, unknown> | null | undefined
  if (ledger === null || typeof ledger !== "object" || !Array.isArray(ledger.entries)) return "is not a ledger with an entries list"
  const originProblem = (origin: unknown, at: string, kind: "entry" | "unknown"): string | null => {
    if (origin === undefined) return null
    if (inheritFrom === null) return `${at} carries an origin, and a prefix inherits nothing`
    const value = origin as Record<string, unknown> | null
    if (value === null || typeof value !== "object" || value.runId !== inheritFrom) {
      return `${at} carries origin ${JSON.stringify(origin)}, which does not name the block's prefix \`${inheritFrom}\``
    }
    const keys = Object.keys(value).sort().join(",")
    const shaped =
      kind === "unknown"
        ? keys === "runId"
        : (keys === "entry,runId" && Number.isSafeInteger(value.entry) && (value.entry as number) >= 0) ||
          (keys === "executionId,runId" && typeof value.executionId === "string" && value.executionId.length > 0)
    return shaped ? null : `${at} carries a malformed origin ${JSON.stringify(origin)}`
  }
  for (const [index, entry] of ledger.entries.entries()) {
    const row = entry as Record<string, unknown> | null
    if (row === null || typeof row !== "object" || !isTokens(row.tokens)) return `entry ${index} carries no countable tokens`
    const problem = originProblem(row.origin, `entry ${index}`, "entry")
    if (problem !== null) return problem
  }
  if (ledger.unknownUsage === undefined) return null
  if (!Array.isArray(ledger.unknownUsage)) return "has an unknown-usage collection that is not a list"
  for (const [index, entry] of ledger.unknownUsage.entries()) {
    const row = entry as Record<string, unknown> | null
    if (
      row === null ||
      typeof row !== "object" ||
      typeof row.slot !== "string" ||
      typeof row.stage !== "string" ||
      !Number.isSafeInteger(row.attempt) ||
      (row.attempt as number) < 1 ||
      typeof row.executionId !== "string" ||
      typeof row.why !== "string"
    ) {
      return `unknown-usage row ${index} is malformed`
    }
    const problem = originProblem(row.origin, `unknown-usage row ${index}`, "unknown")
    if (problem !== null) return problem
  }
  return null
}

function usageMeasures(ledger: TokenLedger): Pick<ContinuationMeasures, "tokens" | "unknownTurns"> {
  const here = usageByOrigin(ledger).executedHere
  const audited = usageIsAudited(ledger)
  return {
    tokens: measured({ executedHere: spentTokens(here.tokens), floor: !audited || here.unknown > 0 }),
    unknownTurns: audited ? measured(here.unknown) : missing("the ledger carries no unknown-usage collection, so unknown turns were not audited"),
  }
}

// ---------------------------------------------------------------------------
// The prefix
// ---------------------------------------------------------------------------

/**
 * The block's shared prefix, figures read whenever its evidence is this
 * schedule's and this block's, whether or not it forked: a prefix that failed
 * or was not forked still spent what it spent.
 */
async function readPrefix(
  root: string,
  schedule: VariantSchedule,
  block: number,
  evidence: PrefixReport,
  own: boolean,
  runId: string | undefined,
  journal: JournalRows,
  sealProblem: string | null,
  matcher: DefectMatcher,
): Promise<[PrefixRead, CarriedChoice]> {
  const base = { block, evidence, ...(runId === undefined ? {} : { runId }) }
  if (!own) {
    const why = missing(`its prefix evidence is not this schedule's block ${block}: ${evidence.problem ?? "unreadable"}`)
    const read: PrefixRead = {
      ...base,
      attempts: why,
      rateLimits: rateLimitsOr(journal, why),
      tokens: why,
      unknownTurns: why,
      stepCapStops: capsOr(schedule, why),
      carriedRecall: capsOr(schedule, why),
      toolSteps: capsOr(schedule, why),
      timings: capsOr(schedule, why),
      servedBy: capsOr(schedule, why),
    }
    return [read, { kind: "unavailable", reason: why.reason }]
  }
  const attempts = attemptsOf(journal, block, "prefix", runId)
  const rateLimits = rateLimitsOf(journal, block, "prefix", runId)
  const work = {
    toolSteps: capsOr(schedule, toolStepsOf(journal, schedule, block, "prefix", runId)),
    timings: capsOr(schedule, timingsOf(journal, block, "prefix", runId)),
    servedBy: capsOr(schedule, servedByOfPhase(journal, block, "prefix", runId)),
  }
  // The fork question is answered above; the record is loaded on identity alone.
  const loaded = await loadPrefixRecord(root, schedule, { block, prefix: { problem: null, evidence: evidence.evidence } })
  if (loaded.kind !== "loaded") {
    const why = missing(`the prefix record is ${loaded.kind}: ${loaded.reasons.join("; ")}`)
    const read: PrefixRead = { ...base, attempts, rateLimits, tokens: why, unknownTurns: why, stepCapStops: capsOr(schedule, why), carriedRecall: capsOr(schedule, why), ...work }
    return [read, { kind: "unavailable", reason: why.reason }]
  }
  const choice = carriedChoiceOf(loaded.record.canonical, schedule)
  const carriedRecall = carriedRecallOf(loaded.record.canonical, choice, schedule, sealProblem, matcher)
  // The very file `loadPrefixRecord` resolved, contained and bound, read once
  // more for its ledger, and held to the same run id.
  const record = await parseRecordFile(loaded.file, null)
  const ledger = !record.ok
    ? record
    : record.runId !== runId
      ? { ok: false as const, reason: `\`${loaded.file}\` names run \`${record.runId}\`, not the prefix \`${runId}\`` }
      : record.ledger
  if (!ledger.ok) {
    const read: PrefixRead = {
      ...base,
      attempts,
      rateLimits,
      tokens: missing(ledger.reason),
      unknownTurns: missing(ledger.reason),
      stepCapStops: capsOr(schedule, missing(ledger.reason)),
      carriedRecall,
      ...work,
    }
    return [read, choice]
  }
  const read: PrefixRead = { ...base, attempts, rateLimits, ...usageMeasures(ledger.ledger), stepCapStops: stepCapStopsOf(record.ok ? record.raw : {}, schedule, null), carriedRecall, ...work }
  return [read, choice]
}

// ---------------------------------------------------------------------------
// One continuation
// ---------------------------------------------------------------------------

function rowFor(rows: { root: string; comparable: ArmRow[]; segregated: ArmRow[]; missing: { armId: string; repeatId: number; reason: string }[]; unreadable: { armId: string; repeatId: number; reason: string }[] }, slot: VariantSlot): ArmRow | string {
  const match = (entry: { armId: string; repeatId: number }) => entry.armId === slot.arm && entry.repeatId === slot.block - 1
  const row = [...rows.comparable, ...rows.segregated].find(match)
  if (row !== undefined) return row
  const absent = [...rows.missing, ...rows.unreadable].find(match)
  return absent === undefined ? "the bundle declares no arm for this slot" : absent.reason
}

/** Every reason the row's evidence is not this slot's. */
function bindingProblems(row: ArmRow, slot: VariantSlot, schedule: VariantSchedule, evidence: PrefixReport, prefixRunId: string | undefined): string[] {
  const problems: string[] = []
  const manifest = row.manifest
  const variant = manifest.variant
  if (variant === undefined) return ["its manifest carries no `variant` binding, so it is not a debate-variants arm"]
  if (variant.scheduleHash !== schedule.scheduleHash) problems.push(`its \`variant.scheduleHash\` is not the sealed schedule's`)
  if (variant.block !== slot.block || variant.arm !== slot.arm || variant.position !== slot.position) {
    problems.push(`its \`variant\` names block ${variant.block} ${variant.arm} ${variant.position}, not this slot (${slot.block} ${slot.arm} ${slot.position})`)
  }
  if (canonicalJson(variant.caps) !== canonicalJson(schedule.config.caps)) problems.push("its `variant.caps` are not the sealed schedule's work caps")
  if (evidence.problem !== null) problems.push(`its block's prefix evidence does not support it: ${evidence.problem}`)
  else if (variant.prefixRunId !== prefixRunId) problems.push(`its prefix \`${variant.prefixRunId}\` is not the block's prefix \`${prefixRunId}\``)
  const identity = manifest.identity
  const known = (value: { kind: string; value?: unknown } | undefined) => (value?.kind === "known" ? value.value : undefined)
  if (known(identity.protocolHash) !== schedule.protocol.hash || known(identity.protocolVersion) !== schedule.protocol.version) {
    problems.push("its protocol is not the sealed schedule's")
  }
  if (known(identity.fixtureHash) !== schedule.fixture.materialHash) problems.push("its fixture is not the sealed schedule's")
  if (canonicalJson(identity.codeRevision) !== canonicalJson(schedule.codeRevision)) problems.push("its code revision is not the sealed schedule's")
  if (identity.changeId?.diffHash !== schedule.config.changeDiffHash) problems.push("its change is not the sealed schedule's")
  if (
    canonicalJson(manifest.roster.slots) !== canonicalJson(schedule.roster.slots) ||
    canonicalJson(manifest.roster.lensSlots) !== canonicalJson(schedule.roster.lensSlots)
  ) {
    problems.push("its roster is not the sealed schedule's")
  }
  return problems
}

async function readContinuation(
  slot: VariantSlot,
  status: ContinuationRead["status"],
  schedule: VariantSchedule,
  evidence: PrefixReport,
  prefixRunId: string | undefined,
  rows: Parameters<typeof rowFor>[0] | null,
  bundleProblem: string | null,
  journal: JournalRows,
  sealProblem: string | null,
  matcher: DefectMatcher,
  choice: CarriedChoice,
): Promise<ContinuationRead> {
  const unboundRateLimits = rateLimitsOr(journal, missing("this slot's evidence is not bound, so no journal rows are its own"))
  const unbound = (problem: string): ContinuationRead => ({ slot, status, problems: [problem], completed: false, rateLimits: unboundRateLimits })
  if (rows === null) return unbound(bundleProblem!)
  const row = rowFor(rows, slot)
  if (typeof row === "string") return unbound(`no readable manifest: ${row}`)
  const runId = row.manifest.run.runId
  const problems = bindingProblems(row, slot, schedule, evidence, prefixRunId)
  const record = await readRecord(rows.root, row.directory, prefixRunId ?? null)
  if (!record.ok) problems.push(`its record.json is not readable: ${record.reason}`)
  else if (record.runId !== runId) problems.push(`its record.json names run \`${record.runId}\`, not the manifest's \`${runId}\``)
  if (problems.length > 0 || !record.ok) return { slot, status, runId, problems, completed: false, rateLimits: unboundRateLimits }

  // Completed is three agreeing facts: the slot's terminal line says completed
  // for this run, and the manifest reads as a finished run (completed, or
  // degraded by a warning) with a known finish time.
  const completion = row.manifest.status.completion
  const finished = (completion === "completed" || completion === "degraded") && row.manifest.run.finishedAt.kind === "known"
  const completed = status.kind === "read" && status.status === "completed" && status.runId === runId && finished
  return {
    slot,
    status,
    runId,
    problems,
    completed,
    rateLimits: rateLimitsOf(journal, slot.block, slot.arm, runId),
    measures: {
      ...measuresOf(slot.arm, row.findings, record.ledger, journal, slot.block, runId, sealProblem, matcher),
      notCarried: notCarriedOf(record.raw, schedule, row.manifest.findings.canonicalIds, choice),
      toolSteps: capsOr(schedule, toolStepsOf(journal, schedule, slot.block, slot.arm, runId)),
      timings: capsOr(schedule, timingsOf(journal, slot.block, slot.arm, runId)),
      servedBy: capsOr(schedule, servedByOfPhase(journal, slot.block, slot.arm, runId)),
      stepCapStops: stepCapStopsOf(record.raw, schedule, prefixRunId ?? null),
    },
    findings: row.findings,
  }
}

/** Protocol v3 (D5b): the carried and not-carried ids D5b's rule chooses from a block's prefix pool, or why it cannot. */
type CarriedChoice = { kind: "chosen"; carried: string[]; notCarried: string[] } | { kind: "unavailable"; reason: string }

/** D5b's choice made again from the prefix record's canonical pool; unavailable when the pool is unreadable or cannot be ordered. */
function carriedChoiceOf(pool: { kind: "read"; findings: readonly Finding[] } | { kind: string; why?: string }, schedule: VariantSchedule): CarriedChoice {
  const caps = capsOf(schedule)
  if (caps === undefined) return { kind: "unavailable", reason: "the sealed protocol sets no work caps" }
  if (pool.kind !== "read") return { kind: "unavailable", reason: `the prefix record holds no readable canonical pool: ${(pool as { why?: string }).why ?? pool.kind}` }
  try {
    return { kind: "chosen", ...chooseCarried((pool as { findings: readonly Finding[] }).findings, caps.findingsCarried) }
  } catch (error) {
    return { kind: "unavailable", reason: `the prefix's canonical pool cannot be ordered for carrying: ${messageOf(error)}` }
  }
}

/**
 * Protocol v3 (D6): the labels the prefix's canonical pool matches and the labels
 * the findings carried from it (D5b's choice, made again from the same pool)
 * match, each scored whatever its verdict.
 */
function carriedRecallOf(
  pool: { kind: "read"; findings: readonly Finding[] } | { kind: string; why?: string },
  choice: CarriedChoice,
  schedule: VariantSchedule,
  sealProblem: string | null,
  matcher: DefectMatcher,
): PrefixRead["carriedRecall"] {
  if (capsOf(schedule) === undefined) return notApplicable("the sealed protocol sets no work caps (D5b is version 3's)")
  if (sealProblem !== null) return missing(sealProblem)
  if (choice.kind !== "chosen") return missing(choice.reason)
  const findings = (pool as { findings: readonly Finding[] }).findings
  const kept = new Set(choice.carried)
  const score = (list: readonly Finding[]): RecallValue | string => {
    const scored = scoreFindings(list, matcher)
    if (scored.kind !== "measured") return scored.reason
    const defectIds = [...new Set(scored.matches.map((match) => match.defectId))].sort()
    return { found: defectIds.length, of: SEEDED_DEFECTS.length, defectIds }
  }
  const whole = score(findings)
  if (typeof whole === "string") return missing(whole)
  const carried = score(findings.filter((finding) => kept.has(finding.id)))
  if (typeof carried === "string") return missing(carried)
  return measured({ pool: whole, carried })
}

/** A protocol v3 measure's value when the caps apply, or not applicable when the sealed protocol sets none. */
function capsOr<T>(schedule: VariantSchedule, measure: Measure<T>): Measure<T> {
  return capsOf(schedule) === undefined ? notApplicable("the sealed protocol sets no work caps (D5b is version 3's)") : measure
}

function capsOf(schedule: VariantSchedule): VariantWorkCaps | undefined {
  return variantProtocolRules(schedule.protocol).caps
}

const isIdList = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string" && id.length > 0)

/**
 * Protocol v3 (D5b): how many of the prefix's canonical findings a continuation
 * did not carry, from its record's `findingsCarried`. The record must name the
 * sealed cap, carry no more than it, hold no id in both lists, carry exactly
 * the manifest's canonical findings, and list exactly the carried and
 * not-carried ids, in order, that D5b chooses from the block's prefix pool
 * (`choice`); otherwise the count is missing.
 */
export function notCarriedOf(
  record: Record<string, unknown>,
  schedule: VariantSchedule,
  canonicalIds: readonly string[],
  choice: CarriedChoice,
): Measure<number> {
  const caps = capsOf(schedule)
  if (caps === undefined) return notApplicable("the sealed protocol sets no work caps (D5b is version 3's)")
  const carried = record.findingsCarried as Record<string, unknown> | null | undefined
  if (carried === undefined) return missing("the record carries no `findingsCarried`, though the sealed protocol caps the findings carried")
  if (carried === null || typeof carried !== "object" || !isIdList(carried.carried) || !isIdList(carried.notCarried) || typeof carried.reason !== "string") {
    return missing("the record's `findingsCarried` is malformed")
  }
  if (carried.cap !== caps.findingsCarried) {
    return missing(`the record's \`findingsCarried\` names the cap ${JSON.stringify(carried.cap)}, not the sealed ${caps.findingsCarried}`)
  }
  if (carried.carried.length > caps.findingsCarried) return missing(`the record carried ${carried.carried.length} findings, more than the cap`)
  const kept = new Set(carried.carried)
  if (kept.size !== carried.carried.length || carried.notCarried.some((id) => kept.has(id)) || new Set(carried.notCarried).size !== carried.notCarried.length) {
    return missing("the record's `findingsCarried` repeats an id")
  }
  if (canonicalJson([...carried.carried].sort()) !== canonicalJson([...canonicalIds].sort())) {
    return missing("the record's carried findings are not the manifest's canonical findings")
  }
  // D5b: "the prefix pool and the chosen five are both recorded, so a reader can check the choice".
  if (choice.kind !== "chosen") return missing(`the choice cannot be checked against the prefix pool: ${choice.reason}`)
  if (canonicalJson(carried.carried) !== canonicalJson(choice.carried) || canonicalJson(carried.notCarried) !== canonicalJson(choice.notCarried)) {
    return missing("the record's carried and not-carried findings are not the ones D5b chooses from the block's prefix pool")
  }
  return measured(carried.notCarried.length)
}

/**
 * Protocol v3 (D5b): a run's own step-cap stops, from its record's ledger. A
 * stop a branch inherited carries the prefix's run as its `origin` and is not
 * counted; any other origin, or a malformed stop, makes the count missing. A
 * ledger with no stops recorded none.
 */
export function stepCapStopsOf(record: Record<string, unknown>, schedule: VariantSchedule, inheritFrom: string | null): Measure<StepCapCounts> {
  if (capsOf(schedule) === undefined) return notApplicable("the sealed protocol sets no work caps (D5b is version 3's)")
  const ledger = record.ledger as Record<string, unknown> | null | undefined
  const stops = ledger === null || typeof ledger !== "object" ? undefined : ledger.stepCapStops
  if (stops === undefined) return measured({ stopped: 0, unanswered: 0 })
  if (!Array.isArray(stops)) return missing("the ledger's `stepCapStops` is not a list")
  let stopped = 0
  let unanswered = 0
  for (const [index, entry] of stops.entries()) {
    const stop = entry as Record<string, unknown> | null
    if (
      stop === null ||
      typeof stop !== "object" ||
      !["discover", "debate", "judge"].includes(stop.stage as string) ||
      typeof stop.slot !== "string" ||
      !Number.isSafeInteger(stop.attempt) ||
      (stop.attempt as number) < 1 ||
      typeof stop.answered !== "boolean"
    ) {
      return missing(`step-cap stop ${index} is malformed`)
    }
    if (stop.origin !== undefined) {
      const origin = stop.origin as Record<string, unknown> | null
      if (inheritFrom === null || origin === null || typeof origin !== "object" || origin.runId !== inheritFrom || Object.keys(origin).length !== 1) {
        return missing(`step-cap stop ${index} carries origin ${JSON.stringify(stop.origin)}, which does not name the block's prefix`)
      }
      continue
    }
    stopped += 1
    if (!stop.answered) unanswered += 1
  }
  return measured({ stopped, unanswered })
}

function measuresOf(
  arm: VariantArm,
  findings: readonly Finding[],
  ledger: { ok: true; ledger: TokenLedger } | { ok: false; reason: string },
  journal: JournalRows,
  block: number,
  runId: string,
  sealProblem: string | null,
  matcher: DefectMatcher,
): Omit<ContinuationMeasures, "notCarried" | "stepCapStops" | "toolSteps" | "timings" | "servedBy"> {
  const verdicts = Object.fromEntries(
    (["upheld", "withdrawn-by-author", "judge-ruled-invalid", "not-adjudicated", "unresolved", "unjudged"] as VerdictState[]).map((state) => [state, 0]),
  ) as Record<VerdictState, number>
  for (const finding of findings) verdicts[verdictState(finding)] += 1
  return {
    recall: recallOf(findings, sealProblem, matcher),
    unresolved: measured(verdicts.unresolved),
    verdicts: measured(verdicts),
    ...(ledger.ok ? usageMeasures(ledger.ledger) : { tokens: missing(ledger.reason), unknownTurns: missing(ledger.reason) }),
    attempts: attemptsOf(journal, block, arm, runId),
    references: arm === "references" ? referencesOf(findings) : notApplicable(`the ${arm} arm records no citations`),
    openQuestions:
      arm === "open-questions"
        ? measured(findings.reduce((total, finding) => total + finding.history.reduce((sum, entry) => sum + (entry.missingEvidence?.length ?? 0), 0), 0))
        : notApplicable(`the ${arm} arm records no open questions`),
    questionsDelivered:
      arm === "open-questions"
        ? missing("the bundle holds no issued-prompt evidence, so delivery to a Fact-Checker prompt is not established")
        : notApplicable(`the ${arm} arm records no open questions`),
  }
}

function recallOf(findings: readonly Finding[], sealProblem: string | null, matcher: DefectMatcher): ContinuationMeasures["recall"] {
  if (sealProblem !== null) return missing(sealProblem)
  const scored = scoreUpheld(findings, matcher)
  if (scored.kind !== "measured") return missing(scored.reason)
  const defectIds = [...new Set(scored.matches.map((match) => match.defectId))].sort()
  return measured({ found: defectIds.length, of: SEEDED_DEFECTS.length, defectIds })
}

/** The references arm's citation counts from its findings' debate entries. Exported for tests. */
export function referencesOf(findings: readonly Finding[]): ContinuationMeasures["references"] {
  let changes = 0
  let withValidCitation = 0
  let flagged = 0
  for (const finding of findings) {
    for (const entry of finding.history) {
      if (entry.kind !== "debate-round" || entry.positionChanged !== true) continue
      changes += 1
      if ((entry.references?.length ?? 0) > 0) withValidCitation += 1
      if (entry.shiftWithoutValidReference === true) flagged += 1
    }
  }
  return measured({
    changes,
    withValidCitation,
    flagged,
    citedShare: changes === 0 ? notApplicable("no position changed, so the cited share has no denominator") : measured(withValidCitation / changes),
  })
}

// ---------------------------------------------------------------------------
// Contrasts
// ---------------------------------------------------------------------------

function contrastsOf(continuations: readonly ContinuationRead[]): Contrast[] {
  const of = (arm: VariantArm) => continuations.find((entry) => entry.slot.arm === arm)!
  const why = (entry: ContinuationRead): string =>
    entry.problems.length > 0
      ? `its evidence is not bound (${entry.problems.join("; ")})`
      : entry.status.kind === "missing"
        ? `its status is missing (${entry.status.reason})`
        : entry.status.status !== "completed"
          ? `it is ${entry.status.status} (${entry.status.reason})`
          : entry.status.runId !== entry.runId
            ? `its completed status line names run ${JSON.stringify(entry.status.runId ?? null)}, not \`${entry.runId}\``
            : "its manifest does not read as a finished run"
  const baseline = of("baseline")
  return (["references", "open-questions"] as const).map((variant) => {
    if (!baseline.completed) return { variant, eligible: false, reason: `the block's baseline did not complete: ${why(baseline)}` }
    const own = of(variant)
    if (!own.completed) return { variant, eligible: false, reason: `the ${variant} continuation did not complete: ${why(own)}` }
    return { variant, eligible: true }
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
