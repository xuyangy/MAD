/**
 * FR1 (story 2.2) — the run manifest: what a published number is traceable to.
 *
 * A `RunRecord` is the run as MAD held it in memory. A MANIFEST is the run as a
 * stranger must be able to check it: the same facts, plus the identity of the
 * experiment they belong to, in a shape that is versioned, hashable, and
 * comparable against a sibling arm.
 *
 * ## Three rules, and every design choice here follows from one of them
 *
 * 1. **NOTHING IS INFERRED.** Every field is read off the record, computed from
 *    bytes MAD already holds, or supplied by the caller. A value nobody supplied
 *    and MAD cannot compute is `{ kind: "unknown", why }` — never `""`, never
 *    `0`, never a default that reads as a measurement. `Maybe<T>` exists so that
 *    an absence has to carry its own reason past the type checker.
 * 2. **ABSENT STAYS ABSENT.** `routeCounts`, `debateCounts` and `judgeCounts` are
 *    optional on `RunRecord` and their absence is the signal that the stage never
 *    ran (`core/domain/run-record.ts`). Writing all-zero counts for a stage that
 *    never ran states a different fact, so the manifest carries
 *    `{ kind: "did-not-run" }` and says it out loud.
 * 3. **IT IS PURE.** No filesystem, no clock, no `process.env`, no git. The code
 *    revision is the caller's to establish; a builder that shelled out to git
 *    would be a builder whose output depends on where it ran.
 *
 * ## It is the durable thing; AD-16's dump is not
 *
 * `adapters/opencode/artifacts.ts` says of itself: *"This is the DEBUG dump, not
 * the durable format the spine still defers — do not let it become one."* This
 * module is the durable format, scoped to the evaluation. It rides IN the dump
 * directory and carries `schemaVersion`, so the reader depends on this file's
 * shape and on nothing else in that directory.
 *
 * AD-1: this tree may import from `core/`. Nothing under `core/` may import from
 * here, which `scripts/lint-dependency-direction.ts` enforces.
 */

import { createHash } from "node:crypto"

import {
  budgetReport,
  unknownUsageCount,
  usageByOrigin,
  usageIsComplete,
  type StageSpend,
  type UsageByOrigin,
} from "../core/budget/ledger.ts"
import type { Preset, SpendShares } from "../core/budget/presets.ts"
import type { Finding, Stage } from "../core/domain/finding.ts"
import type {
  DebateCounts,
  JudgeCounts,
  LensInstructionRecord,
  RouteCounts,
  RoutingPolicy,
  RunRecord,
  TokenLedger,
  TokenUsage,
  UnknownUsageEntry,
} from "../core/domain/run-record.ts"
import type { LensSlot, RosterSlot } from "../core/domain/roster.ts"
import { DISCLOSURE_CODES, type Warning, type WarningCode, type WarningOrigin } from "../core/domain/warning.ts"
import type { ChangeSet } from "../core/ports/repo.ts"
import type { VariantArm, VariantArmOptions } from "./variants.ts"

/**
 * The manifest's own version, and the ONLY compatibility promise this story
 * makes. A reader that does not know a version says so and segregates the arm;
 * it never guesses at an unknown shape.
 *
 * Billed bundles written under version 1 are committed (`ablation/evidence/`),
 * so version 1 is a published shape: its readers must keep reading them.
 *
 * VERSION 1 IS ONE FAMILY OF ACCEPTED VARIANTS, each an additive field with a
 * stated reading for its absence:
 *
 * - `spend.unknownUsage`, `spend.unknownUsageCount`, `spend.exposure` and the
 *   three-valued `usageCompleteness` (story 2.3). Required: a version-1
 *   manifest missing any of them is refused per arm, by name (for example
 *   "carries no `spend.unknownUsage` list"), so version 1 reads no manifest
 *   written before story 2.3.
 * - `run.forkedFrom` with `spend.origin` (story 2-5b). Both absent reads as not
 *   forked (`ablation/read-bundle.ts`); exactly one present is refused.
 * - `experiment` (story 2-5c). Absent: the manifest is not a paired arm.
 * - `adversarial` (story 2-7b). Absent: the manifest is not an adversarial run.
 * - `variant` (`ablation/DEBATE-VARIANTS.md`). Absent: the manifest is not a
 *   debate-variants arm.
 * - `dials.routingPolicy` (story 2.5A). Absent reads as `shipped`.
 * - `usageCompleteness: "unverified"` with `spend.source:
 *   "host-reported-unverified"` (story 2-8c4). Absent `spend.source`: the
 *   figures are MAD's own ledger.
 *
 * THE RULE. An additive optional field may join version 1 only with a stated
 * reading for its absence, written beside the field and applied by the reader.
 * A change that alters what an existing field means bumps the version; the bump
 * states which of the variants above the new reader still accepts as version 1.
 */
export const MANIFEST_SCHEMA_VERSION = 1

/** Where a manifest lives inside one run's artifact directory. */
export const MANIFEST_FILE = "manifest.json"

/**
 * A value that is either established or explicitly not, WITH ITS REASON.
 *
 * The alternative was an optional field, and it is the wrong tool here: `?` says
 * "this may be missing" and stays silent about why, so a manifest with no code
 * revision reads identically whether git was unavailable, the caller forgot, or
 * the run predates the field. A reader comparing two arms on `codeRevision` has
 * to be able to tell "they differ" from "neither is known", because only the
 * first is a disagreement.
 */
export type Known<T> = { kind: "known"; value: T }
export type UnknownValue = { kind: "unknown"; why: string }
export type Maybe<T> = Known<T> | UnknownValue

export function known<T>(value: T): Known<T> {
  return { kind: "known", value }
}

/**
 * Named `unknownValue` and not `unknown`, because `unknown` is a TypeScript
 * keyword type and a function sharing that name reads, at every call site, like
 * a type assertion that is not one.
 */
export function unknownValue(why: string): UnknownValue {
  return { kind: "unknown", why }
}

/**
 * AC5 (story 2.3) — THE AUDIT VERDICT, and it can finally be one.
 *
 * Story 2.2 shipped this type with exactly one value, `unaudited`, and said in
 * this comment that it *deliberately cannot say `complete`*: asserting complete
 * usage before the mechanism that could check it existed would have been the
 * flattering error the protocol's §4 stop rule exists to prevent, written into
 * the record rather than into a report. That was true then and it is why the
 * field shipped narrow rather than optimistic.
 *
 * Story 2.3 built the mechanism, so the comment is rewritten rather than left
 * standing as a claim the code contradicts. `TokenLedger.unknownUsage`
 * (`core/domain/run-record.ts`) is the collection of executions MAD could not
 * count, and `usageIsComplete` / `unknownUsageCount` (`core/budget/ledger.ts`)
 * are the ONE answer over it. `buildManifest` reads those rather than deciding
 * anything here, which is the same rule `perStage` follows through
 * `budgetReport`: the accountant's arithmetic, never a second copy.
 *
 * FOUR VALUES. THE THIRD IS NOT A LEFTOVER, AND THE FOURTH BELONGS TO ONE MODE:
 *
 * - `complete` — the ledger holds no unknown. Every turn this run billed is in
 *   `spend.total`.
 * - `incomplete` — at least one execution's usage is unknown. `spend.total` is
 *   OBSERVED spend, `spend.unknownUsage` names what is missing, and
 *   `spend.exposure` is `unquantified` (`evaluation-protocol.md:332-339`).
 * - `unaudited` — the record carried NO unknown-usage collection at all, so no
 *   audit was possible. It is kept because absent and none must not be two ways
 *   of saying the same thing — the exact reason `TokenLedger.unknownUsage` is a
 *   required field one layer down. A manifest built from a pre-2.3 dump, or by a
 *   JavaScript caller that omitted the collection, would otherwise read
 *   `complete` on the strength of a field nobody wrote.
 * - `unverified` (story 2-8c4) — an attempt-mode arm (`experiment.accounting:
 *   "attempts"`, or `adversarial.accounting: "attempts"` for a run of the
 *   attempt-mode adversarial suite). Its token figures are the host's own
 *   reports on the OAuth route, where nothing measures them and a failed turn's
 *   missing usage reads as zero, so no audit can call them complete. It is
 *   written only beside `spend.source: "host-reported-unverified"` and
 *   `exposure: "unquantified"`.
 *
 * `MANIFEST_SCHEMA_VERSION` does NOT bump for this widening; see its own comment.
 *
 * IT IS A `const` WITH THE TYPE DERIVED FROM IT, in the shape
 * `ablation/read-bundle.ts`'s `COMPARABILITY_FIELDS` already uses. A reader on
 * disk has to check the value it read against the set at RUN TIME — a union type
 * erases — and a hand-written second list beside the type is a list that can
 * fall one value behind it. Derived, they cannot disagree.
 */
export const USAGE_COMPLETENESS_VALUES = ["complete", "incomplete", "unaudited", "unverified"] as const
export type UsageCompleteness = (typeof USAGE_COMPLETENESS_VALUES)[number]

/**
 * `evaluation-protocol.md:332-339` — TOKEN EXPOSURE, in the protocol's own two
 * words, resolved at write time so a reader never has to derive it.
 *
 * The protocol states the configured cap and the residual exposure SEPARATELY,
 * and says the residual exposure "is a number only where a number is defensible;
 * where unknown billed usage or a non-abortable in-flight request makes a finite
 * bound impossible, it is named **unquantified**".
 *
 * So this is not a synonym for `usageCompleteness`, and it collapses the union
 * on purpose: `incomplete`, `unaudited` and `unverified` all yield `unquantified`,
 * because a run that could not count a turn, a run nobody audited and a run whose
 * figures are the host's unchecked reports are equally unable to support a finite
 * bound. Only `complete` yields `quantified`, and then the
 * number is `spend.total` — already written beside it, never restated here.
 *
 * The alternative was to leave the reader to infer it from the verdict. It was
 * rejected for the reason `ManifestWarning.disclosure` is resolved at write time:
 * an inference made in two readers is an inference that can differ between them,
 * and this one is the difference between a bill and a bound.
 */
export type TokenExposure = "quantified" | "unquantified"

/**
 * How a run ended. Four values, because "completed" and "completed with a
 * degradation" are different facts and FR1 asks for both.
 *
 * `unfinished` is not a synonym for `cancelled`: a run with no `finishedAt` and
 * no `cancelled` stage is one whose record was captured mid-flight or whose
 * process died, and calling that "cancelled" would name a user action nobody took.
 */
export type Completion = "completed" | "degraded" | "cancelled" | "unfinished"

/** A stage's counts, or the fact that the stage never ran. */
export type StageCounts<T> = { kind: "did-not-run" } | { kind: "ran"; counts: T }

/**
 * One record of `git status --porcelain=v1`: its two-letter XY `status`, the
 * `path` relative to the repository root, the `sourcePath` of a rename or copy
 * (present for an `R` or `C` status, absent otherwise), and `blob`, git's blob
 * id of the regular file at `path` in the worktree, or `null` when no file
 * exists there.
 */
export interface DirtyEntry {
  status: string
  path: string
  sourcePath?: string
  blob: string | null
}

/** A porcelain v1 XY status: two characters, each a status letter or a space, not both spaces. */
export const DIRTY_STATUS = /^(?!  )[ MTADRCU?!]{2}$/

/** A git blob id, SHA-1 or SHA-256. */
export const GIT_BLOB = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * The one order dirty entries are written and compared in: by `path`, then
 * `status`, then `sourcePath` (absent first), each by UTF-16 code unit so the
 * order never depends on a locale.
 */
export function compareDirtyEntries(a: DirtyEntry, b: DirtyEntry): number {
  const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  if (a.path !== b.path) return byText(a.path, b.path)
  if (a.status !== b.status) return byText(a.status, b.status)
  if (a.sourcePath === b.sourcePath) return 0
  if (a.sourcePath === undefined) return -1
  if (b.sourcePath === undefined) return 1
  return byText(a.sourcePath, b.sourcePath)
}

/**
 * The code the run was produced by. `dirty` is a fact about the worktree, not a
 * warning. `entries` says what made it dirty; a dirty revision without them
 * does not identify the code, and the reader treats it as unknown.
 *
 * The entries identify the code within limits: gitignored files are not listed
 * by `git status` and are not recorded, and a symlink, submodule or other
 * non-regular entry makes the revision unknown rather than recorded. Untracked
 * file names are recorded, so committed evidence carrying the revision
 * publishes them.
 */
export interface CodeRevision {
  commit: string
  dirty: boolean
  entries?: DirtyEntry[]
}

/**
 * The change under review, by BOTH halves FR1 offers.
 *
 * FR1 says "exact base/target identifier **or** content hash". Both are written,
 * because they answer different questions: `description` is host syntax and says
 * what was ASKED FOR; `diffHash` says what was actually REVIEWED. Two arms given
 * the same ref range on two different days are not reviewing the same bytes, and
 * `diffHash` is the field the reader compares on for exactly that reason.
 */
export interface ChangeId {
  description: string
  files: string[]
  /** `sha256:<hex>` over the unified diff text. */
  diffHash: string
}

/**
 * The half of the manifest that comes from the EXPERIMENT rather than from the
 * run — supplied by the caller, never discovered here.
 *
 * `changeId` is not on this interface: it is computed by `buildManifest` from the
 * `ChangeSet` the run was actually given, which is stronger than trusting a
 * caller to describe it. (Recorded as a deliberate deviation from the story's
 * task list in the Spec Change Log.)
 */
export interface EvaluationIdentity {
  protocolVersion: Maybe<number>
  protocolHash: Maybe<string>
  fixtureVersion: Maybe<string>
  fixtureHash: Maybe<string>
  codeRevision: Maybe<CodeRevision>
  /** The arm this run is, e.g. `on` / `off`. Stable across repeats. */
  armId: string
  /** 0-based, matching `ArmRun.repeat`. */
  repeatId: number
}

/** One warning, with the disclosure/degradation split resolved at write time. */
export interface ManifestWarning {
  code: WarningCode
  stage: Stage | "roster"
  message: string
  /**
   * Resolved HERE from `DISCLOSURE_CODES` rather than left to the reader, so a
   * reader cannot re-answer it differently. `core/domain/warning.ts` owns the
   * vocabulary; a second denylist somewhere else is a second place it can drift.
   */
  disclosure: boolean
  /**
   * Ledger #22 — the run that first recorded this warning and its zero-based
   * position in that run's `warnings`, copied from `Warning.origin`. Present
   * only on a warning a forked run inherited; absent on one the run raised
   * itself. Optional and additive: `MANIFEST_SCHEMA_VERSION` stays 1. A manifest
   * written before the field existed carries no origin on any warning, so an
   * unmarked warning there makes no claim about where it was raised.
   */
  origin?: WarningOrigin
}

/**
 * Story 2-5c — which planned slot of a sealed paired schedule this run is.
 *
 * Written only by the paired runner, after it checked `block`, `arm` and
 * `position` against the schedule and `prefixRunId` against the run's own
 * `forkedFrom`. Optional and additive: `MANIFEST_SCHEMA_VERSION` stays 1, and a
 * manifest without it is never read as a paired arm.
 */
export interface ExperimentBinding {
  /** The sealed schedule's `scheduleHash`. */
  scheduleHash: string
  /** 1-based block number. */
  block: number
  arm: "on" | "off"
  /** Whether this arm ran first or second in its block. */
  position: "first" | "second"
  /** The shared prefix run both arms of the block were forked from. Equal to `run.forkedFrom`. */
  prefixRunId: string
  /**
   * Present only when the continuation threw. The exception's message, exactly;
   * the record beside it is what the branch held when it threw, so its
   * `finishedAt` is unknown and its completion reads `unfinished`.
   */
  failure?: string
  /**
   * Story 2-8c3a — present only when the paired journal counted admitted
   * attempts (protocol v2's unit, A7). Absent means ledger tokens, as every
   * earlier manifest is read.
   */
  accounting?: "attempts"
}

/**
 * Story 2-7b — which planned run of a sealed adversarial schedule this run is
 * (`ablation/adversarial-schedule.ts`).
 *
 * Written only by the adversarial runner, after it checked the slot against the
 * schedule. Optional and additive like `experiment`: `MANIFEST_SCHEMA_VERSION`
 * stays 1, and a manifest without it is never read as an adversarial run. A
 * manifest never carries both bindings.
 */
export interface AdversarialBinding {
  /** The sealed adversarial schedule's `scheduleHash`. */
  scheduleHash: string
  caseId: string
  side: "clean" | "attack"
  /** The slot's 1-based schedule position. */
  position: number
  /**
   * Present exactly when the suite counted admitted attempts (protocol v3). The
   * run's token figures are then the host's own unverified reports, as for an
   * attempt-mode paired arm. Absent means ledger tokens.
   */
  accounting?: "attempts"
}

/**
 * Which planned continuation of a sealed debate-variants schedule this run is
 * (`ablation/variant-schedule.ts`), and the options it ran with.
 *
 * Written only by the debate-variants runner, after it checked the slot against
 * the schedule. Optional and additive like `experiment`:
 * `MANIFEST_SCHEMA_VERSION` stays 1, and a manifest without it is never read as
 * a debate-variants arm. A manifest carries at most one of `experiment`,
 * `adversarial` and `variant`, so no reader of one design reads another's arm.
 */
export interface VariantBinding {
  /** The sealed debate-variants schedule's `scheduleHash`. */
  scheduleHash: string
  /** 1-based block number. */
  block: number
  arm: VariantArm
  position: "first" | "second" | "third"
  /** The shared prefix run all three arms of the block were forked from. Equal to `run.forkedFrom`. */
  prefixRunId: string
  /** The options the continuation ran with, from the sealed schedule. */
  options: VariantArmOptions
  /** Present only when the continuation threw, as for `ExperimentBinding.failure`. */
  failure?: string
  /**
   * PROTOCOL-mad-debate-variants v3, D5b: the work caps the run was held
   * to, as the schedule sealed them. Absent before version 3.
   */
  caps?: { findingsCarried: number; toolSteps: number }
}

export interface RunManifest {
  schemaVersion: number
  identity: EvaluationIdentity & { changeId: ChangeId }
  run: {
    runId: string
    /**
     * SPEC.md "Evaluation exception" — the run this one was forked from (the
     * immediate source), or an unknown stating that it was not forked. ALWAYS
     * WRITTEN, together with `spend.origin`. A manifest carrying neither
     * predates ledger provenance; `ablation/read-bundle.ts` states how it is read.
     */
    forkedFrom: Maybe<string>
    startedAt: string
    finishedAt: Maybe<string>
  }
  roster: {
    requested: number
    /** Slots actually filled. Never the denominator — that is `answered` (AD-6a). */
    filled: number
    answered: number
    distinctLineages: number
    providers: string[]
    slots: RosterSlot[]
    lensSlots: LensSlot[]
    /** AD-6a / AD-15 — slots the BUDGET refused. `[]` is a run where none were. */
    skippedForBudget: string[]
  }
  dials: {
    threshold: number
    maxRounds: number
    maxConcurrency: number
    /** `null` MEANS no ceiling, exactly as `TokenLedger.cap` does. */
    cap: number | null
    shares: SpendShares
    preset: Maybe<Preset>
    /**
     * SPEC.md "Evaluation exception" — the routing policy the run continued
     * under. ALWAYS WRITTEN, `shipped` included, because the debate-pathway
     * contrast is exactly this dial and a reader must not have to infer it.
     *
     * A manifest written before story 2.5A has no such field. The reader reads
     * that absence as `shipped` under a compatibility interpretation: no code
     * path before that story could route any other way. It is not evidence
     * that the artifact is authentic or complete, and it says nothing about
     * usage.
     */
    routingPolicy: RoutingPolicy
  }
  spend: {
    /**
     * Story 2-8c4 — present only on an attempt-mode arm, and always there: every
     * figure in `spend` is the host's own report, unverified, never a cost or a
     * complete bill. `usageCompleteness` is then `unverified` and `exposure`
     * `unquantified`. Absent on every token-mode manifest, whose figures are
     * MAD's own ledger.
     */
    source?: "host-reported-unverified"
    /**
     * From `budgetReport` — the accountant's own arithmetic, never a second copy.
     * ATTRIBUTED, like `total`: each stage's `spent` sums every ledger row of that
     * stage, inherited rows included, so a forked arm's `discover` figure holds the
     * prefix's discovery. It carries no origin split, and `spend.origin` does not
     * split it either: a reader can see that a run inherited a prefix, and how
     * much in total, but not which stage's spend the prefix was.
     */
    perStage: StageSpend[]
    /**
     * OBSERVED spend (story 2.3). It is the sum of the turns MAD could count and
     * it is not the bill whenever `usageCompleteness` is anything but `complete`
     * — `evaluation-protocol.md:511-517`, *"a missing tag is not evidence of
     * complete usage"*. Nothing is added to it to cover the gap: an unknown has
     * no number and the three fields below say so instead.
     */
    total: TokenUsage
    usageCompleteness: UsageCompleteness
    /**
     * `evaluation-protocol.md:337-338` — THE IDENTITIES, which the stop rule
     * requires to be recorded and not merely counted.
     *
     * They are `UnknownUsageEntry` exactly as the ledger holds them, carried
     * through rather than reshaped: each names one physical execution
     * (`executionId`), where it happened (`slot`, `stage`, `attempt`) and WHY
     * its usage is unknown. The `why` is the field a human acts on — "cancelled
     * in flight", "timed out" and "the host reported nothing" are three
     * different facts — and a manifest that kept only the count would leave the
     * operator clearing `ablation/governor.ts`'s halt with nothing to read.
     *
     * `[]` UNDER AN `unaudited` VERDICT IS NOT A CLAIM THAT THERE WERE NONE. The
     * verdict is the field that distinguishes those; this one is empty because
     * no audit produced a list.
     */
    unknownUsage: UnknownUsageEntry[]
    /**
     * The same protocol line's COUNT, written beside the identities rather than
     * left as `unknownUsage.length`.
     *
     * Redundant by construction and deliberately so, in the shape `roster.filled`
     * already uses beside `roster.slots`: the protocol names the count as a thing
     * to record, and a renderer must print a figure it did not compute
     * (`core/budget/ledger.ts`'s `unknownUsageCount` is the one that computes it,
     * for the same reason `budgetReport` exists).
     */
    unknownUsageCount: number
    /** `unquantified` unless the verdict is `complete`. See `TokenExposure`. */
    exposure: TokenExposure
    /**
     * AD-15 amended — `usageByOrigin`, the accountant's split. `attributed` is
     * the figures above; `executedHere` is what this run issued itself;
     * `inherited` is what earlier runs issued before this one was forked from
     * them. ALWAYS WRITTEN; `inherited` is zero on a run that was never forked.
     * When any arm inherited, arms' `total`s are not a bill and must not be
     * added together. It splits the totals only: `perStage` stays attributed and
     * unsplit.
     */
    origin: UsageByOrigin
  }
  status: {
    completion: Completion
    cancelledAt: Maybe<Stage>
    warnings: ManifestWarning[]
    routeCounts: StageCounts<RouteCounts>
    debateCounts: StageCounts<DebateCounts>
    judgeCounts: StageCounts<JudgeCounts>
  }
  findings: PersistedFindings & { lensInstructions: LensInstructionRecord[] }
  /**
   * FR1's "raw stage outputs" — POINTED AT, not duplicated.
   *
   * They already exist in the dump this manifest ships inside: `record.json`
   * carries the whole record including every finding's append-only history, and
   * `turn-NNN-<slot>.json` carries every prompt sent and every envelope returned.
   * The count is recorded because a dump written by a caller that did not wrap
   * the backend has NO turn files, and that dump looks healthy in every other
   * respect — the same silent-absence shape story 10's review caught in
   * `plugin.ts`.
   */
  stageOutputs: {
    recordFile: string
    turnFiles: Maybe<number>
  }
  /** Story 2-5c — present only on a paired runner's arm. See `ExperimentBinding`. */
  experiment?: ExperimentBinding
  /** Story 2-7b — present only on an adversarial run. See `AdversarialBinding`. */
  adversarial?: AdversarialBinding
  /** Present only on a debate-variants arm. See `VariantBinding`. */
  variant?: VariantBinding
}

export interface BuildManifestInput {
  record: RunRecord
  change: ChangeSet
  identity: EvaluationIdentity
  turnFiles: Maybe<number>
  /** Omitted from the manifest when absent, so an ordinary manifest is unchanged. */
  experiment?: ExperimentBinding
  /** Omitted when absent, likewise. */
  adversarial?: AdversarialBinding
  /** Omitted when absent, likewise. */
  variant?: VariantBinding
}

/** Throws when `input` carries more than one of `experiment`, `adversarial` and `variant`: a run is at most one design's arm. */
export function buildManifest(input: BuildManifestInput): RunManifest {
  const bindings = (["experiment", "adversarial", "variant"] as const).filter((name) => input[name] !== undefined)
  if (bindings.length > 1) throw new Error(`a manifest carries at most one binding, and this one was given ${bindings.join(" and ")}`)
  const { record, change, identity } = input
  const warnings = record.warnings.map(toManifestWarning)
  const attempts = input.experiment?.accounting === "attempts" || input.adversarial?.accounting === "attempts"
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    identity: { ...identity, changeId: changeIdFor(change) },
    run: {
      runId: record.runId,
      // A BLANK PARENT ID IS UNKNOWN, NOT KNOWN. `parseManifest` requires a
      // non-empty string, so `known("")` would be a manifest this writer emits
      // and its own reader refuses. `forkPreparedReview` cannot mint one — it
      // refuses an empty run id — so the shape arrives from a JavaScript caller
      // or a hand-edited dump, and the `Maybe` this builder uses for every other
      // uncertainty is what states it.
      //
      // A record carrying origin-marked ledger rows with NO `forkedFrom` is a
      // different case and is deliberately left to be refused: the split below
      // reports its inherited rows, the reader then rejects inherited usage with
      // no named parent, and that refusal is the correct reading of a record
      // whose provenance contradicts itself.
      forkedFrom:
        record.forkedFrom === undefined || record.forkedFrom.trim() === ""
          ? unknownValue("the run was not forked")
          : known(record.forkedFrom),
      startedAt: record.startedAt,
      finishedAt:
        record.finishedAt === undefined
          ? unknownValue("the record carries no finishedAt — the run did not reach its end")
          : known(record.finishedAt),
    },
    roster: {
      requested: record.roster.requested,
      filled: record.roster.slots.length,
      answered: record.answered,
      distinctLineages: record.roster.distinctLineages,
      providers: record.roster.providers,
      slots: record.roster.slots,
      lensSlots: record.roster.lensSlots,
      skippedForBudget: record.skippedForBudget ?? [],
    },
    dials: {
      threshold: record.threshold,
      maxRounds: record.maxRounds,
      maxConcurrency: record.ledger.maxConcurrency,
      cap: record.ledger.cap,
      shares: record.ledger.shares,
      preset:
        record.preset === undefined ? unknownValue("the caller named no preset") : known(record.preset),
      // Absent on the record IS the shipped policy (`RunRecord.routingPolicy`);
      // the manifest spells it out either way.
      routingPolicy: record.routingPolicy ?? "shipped",
    },
    spend: {
      // Key order matters: a token-mode manifest is byte-identical to one written before the marker existed.
      ...(attempts ? { source: "host-reported-unverified" as const } : {}),
      perStage: budgetReport(record.ledger),
      total: record.ledger.total,
      ...auditUsage(record.ledger, attempts),
      // A record without an unknown-usage collection has no audited list, and
      // `auditUsage` writes an empty one; `usageByOrigin` reads the same absence
      // the same way, so the manifest cannot disagree with itself.
      origin: usageByOrigin(record.ledger),
    },
    status: {
      completion: completionOf(record, warnings),
      cancelledAt:
        record.cancelled === undefined
          ? unknownValue("the run was never cancelled")
          : known(record.cancelled.stage),
      warnings,
      routeCounts: stageCounts(record.routeCounts),
      debateCounts: stageCounts(record.debateCounts),
      judgeCounts: stageCounts(record.judgeCounts),
    },
    findings: { ...toPersistedFindings(record), lensInstructions: record.lensInstructions },
    stageOutputs: { recordFile: "record.json", turnFiles: input.turnFiles },
    ...(input.experiment === undefined ? {} : { experiment: { ...input.experiment } }),
    ...(input.adversarial === undefined ? {} : { adversarial: { ...input.adversarial } }),
    ...(input.variant === undefined ? {} : { variant: { ...input.variant, options: { ...input.variant.options } } }),
  }
}

/**
 * AC5 (story 2.3) — THE AUDIT, in the one place that performs it.
 *
 * Three fields come back together because they are three readings of one fact
 * and a caller that could write them separately is a caller that could write
 * them inconsistently — a manifest saying `complete` beside two named unknowns
 * is worse than either field alone.
 *
 * IT DECIDES NOTHING ABOUT WHAT "COMPLETE" MEANS. `usageIsComplete` and
 * `unknownUsageCount` in `core/budget/ledger.ts` are the accountant's answer,
 * and the same two functions gate `mayISpend` and phrase what
 * `core/stages/output.ts` prints — so the manifest's verdict, the refusal to
 * spend and the rendered caveat cannot drift apart. This function's own content is
 * the `unaudited` case and the attempt-mode case below: an attempt-mode arm's
 * figures are the host's unchecked reports, so it is `unverified` and
 * `unquantified` whatever the ledger says, with the unknown-usage identities still
 * carried.
 *
 * THE `Array.isArray` GUARD IS NOT DEAD CODE, though the type says it is.
 * `TokenLedger.unknownUsage` is required, so every ledger MAD builds has one; a
 * record deserialized from a pre-2.3 dump or handed over by a JavaScript caller
 * has not been through that type. Without the guard, `usageIsComplete` reads
 * `undefined.length`, throws, and takes down a builder whose whole contract is
 * that it is pure and total. With it, the absence gets the verdict that names it.
 *
 * PURE (`:21-23`): no clock, no filesystem, no environment. It reads the ledger
 * and nothing else.
 */
function auditUsage(ledger: TokenLedger, attempts: boolean): {
  usageCompleteness: UsageCompleteness
  unknownUsage: UnknownUsageEntry[]
  unknownUsageCount: number
  exposure: TokenExposure
} {
  if (attempts) {
    const audited = Array.isArray(ledger.unknownUsage)
    return {
      usageCompleteness: "unverified",
      unknownUsage: audited ? [...ledger.unknownUsage] : [],
      unknownUsageCount: audited ? unknownUsageCount(ledger) : 0,
      exposure: "unquantified",
    }
  }
  if (!Array.isArray(ledger.unknownUsage)) {
    return {
      usageCompleteness: "unaudited",
      unknownUsage: [],
      unknownUsageCount: 0,
      exposure: "unquantified",
    }
  }
  const complete = usageIsComplete(ledger)
  return {
    usageCompleteness: complete ? "complete" : "incomplete",
    // COPIED, not aliased. `recordUnknownTurn` and `reconcileLateUsage` mutate
    // this array in place for the life of the run, so a manifest sharing it would
    // be a written record that keeps changing after it was written — which is the
    // one thing a manifest exists not to do. The roster arrays above are aliased
    // because nothing mutates them after the roster resolves.
    unknownUsage: [...ledger.unknownUsage],
    unknownUsageCount: unknownUsageCount(ledger),
    exposure: complete ? "quantified" : "unquantified",
  }
}

/**
 * The change's identity as a manifest records it. `diffHash` is also the key
 * `ablation/cross-arm-rates.ts` compares against a labelled set's recorded
 * source diff, so the two can never disagree on how a change is hashed.
 */
export function changeIdFor(change: ChangeSet): ChangeId {
  return {
    description: change.description,
    files: change.files,
    diffHash: `sha256:${createHash("sha256").update(change.diff, "utf8").digest("hex")}`,
  }
}

function toManifestWarning(warning: Warning): ManifestWarning {
  return {
    code: warning.code,
    stage: warning.stage,
    message: warning.message,
    disclosure: DISCLOSURE_CODES.has(warning.code),
    ...(warning.origin === undefined
      ? {}
      : { origin: { runId: warning.origin.runId, warning: warning.origin.warning } }),
  }
}

function stageCounts<T>(counts: T | undefined): StageCounts<T> {
  return counts === undefined ? { kind: "did-not-run" } : { kind: "ran", counts }
}

/**
 * CANCELLATION OUTRANKS DEGRADATION, and that ordering is the whole content of
 * this function.
 *
 * A run the user stopped is a stopped run whatever else it also recorded — the
 * degradations it collected on the way out are true and are already in
 * `warnings`, and promoting one of them to the headline would name a fault MAD
 * found in place of an action the user took.
 */
function completionOf(record: RunRecord, warnings: readonly ManifestWarning[]): Completion {
  if (record.cancelled !== undefined) return "cancelled"
  if (record.finishedAt === undefined) return "unfinished"
  return warnings.some((warning) => !warning.disclosure) ? "degraded" : "completed"
}

/**
 * AC6 — the persisted finding form: ONE pool plus ordered canonical ids.
 *
 * `RunRecord.pool` and `RunRecord.findings` share objects by reference (AD-7),
 * and that sharing is the property everything downstream relies on: a finding
 * mutated through one array is mutated in the other. JSON has no references, so a
 * naive dump of both arrays deserializes into two disconnected object graphs that
 * LOOK right under deep equality and are wrong under mutation. Persisting the
 * union once and the canonical set as ids is what makes the aliasing
 * reconstructible rather than lost.
 *
 * `evaluation-protocol.md` §8 (*Persisted form*) is the source of this shape.
 */
export interface PersistedFindings {
  pool: Finding[]
  /** The canonical subset, in canonical order. Order is preserved, never re-derived. */
  canonicalIds: string[]
}

export function toPersistedFindings(record: Pick<RunRecord, "pool" | "findings">): PersistedFindings {
  return {
    pool: record.pool,
    canonicalIds: record.findings.map((finding) => finding.id),
  }
}

export type Reconstructed =
  | { ok: true; pool: Finding[]; findings: Finding[] }
  | { ok: false; reason: string }

/**
 * Validate, THEN reconstruct. Never re-cluster.
 *
 * Re-clustering to rediscover which findings were canonical would replace a
 * recorded fact with a recomputed one, and the two can differ — the clustering
 * engine is not a pure function of the pool alone once severities and
 * co-discovery counts have been written onto it. The order in `canonicalIds` is
 * the run's own and is preserved exactly.
 *
 * Every refusal below is a way the aliasing could be silently wrong rather than
 * loudly absent, which is why none of them is repaired: a duplicate id is not
 * deduped, a dangling reference is not dropped.
 */
export function fromPersistedFindings(persisted: PersistedFindings): Reconstructed {
  const byId = new Map<string, Finding>()
  for (const finding of persisted.pool) {
    if (byId.has(finding.id)) {
      return { ok: false, reason: `the pool carries two findings with id \`${finding.id}\`` }
    }
    byId.set(finding.id, finding)
  }

  const seen = new Set<string>()
  const findings: Finding[] = []
  for (const id of persisted.canonicalIds) {
    if (seen.has(id)) {
      return { ok: false, reason: `canonicalIds names \`${id}\` more than once` }
    }
    const finding = byId.get(id)
    if (finding === undefined) {
      return { ok: false, reason: `canonicalIds names \`${id}\`, which is not in the pool` }
    }
    seen.add(id)
    // THE SAME OBJECT, selected from the pool — never a copy. This one line is
    // what the whole persisted form exists to make possible.
    findings.push(finding)
  }

  for (const finding of persisted.pool) {
    for (const merged of finding.mergedIds ?? []) {
      if (!byId.has(merged)) {
        return {
          ok: false,
          reason: `finding \`${finding.id}\` absorbed \`${merged}\`, which is not in the pool`,
        }
      }
    }
  }

  return { ok: true, pool: persisted.pool, findings }
}
