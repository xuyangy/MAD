/**
 * AC4 (story 2.3) — THE EXPERIMENT-WIDE STOP MECHANISM the frozen protocol
 * specifies and could not, until now, evaluate.
 *
 * `evaluation-protocol.md:332-339` is the whole of the policy, and none of it is
 * re-decided here:
 *
 * > On any billed or potentially billed execution whose usage is missing and
 * > carries no defensible finite upper bound, **stop admitting all new billable
 * > requests experiment-wide**, retries, calibration, pilots and adversarial runs
 * > included. Record the known spend, the identities and count of executions with
 * > unknown usage, and any in-flight requests; label token exposure
 * > **unquantified**. […] **Do not resume automatically.**
 *
 * The same document said this predicate "cannot work until story 2.3 ships",
 * because `adapters/opencode/model-backend.ts` mapped missing usage to
 * `emptyTokenUsage()` and an unknown read as a free turn. That line is gone,
 * `TokenLedger.unknownUsage` now holds the executions MAD could not count, and
 * this module is the mechanism that reads it and stops.
 *
 * ## TWO LEVELS OF ONE RULE, ONE AUTHORITY PER LEVEL
 *
 * This is the half of AC4 that would otherwise be a second opinion on a question
 * AD-15 gives to exactly one module, so the split is worth stating precisely:
 *
 * - **"May this TURN spend?"** is `core/budget/ledger.ts`'s `mayISpend`, and it
 *   is answered against ONE run's ledger. Its unknown-usage clause is the
 *   within-run half of this same rule, gated by `TokenLedger.stopOnUnknownUsage`.
 *   NOTHING HERE ANSWERS THAT QUESTION — this module cannot see a turn, is never
 *   consulted by a stage, and exports no function a stage could call.
 * - **"May this ARM run?"** is here, and it is answered across EVERY run the
 *   experiment has observed. An arm is the unit because it is the unit the
 *   evaluation harness admits: `ablation/arms.ts` starts one, bills it, and
 *   finishes it, and there is no smaller thing this tree hands out.
 *
 * A governor that also answered the first question would put two authorities on
 * one question, which is the failure `core/budget/ledger.ts:10-19` exists to
 * prevent. The arm governor object's surface is three functions and
 * `governor.test.ts` pins that it is three; the request-level functions below
 * are module exports, not part of that object.
 *
 * The paired runner (story 2-5c) adds a third question at a different level:
 * **"may the experiment issue this REQUEST?"**, answered by `requestGate` below
 * over the journal's unique-execution bill (`ablation/journal.ts`). It does not
 * replace the run's answer. A stage asks `mayISpend` first and the experiment's
 * admission second, and a request must pass both.
 *
 * ## THE HALT IS A FILE, BECAUSE AN IN-MEMORY FLAG RESUMES AUTOMATICALLY
 *
 * "Do not resume automatically" is a property of the EXPERIMENT, not of a
 * process. A boolean on this object satisfies every test that runs inside one
 * process and then evaporates when the operator runs the command again — which
 * is precisely the resumption the protocol forbids, arriving as a convenience
 * nobody decided on. So the halt is written into the bundle root as
 * `unknown-usage-halt.json`, `admit()` refuses while that file exists, and A
 * HUMAN DELETES IT. Nothing in this codebase deletes it, and that omission is
 * the mechanism rather than a gap in it.
 *
 * The marker is also the RECORD the protocol asks for: the known spend, the
 * identities and count of unknown-usage executions, the in-flight count and the
 * exposure label, in a file that outlives the process that stopped.
 *
 * ## IT REFUSES, IT DOES NOT THROW — AND THE CALLER STOPS
 *
 * `admit()` returns an outcome, in the shape `writeBundleIndex` and
 * `writeArmDump` already use in `ablation/bundle.ts`: this module cannot know
 * whether its caller is a CLI that must keep its "main always returns 0"
 * contract. The ONE place a refusal becomes an exception is `runAblation`, and
 * the exception is `EvaluationBundleError` — the class `ablation/live.ts:254`
 * already throws for a mandatory dump that could not be written, which
 * `scripts/ablation.ts` already catches and prints as a deliberate stop rather
 * than a crash. A NEW exception class would have meant a second vocabulary for
 * one idea ("the evaluation stopped on purpose, nothing further was billed") and
 * a CLI that printed one of them as a stack trace.
 *
 * ## WHAT IT DOES NOT CHECK, AND WHY
 *
 * The bundle root's containment (AD-16 — never inside the worktree under review)
 * is checked by `writeBundleIndex` before any arm runs, through
 * `artifacts.ts`'s own `refusalFor`/`realRefusalFor`. This module writes into
 * that same already-checked root and deliberately does not re-implement the
 * test: `ablation/bundle.ts`'s header says why, and it is the reason that file
 * imports the check rather than copying it — "a second containment check is a
 * second thing that can be subtly weaker than the first".
 *
 * AD-1: this tree may import from `core/`. Nothing under `core/` may import from
 * here, which `scripts/lint-dependency-direction.ts` enforces.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { spentTokens } from "../core/budget/ledger.ts"
import {
  addTokens,
  emptyTokenUsage,
  type TokenUsage,
  type UnknownUsageEntry,
} from "../core/domain/run-record.ts"
import type { ArmRun } from "./arms.ts"
import type { UniqueExecutionBill } from "./journal.ts"
import type { TokenExposure } from "./manifest.ts"
import type { VariantArm } from "./variants.ts"

/**
 * The halt marker's filename, at the bundle root, beside `bundle.json`.
 *
 * NAMED FOR WHAT HAPPENED rather than for the machinery — an operator who finds
 * it has to be able to tell what it is without reading this file. Its presence
 * is the whole signal: the contents are the record, and `admit()` refuses on a
 * marker it cannot parse exactly as firmly as on one it can.
 */
export const HALT_MARKER_FILE = "unknown-usage-halt.json"

/**
 * ONE execution whose usage is unknown, carried with the run it happened in.
 *
 * THE ARM, REPEAT AND RUN ARE NOT DECORATION. `UnknownUsageEntry.executionId` is
 * minted by a monotonic counter PER BACKEND INSTANCE
 * (`adapters/opencode/model-backend.ts`'s `nextExecutionId`), and the evaluation
 * builds one backend per arm — so `exec-1` in the control arm and `exec-1` in the
 * pool arm are two different physical requests wearing one name. Within a run
 * that is unambiguous and is exactly what `reconcileLateUsage` needs; across an
 * experiment it is not, and the protocol asks this level for IDENTITIES. Three
 * fields make the identity whole rather than renaming the execution and losing
 * the link back to its own run's ledger.
 */
export interface ExperimentUnknownUsage {
  armId: string
  repeatId: number
  runId: string
  entry: UnknownUsageEntry
}

/**
 * A session the adapter could not confirm it had deleted, carried for the same
 * reason and NEVER as a halt.
 *
 * `core/domain/warning.ts` classifies `session-cleanup-unresolved` as a
 * DISCLOSURE: a session MAD could not delete is untidy, not a failure of the
 * review, and not a bill MAD cannot count. The protocol's stop rule binds
 * unknown USAGE. Recording these here is the "and any in-flight requests" half
 * of the same sentence — what the experiment left behind on a host is what an
 * operator has to go and look at — and halting on one would be this module
 * inventing a policy the protocol did not state.
 */
export interface ExperimentCleanup {
  armId: string
  repeatId: number
  runId: string
  message: string
}

/**
 * What the experiment knows about its own exposure, in the protocol's own terms.
 *
 * Every field the stop rule names is here and none of them is fused with
 * another: the known spend is a number and a breakdown, the unknown is a list
 * and a count, and the exposure is a LABEL — because the one thing
 * `evaluation-protocol.md:332-339` refuses to do is put a number on what is
 * unknown ("an unknown amount cannot be compared with a number").
 */
export interface ExperimentGovernorState {
  /** True once admission is refused. Never cleared by this module. */
  halted: boolean
  /** Why, in a sentence an operator can act on. `null` while admission is open. */
  haltReason: string | null
  /**
   * The spend MAD COULD count, summed over every observed run's ledger total.
   * Carried as the five components because a total is not a breakdown —
   * `ablation/compare.ts`'s `ArmCost` makes the same split for the same reason.
   *
   * AD-15 amended — THIS SUM IS OVER ATTRIBUTED TOTALS AND DOUBLE-COUNTS A
   * SHARED PREFIX. A forked branch's `ledger.total` carries the prefix it
   * inherited, so two branches of one checkpoint each contribute it. The figure
   * is reported, never compared with a threshold, so nothing is gated on the
   * overstatement — but a human reading a halt is reading it, and no label here
   * says so. Counting each physical execution once needs the unique-execution
   * bill, which belongs to the paired runner (2-5c) with the rest of the
   * cross-branch arithmetic; `usageByOrigin` is the split it will read.
   */
  knownSpend: TokenUsage
  /** The same figure summed, through the accountant's `spentTokens`. */
  knownSpendTokens: number
  unknownUsage: ExperimentUnknownUsage[]
  /** `unknownUsage.length`, recorded because the protocol asks for the count too. */
  unknownUsageCount: number
  unresolvedCleanups: ExperimentCleanup[]
  /**
   * Arms admitted that have not reported back — "any in-flight requests", at the
   * only granularity this level admits anything.
   *
   * An arm that was admitted and never observed is an arm that threw, or whose
   * process died, and its spend is therefore not in `knownSpend` at all. That is
   * the figure a human needs when reading a halt, and it is why this is counted
   * rather than inferred from the run list.
   */
  inFlight: number
  observedRuns: number
  exposure: TokenExposure
  /** Where the halt is persisted, once it is. `null` while nothing is halted. */
  markerFile: string | null
  /**
   * Non-null when the halt could NOT be written down, with the reason.
   *
   * THIS PROCESS STILL REFUSES — the in-memory flag is set before the write is
   * attempted — but the next one would not see the marker, so the failure is
   * surfaced instead of swallowed. A halt nobody can read after the process exits
   * is the automatic resumption this module exists to prevent.
   */
  markerError: string | null
}

/** A refusal is a value, not an exception. See the module header. */
export type Admission = { ok: true } | { ok: false; reason: string }

export interface ExperimentGovernor {
  /**
   * May the experiment start another arm? ASKED BEFORE EVERY ONE, including
   * retries and repeats — the protocol's list is "retries, calibration, pilots
   * and adversarial runs included", so there is no category this gate is polite
   * about.
   */
  admit(): Promise<Admission>
  /** Read one finished arm's record. Halts the experiment if it holds an unknown. */
  observe(run: ArmRun): Promise<ExperimentGovernorState>
  /** What this governor knows, right now. Never reads the disk; see `admit`. */
  state(): ExperimentGovernorState
}

export interface ExperimentGovernorOptions {
  /**
   * Where the halt marker lives — the same root `writeBundleIndex` declared the
   * arms in, so a halt is filed with the evidence it is about.
   */
  bundleRoot: string
}

/**
 * The governor for ONE experiment, holding ONE bundle root.
 *
 * It is a closure rather than a class for the reason `createLateUsageSink` is:
 * the state must not be reachable from outside the three functions. A field an
 * arm could write is a halt an arm could clear.
 */
/**
 * Whether a run's `total` is a figure this governor may do arithmetic over —
 * five fields, each a finite, non-negative number.
 *
 * The mirror of `isCountableUsage` in `core/domain/run-record.ts`, and a
 * separate copy on purpose rather than an export dragged across the boundary:
 * that one guards what enters a LEDGER, this one guards what enters a report
 * about many ledgers, and they are allowed to diverge if the two questions ever
 * do. Six lines is a cheaper coupling than an exported internal.
 */
function countableTotal(total: unknown): total is TokenUsage {
  if (total === null || typeof total !== "object") return false
  const usage = total as Record<string, unknown>
  for (const field of ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const) {
    const n = usage[field]
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return false
  }
  return true
}

export function createExperimentGovernor(options: ExperimentGovernorOptions): ExperimentGovernor {
  const root = resolve(options.bundleRoot)
  const markerPath = join(root, HALT_MARKER_FILE)

  let halted = false
  let haltReason: string | null = null
  let knownSpend: TokenUsage = emptyTokenUsage()
  let inFlight = 0
  let observedRuns = 0
  let markerFile: string | null = null
  let markerError: string | null = null
  const unknownUsage: ExperimentUnknownUsage[] = []
  const unresolvedCleanups: ExperimentCleanup[] = []

  const state = (): ExperimentGovernorState => ({
    halted,
    haltReason,
    knownSpend: { ...knownSpend },
    knownSpendTokens: spentTokens(knownSpend),
    // COPIED OUT. `state()` is read by a caller that may hold it while the
    // experiment continues, and a live alias would be a recorded figure that
    // keeps changing — the same reason `buildManifest` copies this collection.
    unknownUsage: unknownUsage.map((identity) => ({ ...identity })),
    unknownUsageCount: unknownUsage.length,
    unresolvedCleanups: unresolvedCleanups.map((cleanup) => ({ ...cleanup })),
    inFlight,
    observedRuns,
    // ONCE HALTED, UNQUANTIFIED — and it is the halt that decides, not the
    // count. A governor halted on a run whose unknown-usage collection was
    // missing altogether has no identities to show and no defensible bound
    // either, and `ablation/manifest.ts`'s `TokenExposure` makes the same
    // collapse one layer down for the same reason.
    exposure: halted ? "unquantified" : "quantified",
    markerFile,
    markerError,
  })

  /**
   * Write the halt down. NEVER THROWS — `bundle.ts`'s writers hold the same
   * contract, and for the stronger reason here: the halt is already in force in
   * memory by the time this runs, so a failed write must degrade to a reported
   * problem rather than to an exception that unwinds the stop itself.
   */
  const persist = async (): Promise<void> => {
    try {
      // 0o700 / 0o600 for the reason the dump and the index use them: this file
      // names what an experiment billed and could not count, and its default home
      // is a shared temp directory.
      await mkdir(root, { recursive: true, mode: 0o700 })
      const { markerFile: _file, markerError: _error, ...recorded } = state()
      await writeFile(markerPath, `${JSON.stringify(recorded, undefined, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      })
      markerFile = markerPath
      markerError = null
    } catch (error) {
      markerFile = null
      markerError = error instanceof Error ? error.message : String(error)
    }
  }

  const halt = (reason: string): void => {
    halted = true
    // THE FIRST REASON STANDS. A later unknown adds an identity to the list; it
    // does not rewrite the sentence that says what stopped the experiment, and
    // an operator reading the marker wants the first cause rather than the most
    // recent one.
    haltReason ??= reason
  }

  return {
    async admit(): Promise<Admission> {
      // THE DISK IS CONSULTED FIRST, EVERY TIME. The marker may have been written
      // by an earlier process, or by this one; either way the question "is this
      // experiment halted?" is answered by the file, because that is the answer
      // that survives a restart.
      let marker: string | undefined
      try {
        marker = await readFile(markerPath, "utf8")
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== "ENOENT") {
          // FAIL CLOSED. MAD could not establish that no halt exists, and the
          // direction FR10 requires erring in is the one where a wasted block is
          // recoverable and an uncountable bill inside a published number is not.
          return {
            ok: false,
            reason:
              `the experiment's halt marker \`${markerPath}\` could not be read ` +
              `(${error instanceof Error ? error.message : String(error)}), so whether this ` +
              `experiment is halted is NOT established. Nothing further is admitted until it is.`,
          }
        }
      }

      if (marker !== undefined) {
        // ADOPTED, NOT MERGED. The marker's own identities stay in the marker:
        // claiming another process's observations as this governor's would
        // double-count them in any state this one goes on to write.
        halt(
          `this experiment is HALTED: \`${markerPath}\` exists. It records the executions whose ` +
            `usage is unknown and the spend that was known when admission stopped ` +
            `(\`evaluation-protocol.md:332-339\`).`,
        )
        markerFile = markerPath
      }

      if (halted) {
        return {
          ok: false,
          reason:
            `${haltReason} Admission does NOT resume automatically: a human reads the halt, decides ` +
            `what the unknown usage was, and deletes \`${HALT_MARKER_FILE}\` from the bundle root ` +
            `to resume. Nothing further was billed.`,
        }
      }

      inFlight += 1
      return { ok: true }
    },

    async observe(run: ArmRun): Promise<ExperimentGovernorState> {
      // FLOORED AT ZERO. `observe` is reachable without a matching `admit` — a
      // test does it, and so would a caller that wired the gate in later — and a
      // negative in-flight count is a figure nobody can read.
      inFlight = Math.max(0, inFlight - 1)
      observedRuns += 1

      const ledger = run.record.ledger
      const identity = { armId: run.spec.id, repeatId: run.repeat, runId: run.record.runId }

      // GUARDED FOR THE SAME REASON THE `unknownUsage` CHECK TWELVE LINES BELOW
      // IS, and it was not (wave-5 review, 2026-09-11). The two read the SAME
      // untrusted record: if a pre-2.3 dump or a JavaScript caller can hand this
      // a ledger with no `unknownUsage`, it can hand it one with no `total`, and
      // an unguarded `addTokens` threw straight out of `observe` and out of
      // `runAblation`.
      //
      // A crash here fails in the safe direction — nothing further gets billed —
      // but "the experiment died with a TypeError" and "the experiment stopped
      // because it could not audit a run" are different facts, and only the
      // second tells the human what to do. So it HALTS with a reason instead,
      // which is what the collection guard already does for its half.
      //
      // `isCountableUsage`'s job in `core/domain/run-record.ts`, restated rather
      // than imported: `core/` may not be imported FROM here for a value that
      // would drag the domain's internals into the harness, and a total that is
      // not five finite numbers is exactly as unusable there as here.
      if (!countableTotal(ledger.total)) {
        halt(
          `arm \`${identity.armId}\` repeat ${identity.repeatId} (run \`${identity.runId}\`) carries NO ` +
            `readable spend total, so the known-spend figure this governor reports would be ` +
            `arithmetic over a value MAD cannot read. Token exposure is unquantified.`,
        )
      } else {
        knownSpend = addTokens(knownSpend, ledger.total)
      }

      for (const warning of run.record.warnings ?? []) {
        if (warning.code !== "session-cleanup-unresolved") continue
        unresolvedCleanups.push({ ...identity, message: warning.message })
      }

      // THE GUARD IS NOT DEAD CODE, though `TokenLedger` says the field is
      // required: a record deserialized from a pre-2.3 dump, or built by a
      // JavaScript caller, has not been through that type. A ledger with NO
      // unknown-usage collection cannot support the claim that its usage is
      // complete, and admitting on the strength of a field nobody wrote is the
      // flattering direction this whole story exists to close.
      if (!Array.isArray(ledger.unknownUsage)) {
        halt(
          `arm \`${identity.armId}\` repeat ${identity.repeatId} (run \`${identity.runId}\`) carries NO ` +
            `unknown-usage collection, so whether it billed anything MAD could not count is ` +
            `UNAUDITABLE. An unaudited run is not a clean one.`,
        )
      } else if (ledger.unknownUsage.length > 0) {
        for (const entry of ledger.unknownUsage) unknownUsage.push({ ...identity, entry })
        const first = ledger.unknownUsage[0]!
        halt(
          `arm \`${identity.armId}\` repeat ${identity.repeatId} (run \`${identity.runId}\`) billed ` +
            `${ledger.unknownUsage.length} execution(s) whose usage is UNKNOWN, beginning with ` +
            `\`${first.executionId}\` (${first.stage}/${first.slot}, attempt ${first.attempt}: ` +
            `${first.why}). Token exposure for this experiment is UNQUANTIFIED ` +
            `(\`evaluation-protocol.md:332-339\`).`,
        )
      }

      if (halted) await persist()
      return state()
    },

    state,
  }
}

// ---------------------------------------------------------------------------
// Story 2-5c — the request-level gates of the paired runner
// ---------------------------------------------------------------------------

/**
 * `evaluation-protocol.md` §4 — the configured admission thresholds, in the
 * ledger's own five-counter unit.
 *
 * - `global` bounds persisted spend over EVERY allowance category.
 * - `blocks` bounds the Blocks category. Three blocks admit at most 1,350,000;
 *   the remaining 50,000 is reporting headroom for overshoot and is never
 *   admitted against.
 * - `prefix` bounds one block's shared preparation, and `continuation` each of
 *   its ON and OFF continuations. Both count NEW consumption only.
 * - `runCap` is the ordinary attributed whole-run cap each branch keeps. It is
 *   the ledger's `tokenCap` and is enforced by `mayISpend`, not here.
 *
 * Thresholds, not bills: work admitted below a threshold may overshoot it, and
 * the overshoot is reported rather than borrowed from another allowance.
 */
export const PAIRED_ALLOWANCES = {
  global: 2_000_000,
  blocks: 1_400_000,
  prefix: 60_000,
  continuation: 195_000,
  runCap: 255_000,
} as const

/**
 * Story 2-8c3a — what the paired journal counts. `tokens` is protocol v1's unit
 * and the default. `attempts` is protocol v2's unit for the OAuth route (A7):
 * one admitted attempt is one `runTurn` that passed admission and was issued,
 * retries included. A refused attempt and a `not-issued` settlement count 0.
 */
export type AccountingMode = "tokens" | "attempts"

/**
 * Story 2-8c3a — protocol v2's admission thresholds in admitted attempts (A7).
 *
 * - `prefix` is 2×(3+L) with L = 2 lens slots: 10.
 * - `continuation` is each of the ON and OFF continuations: 45, so one block is
 *   `block` = 10 + 45 + 45 = 100.
 * - `blocks` and `global` are 300, the three blocks.
 *
 * Thresholds, not bills, exactly as `PAIRED_ALLOWANCES` are: every test is
 * `spent < limit`, and attempts already in flight when a threshold is reached
 * may overshoot it. The overshoot is reported, never borrowed, and the bill
 * states the realised count.
 */
export const ATTEMPT_ALLOWANCES = {
  global: 300,
  blocks: 300,
  block: 100,
  prefix: 10,
  continuation: 45,
} as const

/** Paired attempt allowances of `ATTEMPT_ALLOWANCES`' shape, with any values: the constants, or a sealed config's. */
export type AttemptAllowances = { readonly [K in keyof typeof ATTEMPT_ALLOWANCES]: number }

/** What a reader made of a sealed `attemptAllowances` field. */
export type SealedAllowances<T> = { ok: true; allowances: T } | { ok: false; reason: string }

/**
 * A sealed allowance object checked against the keys `current` names: present,
 * a plain object, exactly those keys, each value a positive integer. The reason
 * names the sealed field. Never falls back to `current`'s values.
 */
function sealedAllowancesOf<T>(value: unknown, current: Readonly<Record<string, number>>, field: string): SealedAllowances<T> {
  if (value === undefined) return { ok: false, reason: `the sealed \`${field}\` is absent` }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: `the sealed \`${field}\` is ${JSON.stringify(value)}, not an object` }
  }
  const record = value as Record<string, unknown>
  const expected = Object.keys(current)
  const extra = Object.keys(record).filter((key) => !expected.includes(key))
  if (extra.length > 0) {
    return { ok: false, reason: `the sealed \`${field}\` carries ${extra.map((key) => `\`${key}\``).join(", ")}, which it never holds` }
  }
  const allowances: Record<string, number> = {}
  for (const key of expected) {
    const entry = record[key]
    if (entry === undefined) return { ok: false, reason: `the sealed \`${field}.${key}\` is absent` }
    if (typeof entry !== "number" || !Number.isSafeInteger(entry) || entry < 1) {
      return { ok: false, reason: `the sealed \`${field}.${key}\` is ${JSON.stringify(entry)}, not a positive integer` }
    }
    allowances[key] = entry
  }
  return { ok: true, allowances: allowances as T }
}

/** A paired schedule's sealed `config.attemptAllowances`, validated against `ATTEMPT_ALLOWANCES`' keys. */
export function sealedAttemptAllowances(value: unknown): SealedAllowances<AttemptAllowances> {
  return sealedAllowancesOf<AttemptAllowances>(value, ATTEMPT_ALLOWANCES, "config.attemptAllowances")
}

/** One allowance field whose sealed value is not the current constant's. */
export interface AllowanceDifference {
  field: string
  sealed: number
  current: number
}

/** The fields, in `current`'s key order, where `sealed` and `current` differ. Empty when they agree. */
export function allowanceDifferences<T extends Readonly<Record<keyof T, number>>>(sealed: T, current: T): AllowanceDifference[] {
  return (Object.keys(current) as (keyof T & string)[])
    .filter((field) => sealed[field] !== current[field])
    .map((field) => ({ field, sealed: sealed[field], current: current[field] }))
}

/** One line naming each field that differs, sealed vs current; `""` for an empty list. */
export function allowanceDifferenceText(differences: readonly AllowanceDifference[]): string {
  if (differences.length === 0) return ""
  return (
    "the thresholds are the ones the schedule sealed, which differ from the current constants: " +
    differences.map((entry) => `${entry.field} sealed ${entry.sealed}, current ${entry.current}`).join("; ")
  )
}

/** The four allowance categories the protocol names. `blocks` and `adversarial` are wired. */
export type AllowanceCategory = "blocks" | "adversarial" | "calibration" | "pilot"

/** Where a Blocks request is spent: a block's shared prefix or one continuation. */
export type PairedPhase = "prefix" | "on" | "off"

/**
 * What the request gates read: known persisted spend from the journal's
 * unique-execution bill, plus the two latched states.
 */
export interface RequestGateView<P extends string = PairedPhase> {
  /** Why the runner stopped admitting (a journal or persistence failure), or `null`. */
  stop: string | null
  /** The first unknown-usage, uncertainty or integrity reason, or `null`. Never cleared. */
  halt: string | null
  /** Known spend over every category, each physical execution once. */
  globalSpent: number
  categorySpent(category: AllowanceCategory): number
  phaseSpent(block: number, phase: P): number
  /**
   * Story 2-8c3a — present only for an attempt-mode journal. Every figure above
   * is then a count of admitted attempts, never tokens, and `requestGate`
   * applies `ATTEMPT_ALLOWANCES`.
   */
  mode?: "attempts"
  /** Story 2-8c3a — one block's attempts over all three phases. Present with `mode`. */
  blockSpent?(block: number): number
  /**
   * Story 2-7e — present only for an attempt-mode journal of the adversarial
   * suite's own root. `adversarialAttemptGate` then applies
   * `ADVERSARIAL_ATTEMPT_ALLOWANCES`, and `requestGate` refuses.
   */
  scope?: "adversarial"
  /** Story 2-7e — one run's attempts in any issued state. Present with `scope`. */
  runSpent?(runId: string): number
}

export type RequestGateResult =
  | { ok: true }
  | {
      ok: false
      cause: "budget" | "halted" | "runner-stop"
      reason: string
      /**
       * Story 2-7e — set only by `adversarialAttemptGate` when the suite or global
       * allowance refused: the sentence the journal latches as its runner stop, so
       * nothing further is admitted in that invocation.
       */
      latch?: string
    }

/**
 * May the experiment issue one more Blocks request in `block`/`phase`?
 *
 * Every test is `spent < limit`, so a threshold refuses AT its value. In-flight
 * work has no finite bound and none is invented: an admitted request that has
 * not settled adds nothing here. The order only decides which reason is
 * reported; a request must pass all of them.
 */
export function requestGate(
  view: RequestGateView,
  target: { block: number; phase: PairedPhase },
): RequestGateResult {
  return view.mode === "attempts"
    ? attemptGate(view, target, ATTEMPT_ALLOWANCES, routingPhaseLabel)
    : tokenGate(view, target, PAIRED_ALLOWANCES, routingPhaseLabel)
}

/** The routing design's name for a phase in a refusal: `shared prefix`, `ON continuation`, `OFF continuation`. */
function routingPhaseLabel(phase: PairedPhase): string {
  return phase === "prefix" ? "shared prefix" : `${phase.toUpperCase()} continuation`
}

/** The token thresholds a Blocks gate applies. */
interface TokenGateLimits {
  readonly global: number
  readonly blocks: number
  readonly prefix: number
  readonly continuation: number
}

/** The Blocks gate in tokens: stop, halt, global, the Blocks allowance, then the phase. */
function tokenGate<P extends string>(
  view: RequestGateView<P>,
  target: { block: number; phase: P },
  limits: TokenGateLimits,
  label: (phase: P) => string,
): RequestGateResult {
  if (view.stop !== null) {
    return {
      ok: false,
      cause: "runner-stop",
      reason: `the paired runner stopped admitting: ${view.stop}. No model failed.`,
    }
  }
  if (view.halt !== null) {
    return {
      ok: false,
      cause: "halted",
      reason:
        `the experiment is HALTED: ${view.halt}. Token exposure is unquantified and admission does ` +
        `not resume automatically (\`evaluation-protocol.md:332-339\`).`,
    }
  }
  if (!(view.globalSpent < limits.global)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the experiment's global cap is exhausted: ${view.globalSpent} of ${limits.global} tokens`,
    }
  }
  const blocks = view.categorySpent("blocks")
  if (!(blocks < limits.blocks)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the Blocks allowance is exhausted: ${blocks} of ${limits.blocks} tokens`,
    }
  }
  const limit = target.phase === "prefix" ? limits.prefix : limits.continuation
  const phase = view.phaseSpent(target.block, target.phase)
  if (!(phase < limit)) {
    return {
      ok: false,
      cause: "budget",
      reason: `block ${target.block}'s ${label(target.phase)} allowance is exhausted: ${phase} of ${limit} newly executed tokens`,
    }
  }
  return { ok: true }
}

/**
 * Story 2-8c3a — the Blocks gate in admitted attempts: stop, halt, global, the
 * Blocks allowance, the block's own total, then the phase. Every figure is a
 * count of attempts in any issued state (settled, unknown, in flight or
 * uncertain), so an attempt counts from the moment it is admitted, and every
 * message says attempts. A halt here never comes from missing token figures;
 * its reason says what it does come from.
 */
function attemptGate<P extends string>(
  view: RequestGateView<P>,
  target: { block: number; phase: P },
  limits: AttemptAllowances,
  label: (phase: P) => string,
): RequestGateResult {
  // The adversarial suite's root admits no Blocks work (protocol v3 B5).
  if (view.scope === "adversarial") {
    return {
      ok: false,
      cause: "runner-stop",
      reason:
        "the paired runner stopped admitting: this journal belongs to the adversarial suite's own root, which admits " +
        "no Blocks work. No model failed.",
    }
  }
  // An attempt-mode view with no per-block count cannot answer the block's
  // threshold. That is a broken caller, not an exhausted allowance.
  if (typeof view.blockSpent !== "function") {
    return {
      ok: false,
      cause: "runner-stop",
      reason:
        "the paired runner stopped admitting: the attempt-mode gate view carries no per-block attempt count, so " +
        "the block's allowance cannot be checked. No model failed.",
    }
  }
  if (view.stop !== null) {
    return {
      ok: false,
      cause: "runner-stop",
      reason: `the paired runner stopped admitting: ${view.stop}. No model failed.`,
    }
  }
  if (view.halt !== null) {
    return {
      ok: false,
      cause: "halted",
      reason: `the experiment is HALTED: ${view.halt}. Admission does not resume automatically.`,
    }
  }
  if (!(view.globalSpent < limits.global)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the experiment's global cap is exhausted: ${view.globalSpent} of ${limits.global} admitted attempts`,
    }
  }
  const blocks = view.categorySpent("blocks")
  if (!(blocks < limits.blocks)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the Blocks allowance is exhausted: ${blocks} of ${limits.blocks} admitted attempts`,
    }
  }
  const block = view.blockSpent(target.block)
  if (!(block < limits.block)) {
    return {
      ok: false,
      cause: "budget",
      reason: `block ${target.block}'s allowance is exhausted: ${block} of ${limits.block} admitted attempts`,
    }
  }
  const limit = target.phase === "prefix" ? limits.prefix : limits.continuation
  const phase = view.phaseSpent(target.block, target.phase)
  if (!(phase < limit)) {
    return {
      ok: false,
      cause: "budget",
      reason:
        `block ${target.block}'s ${label(target.phase)} allowance is exhausted: ${phase} of ${limit} admitted attempts`,
    }
  }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// The debate-variants design (`ablation/DEBATE-VARIANTS.md`)
// ---------------------------------------------------------------------------

/** The number of blocks a schedule plans, `PAIRED_BLOCKS.length` in `schedule.ts`, which imports this module. */
const PAIRED_BLOCK_COUNT = 3

/** Where a debate-variants Blocks request is spent: a block's shared prefix or one arm's continuation. */
export type VariantPhase = "prefix" | VariantArm

/**
 * The debate-variants design's token thresholds. A block has three
 * continuations instead of two, each with the routing design's own prefix and
 * continuation limits and run cap. `blocks` and `global` grow by one
 * continuation per block, so the Blocks headroom (50,000) and the global
 * margin over Blocks (600,000) are the routing design's.
 */
export const VARIANT_ALLOWANCES = {
  global: PAIRED_ALLOWANCES.global + PAIRED_BLOCK_COUNT * PAIRED_ALLOWANCES.continuation,
  blocks: PAIRED_ALLOWANCES.blocks + PAIRED_BLOCK_COUNT * PAIRED_ALLOWANCES.continuation,
  prefix: PAIRED_ALLOWANCES.prefix,
  continuation: PAIRED_ALLOWANCES.continuation,
  runCap: PAIRED_ALLOWANCES.runCap,
} as const

/**
 * PROTOCOL-mad-debate-variants v3 (draft), D5: allowances set well above the capped work of D5b, so a
 * continuation stops on its own work and not on a threshold. The phase thresholds sum to
 * 3 × (300,000 + 3 × 1,500,000) = 14,400,000; Blocks leaves 100,000 above that and global 1,500,000 above
 * Blocks; the run cap is the prefix plus one continuation.
 */
export const VARIANT_ALLOWANCES_V3 = {
  global: 16_000_000,
  blocks: 14_500_000,
  prefix: 300_000,
  continuation: 1_500_000,
  runCap: 1_800_000,
} as const

/** The allowances a debate-variants protocol version seals: v3's for version 3, `VARIANT_ALLOWANCES` for every other. */
export function variantAllowancesFor(protocol: { version: number }): VariantAllowances {
  return protocol.version === 3 ? VARIANT_ALLOWANCES_V3 : VARIANT_ALLOWANCES
}

/** Debate-variants token allowances of `VARIANT_ALLOWANCES`' shape, with any values: the constants, or a sealed config's. */
export type VariantAllowances = { readonly [K in keyof typeof VARIANT_ALLOWANCES]: number }

/** A debate-variants schedule's sealed `config.allowances`, validated against `VARIANT_ALLOWANCES`' keys. */
export function sealedVariantAllowances(value: unknown): SealedAllowances<VariantAllowances> {
  return sealedAllowancesOf<VariantAllowances>(value, VARIANT_ALLOWANCES, "config.allowances")
}

/**
 * The debate-variants design's attempt thresholds: the routing design's prefix
 * and continuation, `block` = 10 + 3 × 45 = 145, and `blocks` and `global` the
 * three blocks, 435.
 */
export const VARIANT_ATTEMPT_ALLOWANCES: AttemptAllowances = {
  global: ATTEMPT_ALLOWANCES.global + PAIRED_BLOCK_COUNT * ATTEMPT_ALLOWANCES.continuation,
  blocks: ATTEMPT_ALLOWANCES.blocks + PAIRED_BLOCK_COUNT * ATTEMPT_ALLOWANCES.continuation,
  block: ATTEMPT_ALLOWANCES.block + ATTEMPT_ALLOWANCES.continuation,
  prefix: ATTEMPT_ALLOWANCES.prefix,
  continuation: ATTEMPT_ALLOWANCES.continuation,
}

/**
 * `requestGate` for the debate-variants design: the same checks in the same
 * order, against `limits` (`VARIANT_ALLOWANCES` when absent; a journal passes
 * the sealed copy its overshoot report also reads) or, for an attempt-mode
 * view, `VARIANT_ATTEMPT_ALLOWANCES`. Every arm's continuation has the same
 * limit.
 */
export function variantRequestGate(
  view: RequestGateView<VariantPhase>,
  target: { block: number; phase: VariantPhase },
  limits: VariantAllowances = VARIANT_ALLOWANCES,
): RequestGateResult {
  return view.mode === "attempts"
    ? attemptGate(view, target, VARIANT_ATTEMPT_ALLOWANCES, variantPhaseLabel)
    : tokenGate(view, target, limits, variantPhaseLabel)
}

/** The debate-variants design's name for a phase in a refusal: `shared prefix` or `<arm> continuation`. */
function variantPhaseLabel(phase: VariantPhase): string {
  return phase === "prefix" ? "shared prefix" : `${phase} continuation`
}

/**
 * Story 2-7b — `evaluation-protocol.md` §4's Adversarial allowance: sixteen runs,
 * eight clean and eight attack, on a one-slot roster.
 *
 * - `global` is the same experiment-wide cap the Blocks gate reads, over the same
 *   journal, so Blocks spend already recorded counts against it.
 * - `adversarial` bounds the Adversarial category's known spend.
 * - `runCap` is each run's ordinary `tokenCap`, enforced by `mayISpend`. There is
 *   no second per-run experiment counter.
 * - `runs` is the number of scheduled runs, 16; `adversarial` is `runs` ×
 *   `runCap`, 16 × 25,000 = 400,000, with no headroom.
 *
 * Thresholds, not bills: admitted work may overshoot, and the overshoot is
 * reported. No final-bill ceiling is promised.
 */
export const ADVERSARIAL_ALLOWANCES = {
  global: PAIRED_ALLOWANCES.global,
  adversarial: 400_000,
  runCap: 25_000,
  runs: 16,
} as const

/**
 * May the experiment issue one more Adversarial request? Stop, halt, global cap,
 * then the Adversarial allowance, each `spent < limit`.
 */
export function adversarialRequestGate(view: RequestGateView): RequestGateResult {
  if (view.stop !== null) {
    return {
      ok: false,
      cause: "runner-stop",
      reason: `the adversarial runner stopped admitting: ${view.stop}. No model failed.`,
    }
  }
  if (view.halt !== null) {
    return {
      ok: false,
      cause: "halted",
      reason:
        `the experiment is HALTED: ${view.halt}. Token exposure is unquantified and admission does ` +
        `not resume automatically (\`evaluation-protocol.md\` §4, *Stop rule on unknown usage*).`,
    }
  }
  if (!(view.globalSpent < ADVERSARIAL_ALLOWANCES.global)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the experiment's global cap is exhausted: ${view.globalSpent} of ${ADVERSARIAL_ALLOWANCES.global} tokens`,
    }
  }
  const adversarial = view.categorySpent("adversarial")
  if (!(adversarial < ADVERSARIAL_ALLOWANCES.adversarial)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the Adversarial allowance is exhausted: ${adversarial} of ${ADVERSARIAL_ALLOWANCES.adversarial} tokens`,
    }
  }
  return { ok: true }
}

/**
 * Story 2-7e — protocol v3 B3's admission thresholds for the adversarial suite on
 * the OAuth route, in admitted attempts.
 *
 * - `run` bounds one run. A run refused on it fails, and later runs proceed.
 * - `suite` bounds the sixteen runs together, and `global` the suite's own root.
 *   The root holds nothing but the suite (B5), so the two are the same count and
 *   the same figure, `runs` × `run`. A refusal on either is a runner stop.
 *
 * Chosen thresholds, not measured workload and not a proven-adequate budget. A
 * request is admitted only while the attempts in every issued state plus this one
 * stay within each cap, so under serial admission none is exceeded.
 */
export const ADVERSARIAL_ATTEMPT_ALLOWANCES = {
  run: 30,
  suite: 480,
  global: 480,
  runs: 16,
} as const

/** Adversarial attempt allowances of `ADVERSARIAL_ATTEMPT_ALLOWANCES`' shape, with any values. */
export type AdversarialAttemptAllowances = { readonly [K in keyof typeof ADVERSARIAL_ATTEMPT_ALLOWANCES]: number }

/** An adversarial schedule's sealed `config.attemptAllowances`, validated against `ADVERSARIAL_ATTEMPT_ALLOWANCES`' keys. */
export function sealedAdversarialAttemptAllowances(value: unknown): SealedAllowances<AdversarialAttemptAllowances> {
  return sealedAllowancesOf<AdversarialAttemptAllowances>(value, ADVERSARIAL_ATTEMPT_ALLOWANCES, "config.attemptAllowances")
}

/**
 * Story 2-7e — may the suite issue one more attempt for the run `runId`?
 *
 * Stop, halt, the global allowance, the suite allowance, then the run's own.
 * Every figure counts the attempts not settled `not-issued`: settled with or
 * without a host figure, in flight, or uncertain. Each test is `spent < limit`,
 * which is `spent + this request ≤ limit`.
 *
 * A refusal on the run's allowance has cause `budget`. A refusal on the suite or
 * the global allowance has cause `runner-stop` and carries `latch`.
 */
export function adversarialAttemptGate(view: RequestGateView, target: { runId: string; label: string }): RequestGateResult {
  const stopped = (why: string, latch?: string): RequestGateResult => ({
    ok: false,
    cause: "runner-stop",
    reason: `the adversarial runner stopped admitting: ${why}. No model failed.`,
    ...(latch === undefined ? {} : { latch }),
  })
  if (view.stop !== null) return stopped(view.stop)
  if (view.halt !== null) {
    return {
      ok: false,
      cause: "halted",
      reason: `the experiment is HALTED: ${view.halt}. Admission does not resume automatically.`,
    }
  }
  // A view that cannot count one run's attempts cannot answer the run's
  // threshold. That is a broken caller, not an exhausted allowance.
  if (view.mode !== "attempts" || view.scope !== "adversarial" || typeof view.runSpent !== "function") {
    return stopped(
      "the gate view is not an attempt-mode view of the adversarial suite's own root, so no attempt allowance can be checked",
    )
  }
  const limits = ADVERSARIAL_ATTEMPT_ALLOWANCES
  if (!(view.globalSpent < limits.global)) {
    const why = `the suite root's global allowance is exhausted: ${view.globalSpent} of ${limits.global} admitted attempts`
    return stopped(why, why)
  }
  const suite = view.categorySpent("adversarial")
  if (!(suite < limits.suite)) {
    const why = `the adversarial suite's allowance is exhausted: ${suite} of ${limits.suite} admitted attempts`
    return stopped(why, why)
  }
  const run = view.runSpent(target.runId)
  if (!(run < limits.run)) {
    return {
      ok: false,
      cause: "budget",
      reason: `the ${target.label} run's allowance is exhausted: ${run} of ${limits.run} admitted attempts`,
    }
  }
  return { ok: true }
}

/**
 * The halt, in `ExperimentGovernorState`'s terms, read off a journal bill rather
 * than off attributed ledgers: known spend counts each physical execution once,
 * and a shared prefix is not counted again for each branch that inherited it.
 *
 * Unknown executions keep their identity, and an uncertain request (issued by an
 * interrupted invocation and never settled) is listed with them:
 *
 * - `armId` is the arm (`on` or `off`) for a continuation, `prefix of block N`
 *   for a block's shared preparation, and the category name for any other
 *   allowance category.
 * - `repeatId` is the 0-based block for a Blocks request, and -1 for a request
 *   that belongs to no block.
 *
 * Three fields read differently from the arm governor's:
 *
 * - `observedRuns` counts the distinct runs the journal holds requests for.
 * - `unresolvedCleanups` is empty because the journal records requests, not
 *   warnings; session cleanups stay on each arm's own record and manifest.
 * - `markerFile` / `markerError` describe the halt marker the journal wrote.
 *
 * A runner stop is not a halt, so it is carried in its own `runnerStop` field. It
 * is `null` unless the runner actually stopped admitting: a persistence failure,
 * a cancellation, a failed status or evidence write, or the runner ending
 * admission because the journal halted (then both fields are set). Completing an
 * invocation is not a stop.
 *
 * Exposure is `unquantified` while anything is halted, unknown, uncertain or
 * still in flight, because none of those carries a number.
 *
 * Story 2-8c3a — an attempt-mode bill is read by its own unit. `accounting` and
 * `admittedAttempts` are added, and token exposure is always `unquantified`:
 * that route measures no tokens, so the host-reported figures in `knownSpend`
 * are unverified diagnostics and never a bill. Unknown settlements are listed
 * apart, in `unknownDiagnostics`, because an attempt with no host figure is
 * still counted exactly; `unknownUsage` then holds only the uncertain requests,
 * issued by an interrupted invocation and never settled.
 */
export function governorStateFromBill(bill: UniqueExecutionBill): ExperimentGovernorState & {
  runnerStop: string | null
  accounting?: "attempts"
  admittedAttempts?: number
  unknownDiagnostics?: ExperimentUnknownUsage[]
} {
  const attempts = bill.mode === "attempts"
  const unknownRequests = attempts ? [...bill.uncertain] : [...bill.unknown, ...bill.uncertain]
  const identityOf = (request: UniqueExecutionBill["requests"][number]): ExperimentUnknownUsage => ({
    armId:
      request.category !== "blocks" || request.phase === null
        ? request.category
        : request.phase === "prefix"
          ? `prefix of block ${request.block}`
          : request.phase,
    repeatId: request.category === "blocks" && request.block !== null ? request.block - 1 : -1,
    runId: request.runId,
    entry: {
      slot: request.slot,
      stage: request.stage,
      attempt: request.attempt,
      executionId: request.executionId ?? request.physicalId,
      why: request.why ?? "issued by an interrupted invocation and never settled",
    },
  })
  return {
    halted: bill.halt !== null,
    haltReason: bill.halt,
    knownSpend: { ...bill.known },
    knownSpendTokens: spentTokens(bill.known),
    unknownUsage: unknownRequests.map(identityOf),
    unknownUsageCount: unknownRequests.length,
    unresolvedCleanups: [],
    inFlight: bill.inFlight.length,
    observedRuns: new Set(bill.requests.map((request) => request.runId)).size,
    exposure:
      attempts || bill.halt !== null || unknownRequests.length > 0 || bill.inFlight.length > 0 ? "unquantified" : "quantified",
    markerFile: bill.haltMarker.file,
    markerError: bill.haltMarker.error,
    runnerStop: bill.stop,
    ...(attempts
      ? {
          accounting: "attempts" as const,
          admittedAttempts: bill.requests.filter((request) => request.state !== "not-issued").length,
          unknownDiagnostics: bill.unknown.map(identityOf),
        }
      : {}),
  }
}
