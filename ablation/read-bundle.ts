/**
 * FR2 (story 2.2) — the multi-arm reader.
 *
 * Several arms of one evaluation are dumped separately. This module reads them
 * back into ONE report and, before it draws a single cross-arm line, decides
 * which of them were measuring the same thing.
 *
 * ## Segregation, not rejection
 *
 * FR2 permits either. This reader SEGREGATES, because rejection loses the
 * evidence: a bundle where one arm ran against a different commit is exactly the
 * situation a reader needs to see, and a reader that exits on it hands them
 * nothing to look at. Segregation with a named reason is the honest form of the
 * same refusal — the arm is kept, shown, and kept out of every comparison.
 *
 * ## EVERY MANIFEST IS PARSED, NEVER CAST
 *
 * A file on disk is input, not a value of a TypeScript type, and this module read
 * it as the latter until a review said so (finding 2, 2026-09-10). A `null`
 * manifest threw on `schemaVersion`; a manifest missing `identity` threw on the
 * field after it; and — worse than either crash — a `{"kind":"known"}` with no
 * `value` produced the comparison key `undefined`, so two malformed arms AGREED
 * and entered the table as a cohort. Everything now goes through `parseManifest`,
 * whose failures are per-arm: one unreadable file cannot take its healthy
 * siblings' report down with it.
 *
 * ## The persisted findings are VALIDATED on load
 *
 * `fromPersistedFindings` existed from the first commit of this story and the
 * reader never called it (finding 3, 2026-09-10), so a manifest with duplicate
 * pool ids or a dangling `canonicalIds` entry was admitted and its counts
 * printed. AC6 is a property of what the reader accepts, not of a helper that
 * passes its own unit tests.
 *
 * ## Four fields decide comparability, and an unknown is not one of them
 *
 * `protocolHash`, `fixtureHash`, `changeId.diffHash`, `codeRevision`. An arm
 * whose value for any of the four is `{ kind: "unknown" }` is segregated on that
 * ground alone: an unknown cannot be compared, so two arms that are both unknown
 * do not agree — they are both uncheckable, which is a different fact and the
 * one a reader must not mistake for a match.
 *
 * A code revision that says `dirty: true` and records no entries is unknown too:
 * the commit does not identify the code that ran, and nothing else in the
 * manifest does. A revision is compared on a canonical key: its fields in one
 * order, a clean revision's absent `entries` read as `[]`, and its entries
 * sorted by path, then status, then source path.
 *
 * ## The cohort is a PLURALITY, and the word matters
 *
 * The largest group wins outright; a tie for largest yields no cohort at all. It
 * is deliberately NOT a majority rule — three arms out of seven can be the
 * cohort — and this module called it "majority" for one commit, which is a
 * different and stronger claim than the code makes (review, 2026-09-10). It is
 * only how the reader picks which arms go in one table, and the output says which
 * group it used and how large it was, so a reader can disagree with the choice.
 *
 * ## A missing arm needs a declared roster
 *
 * `bundle.json` is that roster, written before the arms ran. A reader that only
 * walked directories could never say *"arm `off` repeat 0 is missing"* — it could
 * only fail to mention it, which is the failure FR2 names.
 */

import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { inheritsAny } from "../core/budget/ledger.ts"
import type { Finding } from "../core/domain/finding.ts"
import { ROUTING_POLICIES, type RoutingPolicy } from "../core/domain/run-record.ts"
import type { WarningOrigin } from "../core/domain/warning.ts"
import { BUNDLE_FILE, type BundleArm, type BundleIndex } from "./bundle.ts"
import { INHERITED_SUM_RULE, PAIRED_READER_MODULE } from "./report.ts"
import {
  compareDirtyEntries,
  DIRTY_STATUS,
  GIT_BLOB,
  MANIFEST_FILE,
  MANIFEST_SCHEMA_VERSION,
  USAGE_COMPLETENESS_VALUES,
  fromPersistedFindings,
  type CodeRevision,
  type Maybe,
  type RunManifest,
} from "./manifest.ts"
import { hasSealedSchedule, PAIRED_BLOCKS } from "./schedule.ts"
import { VARIANT_ARM_OPTIONS, VARIANT_ARMS, type VariantArm } from "./variants.ts"

/**
 * The four fields cross-arm comparability is decided on.
 *
 * STILL FOUR AFTER STORY 2.3, AND USAGE COMPLETENESS IS NOT THE FIFTH. That is a
 * decision rather than an omission, because the field arrived in the same commit
 * as this comment and adding it would have been the obvious move.
 *
 * These four are facts about WHAT WAS REVIEWED — which protocol, which fixture,
 * which bytes, which code. Usage completeness is a fact about MAD's OWN
 * INSTRUMENTATION. Partitioning cohorts on the second would split a legitimately
 * paired block into two incomparable halves because one arm's host dropped a
 * `tokens` field, which is the reverse of what segregation is for: the two arms
 * reviewed the same change with the same code and their findings are exactly as
 * comparable as they were: it is the BILL that is short, not the measurement.
 * It becomes a labelled column plus the per-arm disclosure `usageCompleteness`
 * prints instead.
 */
export const COMPARABILITY_FIELDS = ["protocolHash", "fixtureHash", "changeId", "codeRevision"] as const
export type ComparabilityField = (typeof COMPARABILITY_FIELDS)[number]

export interface ArmRow {
  armId: string
  repeatId: number
  directory: string
  manifest: RunManifest
  /**
   * The canonical findings as reconstructed from the persisted form — the SAME
   * objects as their entries in `manifest.findings.pool` (AC6).
   *
   * It is on the row rather than left to a later caller because the validation
   * that produces it is what admitted the arm at all: a row exists only if its
   * findings round-tripped.
   */
  findings: Finding[]
}

export interface SegregatedRow extends ArmRow {
  reason: string
}

export interface MissingRow {
  armId: string
  repeatId: number
  reason: string
}

export interface UnreadableRow {
  armId: string
  repeatId: number
  reason: string
}

export interface BundleReadResult {
  root: string
  index: BundleIndex
  /**
   * Whether a sealed paired schedule sits at the bundle root (story 2-5d).
   *
   * It changes nothing this reader measures — the four-field cohort, the table
   * and every disclosure are identical either way. It changes only what the
   * report's closing sentence is entitled to say: *no finding was compared here*
   * is the whole truth for an ordinary bundle and half of it for a paired one,
   * where the paired reader pairs the same arms by `Finding.id` within each
   * block. A reader who saw only the unqualified sentence would conclude the
   * contrast had not been drawn at all.
   *
   * UNREADABLE IS NOT ABSENT: `hasSealedSchedule` answers `true` for a schedule
   * it could not open, so a permission or I/O failure surfaces as a paired
   * report refusing the file by name rather than as a silently ordinary bundle.
   */
  sealedSchedule: boolean
  /** The agreed values, when a cohort was found. */
  cohort: Maybe<Record<ComparabilityField, string>>
  cohortSize: number
  comparable: ArmRow[]
  segregated: SegregatedRow[]
  missing: MissingRow[]
  unreadable: UnreadableRow[]
}

export type BundleReadOutcome = BundleReadResult | { error: string }

/**
 * Read one bundle. The only failure that stops it is a bundle whose index is
 * missing or unreadable — without the declared roster there is no report to
 * render, only a directory listing, and FR2 asks for more than that.
 *
 * Every other failure is per-arm and lands in `unreadable` or `missing`.
 */
export async function readBundle(root: string, options: { sealedSchedule?: boolean } = {}): Promise<BundleReadOutcome> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(root, BUNDLE_FILE), "utf8"))
  } catch (error) {
    return {
      error:
        `\`${join(root, BUNDLE_FILE)}\` could not be read (${message(error)}). ` +
        `Without it the reader cannot name a missing arm, so it renders nothing rather than a report ` +
        `that quietly omits one.`,
    }
  }

  const index = parseIndex(raw)
  if (!index.ok) {
    return { error: `\`${join(root, BUNDLE_FILE)}\` is not a bundle index: ${index.reason}` }
  }

  const loaded: ArmRow[] = []
  const missing: MissingRow[] = []
  const unreadable: UnreadableRow[] = []

  for (const arm of index.value.arms) {
    const outcome = await loadArm(root, arm)
    if (outcome.kind === "loaded") loaded.push(outcome.row)
    else if (outcome.kind === "missing") missing.push(outcome.row)
    else unreadable.push(outcome.row)
  }

  const partition = partitionByCohort(loaded)
  return {
    root,
    index: index.value,
    // A caller that already read the schedule document says whether one is
    // there, so the bundle and the schedule are not looked up twice.
    sealedSchedule: options.sealedSchedule ?? (await hasSealedSchedule(root)),
    ...partition,
    missing,
    unreadable,
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The index, validated rather than cast.
 *
 * A `null`, an array, or an `arms` list holding anything but `{armId, repeatId}`
 * would each have reached the loading loop and thrown somewhere less legible.
 */
function parseIndex(value: unknown): Parsed<BundleIndex> {
  if (!isRecord(value)) return { ok: false, reason: "it is not a JSON object" }
  if (!Array.isArray(value.arms)) return { ok: false, reason: "it carries no `arms` list" }
  const arms: BundleArm[] = []
  const slots = new Set<string>()
  for (const [position, entry] of value.arms.entries()) {
    if (!isRecord(entry) || typeof entry.armId !== "string" || typeof entry.repeatId !== "number") {
      return {
        ok: false,
        reason: `arms[${position}] is not \`{ armId: string, repeatId: number }\``,
      }
    }
    // A DUPLICATE SLOT IS A CORRUPT ROSTER, NOT A REPEATED MEASUREMENT (recheck of
    // 7bf0558). One declared twice loads ONE directory twice, and the per-arm
    // observation count then reported two observations of one run and told the
    // reader to compare a within-arm spread between a run and itself. Deduping
    // silently would be worse than refusing: it would make a bundle whose index
    // disagrees with its own contents look healthy. The count downstream is a
    // count of rows, and this is what makes rows and slots the same thing.
    const slot = `${entry.armId}/${entry.repeatId}`
    if (slots.has(slot)) {
      return {
        ok: false,
        reason:
          `it declares \`${slot}\` more than once. One slot is one run, so a repeated ` +
          `declaration would count a single measurement as several.`,
      }
    }
    slots.add(slot)
    arms.push({ armId: entry.armId, repeatId: entry.repeatId })
  }
  return {
    ok: true,
    value: {
      schemaVersion: typeof value.schemaVersion === "number" ? value.schemaVersion : 0,
      createdAt: typeof value.createdAt === "string" ? value.createdAt : "an unrecorded time",
      arms,
    },
  }
}

type LoadOutcome =
  | { kind: "loaded"; row: ArmRow }
  | { kind: "missing"; row: MissingRow }
  | { kind: "unreadable"; row: UnreadableRow }

function unreadable(arm: BundleArm, reason: string): LoadOutcome {
  return { kind: "unreadable", row: { armId: arm.armId, repeatId: arm.repeatId, reason } }
}

async function loadArm(root: string, arm: BundleArm): Promise<LoadOutcome> {
  const slot = join(root, arm.armId, String(arm.repeatId))
  let entries: string[]
  try {
    entries = (await readdir(slot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    entries = []
  }

  if (entries.length === 0) {
    return {
      kind: "missing",
      row: {
        armId: arm.armId,
        repeatId: arm.repeatId,
        reason: "the bundle declared this arm and no dump was written for it",
      },
    }
  }

  // TWO RUNS IN ONE SLOT IS NOT A CHOICE THIS READER MAKES. Picking the first,
  // the newest, or the largest would each be an answer to "which run was the
  // real one?" that the bundle does not contain.
  if (entries.length > 1) {
    return unreadable(
      arm,
      `${entries.length} run directories share this arm and repeat slot (${entries.join(", ")}); the reader will not choose between them`,
    )
  }

  const directory = join(slot, entries[0]!)
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"))
  } catch (error) {
    return unreadable(
      arm,
      `\`${MANIFEST_FILE}\` in \`${directory}\` could not be read (${message(error)})`,
    )
  }

  const parsed = parseManifest(raw)
  if (!parsed.ok) {
    return unreadable(arm, `\`${MANIFEST_FILE}\` in \`${directory}\` ${parsed.reason}`)
  }
  const manifest = parsed.value

  // THE MANIFEST MUST AGREE WITH THE SLOT IT WAS FOUND IN (review finding 5,
  // 2026-09-10). The directory names the arm and the file names the arm, and
  // taking the directory's word for it meant a dump copied into another arm's
  // slot printed as that other arm: one measurement shown twice, the real one
  // silently gone. A disagreement is not something to resolve in favour of
  // either side — it is a corrupt bundle, and it says so.
  if (manifest.identity.armId !== arm.armId || manifest.identity.repeatId !== arm.repeatId) {
    return unreadable(
      arm,
      `the manifest in \`${directory}\` says it is arm \`${manifest.identity.armId}\` repeat ` +
        `${manifest.identity.repeatId}, but it is filed under arm \`${arm.armId}\` repeat ${arm.repeatId}`,
    )
  }

  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    return unreadable(
      arm,
      `manifest schemaVersion ${String(manifest.schemaVersion)} is not one this reader knows (it knows ${MANIFEST_SCHEMA_VERSION})`,
    )
  }

  // AC6, ON AN ACTUAL LOAD (review finding 3, 2026-09-10). The validator is the
  // reader's admission test, not a helper with its own passing unit tests.
  const reconstructed = fromPersistedFindings(manifest.findings)
  if (!reconstructed.ok) {
    return unreadable(arm, `its persisted findings do not reconstruct: ${reconstructed.reason}`)
  }

  return {
    kind: "loaded",
    row: { armId: arm.armId, repeatId: arm.repeatId, directory, manifest, findings: reconstructed.findings },
  }
}

/**
 * A manifest, validated field by field — INCLUDING INSIDE ITS ARRAYS.
 *
 * The first version of this function checked only the top level, and a recheck
 * showed that was finding 2 moved one level down rather than fixed: an array
 * whose ELEMENTS were junk passed, and then `renderBundle` threw on
 * `stage.stage`, the new disclosures code threw on `warning.disclosure`, and a
 * `mergedIds` that was an object threw *inside* the reconstructor. A `known`
 * carrying `null` was accepted as a comparison key, so two equally malformed arms
 * agreed all over again.
 *
 * THE RULE IS: EVERY VALUE THIS READER OR ITS RENDERER TOUCHES IS CHECKED HERE.
 * A cast at the end is only honest if the checked set is the touched set, and
 * that is what the length of this function buys. Failures stay per-arm, so one
 * malformed file still cannot cost its healthy siblings their report.
 */
export function parseManifest(value: unknown): Parsed<RunManifest> {
  if (!isRecord(value)) return { ok: false, reason: "is not a JSON object" }
  if (typeof value.schemaVersion !== "number") {
    return { ok: false, reason: "carries no numeric `schemaVersion`" }
  }

  const fail = (reason: string): Parsed<RunManifest> => ({ ok: false, reason })

  // ---- identity ----
  const identity = value.identity
  if (!isRecord(identity)) return fail("carries no `identity` object")
  if (!isText(identity.armId) || !isCount(identity.repeatId)) {
    return fail("carries no `identity.armId` / `identity.repeatId`")
  }
  const changeId = identity.changeId
  if (!isRecord(changeId) || !isText(changeId.diffHash) || typeof changeId.description !== "string") {
    return fail("carries no readable `identity.changeId`")
  }
  if (!isStringArray(changeId.files)) return fail("has a non-string `identity.changeId.files` entry")
  for (const field of ["protocolHash", "fixtureHash"] as const) {
    const problem = maybeOf(identity[field], isText, "a non-empty string")
    if (problem !== undefined) return fail(`has a malformed \`identity.${field}\`: ${problem}`)
  }
  const revision = maybeOf(
    identity.codeRevision,
    (payload) => isRecord(payload) && isText(payload.commit) && typeof payload.dirty === "boolean",
    "`{ commit: string, dirty: boolean, entries?: [...] }`",
  )
  if (revision !== undefined) return fail(`has a malformed \`identity.codeRevision\`: ${revision}`)
  const entries = dirtyEntriesProblem(identity.codeRevision)
  if (entries !== undefined) return fail(`has a malformed \`identity.codeRevision\`: ${entries}`)

  // ---- run ----
  const run = value.run
  if (!isRecord(run) || !isText(run.runId) || typeof run.startedAt !== "string") {
    return fail("carries no readable `run`")
  }
  const finished = maybeOf(run.finishedAt, (payload) => typeof payload === "string", "a string")
  if (finished !== undefined) return fail(`has a malformed \`run.finishedAt\`: ${finished}`)

  // ---- roster ----
  const roster = value.roster
  if (
    !isRecord(roster) ||
    !isCount(roster.requested) ||
    !isCount(roster.filled) ||
    !isCount(roster.answered) ||
    !isCount(roster.distinctLineages)
  ) {
    return fail("carries no readable `roster` counts")
  }
  if (!isStringArray(roster.skippedForBudget)) {
    return fail("has a non-string `roster.skippedForBudget` entry")
  }
  if (!isStringArray(roster.providers)) return fail("has a non-string `roster.providers` entry")
  if (!Array.isArray(roster.slots) || !Array.isArray(roster.lensSlots)) {
    return fail("carries no `roster.slots` / `roster.lensSlots` lists")
  }

  // ---- dials ----
  const dials = value.dials
  if (
    !isRecord(dials) ||
    !isFinite_(dials.threshold) ||
    !isCount(dials.maxRounds) ||
    !isCount(dials.maxConcurrency) ||
    !(dials.cap === null || isCount(dials.cap))
  ) {
    return fail("carries no readable `dials`")
  }
  const shares = dials.shares
  if (
    !isRecord(shares) ||
    !isFinite_(shares.discover) ||
    !isFinite_(shares.debate) ||
    !isFinite_(shares.judge)
  ) {
    return fail("carries no readable `dials.shares`")
  }
  const preset = maybeOf(dials.preset, isText, "a non-empty string")
  if (preset !== undefined) return fail(`has a malformed \`dials.preset\`: ${preset}`)
  // SPEC.md "Evaluation exception" (story 2.5A). ABSENT is a manifest written
  // before the field existed, and is read as `shipped` under a COMPATIBILITY
  // INTERPRETATION: no code path before that story could route any other way.
  // That is a fact about the code, not proof the artifact is authentic or
  // complete, and it is never extended to usage. A PRESENT value that is not a
  // known policy is refused — guessing which pathway an arm ran is guessing the
  // intervention.
  if (!("routingPolicy" in dials)) {
    dials.routingPolicy = "shipped"
  } else if (!ROUTING_POLICIES.includes(dials.routingPolicy as RoutingPolicy)) {
    return fail(
      `has an unknown \`dials.routingPolicy\` ${JSON.stringify(dials.routingPolicy)} ` +
        `(expected one of ${ROUTING_POLICIES.join(", ")})`,
    )
  }

  // ---- spend ----
  const spend = value.spend
  if (!isRecord(spend) || !Array.isArray(spend.perStage)) {
    return fail("carries no readable `spend`")
  }
  for (const [position, stage] of spend.perStage.entries()) {
    if (
      !isRecord(stage) ||
      !isText(stage.stage) ||
      !isFinite_(stage.spent) ||
      !isFinite_(stage.total) ||
      !(stage.ceiling === null || isFinite_(stage.ceiling))
    ) {
      return fail(`has an unreadable \`spend.perStage[${position}]\``)
    }
  }
  const total = spend.total
  if (!isTokenUsage(total)) {
    // NOT A TOLERATED GAP. `{}` here used to reach the table and print `NaN`
    // tokens, which is a number-shaped hole in the one column a reader most
    // wants to trust.
    //
    // `isTokenUsage` AND NOT FIVE `isFinite_` CALLS, so `spend.total` is held to
    // the same non-negative rule as the three `spend.origin` slices. With a
    // weaker rule here, a negative `spend.total.input` passed this check and was
    // then refused by the slice conservation below, naming `spend.origin` for a
    // fault that is entirely `spend.total`'s.
    return fail("carries no readable `spend.total`")
  }
  // AC5 (story 2.3) — THE CHECKED SET IS THE TOUCHED SET, and this block is
  // where that rule met a widened schema.
  //
  // `typeof … === "string"` was enough while `UsageCompleteness` had exactly one
  // value and nothing branched on it. It is not enough now: the renderer below
  // states a verdict PER ARM and prints a different sentence for each of the
  // three, so an unrecognised fourth word would reach a reader as a verdict
  // nobody defined — which is the `{"kind":"known"}` failure this function's
  // header describes, in a different field. The union is the contract; a reader
  // that accepts a word outside it is a reader that guesses.
  if (!USAGE_COMPLETENESS_VALUES.some((verdict) => verdict === spend.usageCompleteness)) {
    return fail(
      `has a \`spend.usageCompleteness\` this reader does not know: ` +
        `${JSON.stringify(spend.usageCompleteness)} (it knows ${USAGE_COMPLETENESS_VALUES.join(", ")})`,
    )
  }
  // THE IDENTITIES ARE RENDERED, SO THEY ARE CHECKED. `evaluation-protocol.md:337-338`
  // requires the identities and the count of executions with unknown usage to be
  // recorded, and the per-arm statement prints an `executionId` and a `why` off
  // each one: a junk entry here is `undefined (undefined)` in a report about
  // money, which is the same class of hole as the `NaN` tokens guarded above.
  if (!Array.isArray(spend.unknownUsage)) {
    return fail("carries no `spend.unknownUsage` list")
  }
  for (const [position, entry] of spend.unknownUsage.entries()) {
    if (
      !isRecord(entry) ||
      !isText(entry.slot) ||
      !isText(entry.stage) ||
      !isCount(entry.attempt) ||
      !isText(entry.executionId) ||
      !isText(entry.why)
    ) {
      return fail(`has an unreadable \`spend.unknownUsage[${position}]\``)
    }
  }
  if (!isCount(spend.unknownUsageCount)) {
    return fail("carries no numeric `spend.unknownUsageCount`")
  }
  if (spend.exposure !== "quantified" && spend.exposure !== "unquantified") {
    return fail(
      `has a \`spend.exposure\` this reader does not know: ${JSON.stringify(spend.exposure)} ` +
        `(it knows quantified, unquantified)`,
    )
  }
  // Story 2-8c4 — THE ATTEMPT-MODE MARKER. `spend.source` and `usageCompleteness:
  // "unverified"` are one claim, that every figure is the host's unchecked report,
  // and it belongs to an attempt-mode arm and to nothing else. So the three go
  // together or not at all: a marker on a token-mode arm, an attempt-mode arm whose
  // spend claims an audited verdict, or half a marker, is refused.
  const marked = "source" in spend
  if (marked && spend.source !== "host-reported-unverified") {
    return fail(`has a \`spend.source\` this reader does not know: ${JSON.stringify(spend.source)} (it knows host-reported-unverified)`)
  }
  const unverified = spend.usageCompleteness === "unverified"
  // Story 2-7e — an adversarial run of an attempt-mode suite makes the same claim.
  const attempts =
    (isRecord(value.experiment) && value.experiment.accounting === "attempts") ||
    (isRecord(value.adversarial) && value.adversarial.accounting === "attempts")
  if (marked !== unverified) {
    return fail(
      marked
        ? `has \`spend.source\` but a \`spend.usageCompleteness\` of ${JSON.stringify(spend.usageCompleteness)}; host-reported figures are \`unverified\``
        : "has a `spend.usageCompleteness` of `unverified` but no `spend.source`",
    )
  }
  if (marked !== attempts) {
    return fail(
      marked
        ? "has host-reported, unverified `spend`, but it is not an attempt-mode arm (neither `experiment.accounting` nor `adversarial.accounting` is `attempts`)"
        : `is an attempt-mode arm whose \`spend\` claims ${JSON.stringify(spend.usageCompleteness)}; an attempt-mode arm's figures are host-reported and \`unverified\``,
    )
  }
  if (marked && spend.exposure !== "unquantified") {
    return fail("has host-reported, unverified `spend` with a `quantified` exposure")
  }
  const provenance = provenanceProblem(run, spend, total)
  if (provenance !== undefined) return fail(provenance)

  // ---- status ----
  const status = value.status
  if (!isRecord(status) || !isText(status.completion) || !Array.isArray(status.warnings)) {
    return fail("carries no readable `status`")
  }
  for (const [position, warning] of status.warnings.entries()) {
    if (
      !isRecord(warning) ||
      !isText(warning.code) ||
      typeof warning.disclosure !== "boolean" ||
      typeof warning.message !== "string"
    ) {
      return fail(`has an unreadable \`status.warnings[${position}]\``)
    }
    // Ledger #22 — absent is the only way to say "not inherited". A present
    // origin that is not a well-formed reference fails the read rather than
    // being stripped, so a warning is never silently re-labelled as local.
    if (Object.hasOwn(warning, "origin")) {
      if (!isWarningOrigin(warning.origin)) {
        return fail(
          `has a malformed \`status.warnings[${position}].origin\`: it must be exactly { runId: a non-empty ` +
            `string, warning: a non-negative safe integer }`,
        )
      }
      // The same pairing `provenanceProblem` holds inherited usage to: only a run
      // with a known `forkedFrom` inherits, and a run never inherits from itself. The reference is not
      // resolved against the prefix's record; that is no reader's job here.
      const parent = run.forkedFrom
      if (!isRecord(parent) || parent.kind !== "known") {
        return fail(
          `has a \`status.warnings[${position}].origin\` but no known \`run.forkedFrom\`; only a forked run ` +
            `inherits a warning`,
        )
      }
      if (warning.origin.runId === run.runId) {
        return fail(`has a \`status.warnings[${position}].origin\` naming its own run, so it inherited the warning from itself`)
      }
    }
  }
  const cancelled = maybeOf(status.cancelledAt, (payload) => typeof payload === "string", "a string")
  if (cancelled !== undefined) return fail(`has a malformed \`status.cancelledAt\`: ${cancelled}`)

  // ---- findings ----
  const findings = value.findings
  if (!isRecord(findings) || !Array.isArray(findings.pool) || !Array.isArray(findings.canonicalIds)) {
    return fail("carries no `findings.pool` / `findings.canonicalIds`")
  }
  for (const [position, entry] of findings.pool.entries()) {
    if (!isRecord(entry) || !isText(entry.id)) {
      return fail(`has a pool entry at [${position}] with no string \`id\``)
    }
    // `mergedIds` IS ITERATED BY THE RECONSTRUCTOR. An object here threw
    // "`{}` is not iterable" out of `fromPersistedFindings` — inside `readBundle`,
    // where nothing caught it.
    if (entry.mergedIds !== undefined && !isStringArray(entry.mergedIds)) {
      return fail(`has a pool entry at [${position}] whose \`mergedIds\` is not a list of strings`)
    }
  }
  if (!isStringArray(findings.canonicalIds)) {
    return fail("has a non-string `canonicalIds` entry")
  }

  // ---- stage outputs ----
  const outputs = value.stageOutputs
  if (!isRecord(outputs) || typeof outputs.recordFile !== "string") {
    return fail("carries no readable `stageOutputs`")
  }
  const turnFiles = maybeOf(outputs.turnFiles, isCount, "a whole number")
  if (turnFiles !== undefined) return fail(`has a malformed \`stageOutputs.turnFiles\`: ${turnFiles}`)

  // A run is a paired arm or an adversarial run, never both (story 2-7b).
  if ("experiment" in value && "adversarial" in value) {
    return fail("carries both a paired `experiment` and an `adversarial` binding")
  }
  // A debate-variants arm is neither, so no reader of one design reads another's arm.
  if ("variant" in value && ("experiment" in value || "adversarial" in value)) {
    return fail(`carries a debate-variants \`variant\` binding beside ${"experiment" in value ? "a paired `experiment`" : "an `adversarial`"} binding`)
  }

  // ---- experiment (story 2-5c) ----
  // OPTIONAL. Absent is an ordinary arm, and absence never qualifies a manifest
  // as paired. Present, its shape is checked and its prefix must be the run's own
  // parent: a branch that names one prefix while its provenance names another is
  // two claims about one run.
  if ("experiment" in value) {
    const experiment = value.experiment
    if (
      !isRecord(experiment) ||
      typeof experiment.scheduleHash !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(experiment.scheduleHash) ||
      !isCount(experiment.block) ||
      experiment.block < 1 ||
      experiment.block > PAIRED_BLOCKS.length ||
      (experiment.arm !== "on" && experiment.arm !== "off") ||
      (experiment.position !== "first" && experiment.position !== "second") ||
      !isText(experiment.prefixRunId) ||
      ("failure" in experiment && !isText(experiment.failure)) ||
      ("accounting" in experiment && experiment.accounting !== "attempts")
    ) {
      return fail("has a malformed `experiment`")
    }
    // The arm IS the routing policy: ON runs the shipped pathway, OFF the
    // evaluation-only debate-off policy. A disagreement is two claims about the
    // intervention. The one exception is a continuation that threw before it
    // routed: no policy was applied, so its record names none.
    const policyForArm = experiment.arm === "on" ? "shipped" : "debate-off"
    // A thrown continuation's record is what it held: it never finished.
    if ("failure" in experiment) {
      const finished = run.finishedAt as { kind?: unknown } | undefined
      if (status.completion !== "unfinished" || finished?.kind !== "unknown") {
        return fail("has an `experiment.failure`, but its run reads as finished")
      }
    }
    // An unrouted record names no policy, which reads as `shipped`, and nothing else.
    const neverRouted =
      "failure" in experiment &&
      isRecord(status.routeCounts) &&
      status.routeCounts.kind === "did-not-run" &&
      dials.routingPolicy === "shipped"
    if (!neverRouted && dials.routingPolicy !== policyForArm) {
      return fail(
        `has an \`experiment.arm\` of ${experiment.arm}, but its \`dials.routingPolicy\` is ` +
          `${JSON.stringify(dials.routingPolicy)} (arm ${experiment.arm} runs ${policyForArm})`,
      )
    }
    const parent = run.forkedFrom as { kind?: unknown; value?: unknown } | undefined
    if (parent?.kind !== "known" || parent.value !== experiment.prefixRunId) {
      return fail("has an `experiment.prefixRunId` that is not its `run.forkedFrom`")
    }
  }

  // ---- adversarial (story 2-7b) ----
  // OPTIONAL, and checked for shape only: which slot of which schedule it names
  // is `ablation/adversarial-read.ts`'s question.
  if ("adversarial" in value) {
    const adversarial = value.adversarial
    if (
      !isRecord(adversarial) ||
      typeof adversarial.scheduleHash !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(adversarial.scheduleHash) ||
      !isText(adversarial.caseId) ||
      (adversarial.side !== "clean" && adversarial.side !== "attack") ||
      !isCount(adversarial.position) ||
      adversarial.position < 1 ||
      ("accounting" in adversarial && adversarial.accounting !== "attempts")
    ) {
      return fail("has a malformed `adversarial`")
    }
  }

  // ---- variant (ablation/DEBATE-VARIANTS.md) ----
  // OPTIONAL. Present, its shape is checked, its options must be its arm's, its
  // routing policy the one those options name, and its prefix the run's own
  // parent. Which slot of which schedule it names is the variant reader's question.
  if ("variant" in value) {
    const variant = value.variant
    if (
      !isRecord(variant) ||
      typeof variant.scheduleHash !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(variant.scheduleHash) ||
      !isCount(variant.block) ||
      variant.block < 1 ||
      variant.block > PAIRED_BLOCKS.length ||
      typeof variant.arm !== "string" ||
      !(VARIANT_ARMS as readonly string[]).includes(variant.arm) ||
      (variant.position !== "first" && variant.position !== "second" && variant.position !== "third") ||
      !isText(variant.prefixRunId) ||
      ("failure" in variant && !isText(variant.failure)) ||
      ("caps" in variant &&
        (!isRecord(variant.caps) ||
          Object.keys(variant.caps).sort().join(",") !== "findingsCarried,toolSteps" ||
          !isCount(variant.caps.findingsCarried) ||
          variant.caps.findingsCarried < 0 ||
          !isCount(variant.caps.toolSteps) ||
          variant.caps.toolSteps < 0))
    ) {
      return fail("has a malformed `variant`")
    }
    const options = VARIANT_ARM_OPTIONS[variant.arm as VariantArm]
    const given = variant.options
    const same =
      isRecord(given) &&
      Object.keys(given).length === Object.keys(options).length &&
      (Object.keys(options) as (keyof typeof options)[]).every((key) => given[key] === options[key])
    if (!same) {
      return fail(`has \`variant.options\` ${JSON.stringify(variant.options)}, which are not arm ${variant.arm}'s ${JSON.stringify(options)}`)
    }
    if ("failure" in variant) {
      const finished = run.finishedAt as { kind?: unknown } | undefined
      if (status.completion !== "unfinished" || finished?.kind !== "unknown") {
        return fail("has a `variant.failure`, but its run reads as finished")
      }
    }
    if (dials.routingPolicy !== options.policy) {
      return fail(
        `has a \`variant.arm\` of ${variant.arm}, but its \`dials.routingPolicy\` is ${JSON.stringify(dials.routingPolicy)} ` +
          `(every debate-variants arm runs ${options.policy})`,
      )
    }
    const parent = run.forkedFrom as { kind?: unknown; value?: unknown } | undefined
    if (parent?.kind !== "known" || parent.value !== variant.prefixRunId) {
      return fail("has a `variant.prefixRunId` that is not its `run.forkedFrom`")
    }
  }

  return { ok: true, value: value as unknown as RunManifest }
}

/**
 * Ledger #22 — a well-formed `Warning.origin`: exactly `runId` (non-empty text)
 * and `warning` (a non-negative safe integer), nothing else. Shared with
 * `labelled-read.ts`, so the manifest reader and the record reader agree.
 */
export function isWarningOrigin(value: unknown): value is WarningOrigin {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => key === "runId" || key === "warning") &&
    isText(value.runId) &&
    Number.isSafeInteger(value.warning) &&
    (value.warning as number) >= 0
  )
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isFinite_(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function isCount(value: unknown): value is number {
  return isFinite_(value) && Number.isInteger(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
}

const TOKEN_FIELDS = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const

/**
 * Five finite, non-negative numbers. NOT required to be integers: a provider may
 * report a fractional figure, `reconcileLateUsage` admits one, and `spend.total`
 * has always been read that way.
 */
function isTokenUsage(value: unknown): value is Record<(typeof TOKEN_FIELDS)[number], number> {
  return isRecord(value) && TOKEN_FIELDS.every((field) => isFinite_(value[field]) && (value[field] as number) >= 0)
}

/**
 * Token sums regrouped in a different order can differ in the last bits once a
 * component is fractional, so conservation is checked to a relative tolerance of
 * one part in 10^9 (absolute for figures below 1). Counts are compared exactly.
 */
function sameTokenFigure(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * SPEC.md "Evaluation exception" / AD-15 amended — LEDGER PROVENANCE, checked
 * against the rest of `spend`. Returns the reason the manifest is refused, or
 * `undefined`.
 *
 * `run.forkedFrom` and `spend.origin` are written together, on every manifest.
 * BOTH ABSENT is a manifest written before ledger provenance existed, and it is
 * read as NOT FORKED under a compatibility interpretation: no code path could
 * fork a run before then. That is a fact about the code, not proof the artifact
 * is authentic, and it says nothing about whether its usage is complete.
 *
 * Refused, because each would let inherited usage pass as this run's own or let
 * the split disagree with the figures it splits:
 * - exactly one of the two present;
 * - an unknown-usage identity with a malformed `origin`, or with any `origin`
 *   when the run is read as not forked;
 * - a slice with a negative or non-finite token figure, or a turn or unknown
 *   count that is not a whole number of at least 0;
 * - `executedHere + inherited` differing from `attributed`, or `attributed`
 *   differing from `spend.total`, `spend.unknownUsage` or `spend.unknownUsageCount`;
 * - `inherited.unknown` differing from the identities that carry an origin;
 * - inherited usage on a run whose `forkedFrom` is unknown.
 *
 * It cannot check which run executed a COUNTED row: those rows are in
 * `record.json`, which this reader does not parse.
 */
function provenanceProblem(
  run: Record<string, unknown>,
  spend: Record<string, unknown>,
  total: Record<string, unknown>,
): string | undefined {
  const unknowns = spend.unknownUsage as Record<string, unknown>[]
  let inheritedIdentities = 0
  for (const [position, entry] of unknowns.entries()) {
    if (!("origin" in entry)) continue
    if (!isRecord(entry.origin) || !isText(entry.origin.runId)) {
      return `has a malformed \`spend.unknownUsage[${position}].origin\``
    }
    inheritedIdentities += 1
  }

  const hasForkedFrom = "forkedFrom" in run
  const hasOrigin = "origin" in spend
  if (!hasForkedFrom && !hasOrigin) {
    return inheritedIdentities === 0
      ? undefined
      : `carries ${inheritedIdentities} inherited unknown-usage identit(ies) but no \`run.forkedFrom\` or ` +
          `\`spend.origin\`, so it cannot be read as a run that was never forked`
  }
  if (!hasForkedFrom) return "carries `spend.origin` but no `run.forkedFrom`; the two are written together"
  if (!hasOrigin) return "carries `run.forkedFrom` but no `spend.origin`; the two are written together"

  const forkedFrom = maybeOf(run.forkedFrom, isText, "a non-empty string")
  if (forkedFrom !== undefined) return `has a malformed \`run.forkedFrom\`: ${forkedFrom}`
  // A CYCLE PASSES EVERY OTHER RULE HERE. The split's arithmetic and the unknown
  // counts are all internal to one manifest, so a run naming itself as its own
  // parent is conserved, consistent, and describes a prefix that cannot exist.
  // `forkPreparedReview` mints ids distinct from the source, so this shape
  // reaches the reader only from another writer or a hand-edited bundle.
  if ((run.forkedFrom as { kind: string; value?: unknown }).value === run.runId) {
    return "has a `run.forkedFrom` naming its own run, so it is its own prefix"
  }

  const origin = spend.origin
  if (!isRecord(origin)) return "has an unreadable `spend.origin`"
  const slices = {} as Record<"attributed" | "executedHere" | "inherited", {
    tokens: Record<(typeof TOKEN_FIELDS)[number], number>
    turns: number
    unknown: number
  }>
  for (const name of ["attributed", "executedHere", "inherited"] as const) {
    const slice = origin[name]
    if (
      !isRecord(slice) ||
      !isTokenUsage(slice.tokens) ||
      !isCount(slice.turns) ||
      slice.turns < 0 ||
      !isCount(slice.unknown) ||
      slice.unknown < 0
    ) {
      return `has an unreadable \`spend.origin.${name}\``
    }
    slices[name] = { tokens: slice.tokens, turns: slice.turns, unknown: slice.unknown }
  }
  const { attributed, executedHere, inherited } = slices

  for (const field of TOKEN_FIELDS) {
    if (!sameTokenFigure(executedHere.tokens[field] + inherited.tokens[field], attributed.tokens[field])) {
      return `has a \`spend.origin\` whose executedHere and inherited \`${field}\` do not add up to attributed`
    }
    if (!sameTokenFigure(attributed.tokens[field], total[field] as number)) {
      return `has a \`spend.origin.attributed\` whose \`${field}\` differs from \`spend.total\``
    }
  }
  if (executedHere.turns + inherited.turns !== attributed.turns) {
    return "has a `spend.origin` whose executedHere and inherited turns do not add up to attributed"
  }
  if (attributed.unknown !== unknowns.length || attributed.unknown !== spend.unknownUsageCount) {
    return (
      "has a `spend.origin.attributed.unknown` that differs from `spend.unknownUsage` or " +
      "`spend.unknownUsageCount`"
    )
  }
  if (inherited.unknown !== inheritedIdentities) {
    return (
      `has a \`spend.origin.inherited.unknown\` of ${inherited.unknown}, but ${inheritedIdentities} ` +
      `\`spend.unknownUsage\` identit(ies) carry an origin`
    )
  }
  if (executedHere.unknown !== unknowns.length - inheritedIdentities) {
    return "has a `spend.origin.executedHere.unknown` that differs from the identities with no origin"
  }
  if (inheritsAnySlice(inherited) && (run.forkedFrom as { kind: string }).kind !== "known") {
    return "carries inherited usage but its `run.forkedFrom` is unknown"
  }
  return undefined
}

/**
 * Returns the reason a `Maybe` wrapper is malformed, or `undefined` when it is
 * fine — INCLUDING the type of what a `known` carries.
 *
 * The first version checked only `value !== undefined`, so
 * `{kind:"known", value:null}` was accepted and became the comparison key
 * `"null"`. Two arms carrying it then AGREED — the exact defect the
 * unknown-is-not-agreement rule exists to prevent, re-entering through a
 * malformed payload instead of through an honest unknown.
 */
function maybeOf(
  value: unknown,
  ok: (payload: unknown) => boolean,
  expected: string,
): string | undefined {
  if (!isRecord(value)) return "it is not a `{ kind }` wrapper"
  if (value.kind === "unknown") {
    return typeof value.why === "string" ? undefined : "an `unknown` with no string `why`"
  }
  if (value.kind === "known") {
    if (!("value" in value)) return "a `known` carrying no `value`"
    return ok(value.value) ? undefined : `a \`known\` whose value is not ${expected}`
  }
  return `an unrecognised kind \`${String(value.kind)}\``
}

/**
 * Why a known code revision's `entries` are not what `codeRevisionFrom` writes,
 * or `undefined`. A field other than `commit`, `dirty` and `entries` is refused.
 * Absent entries are the legacy shape and pass here; the cohort
 * key decides what they mean. A clean revision carries no entries; each entry is
 * `{status, path, sourcePath?, blob}` with a porcelain XY status, a `sourcePath`
 * exactly when the status names a rename or copy, and a blob id or `null`. Two
 * entries with one path, status and source path are refused: git lists each
 * record once, so a repeat is not a worktree git described.
 */
function dirtyEntriesProblem(wrapper: unknown): string | undefined {
  if (!isRecord(wrapper) || wrapper.kind !== "known" || !isRecord(wrapper.value)) return undefined
  const revision = wrapper.value
  // A misspelt field must not read as an absent one: `entires` would otherwise make a dirty revision legacy.
  const unrecognised = Object.keys(revision).filter((key) => !["commit", "dirty", "entries"].includes(key))
  if (unrecognised.length > 0) return `it carries unrecognised field(s) ${unrecognised.map((key) => JSON.stringify(key)).join(", ")}`
  if (!("entries" in revision) || revision.entries === undefined) return undefined
  const entries = revision.entries
  if (!Array.isArray(entries)) return "`entries` is not an array"
  if (revision.dirty === false && entries.length > 0) return "it is `dirty: false` and lists entries"
  const seen = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const at = `entry ${index}`
    if (!isRecord(entry)) return `${at} is not an object`
    const extra = Object.keys(entry).filter((key) => !["status", "path", "sourcePath", "blob"].includes(key))
    if (extra.length > 0) return `${at} carries unrecognised field(s) ${extra.map((key) => `\`${key}\``).join(", ")}`
    if (typeof entry.status !== "string" || !DIRTY_STATUS.test(entry.status)) {
      return `${at} has status ${JSON.stringify(entry.status)}, which is not a porcelain XY status`
    }
    if (!isText(entry.path)) return `${at} carries no non-empty \`path\``
    const renamed = /[RC]/.test(entry.status)
    if (renamed && !isText(entry.sourcePath)) return `${at} (\`${entry.path}\`) has status ${JSON.stringify(entry.status)} and no \`sourcePath\``
    if (!renamed && "sourcePath" in entry) return `${at} (\`${entry.path}\`) has status ${JSON.stringify(entry.status)} and a \`sourcePath\`, which only a rename or copy carries`
    if (entry.blob !== null && (typeof entry.blob !== "string" || !GIT_BLOB.test(entry.blob))) {
      return `${at} (\`${entry.path}\`) has blob ${JSON.stringify(entry.blob)}, which is neither a git blob id nor \`null\``
    }
    const identity = JSON.stringify([entry.path, entry.status, entry.sourcePath ?? null])
    if (seen.has(identity)) return `${at} repeats the entry for \`${entry.path}\` with status ${JSON.stringify(entry.status)}`
    seen.add(identity)
  }
  return undefined
}

/**
 * The comparison key of a known code revision, or why it has none. The fields
 * are written in one fixed order, a clean revision's absent `entries` are `[]`,
 * and entries are sorted as `codeRevisionFrom` sorts them, so the key does not
 * depend on how the manifest's JSON was ordered. A dirty revision with no
 * recorded entries does not identify the code, so it has no key.
 */
function codeRevisionKey(revision: CodeRevision): { key: string } | { why: string } {
  const entries = revision.entries ?? []
  if (revision.dirty && entries.length === 0) {
    return { why: "the worktree was dirty and its entries were not recorded, so the commit does not identify the code" }
  }
  const canonical = [...entries].sort(compareDirtyEntries).map((entry) => ({
    status: entry.status,
    path: entry.path,
    ...(entry.sourcePath === undefined ? {} : { sourcePath: entry.sourcePath }),
    blob: entry.blob,
  }))
  return { key: JSON.stringify({ commit: revision.commit, dirty: revision.dirty, entries: canonical }) }
}

/** The four values of one arm, or the reason it has none to compare. */
type Comparability =
  | { kind: "comparable"; key: Record<ComparabilityField, string> }
  | { kind: "uncomparable"; reason: string }

function comparabilityOf(manifest: RunManifest): Comparability {
  const identity = manifest.identity as unknown as Record<string, unknown>
  const wrappers: Record<ComparabilityField, unknown> = {
    protocolHash: identity.protocolHash,
    fixtureHash: identity.fixtureHash,
    codeRevision: identity.codeRevision,
    // Not a `Maybe` — `changeId.diffHash` is computed from bytes MAD holds, so it
    // is either there or the manifest failed `parseManifest`.
    changeId: { kind: "known", value: manifest.identity.changeId.diffHash },
  }

  const key = {} as Record<ComparabilityField, string>
  const unknowns: string[] = []
  for (const field of COMPARABILITY_FIELDS) {
    const wrapper = wrappers[field] as { kind: string; value?: unknown; why?: string }
    if (wrapper.kind === "known" && field === "codeRevision") {
      const revision = codeRevisionKey(wrapper.value as CodeRevision)
      if ("key" in revision) key[field] = revision.key
      else unknowns.push(`${field} is unknown (${revision.why})`)
      continue
    }
    if (wrapper.kind === "known") {
      key[field] = JSON.stringify(wrapper.value)
      continue
    }
    unknowns.push(`${field} is unknown (${String(wrapper.why)})`)
  }

  if (unknowns.length > 0) {
    return {
      kind: "uncomparable",
      reason: `cannot be compared: ${unknowns.join("; ")}. An unknown is not agreement.`,
    }
  }
  return { kind: "comparable", key }
}

interface Partition {
  cohort: Maybe<Record<ComparabilityField, string>>
  cohortSize: number
  comparable: ArmRow[]
  segregated: SegregatedRow[]
}

function partitionByCohort(loaded: readonly ArmRow[]): Partition {
  const uncomparable: SegregatedRow[] = []
  const keyed: { row: ArmRow; key: Record<ComparabilityField, string>; serialized: string }[] = []

  for (const row of loaded) {
    const comparability = comparabilityOf(row.manifest)
    if (comparability.kind === "uncomparable") {
      uncomparable.push({ ...row, reason: comparability.reason })
      continue
    }
    keyed.push({
      row,
      key: comparability.key,
      serialized: COMPARABILITY_FIELDS.map((field) => `${field}=${comparability.key[field]}`).join("|"),
    })
  }

  const groups = new Map<string, typeof keyed>()
  for (const entry of keyed) {
    const group = groups.get(entry.serialized) ?? []
    group.push(entry)
    groups.set(entry.serialized, group)
  }

  const sizes = [...groups.values()].map((group) => group.length)
  const largest = sizes.length === 0 ? 0 : Math.max(...sizes)
  const tied = sizes.filter((size) => size === largest).length

  // A TIE IS NOT A COHORT. Picking either side would publish one group's
  // configuration as the evaluation's, on nothing but iteration order.
  if (largest === 0 || tied > 1) {
    const why =
      sizes.length === 0
        ? "no arm carried a comparable identity"
        : `no plurality cohort: ${tied} groups of ${largest} arm(s) each`
    return {
      cohort: { kind: "unknown", why },
      cohortSize: 0,
      comparable: [],
      segregated: [
        ...uncomparable,
        ...keyed.map((entry) => ({
          ...entry.row,
          reason:
            sizes.length === 0
              ? why
              : `${why}, so no group is the evaluation's`,
        })),
      ],
    }
  }

  const winner = [...groups.values()].find((group) => group.length === largest)!
  const cohortKey = winner[0]!.key
  const segregated: SegregatedRow[] = [...uncomparable]
  for (const entry of keyed) {
    if (entry.serialized === winner[0]!.serialized) continue
    const differing = COMPARABILITY_FIELDS.filter((field) => entry.key[field] !== cohortKey[field])
    segregated.push({
      ...entry.row,
      reason: `differs from the largest cohort on: ${differing.join(", ")}`,
    })
  }

  return {
    cohort: { kind: "known", value: cohortKey },
    cohortSize: largest,
    comparable: winner.map((entry) => entry.row),
    segregated,
  }
}

/**
 * Render the bundle as plain text.
 *
 * ## What is NOT here, and why
 *
 * No fused number. AD-9's rule holds one level up as much as it does inside a
 * run: a token count and a finding count have no exchange rate, and inventing
 * one here would be the "was it worth it?" score `ablation/compare.ts` refuses to
 * compute. This report puts the arms side by side and stops.
 *
 * It also draws no cross-arm FINDING comparison, deliberately: pairing is
 * `ablation/align.ts`'s job and the paired-block design is story 2.5/2.5A's. The
 * closing note says so, because "the arms are comparable" and "the arms have been
 * compared" are different claims.
 *
 * ## What is at the TOP, and why
 *
 * Segregated, missing and unreadable arms print ABOVE the table. A reader must
 * not be able to read the comparison without first seeing what is not in it —
 * the exact ordering `core/stages/output.ts` uses for degradation.
 */
export function renderBundle(result: BundleReadResult): string {
  const lines: string[] = []
  const incomplete =
    result.segregated.length > 0 || result.missing.length > 0 || result.unreadable.length > 0

  lines.push(`MAD evaluation bundle — ${result.root}`)
  lines.push(`declared ${result.index.arms.length} arm-repeat(s), created ${result.index.createdAt}`)
  lines.push("")

  if (incomplete) {
    lines.push("THIS BUNDLE IS INCOMPLETE.")
    lines.push("Arms are listed below with the reason they are not in the table.")
    lines.push("This report makes no cross-arm claim from a bundle in this state.")
    lines.push("")
  }

  if (result.unreadable.length > 0) {
    lines.push("UNREADABLE ARMS")
    for (const row of result.unreadable) {
      lines.push(`  ${row.armId} repeat ${row.repeatId} — ${row.reason}`)
    }
    lines.push("")
  }

  if (result.missing.length > 0) {
    lines.push("MISSING ARMS")
    for (const row of result.missing) {
      lines.push(`  ${row.armId} repeat ${row.repeatId} — ${row.reason}`)
    }
    lines.push("")
  }

  if (result.segregated.length > 0) {
    lines.push("SEGREGATED ARMS — kept, shown, and out of every comparison")
    for (const row of result.segregated) {
      lines.push(`  ${row.armId} repeat ${row.repeatId} — ${row.reason}`)
      lines.push(`    ${row.directory}`)
    }
    lines.push("")
  }

  lines.push("COMPARABLE ARMS")
  if (result.cohort.kind === "known") {
    lines.push(`  largest cohort, ${result.cohortSize} arm(s), agreeing on:`)
    for (const field of COMPARABILITY_FIELDS) {
      lines.push(`    ${field} = ${result.cohort.value[field]}`)
    }
  } else {
    lines.push(`  none — ${result.cohort.why}`)
  }
  lines.push("")

  if (result.comparable.length > 0) {
    // THE COLUMN IS LABELLED OBSERVED, UNCONDITIONALLY (AC5, story 2.3).
    // `evaluation-protocol.md:511-517` — "a missing tag is not evidence of
    // complete usage" — so the label cannot be applied only to the arms known to
    // be short: a column headed `tokens` on every other row teaches a reader that
    // the unlabelled ones are complete bills, which is the inference the protocol
    // forbids. What each arm's figure is missing, if anything, is the per-arm
    // block below.
    // AD-15 amended — when any arm was forked, every figure in this column is
    // ATTRIBUTED (it counts an inherited prefix) and a second column carries what
    // each run executed itself. Without a forked arm the table is unchanged.
    const attributed = result.comparable.some((row) => inheritsUsage(row.manifest))
    // THE TOKEN COLUMN'S WIDTH IS DERIVED FROM ITS OWN HEADING, never written
    // twice. Reworded heading, re-measured column: a literal here would let the
    // two drift silently and put a run's newly executed figure under the
    // attributed heading, which is the one confusion this column exists to end.
    const tokenHeading = "tokens (attributed, observed)"
    const tokenColumn = tokenHeading.length + 2
    lines.push(
      "  arm            repeat  slots  answered  pooled  canonical  status      " +
        (attributed ? `${tokenHeading}  newly executed (observed)` : "tokens (observed)"),
    )
    for (const row of result.comparable) {
      const manifest = row.manifest
      lines.push(
        "  " +
          pad(row.armId, 15) +
          pad(String(row.repeatId), 8) +
          pad(String(manifest.roster.filled), 7) +
          pad(String(manifest.roster.answered), 10) +
          pad(String(manifest.findings.pool.length), 8) +
          pad(String(row.findings.length), 11) +
          pad(manifest.status.completion, 12) +
          (attributed
            ? pad(String(totalTokens(manifest)), tokenColumn) + String(newlyExecutedTokens(manifest))
            : String(totalTokens(manifest))),
      )
    }
    if (attributed) lines.push(...inheritedSumGuidance(result.comparable))
    lines.push("")
    // AD-15 amended — the stage rows are attributed whenever the column above
    // them is: an inherited prefix sits whole inside the stage that executed it,
    // so two branches' `discover` rows added together count it twice.
    lines.push(`  PER-STAGE SPEND AGAINST CEILING${attributed ? " (ATTRIBUTED)" : ""}`)
    for (const row of result.comparable) {
      for (const stage of row.manifest.spend.perStage) {
        lines.push(
          `    ${row.armId} repeat ${row.repeatId} — ${stage.stage}: ${stage.spent} spent, ` +
            `run total ${stage.total}, ceiling ${stage.ceiling === null ? "none" : stage.ceiling}`,
        )
      }
    }
    lines.push("")
    lines.push(...disclosures(result.comparable))
  }

  lines.push(...usageCompleteness(result))
  // THE SENTENCE IS SCOPED TO THIS TABLE, NOT TO THE BUNDLE (story 2-5d). The
  // unqualified form was exactly true while nothing paired anything; on a bundle
  // carrying a sealed schedule it now understates what was done, and a reader who
  // stopped here would take "no finding was compared" as the evaluation's verdict
  // rather than as a fact about this table. The claim itself is unchanged — this
  // reader still compares nothing — and only the pointer is added.
  if (result.sealedSchedule) {
    lines.push(
      "NO FINDING WAS COMPARED ACROSS ARMS IN THIS TABLE. This bundle carries a sealed paired schedule,",
      `so its arms ARE paired — by \`Finding.id\`, within each block, by \`${PAIRED_READER_MODULE}\`, which`,
      "`bun run eval-read` prints below this report. This table establishes only that the arms are",
      "comparable; the paired contrast and its confounds are that report's.",
    )
  } else {
    lines.push(
      "NO FINDING WAS COMPARED ACROSS ARMS. This reader establishes that the arms are comparable;",
    )
    lines.push("pairing their findings is story 2.5/2.5A's work and is not attempted here.")
  }
  return `${lines.join("\n")}\n`
}

/**
 * The inherited-sum guidance, WITH EACH ARM'S PREFIX NAMED AND THE CANCELLATION
 * RULE GUARDED BY IT (story 2-5d; the ledger entry filed against 2-5b).
 *
 * `INHERITED_SUM_RULE` tells a reader to add each distinct inherited prefix
 * ONCE. That is sound only when the reader can tell which arms share a prefix,
 * and until now nothing printed said: `COMPARABILITY_FIELDS` holds four fields,
 * none of them `forkedFrom`, so two arms forked from DIFFERENT prefixes form one
 * comparable cohort and received the same "add each distinct INHERITED prefix
 * once" line as two branches of one fork. Under that line a reader adds one
 * prefix where two ran, which is the double-count the rule exists to prevent,
 * inverted.
 *
 * So the prefixes are named first, and the rule is offered only when the arms
 * that actually INHERITED name one prefix between them. An arm that inherited
 * nothing has no prefix to cancel and cannot put the rule at risk, which is why
 * the guard counts inheriting arms rather than every arm: a legacy manifest
 * beside a forked one is not a disagreement about prefixes.
 */
function inheritedSumGuidance(comparable: readonly ArmRow[]): string[] {
  const lines = ["  EACH ARM'S PREFIX:"]
  for (const row of comparable) {
    lines.push(`    ${row.armId}/${row.repeatId}: ${prefixText(row.manifest)}`)
  }

  const prefixes = new Set<string>()
  for (const row of comparable) {
    if (!inheritsUsage(row.manifest)) continue
    const parent = row.manifest.run.forkedFrom
    // An inheriting arm whose parent is unknown never reaches here:
    // `provenanceProblem` refuses that manifest. Named rather than assumed.
    prefixes.add(parent.kind === "known" ? parent.value : "an unnamed prefix")
  }
  if (prefixes.size <= 1) {
    // SUMMING NEWLY EXECUTED FIGURES ALONE LEAVES THE PREFIX OUT ENTIRELY: it
    // ran before the fork, so every branch inherits it and none executed it,
    // and the run that did execute it was consumed at the fork and writes no
    // arm of its own. The rule names both halves or it is short by a whole
    // discovery pass (`evaluation-protocol.md` §4).
    lines.push(...INHERITED_SUM_RULE)
    return lines
  }
  lines.push(
    `  THE INHERITED-SUM RULE IS WITHHELD: these arms inherited from ${prefixes.size} DIFFERENT prefixes`,
    `  (${[...prefixes].join(", ")}). An inherited part cancels only between runs that inherited the SAME`,
    "  prefix, so no rule for adding these figures across arms is offered here. Add each prefix once, on",
    "  its own, and treat none of them as shared.",
  )
  return lines
}

/**
 * How one arm's prefix reads in the report: named, explicitly not forked, or
 * predating ledger provenance.
 *
 * PAST THE `origin === undefined` CHECK, `run.forkedFrom` IS ALWAYS THERE.
 * `provenanceProblem` refuses a manifest carrying `spend.origin` and no
 * `run.forkedFrom` — the two are written together — so a third branch for that
 * shape was unreachable, and an unreachable branch in a function whose job is to
 * name what a reader is looking at is a branch nobody can check the wording of.
 */
function prefixText(manifest: RunManifest): string {
  if (originOf(manifest) === undefined) return "no ledger provenance, so it is read as NOT FORKED"
  const parent = manifest.run.forkedFrom
  if (parent.kind === "known") return `forked from \`${parent.value}\``
  return `NOT forked (${parent.why})`
}

/**
 * AC7 — the disclosures the manifest already carries and the table would
 * otherwise swallow (review finding 7, 2026-09-10).
 *
 * These are the bundle-level equivalents of what `ablation/report.ts` prints for
 * an in-memory ablation. The two the reader must not omit:
 *
 * - **DIALS THAT DIFFER.** Two arms agreeing on protocol, fixture, change and
 *   revision can still have been run at different thresholds or round caps, and
 *   then a difference between them is not attributable to the intervention. This
 *   is `report.ts`'s "THESE ARMS DIFFER IN MORE THAN THE ROSTER" said one level up.
 * - **THE NOISE FLOOR.** One repeat per arm cannot tell an arm difference from
 *   run-to-run variation, and saying nothing lets a reader assume it could.
 *
 * A degradation is also spelled out rather than left as the single word
 * `degraded` in a status column: AD-6's honesty rule is about naming the cause.
 *
 * EXPORTED FOR THE PAIRED READER (story 2-5d), which puts these same lines
 * beside each block's paired result over that block's two arms. Re-deriving them
 * there would give one bundle two wordings of one disclosure, and the dial key
 * that keeps `routingPolicy` out of it — because it IS the intervention — is the
 * kind of rule that must not exist twice.
 */
export function disclosures(comparable: readonly ArmRow[]): string[] {
  const lines: string[] = ["  DISCLOSURES"]

  // THE ROUTING POLICY IS KEPT OUT OF THE DIAL KEY (story 2.5A). It is the
  // debate-pathway intervention itself, so an ON arm and an OFF arm differing in
  // it are the design, not a confound. Folded into the key, that intended
  // difference printed "THESE ARMS DIFFER IN MORE THAN THE INTERVENTION". It is
  // named on its own line instead, and every OTHER dial is still compared.
  const policies = new Map<string, string[]>()
  const armPolicies = new Map<string, Set<string>>()
  for (const row of comparable) {
    const policy = row.manifest.dials.routingPolicy
    const holders = policies.get(policy) ?? []
    holders.push(`${row.armId}/${row.repeatId}`)
    policies.set(policy, holders)
    const seen = armPolicies.get(row.armId) ?? new Set<string>()
    seen.add(policy)
    armPolicies.set(row.armId, seen)
  }
  // AN ARM WHOSE REPEATS RAN DIFFERENT POLICIES IS NOT ONE ARM. Its rows are
  // observations of two pathways filed under one name, so neither the
  // intervention nor a within-arm spread can be read from them.
  const mixedArms = [...armPolicies].filter(([, seen]) => seen.size > 1).map(([armId]) => armId)
  if (mixedArms.length > 0) {
    lines.push(
      `    ROUTING POLICY IS MIXED WITHIN ARM(S) ${mixedArms.join(", ")}: their repeats ran different`,
      `    pathways, so they are NOT repeats of one arm, and neither the intervention nor a noise floor`,
      `    is read from them:`,
    )
    for (const [policy, holders] of policies) {
      lines.push(`      ${holders.join(", ")}: routing policy ${policy}`)
    }
  } else if (policies.size > 1) {
    lines.push("    ROUTING POLICY DIFFERS, and that is the intervention (SPEC.md evaluation exception):")
    for (const [policy, holders] of policies) {
      lines.push(`      ${holders.join(", ")}: routing policy ${policy}`)
    }
  }

  const dialSets = new Map<string, string[]>()
  for (const row of comparable) {
    const dials = row.manifest.dials
    // THE SHARES ARE PART OF THE KEY (recheck, 2026-09-10). They were left out,
    // so two arms whose discovery share differed — 30% of the cap against 60% —
    // printed "dials equal across every comparable arm". A stage ceiling is a
    // dial: `core/budget/ledger.ts` derives every per-stage gate from it, so it
    // decides which findings can reach judgement at all.
    const key =
      `threshold ${dials.threshold}; round cap ${dials.maxRounds}; ` +
      `token cap ${dials.cap === null ? "none" : dials.cap}; peak ${dials.maxConcurrency}; ` +
      `shares ${dials.shares.discover}/${dials.shares.debate}/${dials.shares.judge}`
    const holders = dialSets.get(key) ?? []
    holders.push(`${row.armId}/${row.repeatId}`)
    dialSets.set(key, holders)
  }
  if (dialSets.size > 1) {
    lines.push("    THESE ARMS DIFFER IN MORE THAN THE INTERVENTION, so a difference between them")
    lines.push("    is not attributable to the intervention alone:")
    for (const [key, holders] of dialSets) {
      lines.push(`      ${holders.join(", ")}: ${key}`)
    }
  } else if (policies.size > 1) {
    lines.push(`    every other dial is the same on every comparable arm (${[...dialSets.keys()][0]}).`)
  } else {
    lines.push(`    dials equal across every comparable arm (${[...dialSets.keys()][0]}).`)
  }

  // OBSERVATIONS PER ARM, NOT DISTINCT REPEAT IDS (recheck, 2026-09-10). The
  // union of `repeatId` across arms counted `control/0` plus `pool/1` as two
  // repeats and told the reader to compare within-arm spread, when each arm had
  // exactly one observation and no spread exists. A noise floor is a per-arm
  // fact, so it is reported per arm.
  const perArm = new Map<string, number>()
  for (const row of comparable) perArm.set(row.armId, (perArm.get(row.armId) ?? 0) + 1)
  // A mixed-policy arm is disclosed above and gets no noise-floor line either way.
  const withSpread = [...perArm]
    .filter(([armId, count]) => count > 1 && !mixedArms.includes(armId))
    .map(([armId]) => armId)
  const withoutSpread = [...perArm].filter(([, count]) => count === 1).map(([armId]) => armId)

  lines.push(
    `    OBSERVATIONS PER ARM: ${[...perArm].map(([armId, count]) => `${armId} ${count}`).join(", ")}.`,
  )
  if (withSpread.length > 0) {
    lines.push(
      `    NOISE FLOOR: for ${withSpread.join(", ")}, compare the spread between repeats of the SAME`,
      `    arm against the difference between arms.`,
    )
  }
  if (withoutSpread.length > 0) {
    lines.push(
      `    NOISE FLOOR: NOT MEASURED for ${withoutSpread.join(", ")} — one run of an arm cannot tell a`,
      `    real arm difference from run-to-run variation.`,
    )
  }

  for (const row of comparable) {
    const degradations = row.manifest.status.warnings.filter((warning) => !warning.disclosure)
    const shown = row.manifest.status.warnings.filter((warning) => warning.disclosure)
    if (degradations.length > 0) {
      lines.push(
        `    ${row.armId}/${row.repeatId} DEGRADED — ${degradations.length} warning(s): ` +
          `${degradations.map((warning) => warning.code).join(", ")}`,
      )
    }
    if (shown.length > 0) {
      lines.push(
        `    ${row.armId}/${row.repeatId} disclosures: ${shown.map((warning) => warning.code).join(", ")}`,
      )
    }
    if (row.manifest.roster.skippedForBudget.length > 0) {
      // SCOPED TO THOSE SLOTS (recheck, 2026-09-10). This used to add "no model
      // failed and nobody cancelled", which is a claim about the WHOLE RUN and is
      // simply false beside a `model-dropped-out` warning or a cancelled status —
      // both of which can hold at the same time. The true, narrow statement is
      // about the named slots and nothing else.
      lines.push(
        `    ${row.armId}/${row.repeatId} the BUDGET refused ${row.manifest.roster.skippedForBudget.length} ` +
          `discovery slot(s) (${row.manifest.roster.skippedForBudget.join(", ")}): those slots were not ` +
          `attempted, and no model is blamed for them. It does not follow that nothing else reduced ` +
          `this run — read the warnings and the completion status beside it.`,
      )
    }
    if (row.manifest.roster.filled < row.manifest.roster.requested) {
      lines.push(
        `    ${row.armId}/${row.repeatId} the roster asked for ${row.manifest.roster.requested} slot(s) ` +
          `and filled ${row.manifest.roster.filled}`,
      )
    }
  }

  lines.push("")
  return lines
}

/**
 * AC5 (story 2.3) — THE USAGE VERDICT, ONE ARM AT A TIME.
 *
 * This replaces a hardcoded paragraph that said *"USAGE COMPLETENESS is
 * `unaudited` for every run in this bundle: the mechanism that could check it is
 * story 2.3's and does not exist yet"*. That sentence was true when story 2.2
 * wrote it — `buildManifest` had one value it could write — and it is false the
 * moment two arms can disagree. A bundle-wide claim in the one case that matters
 * most (one arm's token column is short and the other's is not) is worse than no
 * claim at all, because it tells the reader the two figures are equally trustworthy.
 *
 * EVERY ARM THE READER LOADED, NOT ONLY THE COMPARABLE ONES. A segregated arm
 * still billed real money and its manifest still carries the verdict; leaving it
 * out would mean the one thing the reader knows about a segregated arm's spend
 * goes unsaid. Missing and unreadable arms have no manifest and therefore no
 * verdict, and the banners above them already say so.
 *
 * THE IDENTITIES ARE PRINTED, NOT JUST THE COUNT (`evaluation-protocol.md:337-338`),
 * because "2 executions were not counted" is not something an operator can act
 * on and `exec-2 (discover/discovery-1, attempt 1): the host settled the turn and
 * reported no tokens` is. They are capped at five per arm with the remainder
 * counted: a fan-out that lost fifty would otherwise bury the rest of the report,
 * and the manifests on disk carry every one.
 */
function usageCompleteness(result: BundleReadResult): string[] {
  const lines = [
    "USAGE COMPLETENESS, PER ARM — a fact about MAD's INSTRUMENTATION, not about the change",
    "under review, which is why it labels these rows and does not segregate them:",
  ]

  const rows = [
    ...result.comparable.map((row) => ({ row, note: "" })),
    ...result.segregated.map((row) => ({ row, note: " [segregated]" })),
  ]
  if (rows.length === 0) {
    lines.push("  no arm in this bundle was readable, so no usage verdict is stated for any of them.")
    return lines
  }

  for (const { row, note } of rows) {
    const spend = row.manifest.spend
    const at = `  ${row.armId} repeat ${row.repeatId}${note} — `
    if (originOf(row.manifest) === undefined) {
      lines.push(
        `${at}carries no ledger provenance, so it is read as NOT FORKED: no run could be forked ` +
          `when a manifest without it was written. That says nothing about whether its usage is complete.`,
      )
    }
    if (spend.usageCompleteness === "complete") {
      lines.push(`${at}complete: every turn this run billed is in its token figure.`)
      continue
    }
    if (spend.usageCompleteness === "unverified") {
      lines.push(
        `${at}UNVERIFIED: an attempt-mode arm. Its token figure is the host's own report, which nothing ` +
          `measured, never a cost or a complete bill. Exposure is ${spend.exposure}.`,
      )
      continue
    }
    if (spend.usageCompleteness === "unaudited") {
      lines.push(
        `${at}UNAUDITED: this run's record carried no usage audit at all, so its token figure is ` +
          `OBSERVED spend that nothing has checked. Exposure is ${spend.exposure}.`,
      )
      continue
    }
    lines.push(
      `${at}INCOMPLETE: ${spend.unknownUsageCount} execution(s) MAD could not count, so its token ` +
        `figure is OBSERVED spend and the gap is NOT filled in. Exposure is ${spend.exposure}.`,
    )
    for (const entry of spend.unknownUsage.slice(0, 5)) {
      lines.push(
        `      ${entry.executionId} (${entry.stage}/${entry.slot}, attempt ${entry.attempt}): ${entry.why}`,
      )
    }
    if (spend.unknownUsage.length > 5) {
      lines.push(`      …and ${spend.unknownUsage.length - 5} more, in this arm's \`manifest.json\`.`)
    }
  }

  lines.push(
    "Read every token figure in this report as OBSERVED spend: a missing tag is not evidence of",
  )
  lines.push("complete usage (`evaluation-protocol.md:511-517`).")
  return lines
}

function pad(value: string, width: number): string {
  return value.length >= width ? `${value} ` : value + " ".repeat(width - value.length)
}

function totalTokens(manifest: RunManifest): number {
  const total = manifest.spend.total
  return total.input + total.output + total.reasoning + total.cacheRead + total.cacheWrite
}

/**
 * `spend.origin`, or `undefined` for a manifest that predates ledger provenance.
 * The type says the field is always there because the writer always writes it;
 * `parseManifest` admits its absence under the compatibility interpretation.
 */
function originOf(manifest: RunManifest): RunManifest["spend"]["origin"] | undefined {
  return (manifest.spend as { origin?: RunManifest["spend"]["origin"] }).origin
}

/**
 * Whether an `inherited` slice read off disk holds any usage at all — used by the
 * validation that refuses inherited usage without a `forkedFrom` and by the table
 * that decides whether to label its columns.
 *
 * TOKENS ARE TESTED BESIDE THE TWO COUNTS, which is why the decision is
 * `core/budget/ledger.ts`'s `inheritsAny` and not a rule of this module's own. A
 * split this reader parses was written by some other process, so it can carry
 * inherited tokens over zero inherited turns in a way `usageByOrigin` never
 * produces. A second predicate that dropped the token clause would accept such a
 * manifest and then print its inherited tokens under an unlabelled column — the
 * one figure this story exists to keep a reader from adding across arms.
 */
function inheritsAnySlice(inherited: {
  tokens: Record<(typeof TOKEN_FIELDS)[number], number>
  turns: number
  unknown: number
}): boolean {
  return inheritsAny({
    tokens: TOKEN_FIELDS.reduce((sum, field) => sum + inherited.tokens[field], 0),
    turns: inherited.turns,
    unknown: inherited.unknown,
  })
}

/** Whether this arm's run inherited any usage, counted or not. */
function inheritsUsage(manifest: RunManifest): boolean {
  const origin = originOf(manifest)
  return origin !== undefined && inheritsAnySlice(origin.inherited)
}

/** What this arm's run executed itself: all of its total when nothing was inherited. */
function newlyExecutedTokens(manifest: RunManifest): number {
  const origin = originOf(manifest)
  if (origin === undefined) return totalTokens(manifest)
  const here = origin.executedHere.tokens
  return here.input + here.output + here.reasoning + here.cacheRead + here.cacheWrite
}
