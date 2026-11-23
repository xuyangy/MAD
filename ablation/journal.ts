/**
 * Story 2-5c — the paired runner's durable request journal: one line per
 * admission, settlement and late usage report, at the bundle root.
 *
 * `evaluation-protocol.md` §4 bills each unique physical execution once, and a
 * forked branch's ledger carries its prefix, so no sum of run ledgers is that
 * bill. The journal is: every billable request is written as `issued` before it
 * may go out, settled with what it cost, and adjusted at most once by a late
 * report. `bill()` reads the result back by category, block and phase.
 *
 * ## Files
 *
 *   <root>/paired.lock            one active writer; created without overwrite
 *   <root>/paired-journal.jsonl   append-only, one JSON object per line
 *
 * ## Rules
 *
 * - **Serialized.** Admissions and every append run one at a time, in call
 *   order. A settlement or late report updates the in-memory state when it is
 *   received, so every later admission sees it before its own write completes.
 * - **Admission is durable first.** `admit` resolves `ok` only after its
 *   `issued` line was appended.
 * - **In flight is not unknown.** During an invocation, an issued request with no
 *   settlement is in flight and latches nothing. A journal opened with such a
 *   request finds it UNCERTAIN: its cost is unquantified, the halt latches, and
 *   nothing reopened from that journal is admitted.
 * - **The halt never clears.** An unknown settlement, an uncertain request or an
 *   integrity failure latches it. A late report that recovers an unknown adds its
 *   tokens to the known spend and leaves the halt in place.
 * - **Integrity failures are recorded, never resolved.** A conflicting repeat
 *   settlement, a late payload that disagrees with an earlier one for the same
 *   execution (in any batch), and one `executionId` bound to two requests each
 *   latch the halt and keep every payload visible.
 * - **A persistence failure stops the runner.** No admission follows it. It is
 *   never reported as a model's failure.
 *
 * ## Attempt mode (story 2-8c3a)
 *
 * `openJournal` takes the accounting mode, `tokens` by default. In `attempts`
 * mode a line is an admitted attempt, never a physical request, and every
 * `issued` line says so with `mode: "attempts"`. The gates count attempts in
 * every issued state against `ATTEMPT_ALLOWANCES`, and the bill's overshoot
 * report against the allowances `openJournal` was given (the constants by
 * default; see "The allowances" there); host-reported tokens are
 * kept on the bill as unverified diagnostics and reach no gate. An `unknown`
 * settlement latches nothing. The halt still latches, worded with
 * `ATTEMPT_MODE_STOP_PREFIX`, on an integrity failure, on an attempt in flight at
 * reopen, and on an attempt settled `abandoned` (it did not end within its
 * bound). There are no step lines. A file whose lines declare one mode does not
 * open in the other, and a file mixing the two does not open at all. A
 * token-mode line carries no `mode` field and no `abandoned` flag.
 *
 * ## Scope (story 2-7e)
 *
 * The mode says what a line counts; it does not say whose allowances apply. An
 * attempt-mode journal also has a scope, `paired` by default or `adversarial`:
 *
 * - `paired` is protocol v2's journal: the Blocks gate and `ATTEMPT_ALLOWANCES`.
 *   Its lines carry no `scope` field, and it refuses Adversarial work.
 * - `adversarial` is the journal of the adversarial suite's own root (protocol
 *   v3 B5): the gate is `adversarialAttemptGate` over
 *   `ADVERSARIAL_ATTEMPT_ALLOWANCES` (the overshoot report uses the allowances
 *   given, those constants by default), every `issued` line says
 *   `scope: "adversarial"` and belongs to the Adversarial category, and Blocks
 *   work is refused before anything is appended.
 *
 * The scope is durable on every `issued` line and validated on replay: a file
 * mixing scopes, a scoped line that is not an Adversarial attempt, and a file
 * opened in a scope other than its own are each refused.
 *
 * ## The debate-variants scope
 *
 * A token-mode journal is `paired` (the routing design, its lines carrying no
 * `scope` field) or `debate-variants` (`ablation/DEBATE-VARIANTS.md`): every
 * `issued` line of the latter, its shared prefix's included, says
 * `scope: "debate-variants"`. It holds only Blocks requests, in the phases
 * `prefix`, `baseline`, `references` and `open-questions`, and a paired journal
 * only `prefix`, `on` and `off`. A phase from the other scope is refused at
 * admission, before anything is appended, and on replay. Admission gates with
 * `variantRequestGate` against the same limits the overshoot report reads: the
 * sealed `VARIANT_ALLOWANCES` copy `openJournal` was given, or the constants.
 * Adversarial admission is refused. The scope exists only in token mode.
 *
 * AD-1: this tree may import from `core/`. Nothing under `core/` imports it.
 */

import { mkdir, open, readFile, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { spentTokens } from "../core/budget/ledger.ts"
import { addTokens, emptyTokenUsage, type TokenUsage } from "../core/domain/run-record.ts"
import type {
  AdmissionDecision,
  AdmissionRefusalCause,
  AdmissionRequest,
  AdmissionSettlement,
  AdmittedTurn,
  RequestAdmission,
  StepDecision,
  StepRetry,
} from "../core/ports/admission.ts"
import type { LateUsageReport, LateUsageReporter } from "../core/ports/late-usage.ts"
import {
  adversarialAttemptGate,
  adversarialRequestGate,
  ADVERSARIAL_ALLOWANCES,
  ADVERSARIAL_ATTEMPT_ALLOWANCES,
  ATTEMPT_ALLOWANCES,
  sealedAdversarialAttemptAllowances,
  sealedAttemptAllowances,
  type AdversarialAttemptAllowances,
  type AttemptAllowances,
  HALT_MARKER_FILE,
  PAIRED_ALLOWANCES,
  requestGate,
  sealedVariantAllowances,
  VARIANT_ALLOWANCES,
  variantRequestGate,
  type AccountingMode,
  type AllowanceCategory,
  type PairedPhase,
  type RequestGateResult,
  type RequestGateView,
  type VariantAllowances,
  type VariantPhase,
} from "./governor.ts"
import { PROTOCOL_V3_RESEND_STATUSES } from "./request-meter.ts"
import { VARIANT_ARMS, VARIANT_V3_TOOL_STEPS, variantProtocolRules } from "./variants.ts"
import type { RateLimitedMark } from "../core/ports/admission.ts"

export const JOURNAL_FILE = "paired-journal.jsonl"
export const LOCK_FILE = "paired.lock"

/** Whose allowances a journal applies: story 2-7e's two, and the debate-variants design's. See the module header. */
export type JournalScope = "paired" | "adversarial" | "debate-variants"

/** Where a Blocks request is spent: a routing phase, or a debate-variants phase. */
export type JournalPhase = PairedPhase | VariantPhase

/** The Blocks phases each scope admits and replays. The adversarial scope admits no Blocks work. */
const ROUTING_PHASES: readonly JournalPhase[] = ["prefix", "on", "off"]
const DESIGN_PHASES: readonly JournalPhase[] = ["prefix", ...VARIANT_ARMS]

/**
 * The allowances a journal's overshoot report is computed against. For an
 * attempt-mode journal: the paired shape for the paired scope, the adversarial
 * shape for the adversarial scope; admission uses the constants. For the
 * debate-variants scope, a token journal: `VARIANT_ALLOWANCES`' shape, and the
 * same copy is what admission gates against. A runner passes its sealed
 * schedule's; a caller with no schedule passes none, and the scope's constants
 * apply.
 */
export type JournalAllowances = AttemptAllowances | AdversarialAttemptAllowances | VariantAllowances

/**
 * The journal's own copy of `allowances`, or why they cannot be this journal's.
 * Absent allowances are no copy. Given allowances need `scope` named and,
 * unless it is the debate-variants scope, `mode` named as `attempts`, so they
 * are checked against the shape of the scope the file is replayed in. The copy
 * is the validated, frozen one: a caller that changes its own object later
 * changes nothing the journal gates or reports.
 */
function sealedJournalAllowances(
  mode: AccountingMode | undefined,
  scope: JournalScope | undefined,
  allowances: JournalAllowances | undefined,
): { ok: true; allowances: JournalAllowances | undefined } | { ok: false; reason: string } {
  if (allowances === undefined) return { ok: true, allowances: undefined }
  const copy = (checked: { ok: true; allowances: JournalAllowances } | { ok: false; reason: string }, what: string) =>
    checked.ok ? { ok: true as const, allowances: Object.freeze({ ...checked.allowances }) } : { ok: false as const, reason: `${what}: ${checked.reason}` }
  if (scope === "debate-variants") {
    if (mode !== undefined && mode !== "tokens") return { ok: false, reason: `debate-variants allowances were given to a journal read in ${mode} mode` }
    return copy(sealedVariantAllowances(allowances), "the allowances given are not the debate-variants scope's")
  }
  if (mode === undefined) return { ok: false, reason: "attempt allowances were given without the accounting mode named as attempts" }
  if (mode !== "attempts") return { ok: false, reason: `attempt allowances were given to a journal read in ${mode} mode, which counts no attempts` }
  if (scope === undefined) return { ok: false, reason: "attempt allowances were given without the scope named, so their shape cannot be checked against it" }
  return copy(
    scope === "adversarial" ? sealedAdversarialAttemptAllowances(allowances) : sealedAttemptAllowances(allowances),
    `the attempt allowances given are not the ${scope} scope's`,
  )
}

/** Why `scope`, when given, is not a journal scope, or `null`. */
function scopeValueProblem(scope: JournalScope | undefined): string | null {
  if (scope === undefined || scope === "paired" || scope === "adversarial" || scope === "debate-variants") return null
  return `the journal scope ${JSON.stringify(scope)} is neither paired, adversarial nor debate-variants`
}

// ---------------------------------------------------------------------------
// The lock
// ---------------------------------------------------------------------------

export interface HeldLock {
  file: string
  /** Removes the lock file. Resolves to a reason when that failed, else `null`. */
  release(): Promise<string | null>
}

export type LockOutcome = { ok: true; lock: HeldLock } | { ok: false; reason: string }

/** The calls `acquireLock` makes on the lock file's open handle. */
export interface LockHandle {
  writeFile(data: string, encoding: "utf8"): Promise<void>
  close(): Promise<void>
}

/**
 * The lock file operations `acquireLock` performs, as `node:fs/promises`'s
 * `open(file, "wx", 0o600)` and `unlink(file)`. A test replaces them to fail a
 * step; every caller outside the tests takes the default.
 */
export interface LockIo {
  open(file: string, flags: "wx", mode: number): Promise<LockHandle>
  unlink(file: string): Promise<void>
}

const NODE_LOCK_IO: LockIo = { open, unlink }

/**
 * Take the bundle root's single-writer lock.
 *
 * Created with `wx`, so an existing lock refuses and nothing is overwritten.
 * Every other I/O error refuses too: a writer that cannot establish it is alone
 * does not write. When the file was created but its contents could not be
 * written or closed, this call removes it, and a failed removal is reported
 * beside the first failure.
 */
export async function acquireLock(bundleRoot: string, at: string, io: LockIo = NODE_LOCK_IO): Promise<LockOutcome> {
  const root = resolve(bundleRoot)
  const file = join(root, LOCK_FILE)
  try {
    await mkdir(root, { recursive: true, mode: 0o700 })
  } catch (error) {
    return {
      ok: false,
      reason:
        `the lock \`${file}\` could not be created (${messageOf(error)}), so a single writer is not ` +
        `established and nothing was written.`,
    }
  }
  let handle: LockHandle
  try {
    handle = await io.open(file, "wx", 0o600)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return {
      ok: false,
      reason:
        code === "EEXIST"
          ? `another writer holds \`${file}\`. One writer per bundle root; nothing was written.`
          : `the lock \`${file}\` could not be created (${messageOf(error)}), so a single writer is not ` +
            `established and nothing was written.`,
    }
  }
  try {
    try {
      await handle.writeFile(`${JSON.stringify({ pid: process.pid, acquiredAt: at })}\n`, "utf8")
    } finally {
      await handle.close()
    }
  } catch (error) {
    // THIS CALL CREATED THE FILE, so it removes it: a lock left behind by a
    // writer that never held it would refuse every later writer.
    const cleanup = await io.unlink(file).then(
      () => "",
      (unlinkError: unknown) => `; the partial lock could not be removed either (${messageOf(unlinkError)})`,
    )
    return {
      ok: false,
      reason:
        `the lock \`${file}\` could not be written (${messageOf(error)})${cleanup}, so a single writer is not ` +
        `established and nothing was written.`,
    }
  }
  let released = false
  return {
    ok: true,
    lock: {
      file,
      async release() {
        if (released) return null
        try {
          await io.unlink(file)
          released = true
          return null
        } catch (error) {
          return `the lock \`${file}\` could not be removed: ${messageOf(error)}`
        }
      },
    },
  }
}

// ---------------------------------------------------------------------------
// Lines, and the state they replay into
// ---------------------------------------------------------------------------

export interface IssuedLine {
  type: "issued"
  physicalId: string
  category: AllowanceCategory
  /** 1-based block for the Blocks category; `null` for any other category. */
  block: number | null
  phase: JournalPhase | null
  stage: string
  slot: string
  attempt: number
  /** Story 2-8c2 — the physical request's place in its attempt, from 2; absent for the first. */
  step?: number
  runId: string
  /** Story 2-8c3a — present exactly in an attempt-mode journal: this line is an admitted attempt. */
  mode?: "attempts"
  /** Present exactly in the adversarial suite's journal (story 2-7e) and in a debate-variants journal. */
  scope?: "adversarial" | "debate-variants"
  /** Protocol v2 (D9): the physical id of the rate-limited request of the same attempt this step re-sends. */
  retryOf?: string
}

export interface SettledLine {
  type: "settled"
  physicalId: string
  settlement: AdmissionSettlement
}

export interface LateLine {
  type: "late"
  physicalId: string
  executionId: string
  tokens: TokenUsage
}

export type JournalLine = IssuedLine | SettledLine | LateLine

export type RequestState = "in-flight" | "usage" | "unknown" | "not-issued" | "uncertain"

/** One physical request, as the journal knows it. */
export interface BilledRequest {
  physicalId: string
  category: AllowanceCategory
  block: number | null
  phase: JournalPhase | null
  stage: string
  slot: string
  attempt: number
  step?: number
  runId: string
  /** Story 2-8c3a — carried from the `issued` line of an attempt-mode journal. */
  mode?: "attempts"
  /** Carried from the `issued` line of the adversarial suite's journal (story 2-7e) or a debate-variants journal. */
  scope?: "adversarial" | "debate-variants"
  state: RequestState
  /** The settled figure (`usage`). In an attempt-mode journal, a host-reported diagnostic. */
  tokens?: TokenUsage
  /** An `unknown` settlement's reason. */
  why?: string
  /** Story 2-8c3a — an attempt-mode `unknown` settlement for an attempt that did not end within its bound. */
  abandoned?: true
  executionId?: string
  /** The late figure that recovered an `unknown`. */
  late?: TokenUsage
  /**
   * Protocol v2 and v3 (D9): settled zero because the provider answered, before any response body, with a status
   * the journal's protocol re-sends (429 under v2, any of `PROTOCOL_V3_RESEND_STATUSES` under v3); the mark names it.
   */
  rateLimited?: RateLimitedMark
  /** Protocol v2 (D9): carried from the `issued` line of a step that re-sends a rate-limited request. */
  retryOf?: string
}

export interface IntegrityFailure {
  reason: string
  physicalId?: string
  executionId?: string
  payloads?: unknown[]
}

/** Known spend and counts for one allowance phase. */
export interface PhaseBill {
  category: AllowanceCategory
  block: number | null
  phase: JournalPhase | null
  tokens: TokenUsage
  requests: number
  unknown: number
  inFlight: number
}

/**
 * The unique-execution bill: each physical request once, whichever runs
 * inherited it.
 *
 * `known` is persisted usage plus recovered late figures. It is NOT the whole
 * cost while `unknown`, `uncertain` or `inFlight` is non-empty; those carry no
 * number, and no number is invented for them.
 */
export interface UniqueExecutionBill {
  requests: BilledRequest[]
  known: TokenUsage
  byCategory: Partial<Record<AllowanceCategory, TokenUsage>>
  byPhase: PhaseBill[]
  /** Settled `unknown`, including ones a late report later recovered. */
  unknown: BilledRequest[]
  /** Issued by an interrupted invocation and never settled. */
  uncertain: BilledRequest[]
  inFlight: BilledRequest[]
  integrity: IntegrityFailure[]
  halt: string | null
  stop: string | null
  /**
   * Late reports received and not yet applied. During an invocation these are
   * reports whose `executionId` no request carries yet; after completion, every
   * report held for `flush()`.
   */
  unappliedLate: LateUsageReport[]
  /**
   * Every admission this invocation refused, in order. Held in memory only: a
   * refused request issues nothing, so the journal file has no line for it. The
   * paired runner records the consequence durably in the slot status.
   */
  refused: RefusedAdmission[]
  /** Story 2-7b — every Adversarial admission this invocation refused, in order, held the same way. */
  refusedAdversarial: AdversarialRefusal[]
  /**
   * Known spend past each configured threshold. Admitted in-flight work may
   * overshoot a threshold; the overshoot is reported here and never borrowed from
   * another allowance. Zero means no overshoot.
   */
  overshoot: OvershootReport
  /** Where the halt marker was written for a latched halt, or why it could not be. */
  haltMarker: { file: string | null; error: string | null }
  /**
   * Story 2-7c — every operational quarantine reason, beside `halt` rather than
   * inside it.
   *
   * `halt` keeps the FIRST reason latched, so on a run where an unknown-usage
   * halt landed before an unresolved process, `halt` names the money and this
   * names the cleanup. Empty on every ordinary run.
   */
  operational: string[]
  /**
   * Story 2-8c3a — present only for an attempt-mode journal. `requests` and every
   * `PhaseBill.requests` are then admitted attempts; `known` and `byCategory` are
   * host-reported diagnostics, never a bill.
   */
  mode?: "attempts"
  /**
   * Present only for the adversarial suite's journal (story 2-7e) and a
   * debate-variants journal. `overshoot` then reads against that scope's allowances.
   */
  scope?: "adversarial" | "debate-variants"
}

/** One refused admission: where it would have been spent, and why it was not. */
export interface RefusedAdmission {
  block: number
  phase: JournalPhase
  /** Absent when the run had no id yet. */
  runId?: string
  stage: string
  slot: string
  attempt: number
  cause: AdmissionRefusalCause
  reason: string
}

/** Story 2-7b — one refused Adversarial admission. */
export interface AdversarialRefusal {
  /** Which run asked, in the runner's words (a case id and a side). */
  label: string
  /** Absent when the run had no id yet. */
  runId?: string
  stage: string
  slot: string
  attempt: number
  cause: AdmissionRefusalCause
  reason: string
}

export interface OvershootReport {
  global: { limit: number; spent: number; overshoot: number }
  blocks: { limit: number; spent: number; overshoot: number }
  /** Story 2-7b — the Adversarial allowance. */
  adversarial: { limit: number; spent: number; overshoot: number }
  /** One row per Blocks phase that holds any request. */
  phases: { block: number; phase: JournalPhase; limit: number; spent: number; overshoot: number }[]
  /** Story 2-8c3a — present only in attempt mode, where every figure above counts admitted attempts. */
  unit?: "attempts"
  /** Story 2-8c3a — attempt mode only: one row per block that holds any attempt, against its 100. */
  blockTotals?: { block: number; limit: number; spent: number; overshoot: number }[]
  /**
   * Story 2-7e — the adversarial suite's journal only: one row per run that holds
   * any request, in first-admission order, against the per-run allowance. `global`
   * and `adversarial` are then the root and the suite against theirs.
   */
  runTotals?: { runId: string; limit: number; spent: number; overshoot: number }[]
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    )
  }
  return value
}

const TOKEN_FIELDS = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const

function countable(tokens: unknown): tokens is TokenUsage {
  if (tokens === null || typeof tokens !== "object") return false
  return TOKEN_FIELDS.every((field) => {
    const n = (tokens as Record<string, unknown>)[field]
    return typeof n === "number" && Number.isFinite(n) && n >= 0
  })
}

function tokensOf(tokens: TokenUsage): TokenUsage {
  return {
    input: tokens.input,
    output: tokens.output,
    reasoning: tokens.reasoning,
    cacheRead: tokens.cacheRead,
    cacheWrite: tokens.cacheWrite,
  }
}

const UNCOUNTABLE_USAGE = "the settled usage figure was not five finite, non-negative numbers"

/**
 * A settlement in the one form the journal records, compares and replays.
 *
 * A stage passes a backend's figure through as it came, so a `usage` settlement
 * may carry tokens MAD cannot count. It becomes the `unknown` it is billed as
 * BEFORE it is compared or written: the line on disk is then one replay accepts,
 * and an identical repeat of the same malformed figure compares equal to it.
 * Reading a field may throw (a getter); the caller records that as a runner stop.
 */
function normalizedSettlement(settlement: AdmissionSettlement, mode: AccountingMode, rules: ResendRules | null = null): AdmissionSettlement {
  if (settlement === null || typeof settlement !== "object") {
    return { kind: "unknown", why: "the settlement was not an object" }
  }
  if (settlement.kind === "usage" && settlement.rateLimited !== undefined) {
    // Protocol v2 and v3 (D9): a pre-body status the protocol re-sends is a known zero
    // only in a journal opened to accept it; anywhere else it is the unknown protocol
    // v1 bills it as.
    if (rules === null) return { kind: "unknown", why: RATE_LIMITED_UNKNOWN }
    const status = settlement.rateLimited?.status
    if (typeof status !== "number" || !rules.statuses.includes(status)) {
      return { kind: "unknown", why: `a settlement was marked with HTTP ${String(status)}, which protocol v${rules.protocol} does not settle as a known zero` }
    }
    if (!countable(settlement.tokens) || !isZero(tokensOf(settlement.tokens))) {
      return { kind: "unknown", why: "a rate-limited settlement carried a figure other than zero" }
    }
    return { kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status } }
  }
  if (settlement.kind === "usage") {
    return countable(settlement.tokens)
      ? { kind: "usage", tokens: tokensOf(settlement.tokens) }
      : { kind: "unknown", why: UNCOUNTABLE_USAGE }
  }
  if (settlement.kind === "not-issued") return { kind: "not-issued" }
  if (settlement.kind === "unknown") {
    const { why, executionId, abandoned } = settlement
    return {
      kind: "unknown",
      why: typeof why === "string" ? why : "the unknown settlement carried no reason",
      ...(typeof executionId === "string" ? { executionId } : {}),
      // Token mode ignores the flag, so its lines stay as they were.
      ...(mode === "attempts" && abandoned === true ? { abandoned: true as const } : {}),
    }
  }
  return { kind: "unknown", why: "the settlement named no recognised outcome" }
}

/** What protocol v1 bills a 429 as, and what a rate-limited settlement reads as outside a journal opened to accept it. */
export const RATE_LIMITED_UNKNOWN = "the provider answered HTTP 429, which carries no usage figure"

function isZero(tokens: TokenUsage): boolean {
  return tokens.input === 0 && tokens.output === 0 && tokens.reasoning === 0 && tokens.cacheRead === 0 && tokens.cacheWrite === 0
}

const ADMISSION_STAGES: readonly string[] = ["discover", "debate", "judge"]

/** Why an admission request could not be journaled as given, or `null`. */
function requestProblem(request: AdmissionRequest): string | null {
  if (request === null || typeof request !== "object") return "the request was not an object"
  if (!ADMISSION_STAGES.includes(request.stage)) return `its stage ${JSON.stringify(request.stage)} is not discover, debate or judge`
  if (typeof request.slot !== "string" || request.slot.length === 0) return "it names no slot"
  if (!isWhole(request.attempt, 1)) return `its attempt ${JSON.stringify(request.attempt)} is not a whole number from 1`
  if (request.step !== undefined && !isWhole(request.step, 2)) return `its step ${JSON.stringify(request.step)} is not a whole number from 2`
  return null
}

/**
 * The journal's state machine. Replaying the file and running an invocation
 * apply the same transitions, so what a later `flush()` reads back agrees with
 * what the invocation held in memory.
 */
class JournalState {
  constructor(
    readonly mode: AccountingMode = "tokens",
    readonly scope: JournalScope = "paired",
    /** The attempt allowances the overshoot report is computed against; the scope's constants when absent. */
    readonly allowances?: JournalAllowances,
    /**
     * The re-send rules the journal was opened under, or `null` when it accepts none. In token mode their
     * `unknownsToHalt` is how many requests settled unknown latch the halt: the first, except under protocol
     * v3, where the third does (D9, containment).
     */
    readonly rules: ResendRules | null = null,
  ) {}

  /** Token mode: how many requests have settled unknown, counted as they settle (replay included). */
  unknowns = 0

  readonly requests = new Map<string, BilledRequest>()
  readonly byExecution = new Map<string, string>()
  readonly integrity: IntegrityFailure[] = []
  halt: string | null = null
  stop: string | null = null
  /**
   * Story 2-7c — every operational quarantine reason, in order.
   *
   * ADDITIVE AND SEPARATE FROM `halt`. `latch` keeps the FIRST reason, so an
   * accounting halt that arrived earlier would otherwise swallow the fact that a
   * process or a file operation is also unaccounted for — and those two need
   * different recovery steps. Nothing here is ever cleared, and nothing here
   * touches the bill.
   */
  readonly operational: string[] = []
  haltMarker: { file: string | null; error: string | null } = { file: null, error: null }

  latch(reason: string): void {
    this.halt ??= reason
  }

  fail(failure: IntegrityFailure): void {
    this.integrity.push(failure)
    const reason = `integrity failure: ${failure.reason}`
    this.latch(this.mode === "attempts" ? attemptModeStopReason(reason) : reason)
  }

  apply(line: JournalLine): void {
    if (line.type === "issued") {
      if (this.requests.has(line.physicalId)) {
        this.fail({ reason: `request \`${line.physicalId}\` was issued twice`, physicalId: line.physicalId })
        return
      }
      // Only the issued line's own fields are carried: a settlement's marks, such as
      // \`rateLimited\`, come from a validated settlement and never from an issued line.
      this.requests.set(line.physicalId, { ...issuedFields(line), state: "in-flight" })
      return
    }
    const request = this.requests.get(line.physicalId)
    if (request === undefined) {
      this.fail({ reason: `a ${line.type} line names \`${line.physicalId}\`, which was never issued`, physicalId: line.physicalId })
      return
    }
    if (line.type === "settled") this.settle(request, line.settlement)
    else this.late(request, line.executionId, line.tokens)
  }

  private settle(request: BilledRequest, settlement: AdmissionSettlement): void {
    if (request.state !== "in-flight" && request.state !== "uncertain") {
      const previous = this.settlementOf(request)
      if (!sameJson(previous, settlement)) {
        this.fail({
          reason: `request \`${request.physicalId}\` was settled twice with different outcomes`,
          physicalId: request.physicalId,
          payloads: [previous, settlement],
        })
      }
      return
    }
    if (settlement.kind === "usage" && countable(settlement.tokens)) {
      request.state = "usage"
      request.tokens = tokensOf(settlement.tokens)
      if (settlement.rateLimited !== undefined) request.rateLimited = { status: settlement.rateLimited.status }
      return
    }
    if (settlement.kind === "not-issued") {
      request.state = "not-issued"
      return
    }
    request.state = "unknown"
    request.why = settlement.kind === "unknown" ? settlement.why : UNCOUNTABLE_USAGE
    if (this.mode === "attempts") {
      // The attempt is counted either way, so a missing figure is a diagnostic.
      // An attempt that did not end within its bound may still be held open, and
      // that stops the run.
      if (settlement.kind === "unknown" && settlement.abandoned === true) {
        request.abandoned = true
        this.latch(
          attemptModeStopReason(
            `attempt \`${request.physicalId}\` (block ${request.block ?? "-"} ${request.phase ?? request.category}, ` +
              `${request.stage}/${request.slot} attempt ${request.attempt}) did not end within its bound, so its request ` +
              `may still be held open: ${request.why}`,
          ),
        )
      }
    } else {
      this.unknowns += 1
      const bound = this.rules?.unknownsToHalt ?? 1
      // Protocol v3 (D9, containment): below the bound an unknown fails only the work it
      // belongs to, which the runner settles; the bound-th one latches the halt.
      if (this.unknowns >= bound) {
        this.latch(
          `request \`${request.physicalId}\` (block ${request.block ?? "-"} ${request.phase ?? request.category}, ` +
            `${request.stage}/${request.slot} attempt ${request.attempt}) billed an UNKNOWN amount: ${request.why}` +
            (bound === 1 ? "" : `; it is request number ${this.unknowns} the journal settled unknown, and protocol v${this.rules!.protocol} halts at ${bound}`),
        )
      }
    }
    if (settlement.kind === "unknown" && settlement.executionId !== undefined) {
      const bound = this.byExecution.get(settlement.executionId)
      if (bound !== undefined && bound !== request.physicalId) {
        this.fail({
          reason: `execution id \`${settlement.executionId}\` is bound to both \`${bound}\` and \`${request.physicalId}\``,
          physicalId: request.physicalId,
          executionId: settlement.executionId,
        })
        return
      }
      request.executionId = settlement.executionId
      this.byExecution.set(settlement.executionId, request.physicalId)
    }
  }

  private late(request: BilledRequest, executionId: string, tokens: TokenUsage): void {
    if (request.executionId !== executionId || request.state !== "unknown") {
      this.fail({
        reason: `a late report for \`${executionId}\` names request \`${request.physicalId}\`, which carries no such unknown`,
        physicalId: request.physicalId,
        executionId,
      })
      return
    }
    if (request.late !== undefined) {
      if (!sameJson(request.late, tokens)) {
        this.fail({
          reason: `execution \`${executionId}\` was reported late with two different token payloads`,
          physicalId: request.physicalId,
          executionId,
          payloads: [request.late, tokens],
        })
      }
      return
    }
    request.late = tokensOf(tokens)
  }

  settlementOf(request: BilledRequest): AdmissionSettlement | undefined {
    switch (request.state) {
      case "usage":
        return request.rateLimited !== undefined
          ? { kind: "usage", tokens: request.tokens!, rateLimited: { status: request.rateLimited.status } }
          : { kind: "usage", tokens: request.tokens! }
      case "not-issued":
        return { kind: "not-issued" }
      case "unknown":
        return {
          kind: "unknown",
          why: request.why!,
          ...(request.executionId === undefined ? {} : { executionId: request.executionId }),
          ...(request.abandoned === true ? { abandoned: true as const } : {}),
        }
      default:
        return undefined
    }
  }

  /** Every in-flight request becomes uncertain. Used when a journal is reopened. */
  interrupt(): void {
    const uncertain = [...this.requests.values()].filter((request) => request.state === "in-flight")
    for (const request of uncertain) request.state = "uncertain"
    if (uncertain.length === 0) return
    if (this.mode === "attempts") {
      this.latch(
        attemptModeStopReason(
          `${uncertain.length} attempt(s) were issued by an earlier invocation and never settled, beginning with ` +
            `\`${uncertain[0]!.physicalId}\`; each is counted, and whether it ended is not established`,
        ),
      )
      return
    }
    this.latch(
      `${uncertain.length} request(s) were issued by an earlier invocation and never settled, beginning with ` +
        `\`${uncertain[0]!.physicalId}\`; their cost is uncertain and unquantified`,
    )
  }

  knownOf(request: BilledRequest): TokenUsage | undefined {
    if (request.state === "usage") return request.tokens
    if (request.state === "unknown") return request.late
    return undefined
  }

  /** The debate-variants token limits admission and the overshoot report both read: the sealed copy, or the constants. */
  variantLimits(): VariantAllowances {
    return (this.allowances as VariantAllowances | undefined) ?? VARIANT_ALLOWANCES
  }

  view(): RequestGateView<JournalPhase> {
    const view: RequestGateView<JournalPhase> = {
      stop: this.stop,
      halt: this.halt,
      globalSpent: this.spentWhere(() => true),
      categorySpent: (category) => this.spentWhere((request) => request.category === category),
      phaseSpent: (block, phase) =>
        this.spentWhere((request) => request.category === "blocks" && request.block === block && request.phase === phase),
    }
    if (this.mode !== "attempts") return view
    if (this.scope === "adversarial") {
      return {
        ...view,
        mode: "attempts",
        scope: "adversarial",
        runSpent: (runId) => this.spentWhere((request) => request.category === "adversarial" && request.runId === runId),
      }
    }
    return {
      ...view,
      mode: "attempts",
      blockSpent: (block) => this.spentWhere((request) => request.category === "blocks" && request.block === block),
    }
  }

  /**
   * Known token spend, or in attempt mode the count of attempts in every issued
   * state (settled, unknown, in flight, uncertain). A `not-issued` attempt counts
   * 0 in both.
   */
  private spentWhere(match: (request: BilledRequest) => boolean): number {
    let total = 0
    for (const request of this.requests.values()) {
      if (!match(request)) continue
      if (this.mode === "attempts") {
        if (request.state !== "not-issued") total += 1
        continue
      }
      const known = this.knownOf(request)
      if (known !== undefined) total += spentTokens(known)
    }
    return total
  }

  bill(
    unappliedLate: readonly LateUsageReport[],
    refused: readonly RefusedAdmission[] = [],
    refusedAdversarial: readonly AdversarialRefusal[] = [],
  ): UniqueExecutionBill {
    const requests = [...this.requests.values()].map((request) => structuredClone(request))
    let known = emptyTokenUsage()
    const byCategory: Partial<Record<AllowanceCategory, TokenUsage>> = {}
    const phases = new Map<string, PhaseBill>()
    for (const request of this.requests.values()) {
      const key = `${request.category}\0${request.block}\0${request.phase}`
      let phase = phases.get(key)
      if (phase === undefined) {
        phase = {
          category: request.category,
          block: request.block,
          phase: request.phase,
          tokens: emptyTokenUsage(),
          requests: 0,
          unknown: 0,
          inFlight: 0,
        }
        phases.set(key, phase)
      }
      if (request.state !== "not-issued") phase.requests += 1
      if (request.state === "unknown" || request.state === "uncertain") phase.unknown += 1
      if (request.state === "in-flight") phase.inFlight += 1
      const figure = this.knownOf(request)
      if (figure === undefined) continue
      known = addTokens(known, figure)
      byCategory[request.category] = addTokens(byCategory[request.category] ?? emptyTokenUsage(), figure)
      phase.tokens = addTokens(phase.tokens, figure)
    }
    return {
      requests,
      known,
      byCategory,
      byPhase: [...phases.values()],
      unknown: requests.filter((request) => request.state === "unknown"),
      uncertain: requests.filter((request) => request.state === "uncertain"),
      inFlight: requests.filter((request) => request.state === "in-flight"),
      integrity: this.integrity.map((failure) => structuredClone(failure)),
      halt: this.halt,
      stop: this.stop,
      unappliedLate: unappliedLate.map((report) => structuredClone(report)),
      refused: refused.map((refusal) => ({ ...refusal })),
      refusedAdversarial: refusedAdversarial.map((refusal) => ({ ...refusal })),
      overshoot:
        this.mode !== "attempts"
          ? overshootOf(
              known,
              byCategory.blocks,
              byCategory.adversarial,
              [...phases.values()],
              this.scope === "debate-variants" ? this.variantLimits() : PAIRED_ALLOWANCES,
            )
          : this.scope === "adversarial"
            ? adversarialAttemptOvershootOf(requests, (this.allowances as AdversarialAttemptAllowances | undefined) ?? ADVERSARIAL_ATTEMPT_ALLOWANCES)
            : attemptOvershootOf([...phases.values()], (this.allowances as AttemptAllowances | undefined) ?? ATTEMPT_ALLOWANCES),
      haltMarker: { ...this.haltMarker },
      operational: [...this.operational],
      ...(this.mode === "attempts" ? { mode: "attempts" as const } : {}),
      ...(this.mode === "attempts" && this.scope === "adversarial" ? { scope: "adversarial" as const } : {}),
      ...(this.scope === "debate-variants" ? { scope: "debate-variants" as const } : {}),
    }
  }
}

const CATEGORIES: readonly AllowanceCategory[] = ["blocks", "adversarial", "calibration", "pilot"]
const PHASES: readonly (JournalPhase | null)[] = [...ROUTING_PHASES, ...VARIANT_ARMS, null]

/** The token report against `limits`: the routing constants, or a debate-variants journal's limits. */
function overshootOf(
  known: TokenUsage,
  blocks: TokenUsage | undefined,
  adversarial: TokenUsage | undefined,
  phases: readonly PhaseBill[],
  limits: { readonly global: number; readonly blocks: number; readonly prefix: number; readonly continuation: number },
): OvershootReport {
  const row = (limit: number, spent: number) => ({ limit, spent, overshoot: Math.max(0, spent - limit) })
  return {
    global: row(limits.global, spentTokens(known)),
    blocks: row(limits.blocks, blocks === undefined ? 0 : spentTokens(blocks)),
    adversarial: row(ADVERSARIAL_ALLOWANCES.adversarial, adversarial === undefined ? 0 : spentTokens(adversarial)),
    phases: phases
      .filter((phase) => phase.category === "blocks" && phase.block !== null && phase.phase !== null)
      .map((phase) => ({
        block: phase.block!,
        phase: phase.phase!,
        ...row(phase.phase === "prefix" ? limits.prefix : limits.continuation, spentTokens(phase.tokens)),
      })),
  }
}

/**
 * Story 2-8c3a — the same report in admitted attempts, from each phase's count,
 * for a paired attempt-mode journal, against `limits`. The Adversarial row is 0
 * of 0: that journal admits nothing there.
 */
function attemptOvershootOf(phases: readonly PhaseBill[], limits: AttemptAllowances): OvershootReport {
  const row = (limit: number, spent: number) => ({ limit, spent, overshoot: Math.max(0, spent - limit) })
  const count = (match: (phase: PhaseBill) => boolean) =>
    phases.filter(match).reduce((total, phase) => total + phase.requests, 0)
  const blockPhases = phases.filter((phase) => phase.category === "blocks" && phase.block !== null && phase.phase !== null)
  const blocks = [...new Set(blockPhases.map((phase) => phase.block!))].sort((a, b) => a - b)
  return {
    global: row(limits.global, count(() => true)),
    blocks: row(limits.blocks, count((phase) => phase.category === "blocks")),
    adversarial: row(0, count((phase) => phase.category === "adversarial")),
    phases: blockPhases.map((phase) => ({
      block: phase.block!,
      phase: phase.phase!,
      ...row(phase.phase === "prefix" ? limits.prefix : limits.continuation, phase.requests),
    })),
    unit: "attempts",
    blockTotals: blocks.map((block) => ({
      block,
      ...row(limits.block, count((phase) => phase.category === "blocks" && phase.block === block)),
    })),
  }
}

/**
 * Story 2-7e — the report for the adversarial suite's journal, in admitted
 * attempts: the root and the suite against `limits`, and one row per run. An
 * attempt counts in every state but `not-issued`. The Blocks row is 0 of 0: this
 * journal admits nothing there.
 */
function adversarialAttemptOvershootOf(requests: readonly BilledRequest[], limits: AdversarialAttemptAllowances): OvershootReport {
  const row = (limit: number, spent: number) => ({ limit, spent, overshoot: Math.max(0, spent - limit) })
  const issued = requests.filter((request) => request.state !== "not-issued")
  const runs = new Map<string, number>()
  for (const request of requests) {
    if (request.category !== "adversarial") continue
    runs.set(request.runId, (runs.get(request.runId) ?? 0) + (request.state === "not-issued" ? 0 : 1))
  }
  return {
    global: row(limits.global, issued.length),
    blocks: row(0, issued.filter((request) => request.category === "blocks").length),
    adversarial: row(limits.suite, issued.filter((request) => request.category === "adversarial").length),
    phases: [],
    unit: "attempts",
    runTotals: [...runs].map(([runId, spent]) => ({ runId, ...row(limits.run, spent) })),
  }
}

function isWhole(value: unknown, least: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= least
}

/**
 * A journal line, validated field by field. A line that fails is not replayed
 * and the journal refuses to open: a journal MAD cannot read is not evidence
 * that nothing was spent.
 */
export function isJournalLine(value: unknown): value is JournalLine {
  return isLine(value)
}

function isLine(value: unknown): value is JournalLine {
  if (value === null || typeof value !== "object") return false
  const line = value as Record<string, unknown>
  if (typeof line.physicalId !== "string" || line.physicalId.length === 0) return false
  if (line.type === "issued") {
    if (!CATEGORIES.includes(line.category as AllowanceCategory)) return false
    if (!PHASES.includes(line.phase as JournalPhase | null)) return false
    const blocks = line.category === "blocks"
    // A Blocks request always names its block and phase. Another category has no
    // phase, and may name a block.
    if (blocks ? !isWhole(line.block, 1) || line.phase === null : !(line.block === null || isWhole(line.block, 1)) || line.phase !== null) {
      return false
    }
    return (
      typeof line.stage === "string" &&
      typeof line.slot === "string" &&
      line.slot.length > 0 &&
      isWhole(line.attempt, 1) &&
      (line.step === undefined || isWhole(line.step, 2)) &&
      typeof line.runId === "string" &&
      line.runId.length > 0 &&
      (line.mode === undefined || line.mode === "attempts") &&
      (line.scope === undefined || line.scope === "adversarial" || line.scope === "debate-variants") &&
      (line.retryOf === undefined || (typeof line.retryOf === "string" && line.retryOf.length > 0 && line.step !== undefined))
    )
  }
  if (line.type === "settled") {
    const settlement = line.settlement as Record<string, unknown> | null
    if (settlement === null || typeof settlement !== "object") return false
    if (settlement.kind === "usage") {
      if (settlement.rateLimited === undefined) return countable(settlement.tokens)
      const mark = settlement.rateLimited as Record<string, unknown> | null
      return (
        mark !== null &&
        typeof mark === "object" &&
        isWhole(mark.status, 100) &&
        Object.keys(mark).length === 1 &&
        countable(settlement.tokens) &&
        isZero(tokensOf(settlement.tokens as TokenUsage))
      )
    }
    if (settlement.kind === "unknown") {
      return (
        typeof settlement.why === "string" &&
        (settlement.executionId === undefined || typeof settlement.executionId === "string") &&
        (settlement.abandoned === undefined || settlement.abandoned === true)
      )
    }
    return settlement.kind === "not-issued"
  }
  if (line.type === "late") return typeof line.executionId === "string" && countable(line.tokens)
  return false
}

type Replayed = { ok: true; state: JournalState; existed: boolean } | { ok: false; reason: string }

/** Why a journal of `scope` cannot be read in `mode`, or `null`: the adversarial suite counts attempts, a debate-variants journal tokens. */
function scopeModeProblem(file: string, scope: JournalScope, mode: AccountingMode): string | null {
  if (scope === "adversarial" && mode !== "attempts") {
    return `integrity failure: the journal \`${file}\` is scoped to the adversarial suite, which counts attempts, and it is read in ${mode} mode`
  }
  if (scope === "debate-variants" && mode !== "tokens") {
    return `integrity failure: the journal \`${file}\` is scoped to the debate-variants design, which counts tokens, and it is read in ${mode} mode`
  }
  return null
}

/**
 * Read and replay a journal file. An absent file is an empty journal.
 *
 * Story 2-8c3a — every line is validated before any is replayed, and the file's
 * mode is read from its `issued` lines: all declaring `mode: "attempts"` is an
 * attempt-mode file, none declaring it a token-mode one. A file mixing the two is
 * refused, and so is a file whose lines declare a mode other than `mode` when
 * `mode` is given. With `mode` absent the file's own mode is used (tokens for a
 * file with no `issued` line). An attempt-mode file holds no step line, and a
 * token-mode file no `abandoned` settlement.
 *
 * Story 2-7e — the file's scope is read the same way: all `issued` lines
 * declaring `scope: "adversarial"` is the adversarial suite's journal, none
 * declaring it a paired one: a paired line carries no `scope` field at all. A file mixing the two is refused, and so are a scoped file that is
 * not attempt-mode, a scoped line outside the Adversarial category, and a file
 * whose scope is not `scope` when `scope` is given. With `scope` absent the
 * file's own is used (paired for a file with no `issued` line).
 */
async function replayFile(file: string, mode?: AccountingMode, scope?: JournalScope, allowances?: JournalAllowances, rules: ResendRules | null = null): Promise<Replayed> {
  let text: string
  try {
    text = await readFile(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // An absent file has no lines to say what it counts, so each scope is
      // held to the rule \`openJournal\` applies: the adversarial suite counts
      // attempts, a debate-variants journal tokens.
      const problem = scopeModeProblem(file, scope ?? "paired", mode ?? "tokens")
      if (problem !== null) return { ok: false, reason: problem }
      return { ok: true, state: new JournalState(mode, scope, allowances, rules), existed: false }
    }
    return { ok: false, reason: `the journal \`${file}\` could not be read: ${messageOf(error)}` }
  }
  const rows = text.split("\n").filter((row) => row.length > 0)
  const lines: JournalLine[] = []
  for (const [position, row] of rows.entries()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row)
    } catch {
      return { ok: false, reason: `line ${position + 1} of the journal \`${file}\` is not JSON` }
    }
    if (!isLine(parsed)) return { ok: false, reason: `line ${position + 1} of the journal \`${file}\` is not a valid journal line` }
    lines.push(parsed)
  }
  const issued = lines.filter((line): line is IssuedLine => line.type === "issued")
  const declared = issued.filter((line) => line.mode === "attempts").length
  if (declared > 0 && declared < issued.length) {
    return {
      ok: false,
      reason:
        `integrity failure: the journal \`${file}\` mixes accounting modes (${declared} issued line(s) declare ` +
        `attempts and ${issued.length - declared} declare none), so it is read in neither`,
    }
  }
  const fileMode: AccountingMode | null = issued.length === 0 ? null : declared > 0 ? "attempts" : "tokens"
  if (mode !== undefined && fileMode !== null && fileMode !== mode) {
    return {
      ok: false,
      reason: `integrity failure: the journal \`${file}\` records ${fileMode}, and it was opened in ${mode} mode`,
    }
  }
  const replayMode = mode ?? fileMode ?? "tokens"
  const declaredScopes = [...new Set(issued.map((line) => line.scope ?? "paired"))]
  if (declaredScopes.length > 1) {
    const counted = (name: string) => issued.filter((line) => (line.scope ?? "paired") === name).length
    if (declaredScopes.length === 2 && declaredScopes.includes("paired") && declaredScopes.includes("adversarial")) {
      return {
        ok: false,
        reason:
          `integrity failure: the journal \`${file}\` mixes scopes (${counted("adversarial")} issued line(s) declare the adversarial ` +
          `suite and ${counted("paired")} declare none), so it is read in neither`,
      }
    }
    const counts = declaredScopes.map((name) => `${counted(name)} ${name}`)
    return {
      ok: false,
      reason:
        `integrity failure: the journal \`${file}\` mixes scopes (issued lines: ${counts.join(", ")}; a paired line ` +
        "declares none), so it is read in none",
    }
  }
  const fileScope: JournalScope | null = issued.length === 0 ? null : (declaredScopes[0] as JournalScope)
  if (scope !== undefined && fileScope !== null && fileScope !== scope) {
    return {
      ok: false,
      reason: `integrity failure: the journal \`${file}\` records the ${fileScope} scope, and it was opened in the ${scope} scope`,
    }
  }
  const replayScope = scope ?? fileScope ?? "paired"
  const modeProblem = scopeModeProblem(file, replayScope, replayMode)
  if (modeProblem !== null) return { ok: false, reason: modeProblem }
  if (replayScope === "adversarial") {
    const foreign = lines.findIndex((line) => line.type === "issued" && line.category !== "adversarial")
    if (foreign >= 0) {
      return {
        ok: false,
        reason:
          `integrity failure: line ${foreign + 1} of the journal \`${file}\` is a ` +
          `${(lines[foreign] as IssuedLine).category} request, which the adversarial suite's journal never holds`,
      }
    }
  }
  // Each scope's Blocks lines name only its own phases, and a debate-variants
  // journal holds nothing but Blocks requests.
  const phases = replayScope === "debate-variants" ? DESIGN_PHASES : ROUTING_PHASES
  const misplaced = lines.findIndex(
    (line) =>
      line.type === "issued" &&
      ((replayScope === "debate-variants" && line.category !== "blocks") ||
        (line.category === "blocks" && !phases.includes(line.phase!))),
  )
  if (misplaced >= 0) {
    const line = lines[misplaced] as IssuedLine
    return {
      ok: false,
      reason:
        `integrity failure: line ${misplaced + 1} of the journal \`${file}\` is a ${line.category} request` +
        `${line.phase === null ? "" : ` in phase ${line.phase}`}, which a ${replayScope} journal never holds`,
    }
  }
  for (const [position, line] of lines.entries()) {
    const rateLimitLine = (line.type === "issued" && line.retryOf !== undefined) || (line.type === "settled" && line.settlement.kind === "usage" && line.settlement.rateLimited !== undefined)
    if (rateLimitLine && replayScope !== "debate-variants") {
      return { ok: false, reason: `line ${position + 1} of the journal \`${file}\` records a rate-limit retry, which only a debate-variants journal holds` }
    }
    if (rateLimitLine && rules === null) {
      return {
        ok: false,
        reason: `line ${position + 1} of the journal \`${file}\` records a rate-limit retry (protocol v2, D9), and the journal was read without accepting them`,
      }
    }
    if (rules !== null && line.type === "settled" && line.settlement.kind === "usage" && line.settlement.rateLimited !== undefined && !rules.statuses.includes(line.settlement.rateLimited.status)) {
      return {
        ok: false,
        reason: `line ${position + 1} of the journal \`${file}\` settles a request as a known zero for HTTP ${line.settlement.rateLimited.status}, which protocol v${rules.protocol} does not`,
      }
    }
    if (replayMode === "attempts" && line.type === "issued" && line.step !== undefined) {
      return { ok: false, reason: `line ${position + 1} of the journal \`${file}\` is a step line, which an attempt-mode journal never holds` }
    }
    if (replayMode === "tokens" && line.type === "settled" && line.settlement.kind === "unknown" && line.settlement.abandoned !== undefined) {
      return { ok: false, reason: `line ${position + 1} of the journal \`${file}\` carries \`abandoned\`, which a token-mode journal never holds` }
    }
  }
  const lineage = retryLineageProblem(lines, rules ?? V2_RESEND_RULES)
  if (lineage !== null) return { ok: false, reason: `integrity failure: the journal \`${file}\` ${lineage}` }
  const state = new JournalState(replayMode, replayScope, allowances, rules)
  for (const line of lines) state.apply(line)
  return { ok: true, state, existed: true }
}

/** Protocol v2 (D9): the most re-sends that follow one rate-limited request. */
export const MAX_RATE_LIMIT_RESENDS = 3

/** Protocol v3 (D9): the most re-sends that follow one request settled with a listed pre-body status. */
export const MAX_V3_RESENDS = 5

/** Protocol v3 (D9, containment): the request settled unknown that latches a debate-variants journal's halt. */
export const V3_UNKNOWNS_TO_HALT = 3

/** The D9 rules a journal opened to accept re-sends holds its requests to. */
export interface ResendRules {
  readonly protocol: 2 | 3
  /** The pre-body statuses a request may be settled a known zero for, and re-sent. */
  readonly statuses: readonly number[]
  /** The most re-sends one chain holds. */
  readonly maxResends: number
  /** Whether the chain's last allowed re-send, settled with a listed status, stays a known zero (v3) or is unknown (v2). */
  readonly lastStaysKnown: boolean
  /** The request settled unknown that latches the halt, counted across the journal. */
  readonly unknownsToHalt: number
  /**
   * Protocol v3 (D5b): the most tool steps one attempt forwards after its first request. A re-send (`retryOf`) is
   * not a tool step. Absent, no step cap applies.
   */
  readonly toolSteps?: number
}

const V2_RESEND_RULES: ResendRules = Object.freeze({ protocol: 2, statuses: Object.freeze([429]), maxResends: MAX_RATE_LIMIT_RESENDS, lastStaysKnown: false, unknownsToHalt: 1 })

const V3_RESEND_RULES: ResendRules = Object.freeze({
  protocol: 3,
  statuses: PROTOCOL_V3_RESEND_STATUSES,
  maxResends: MAX_V3_RESENDS,
  lastStaysKnown: true,
  unknownsToHalt: V3_UNKNOWNS_TO_HALT,
  toolSteps: VARIANT_V3_TOOL_STEPS,
})

/** The rules a policy opens a journal under, or `null` for one that accepts no re-send. */
function resendRulesOf(policy: JournalPolicy): ResendRules | null {
  if (policy.rateLimitRetry !== true) return null
  return policy.protocolV3 === true ? V3_RESEND_RULES : V2_RESEND_RULES
}

/** Why a policy cannot open a journal of this scope, or `null`. */
function policyProblem(policy: JournalPolicy, scope: JournalScope | undefined): string | null {
  if (policy.protocolV3 === true && policy.rateLimitRetry !== true) return "a protocol v3 journal policy must also accept rate-limit retries"
  if (policy.rateLimitRetry === true && scope !== "debate-variants") return "only a debate-variants journal accepts rate-limit retries"
  return null
}

/**
 * The journal policy a debate-variants schedule's sealed protocol sets: none for version 1, version 2's
 * re-sends of a 429, and version 3's re-sends of every listed status with containment.
 */
export function variantJournalPolicy(protocol: { version: number }): JournalPolicy {
  const resend = variantProtocolRules(protocol).resend
  if (resend === "v3") return { rateLimitRetry: true, protocolV3: true }
  if (resend === "v2") return { rateLimitRetry: true }
  return {}
}

/** The fields of an issued line a billed request carries, and no others. */
function issuedFields(line: IssuedLine): Omit<BilledRequest, "state"> {
  return {
    physicalId: line.physicalId,
    category: line.category,
    block: line.block,
    phase: line.phase,
    stage: line.stage,
    slot: line.slot,
    attempt: line.attempt,
    ...(line.step === undefined ? {} : { step: line.step }),
    runId: line.runId,
    ...(line.mode === undefined ? {} : { mode: line.mode }),
    ...(line.scope === undefined ? {} : { scope: line.scope }),
    ...(line.retryOf === undefined ? {} : { retryOf: line.retryOf }),
  }
}

/** Protocol v2 (D9): how many re-sends deep a request is, counted along its \`retryOf\` links; 0 for a request that re-sends nothing. */
function resendDepth(requests: ReadonlyMap<string, { retryOf?: string }>, physicalId: string, max: number): number {
  let depth = 0
  for (let at = requests.get(physicalId)?.retryOf; at !== undefined && depth <= max; at = requests.get(at)?.retryOf) depth += 1
  return depth
}

/**
 * Why the journal's rate-limit retries do not form valid chains, or `null`. A
 * step marked `retryOf` must follow, in the file, the issued line of its parent
 * and that parent's `rateLimited` settlement; the parent must be a request of the
 * same attempt (run, category, block, phase, stage, slot and attempt); no parent
 * has two re-sends; no chain holds more than the rules' `maxResends`; and, under
 * protocol v2, the last re-send a chain allows never settles rate-limited, because
 * a 429 to it is settled `unknown` (under v3 it stays a known zero). Under rules
 * with `toolSteps` (v3, D5b), no attempt issues more tool steps than that.
 */
function retryLineageProblem(lines: readonly JournalLine[], rules: ResendRules): string | null {
  const issued = new Map<string, { line: IssuedLine; depth: number }>()
  /** Protocol v3 (D5b): the tool steps (step lines that re-send nothing) issued per attempt. */
  const toolSteps = new Map<string, number>()
  const rateLimited = new Set<string>()
  const resent = new Set<string>()
  for (const [position, line] of lines.entries()) {
    if (line.type === "settled") {
      if (line.settlement.kind === "usage" && line.settlement.rateLimited !== undefined) {
        const depth = issued.get(line.physicalId)?.depth ?? 0
        if (depth >= rules.maxResends && !rules.lastStaysKnown) {
          return `line ${position + 1} settles \`${line.physicalId}\`, re-send number ${depth}, rate-limited, and protocol v${rules.protocol} settles a 429 to it \`unknown\``
        }
        rateLimited.add(line.physicalId)
      }
      continue
    }
    if (line.type !== "issued") continue
    if (rules.toolSteps !== undefined && line.step !== undefined && line.retryOf === undefined) {
      const key = JSON.stringify([line.runId, line.category, line.block, line.phase, line.stage, line.slot, line.attempt])
      const count = (toolSteps.get(key) ?? 0) + 1
      if (count > rules.toolSteps) {
        return `line ${position + 1} issues tool step ${count} of an attempt, past the ${rules.toolSteps} protocol v${rules.protocol} forwards in one attempt`
      }
      toolSteps.set(key, count)
    }
    let depth = 0
    if (line.retryOf !== undefined) {
      const parent = issued.get(line.retryOf)
      const at = `line ${position + 1} re-sends \`${line.retryOf}\``
      if (parent === undefined) return `${at}, which no earlier line issued`
      const same = (["runId", "category", "block", "phase", "stage", "slot", "attempt"] as const).every((key) => parent.line[key] === line[key])
      if (!same) return `${at}, a request of another attempt`
      if (!rateLimited.has(line.retryOf)) return `${at}, which had not settled rate-limited`
      if (resent.has(line.retryOf)) return `${at}, which an earlier line already re-sent`
      depth = parent.depth + 1
      if (depth > rules.maxResends) return `${at}, its re-send number ${depth}, past the ${rules.maxResends} protocol v${rules.protocol} allows`
      resent.add(line.retryOf)
    }
    issued.set(line.physicalId, { line, depth })
  }
  return null
}

export type PersistedReplay =
  | { ok: true; mode: AccountingMode; scope: JournalScope; existed: boolean; bill: UniqueExecutionBill }
  | { ok: false; reason: string }

/**
 * Story 2-8c3a — a persisted journal, replayed by the rules `openJournal` uses,
 * for a reader. Nothing is appended and no lock is taken. An `issued` line with
 * no settlement reads UNCERTAIN, exactly as on reopen. `mode` and `scope`, when
 * given, must be the file's own, and a `scope` that is not a journal scope
 * refuses whatever the file holds. `allowances`, when given, are the ones the
 * bill's overshoot report uses (see `JournalAllowances`); they need `scope`
 * named, `mode` named as `attempts` unless the scope is debate-variants, and
 * the shape of that scope. The replay uses a validated copy.
 */
export async function replayPersistedJournal(
  file: string,
  mode?: AccountingMode,
  scope?: JournalScope,
  allowances?: JournalAllowances,
  policy: JournalPolicy = {},
): Promise<PersistedReplay> {
  const scopeProblem = scopeValueProblem(scope)
  if (scopeProblem !== null) return { ok: false, reason: scopeProblem }
  if (policy.protocolV3 === true && policy.rateLimitRetry !== true) return { ok: false, reason: policyProblem(policy, scope)! }
  if (policy.rateLimitRetry === true && scope !== "debate-variants") {
    return { ok: false, reason: "only a debate-variants journal is read accepting rate-limit retries, and it was read in another scope" }
  }
  const sealed = sealedJournalAllowances(mode, scope, allowances)
  if (!sealed.ok) return { ok: false, reason: sealed.reason }
  const replayed = await replayFile(file, mode, scope, sealed.allowances, resendRulesOf(policy))
  if (!replayed.ok) return replayed
  replayed.state.interrupt()
  return {
    ok: true,
    mode: replayed.state.mode,
    scope: replayed.state.scope,
    existed: replayed.existed,
    bill: replayed.state.bill([]),
  }
}

// ---------------------------------------------------------------------------
// The open journal
// ---------------------------------------------------------------------------

/** Which Blocks allowance a stage's requests are admitted against, and for which run. */
export interface AdmissionBinding {
  block: number
  /** A phase of the journal's own scope; any other refuses and stops the runner. */
  phase: JournalPhase
  /**
   * The run the requests belong to, read at admission time, because a prefix
   * mints its run id inside `prepareReview`. `undefined` means no run id exists
   * yet: the request is refused as a runner stop and never journaled.
   */
  runId: () => string | undefined
}

/**
 * How the journal appends a line. Injected for tests; the default appends and
 * syncs the file. It may reject before or after the bytes reached the file, and
 * the journal treats both alike (see `openJournal`).
 */
export interface JournalIo {
  appendLine(file: string, line: JournalLine): Promise<void>
}

const FILE_IO: JournalIo = { appendLine }

export interface FlushOutcome {
  /** True when every held report and settlement was persisted or classified. */
  ok: boolean
  /** Late reports and settlements appended to the journal. */
  persisted: number
  /** Held reports or settlements that disagree with a persisted payload. Recorded as integrity failures. */
  conflicts: IntegrityFailure[]
  /** Held reports no request in the journal carries. Kept, and offered again by the next `flush()`. */
  unmatched: LateUsageReport[]
  /** Why nothing, or not everything, could be persisted. Unpersisted items are kept for a later `flush()`. */
  failed: string | null
}

/**
 * The retained reconciliation handle a completed run returns.
 *
 * The run's completion ends admission, not the life of its late reporter: a
 * provider may still answer. A report, or a settlement, that arrives after
 * completion is held in memory until the caller calls `flush()`, which takes
 * the lock again, reads the journal's execution mappings and payloads back from
 * disk, appends, and releases. No report writes through a released lock. The
 * halt stays latched.
 *
 * Call \`flush()\` after every invocation: besides the reports \`held()\` lists, it
 * appends settlements that arrived after close and lines held back by a failed
 * append, which \`held()\` does not list. With nothing to write it does nothing.
 */
export interface ReconciliationHandle {
  flush(): Promise<FlushOutcome>
  /** Reports received and not yet persisted or classified. */
  held(): LateUsageReport[]
  bill(): UniqueExecutionBill
}

/**
 * Story 2-7b — the run an Adversarial request belongs to. The request is
 * journaled with `category: "adversarial"`, `block: null` and `phase: null`; the
 * run id is what ties it to its case and side.
 */
export interface AdversarialAdmissionBinding {
  /** The case and side, for a refusal or a stop reason. */
  label: string
  /** Read at admission time; `undefined` refuses as a runner stop. */
  runId: () => string | undefined
}

export interface PairedJournal {
  admission(binding: AdmissionBinding): RequestAdmission
  /**
   * Story 2-7b — admission against the Adversarial gate: stop, halt, the global
   * cap over every category, then the Adversarial allowance. The halt marker at
   * the root is read again before each request, so a halt written there by
   * another writer refuses the next request.
   *
   * Story 2-7e — in the adversarial suite's attempt-mode journal the gate is
   * `adversarialAttemptGate`. The run id is read once inside the queue, before the
   * gate, counted against that run's allowance and written on the `issued` line;
   * an id that is missing, empty, unreadable or different when read again stops
   * the runner and appends nothing. A refusal on the suite or global allowance
   * latches the runner stop. A paired attempt-mode journal refuses every
   * Adversarial admission as a runner stop.
   */
  adversarialAdmission(binding: AdversarialAdmissionBinding): RequestAdmission
  /**
   * A non-throwing reporter for a backend. Each report goes to `sink` (the run's
   * own late-usage sink, which `continueReview` drains) and, as a separate copy,
   * to the journal.
   */
  reporter(sink?: LateUsageReporter): LateUsageReporter
  /** Stop admitting. The reason is reported as a runner stop, never as a model failure. */
  stopAdmitting(reason: string): void
  /**
   * Story 2-7c — AN OPERATIONAL HALT, LATCHED FROM OUTSIDE THE ACCOUNTING.
   *
   * Every other halt in this file comes from money: a request that billed an
   * unknown amount, a request issued and never settled, an integrity failure.
   * This one comes from the machine — a process MAD launched and cannot confirm
   * it terminated, or a file operation whose physical effect is unconfirmed.
   *
   * IT IS WORDED SO IT IS NOT READ AS UNKNOWN SPEND. The halt marker's file name
   * (`unknown-usage-halt.json`) and every reader sentence around it were written
   * for the accounting case, so a reason landing in them without a prefix would
   * tell the next person money is unaccounted for when it is not. Nothing here
   * touches the bill: no request is manufactured, no usage is simulated, and
   * `bill()` reports exactly what it would have reported anyway.
   *
   * IT IS SYNCHRONOUS AND IT IS TOTAL. Admission stops the moment it returns,
   * which is what lets a caller latch before the next model request rather than
   * at the end of a run. Persisting the marker is queued behind it and may fail
   * on its own; the stop, the latch and the lock retention do not depend on that
   * write succeeding.
   *
   * IT ALSO RETAINS THE LOCK. `close()` will not release it afterwards — see
   * there.
   */
  haltOperationally(reason: string): void
  /**
   * Story 2-7e — latch a halt for an attempt that may still be held open, from
   * outside a settlement: a cancellation that arrived while an attempt was in
   * flight, or issued work the runner found unsettled.
   *
   * Worded with `ATTEMPT_MODE_STOP_PREFIX` in attempt mode and with
   * `OPERATIONAL_HALT_PREFIX` otherwise, so it is never read as unknown spend. It
   * writes the halt marker, touches no request, and releases the lock on
   * `close()` as an ordinary halt does.
   */
  haltAttempts(reason: string): void
  bill(): UniqueExecutionBill
  /** Wait for every queued append. */
  settled(): Promise<void>
  /**
   * End the invocation: stop admitting, wait for the queue, release the lock and
   * return the reconciliation handle. Does not wait on any provider.
   *
   * AFTER `haltOperationally` THE LOCK IS KEPT rather than released, and
   * `lockRetained` says so. A quarantined bundle has a process or a file
   * operation nobody can account for, and the lock is the one thing that stops a
   * second writer appending beside it. Recovery is manual: nothing here clears
   * the halt, and `ReconciliationHandle.flush()` will not be able to take the
   * lock it needs while this invocation holds it, which is the intended
   * consequence rather than a defect.
   */
  close(): Promise<{
    handle: ReconciliationHandle
    releaseError: string | null
    lockRetained: boolean
  }>
}

/**
 * The words that stop an operational halt being READ as unaccounted money —
 * without claiming the opposite either.
 *
 * IT MAKES NO CLAIM ABOUT SPEND, and the earlier wording ("no spend is
 * unaccounted for") did, which was a lie waiting to happen: a run can have an
 * unknown-usage halt AND an unresolved process at the same time, in either
 * order, and a prefix asserting the accounting was clean would then be false in
 * the one place a reader trusts it. What this says is only what it knows — that
 * THIS reason is about cleanup — and it leaves the accounting to the bill, which
 * is the thing that actually knows.
 *
 * Exported so the runner, the reader and the tests name it once. The halt marker
 * is `unknown-usage-halt.json`, and a reason that said nothing would be read
 * under that file name as a statement about spend.
 */
export const OPERATIONAL_HALT_PREFIX =
  "OPERATIONAL HALT (operational cleanup is unresolved; this reason alone makes no claim about spend — " +
  "read the bill for that): "

/**
 * The reason, worded once.
 *
 * IDEMPOTENT, because a caller needs the same sentence in more than one place: a
 * runner puts it on its own local stop and in its slot statuses as well as
 * handing it to `haltOperationally`, and two spellings of one halt is exactly
 * the drift the prefix exists to prevent.
 */
export function operationalHaltReason(reason: string): string {
  return reason.startsWith(OPERATIONAL_HALT_PREFIX) ? reason : `${OPERATIONAL_HALT_PREFIX}${reason}`
}

/**
 * Story 2-8c3a — the words on every halt an attempt-mode journal latches.
 *
 * In that mode the attempt count is exact and no token figure is measured, so
 * no attempt-mode stop is about unknown spend. The halt marker is still
 * `unknown-usage-halt.json`, and a reason written under that name without this
 * prefix would be read as unaccounted money.
 */
export const ATTEMPT_MODE_STOP_PREFIX =
  "ATTEMPT-MODE STOP (the admitted-attempt count is exact; token spend is not measured in this mode, and this " +
  "reason makes no claim about it): "

/** An attempt-mode stop reason, worded once. Idempotent, like `operationalHaltReason`. */
export function attemptModeStopReason(reason: string): string {
  return reason.startsWith(ATTEMPT_MODE_STOP_PREFIX) ? reason : `${ATTEMPT_MODE_STOP_PREFIX}${reason}`
}

export type JournalOpened = { ok: true; journal: PairedJournal } | { ok: false; reason: string }

/**
 * How a journal treats a provider's HTTP 429 (PROTOCOL-mad-debate-variants v2,
 * D9). Absent, a 429 is the unknown it has always been, and the halt latches.
 * With `rateLimitRetry`, a debate-variants journal records a pre-body 429 as a
 * known zero marked `rateLimited`, and admits a step that re-sends it, marked
 * `retryOf`, against the same allowances as any step.
 *
 * With `protocolV3` as well (PROTOCOL-mad-debate-variants v3, D9), every status
 * of `PROTOCOL_V3_RESEND_STATUSES` is such a known zero, marked with its status;
 * a chain holds up to `MAX_V3_RESENDS` re-sends and its last request stays a
 * known zero; and only the `V3_UNKNOWNS_TO_HALT`-th request settled unknown
 * latches the halt; and an attempt forwards at most `VARIANT_V3_TOOL_STEPS` tool
 * steps (D5b), a further one refused with the cause `step-cap`, re-sends not
 * counted. `protocolV3` without `rateLimitRetry` is refused.
 * `variantJournalPolicy` gives the policy a schedule's sealed protocol sets.
 */
export interface JournalPolicy {
  rateLimitRetry?: true
  protocolV3?: true
}

/**
 * Open the journal under a lock the caller already holds.
 *
 * Existing lines are replayed first: spend from every category counts toward
 * the global cap, and any request an earlier invocation issued and never
 * settled is uncertain and latches the halt. A halt marker already at the bundle
 * root (`HALT_MARKER_FILE`, written by this journal or by the arm governor)
 * latches the halt too. When this journal latches a halt it writes that marker,
 * so the arm governor on the same root refuses as well.
 *
 * ## A failed append
 *
 * An append can fail before its bytes reach the file or after (a failed sync),
 * and possibly with a partial line. So once one fails, nothing more is appended
 * during the invocation: a line appended after a torn tail would corrupt the
 * journal. The runner stops, and every settlement or late line from then on is
 * kept in memory, in order, for `flush()`. `flush()` replays the file first,
 * skips a line already there with the same payload, and refuses a journal it
 * cannot replay rather than appending to it or truncating it.
 *
 * ## The mode
 *
 * `mode` is the accounting mode (story 2-8c3a), `tokens` when absent. A file
 * whose lines declare another mode, or mix the two, refuses to open.
 *
 * ## The scope
 *
 * `scope` is whose allowances apply (story 2-7e), `paired` when absent. The
 * adversarial scope exists only in attempt mode. A file whose lines declare
 * another scope, or mix the two, refuses to open.
 *
 * ## The allowances
 *
 * `allowances` are the allowances the bill's overshoot report is computed
 * against: the runner's sealed schedule's, or the scope's constants when
 * absent. They must have the scope's shape. The paired and adversarial scopes
 * take attempt allowances, in attempt mode only, and their gates admit against
 * the constants whatever is given; schedule load refuses a sealed config that
 * differs from them. The debate-variants scope takes token allowances, and its
 * gate admits against the same copy the report reads. The journal keeps its
 * own validated copy, taken when it opens, for the replay, the gates, the bill
 * and every later `flush()`.
 */
export async function openJournal(
  bundleRoot: string,
  lock: HeldLock,
  now: () => string,
  io: JournalIo = FILE_IO,
  mode: AccountingMode = "tokens",
  scope: JournalScope = "paired",
  allowances?: JournalAllowances,
  policy: JournalPolicy = {},
): Promise<JournalOpened> {
  const root = resolve(bundleRoot)
  const file = join(root, JOURNAL_FILE)
  const markerPath = join(root, HALT_MARKER_FILE)
  const scopeProblem = scopeValueProblem(scope)
  if (scopeProblem !== null) return { ok: false, reason: scopeProblem }
  if (scope === "adversarial" && mode !== "attempts") {
    return { ok: false, reason: `the adversarial suite's journal counts attempts, and it was opened in ${mode} mode` }
  }
  if (scope === "debate-variants" && mode !== "tokens") {
    return { ok: false, reason: `a debate-variants journal counts tokens, and it was opened in ${mode} mode` }
  }
  if (policy.protocolV3 === true && policy.rateLimitRetry !== true) return { ok: false, reason: policyProblem(policy, scope)! }
  if (policy.rateLimitRetry === true && scope !== "debate-variants") {
    return { ok: false, reason: `only a debate-variants journal accepts rate-limit retries, and it was opened in the ${scope} scope` }
  }
  const rules = resendRulesOf(policy)
  // The journal's own copy, taken before the first await and used by the
  // replay, the gates, the bill and every later flush.
  const sealed = sealedJournalAllowances(mode, scope, allowances)
  if (!sealed.ok) return { ok: false, reason: sealed.reason }
  const limits = sealed.allowances
  const replayed = await replayFile(file, mode, scope, limits, rules)
  if (!replayed.ok) return { ok: false, reason: replayed.reason }
  const state = replayed.state
  state.interrupt()
  try {
    await readFile(markerPath)
    state.latch(`the halt marker \`${markerPath}\` exists`)
    state.haltMarker = { file: markerPath, error: null }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      state.latch(`whether the halt marker \`${markerPath}\` exists could not be established (${messageOf(error)})`)
    }
  }

  let fileExists = replayed.existed
  let sequence = 0
  let queue: Promise<void> = Promise.resolve()
  let closed = false
  let heldLock: HeldLock | null = lock
  /** Story 2-7c — set by `haltOperationally`, and never cleared by this module. */
  let retainLock = false
  let markerQueued = state.haltMarker.file !== null
  /** Reports whose `executionId` is not bound yet, in arrival order. */
  let pending: LateUsageReport[] = []
  /** Reports received after close, for `flush()`. */
  let held: LateUsageReport[] = []
  /**
   * Settlement and late lines not on disk, in the order they were applied: every
   * line received after close, and every line from the first failed append on.
   * `flush()` appends them.
   */
  let unpersisted: (SettledLine | LateLine)[] = []
  /** Set by the first failed append; nothing is appended during the invocation after it. */
  let appendBroken = false
  /** Admissions refused during this invocation. */
  const refused: RefusedAdmission[] = []
  const refusedAdversarial: AdversarialRefusal[] = []

  /** Serializes a task. The returned promise never rejects: a throw becomes `onError`'s value. */
  const enqueue = <T>(task: () => Promise<T>, onError: (error: unknown) => T): Promise<T> => {
    const run = queue.then(task).catch(onError)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  const writeLine = async (line: JournalLine): Promise<void> => {
    try {
      await io.appendLine(file, line)
      if (!fileExists) {
        await syncDirectory(root)
        fileExists = true
      }
    } catch (error) {
      appendBroken = true
      throw error
    }
  }

  const append = (line: SettledLine | LateLine): Promise<void> =>
    enqueue(
      async () => {
        if (appendBroken) {
          unpersisted.push(line)
          return
        }
        try {
          await writeLine(line)
        } catch (error) {
          unpersisted.push(line)
          state.stop ??= `the journal \`${file}\` could not be appended: ${messageOf(error)}`
        }
      },
      (error) => {
        state.stop ??= `the journal \`${file}\` could not be appended: ${messageOf(error)}`
      },
    )

  /** Write the halt marker once, the first time a halt is latched. */
  const watchHalt = (): void => {
    if (state.halt === null || markerQueued) return
    markerQueued = true
    void enqueue(
      () => writeHaltMarker(markerPath, state),
      (error) => {
        state.haltMarker = { file: null, error: messageOf(error) }
      },
    )
  }

  const bindPending = (): void => {
    const still: LateUsageReport[] = []
    for (const report of pending) {
      const physicalId = state.byExecution.get(report.executionId)
      if (physicalId === undefined) {
        still.push(report)
        continue
      }
      applyLate(physicalId, report)
    }
    pending = still
  }

  const applyLate = (physicalId: string, report: LateUsageReport): void => {
    const request = state.requests.get(physicalId)!
    if (request.late !== undefined && sameJson(request.late, report.tokens)) return
    const line: LateLine = { type: "late", physicalId, executionId: report.executionId, tokens: tokensOf(report.tokens) }
    state.apply(line)
    void append(line)
    watchHalt()
  }

  const receive = (report: LateUsageReport): void => {
    if (report === null || typeof report !== "object") return
    if (typeof report.executionId !== "string" || report.executionId.length === 0) return
    if (!countable(report.tokens)) return
    const copy: LateUsageReport = { executionId: report.executionId, tokens: tokensOf(report.tokens) }
    if (closed) {
      held.push(copy)
      return
    }
    pending.push(copy)
    bindPending()
  }

  const nextPhysicalId = (): string => {
    let id: string
    do {
      sequence += 1
      id = `request-${sequence}`
    } while (state.requests.has(id))
    return id
  }

  const refuseAsStop = (runner = "paired runner"): AdmissionDecision => ({
    ok: false,
    cause: "runner-stop",
    reason: `the ${runner} stopped admitting: ${state.stop}. No model failed.`,
  })

  /** A step is admitted only through its attempt's turn handle, which cross-checks it; asked for directly, it stops the runner. */
  const stepOutsideTurn = (request: AdmissionRequest): AdmissionDecision => {
    state.stop ??= `a request was asked to be admitted as step ${JSON.stringify(request.step)} outside its attempt's turn handle`
    return refuseAsStop()
  }

  /** Where a refused request would have been spent, read defensively off a caller's value. */
  const whereOf = (request: AdmissionRequest): { stage: string; slot: string; attempt: number } => {
    try {
      const attempt = Number(request?.attempt)
      return { stage: String(request?.stage), slot: String(request?.slot), attempt: Number.isFinite(attempt) ? attempt : 0 }
    } catch {
      return { stage: "unreadable", slot: "unreadable", attempt: 0 }
    }
  }
  const runIdOf = (read: () => string | undefined): string | undefined => {
    try {
      const id = read()
      return typeof id === "string" && id.length > 0 ? id : undefined
    } catch {
      // The run id is context for the refusal; its absence is recorded as absence.
      return undefined
    }
  }

  /** One category's admission: what it gates on, what it journals, where a refusal is kept. */
  interface AdmitSpec {
    /** `runId` is the identity read before the gate when `identityFirst` is set, else `undefined`. */
    gate: (runId: string | undefined) => RequestGateResult
    line: Pick<IssuedLine, "category" | "block" | "phase">
    /** Names the requester in a stop reason. */
    who: string
    /** Names the runner in a refusal (`paired runner`, `adversarial runner`). */
    runner: string
    runId: () => string | undefined
    record(decision: AdmissionDecision & { ok: false }, request: AdmissionRequest): void
    /** Runs inside the queue before the gate. */
    before?: () => Promise<void>
    /**
     * Story 2-7e — read and validate the run id inside the queue BEFORE the gate,
     * hand it to the gate, and write that same value on the `issued` line. Absent
     * for every other category, which reads it after the gate.
     */
    identityFirst?: true
  }

  /** One read of a requester's run id: a non-empty string, or why there is none. */
  const identityOf = (read: () => string | undefined): { ok: true; id: string } | { ok: false; why: string } => {
    let id: unknown
    try {
      id = read()
    } catch (error) {
      return { ok: false, why: `its run id could not be read (${messageOf(error)})` }
    }
    return typeof id === "string" && id.length > 0 ? { ok: true, id } : { ok: false, why: "its run id did not exist" }
  }

  const admitWith = (
    request: AdmissionRequest,
    spec: AdmitSpec,
    /** Called inside the queue with a step's physical id, once its line is durable. */
    issued?: (physicalId: string) => void,
    /** Protocol v2 (D9): the rate-limited request this step re-sends. */
    retryOf?: string,
  ): Promise<AdmissionDecision> => {
    const refuse = (decision: AdmissionDecision & { ok: false }): AdmissionDecision => {
      spec.record(decision, request)
      return decision
    }
    return enqueue(
      async (): Promise<AdmissionDecision> => {
        // A completed invocation refuses as a runner stop without latching
        // `stop`: `stop` reports a failure, and completing is not one. Nor is
        // it recorded in `refused`, which describes the invocation.
        if (closed) {
          return {
            ok: false,
            cause: "runner-stop",
            reason: `the ${spec.runner} stopped admitting: the invocation has completed and admits nothing further. No model failed.`,
          }
        }
        // Only a category with a pre-check awaits here: an extra await would let
        // settlements land between two queued admissions and move the gate.
        if (spec.before !== undefined) await spec.before()
        let identity: string | undefined
        if (spec.identityFirst === true) {
          const read = identityOf(spec.runId)
          if (!read.ok) {
            state.stop ??= `${spec.who} asked to admit a request, and ${read.why}`
            return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
          }
          identity = read.id
        }
        const gate = spec.gate(identity)
        if (!gate.ok) {
          if (gate.latch === undefined) return refuse(gate)
          // A suite or global refusal ends admission for the invocation.
          state.stop ??= gate.latch
          return refuse({ ok: false, cause: gate.cause, reason: gate.reason })
        }
        const problem = requestProblem(request)
        if (problem !== null) {
          state.stop ??= `${spec.who} asked to admit a malformed request: ${problem}`
          return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
        }
        let runId: string | undefined
        if (identity !== undefined) {
          // The line carries the identity the gate counted. A requester whose id
          // reads differently on a second read would be journaled under a run the
          // gate never checked, so nothing is appended.
          const again = identityOf(spec.runId)
          if (!again.ok || again.id !== identity) {
            state.stop ??=
              `${spec.who} asked to admit a request whose run id changed between the gate and the journal line ` +
              `(\`${identity}\`, then ${again.ok ? `\`${again.id}\`` : "none"})`
            return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
          }
          runId = identity
        } else {
          runId = spec.runId()
        }
        if (typeof runId !== "string" || runId.length === 0) {
          state.stop ??= `${spec.who} asked to admit a request before its run id existed`
          return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
        }
        const line: IssuedLine = {
          type: "issued",
          physicalId: nextPhysicalId(),
          ...spec.line,
          stage: request.stage,
          slot: request.slot,
          attempt: request.attempt,
          ...(request.step === undefined ? {} : { step: request.step }),
          ...(retryOf === undefined ? {} : { retryOf }),
          runId,
          ...(mode === "attempts" ? { mode: "attempts" as const } : {}),
          ...(scope === "adversarial" ? { scope: "adversarial" as const } : {}),
          ...(scope === "debate-variants" ? { scope: "debate-variants" as const } : {}),
        }
        try {
          await writeLine(line)
        } catch (error) {
          // The line may have reached the file before the failure. A
          // \`not-issued\` settlement is held for \`flush()\`, which appends it
          // only if the journal carries this \`issued\` line, so a request that
          // never went out is not read back as uncertain.
          unpersisted.push({ type: "settled", physicalId: line.physicalId, settlement: { kind: "not-issued" } })
          state.stop ??= `the journal \`${file}\` could not record an admission: ${messageOf(error)}`
          return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
        }
        state.apply(line)
        if (request.step !== undefined) {
          issued?.(line.physicalId)
          return { ok: true, settle: settleFor(line.physicalId) }
        }
        return meteredAttempt(line.physicalId, request, spec)
      },
      (error) => {
        state.stop ??= `an admission could not be decided: ${messageOf(error)}`
        return refuse(refuseAsStop(spec.runner) as AdmissionDecision & { ok: false })
      },
    )
  }

  const journal: PairedJournal = {
    admission(given) {
      return {
        admit(request: AdmissionRequest): Promise<AdmissionDecision> {
          if (request?.step !== undefined) return Promise.resolve(stepOutsideTurn(request))
          // Where this request is spent is read once: the check, the gate, the
          // line and any refusal all use the same block and phase, whatever the
          // caller does to its binding while the admission waits in the queue.
          const binding: AdmissionBinding = { block: given.block, phase: given.phase, runId: given.runId }
          if (scope === "adversarial") {
            // The suite's own root holds no other category's work (protocol v3
            // B5). Asking for it is a caller on the wrong journal, so it stops the
            // runner before anything is appended.
            state.stop ??=
              `a Blocks admission (block ${binding.block}'s ${binding.phase}) was asked of the adversarial suite's ` +
              "journal, which admits only Adversarial attempts"
            const refusal = refuseAsStop() as AdmissionDecision & { ok: false }
            const runId = runIdOf(binding.runId)
            refused.push({
              block: binding.block,
              phase: binding.phase,
              ...(runId === undefined ? {} : { runId }),
              ...whereOf(request),
              cause: refusal.cause,
              reason: refusal.reason,
            })
            return Promise.resolve(refusal)
          }
          // A phase this scope does not hold is a caller on the wrong journal:
          // it stops the runner before anything is appended, whatever the type
          // system let through.
          const phases = scope === "debate-variants" ? DESIGN_PHASES : ROUTING_PHASES
          const misplaced = !phases.includes(binding.phase)
          if (misplaced || (scope === "debate-variants" && !isWhole(binding.block, 1))) {
            state.stop ??= misplaced
              ? `a Blocks admission for phase ${JSON.stringify(binding.phase)} (block ${binding.block}) was asked of a ` +
                `${scope} journal, which admits only ${phases.join(", ")}`
              : `a Blocks admission for block ${JSON.stringify(binding.block)} was asked of a debate-variants journal, ` +
                "which admits only a whole block number from 1"
            const refusal = refuseAsStop() as AdmissionDecision & { ok: false }
            const runId = runIdOf(binding.runId)
            refused.push({
              block: binding.block,
              phase: binding.phase,
              ...(runId === undefined ? {} : { runId }),
              ...whereOf(request),
              cause: refusal.cause,
              reason: refusal.reason,
            })
            return Promise.resolve(refusal)
          }
          return admitWith(request, {
            gate: () =>
              scope === "debate-variants"
                ? variantRequestGate(
                    state.view() as RequestGateView<VariantPhase>,
                    { block: binding.block, phase: binding.phase as VariantPhase },
                    state.variantLimits(),
                  )
                : requestGate(state.view() as RequestGateView, { block: binding.block, phase: binding.phase as PairedPhase }),
            line: { category: "blocks", block: binding.block, phase: binding.phase },
            who: `block ${binding.block}'s ${binding.phase}`,
            runner: "paired runner",
            // NO HALT-MARKER RE-READ HERE, deliberately: story 2-7b keeps Blocks
            // admission exactly as 2-5c shipped it. The marker is read once, when
            // the journal opens; the adversarial path below reads it again.
            runId: binding.runId,
            record(decision, asked) {
              const runId = runIdOf(binding.runId)
              refused.push({
                block: binding.block,
                phase: binding.phase,
                ...(runId === undefined ? {} : { runId }),
                ...whereOf(asked),
                cause: decision.cause,
                reason: decision.reason,
              })
            },
          })
        },
      }
    },

    adversarialAdmission(binding) {
      return {
        admit(request: AdmissionRequest): Promise<AdmissionDecision> {
          if (request?.step !== undefined) return Promise.resolve(stepOutsideTurn(request))
          const record = (decision: AdmissionDecision & { ok: false }, asked: AdmissionRequest): void => {
            const runId = runIdOf(binding.runId)
            refusedAdversarial.push({
              label: binding.label,
              ...(runId === undefined ? {} : { runId }),
              ...whereOf(asked),
              cause: decision.cause,
              reason: decision.reason,
            })
          }
          if (scope === "debate-variants") {
            // The debate-variants design has no Adversarial allowance, so asking
            // for one stops the runner before anything is appended.
            state.stop ??= "an Adversarial admission was asked of a debate-variants journal, which has no Adversarial allowance"
            const refusal = refuseAsStop("adversarial runner") as AdmissionDecision & { ok: false }
            record(refusal, request)
            return Promise.resolve(refusal)
          }
          if (mode === "attempts" && scope !== "adversarial") {
            // Protocol v2's attempt unit has no Adversarial allowance. Asking for
            // one is a caller on the wrong journal, so it stops the runner, as a
            // step asked for in attempt mode does.
            state.stop ??=
              "an Adversarial admission was asked of a paired attempt-mode journal, which has no Adversarial allowance"
            const refusal = refuseAsStop("adversarial runner") as AdmissionDecision & { ok: false }
            record(refusal, request)
            return Promise.resolve(refusal)
          }
          // A halt marker written at the root after this journal opened (by
          // the arm governor, or by hand) latches the halt before the gate reads
          // it. Only this path re-reads it: Blocks admission is kept exactly as
          // 2-5c shipped it, which reads the marker once, at open.
          const before = async (): Promise<void> => {
            if (state.halt !== null) return
            try {
              await readFile(markerPath)
              state.latch(`the halt marker \`${markerPath}\` exists`)
              state.haltMarker = { file: markerPath, error: null }
              markerQueued = true
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                state.latch(`whether the halt marker \`${markerPath}\` exists could not be established (${messageOf(error)})`)
                watchHalt()
              }
            }
          }
          const common = {
            before,
            line: { category: "adversarial" as const, block: null, phase: null },
            who: `adversarial run ${binding.label}`,
            runner: "adversarial runner",
            runId: binding.runId,
            record,
          }
          if (scope === "adversarial") {
            return admitWith(request, {
              ...common,
              identityFirst: true,
              // `identityFirst` hands the gate the validated id; the fallback only
              // satisfies the type.
              gate: (runId) => adversarialAttemptGate(state.view(), { runId: runId ?? "", label: binding.label }),
            })
          }
          return admitWith(request, { ...common, gate: () => adversarialRequestGate(state.view()) })
        },
      }
    },

    reporter(sink) {
      return {
        report(report: LateUsageReport): void {
          try {
            sink?.report(report)
          } catch {
            // The run's sink is the run's; its failure must not cost the journal its copy.
          }
          try {
            receive(report)
          } catch (error) {
            state.stop ??= `a late usage report could not be recorded: ${messageOf(error)}`
          }
        },
      }
    },

    stopAdmitting(reason) {
      state.stop ??= reason
    },

    haltOperationally(reason) {
      const worded = operationalHaltReason(reason)
      // THE LOCK FLAG FIRST, and it is a plain assignment rather than a `??=`
      // guard: whichever operational halt lands first, every later one still
      // finds the bundle quarantined.
      retainLock = true
      state.stop ??= worded
      // `latch` IS FIRST-REASON-WINS, WHICH WOULD ERASE THIS CAUSE. An accounting
      // halt that landed earlier keeps its reason — correctly, because it is
      // still true and overwriting it would hide why the money is uncertain — so
      // the quarantine is recorded ADDITIVELY beside it. Both orderings then
      // survive: whichever came first is the halt reason, and this list always
      // says a cleanup is unresolved.
      state.latch(worded)
      state.operational.push(worded)
      watchHalt()
    },

    haltAttempts(reason) {
      state.latch(mode === "attempts" ? attemptModeStopReason(reason) : operationalHaltReason(reason))
      watchHalt()
    },

    bill: () => state.bill(pending, refused, refusedAdversarial),

    settled: () => enqueue(async () => undefined, () => undefined),

    async close() {
      closed = true
      await enqueue(async () => undefined, () => undefined)
      // THE ONLY CLOSE THAT DOES NOT RELEASE. See `close()` on the interface:
      // a quarantined bundle keeps its lock so no second writer appends beside
      // a process or an append nobody can account for.
      const releaseError = retainLock || heldLock === null ? null : await heldLock.release()
      if (!retainLock) heldLock = null
      held = [...pending, ...held]
      pending = []
      return { handle: reconciliationHandle(), releaseError, lockRetained: retainLock }
    },
  }

  /**
   * The settle closure for one admitted request. It never rejects. The settled
   * line is queued BEFORE any late report it binds, so on disk a late line never
   * precedes its settlement. After `close()` it writes nothing: the settlement is
   * held for `flush()`, which appends it under a freshly taken lock.
   */
  /**
   * Story 2-8c2 — an admitted attempt with its `turn` handle.
   *
   * Until a backend calls `settleFirst`, the stage's settlement is the first
   * request's, as it always was. After it, every physical request of the attempt
   * has its own settlement, and the stage's figure is only compared with their
   * sum: it writes no line and changes no request. A disagreement, or a request
   * still in flight when the stage settles, is an integrity failure.
   */
  function meteredAttempt(firstId: string, request: AdmissionRequest, spec: AdmitSpec): AdmissionDecision {
    if (mode === "attempts") {
      // An attempt-mode line is the attempt, so it has no physical steps. A
      // backend that asks for one is metering against the wrong journal.
      const settleOnly = settleFor(firstId)
      return {
        ok: true,
        settle: settleOnly,
        turn: {
          async admitStep(): Promise<StepDecision> {
            state.stop ??= "a step was asked for inside an attempt, and an attempt-mode journal admits no steps"
            return refuseAsStop(spec.runner) as StepDecision
          },
          settleFirst: settleOnly,
        },
      }
    }
    const steps: string[] = []
    /** Protocol v2 (D9): each rate-limited request of this attempt that a re-send was asked for, with its chain depth. */
    const resent = new Set<string>()
    const depth = new Map<string, number>()
    /** Protocol v3 (D5b): the tool steps this attempt has asked for, re-sends not counted. */
    let toolSteps = 0
    let metered = false
    let settledByStage = false
    let nextStep = 2
    const settleFirst = settleFor(firstId)
    const turn: AdmittedTurn = {
      physicalId: firstId,
      async admitStep(retry?: StepRetry): Promise<StepDecision> {
        if (settledByStage) {
          return { ok: false, cause: "runner-stop", reason: "the attempt was already settled, so no further request may be admitted in it" }
        }
        let retryOf: string | undefined
        if (retry !== undefined) {
          // Protocol v2 (D9): only a journal opened to accept retries admits one, and
          // only of a request of this attempt that settled rate-limited.
          // Checked and claimed before any await, so two calls for one parent cannot both pass.
          const target = retry.retryOf === 1 ? firstId : steps[retry.retryOf - 2]
          const parentDepth = target === undefined ? 0 : (depth.get(target) ?? 0)
          const problem = rules === null
            ? "this journal was not opened to accept rate-limit retries"
            : target === undefined
              ? `this attempt has no step ${String(retry.retryOf)}`
              : state.requests.get(target)?.rateLimited === undefined
                ? `request \`${target}\` did not settle rate-limited`
                : resent.has(target)
                  ? `request \`${target}\` was already re-sent`
                  : parentDepth + 1 > rules.maxResends
                    ? `request \`${target}\` is re-send number ${parentDepth}, and protocol v${rules.protocol} allows ${rules.maxResends}`
                    : null
          if (problem !== null) {
            state.stop ??= `a rate-limit retry was asked for and refused: ${problem}`
            return refuseAsStop(spec.runner) as StepDecision
          }
          resent.add(target!)
          retryOf = target
        } else if (rules?.toolSteps !== undefined) {
          // Protocol v3 (D5b): counted and refused before any await, so two concurrent asks cannot both pass the cap.
          if (toolSteps >= rules.toolSteps) {
            const refusal = {
              ok: false as const,
              cause: "step-cap" as const,
              reason:
                `tool step ${toolSteps + 1} of this attempt is past the ${rules.toolSteps} tool steps ` +
                `protocol v${rules.protocol} forwards in one attempt (D5b), so it was stopped by the step cap`,
            }
            spec.record(refusal, { stage: request.stage, slot: request.slot, attempt: request.attempt, step: nextStep })
            return refusal
          }
          toolSteps += 1
        }
        const step = nextStep
        nextStep += 1
        let admittedId: string | undefined
        const decision = await admitWith(
          { stage: request.stage, slot: request.slot, attempt: request.attempt, step },
          spec,
          (physicalId) => {
            admittedId = physicalId
            steps.push(physicalId)
            if (retryOf !== undefined) depth.set(physicalId, (depth.get(retryOf) ?? 0) + 1)
          },
          retryOf,
        )
        if (!decision.ok) return decision
        return { ok: true, step, settle: decision.settle, ...(admittedId === undefined ? {} : { physicalId: admittedId }) }
      },
      async settleFirst(settlement): Promise<void> {
        metered = true
        await settleFirst(settlement)
      },
    }
    const settle = async (given: AdmissionSettlement): Promise<void> => {
      settledByStage = true
      // With no step admitted and nothing settled by a meter, the stage's figure is the first request's, as it always was.
      if (!metered && steps.length === 0) return settleFirst(given)
      try {
        crossCheck(firstId, [firstId, ...steps], normalizedSettlement(given, mode, rules))
      } catch (error) {
        state.stop ??= `a settlement could not be cross-checked: ${messageOf(error)}`
      }
    }
    return { ok: true, settle, turn }
  }

  function crossCheck(firstId: string, ids: readonly string[], given: AdmissionSettlement): void {
    // A step settled not-issued never reached the provider and counts for nothing.
    const requests = ids.map((id) => state.requests.get(id)!).filter((request) => request.state !== "not-issued")
    const open = requests.find((request) => request.state === "in-flight" || request.state === "uncertain")
    let expected: AdmissionSettlement
    if (open !== undefined) {
      state.fail({
        reason: `the attempt of request \`${firstId}\` was settled while its physical request \`${open.physicalId}\` was still in flight`,
        physicalId: firstId,
      })
      watchHalt()
      return
    }
    const unknown = requests.find((request) => request.state !== "usage")
    if (unknown !== undefined) {
      if (given.kind === "unknown") return
      expected = { kind: "unknown", why: unknown.why ?? `request \`${unknown.physicalId}\` has no known figure` }
    } else {
      const sum = requests.reduce((total, request) => addTokens(total, request.tokens!), emptyTokenUsage())
      expected = { kind: "usage", tokens: sum }
      if (given.kind === "usage" && sameJson(tokensOf(given.tokens), sum)) return
    }
    state.fail({
      reason:
        `the attempt of request \`${firstId}\` was settled with a figure that is not the sum of its ` +
        `${requests.length} physical request(s)`,
      physicalId: firstId,
      payloads: [expected, given],
    })
    watchHalt()
  }

  function settleFor(physicalId: string): (settlement: AdmissionSettlement) => Promise<void> {
    return async (given) => {
      try {
        const normalized = normalizedSettlement(given, mode, rules)
        // Protocol v2 (D9), the terminal exception: a 429 to the last re-send a chain allows is an
        // unknown. Under v3 that request stays the known zero it was settled as.
        const settlement: AdmissionSettlement =
          rules !== null &&
          !rules.lastStaysKnown &&
          normalized.kind === "usage" &&
          normalized.rateLimited !== undefined &&
          resendDepth(state.requests, physicalId, rules.maxResends) >= rules.maxResends
            ? { kind: "unknown", why: RATE_LIMITED_UNKNOWN }
            : normalized
        const request = state.requests.get(physicalId)!
        const previous = state.settlementOf(request)
        if (previous !== undefined && sameJson(previous, settlement)) return
        const line: SettledLine = { type: "settled", physicalId, settlement }
        state.apply(line)
        if (closed) {
          unpersisted.push(line)
          watchHalt()
          return
        }
        const written = append(line)
        if (previous === undefined) bindPending()
        watchHalt()
        await written
      } catch (error) {
        state.stop ??= `a settlement could not be recorded: ${messageOf(error)}`
      }
    }
  }

  function reconciliationHandle(): ReconciliationHandle {
    return {
      held: () => held.map((report) => structuredClone(report)),
      bill: () => state.bill(held, refused, refusedAdversarial),
      async flush(): Promise<FlushOutcome> {
        const outcome: FlushOutcome = { ok: true, persisted: 0, conflicts: [], unmatched: [], failed: null }
        if (held.length === 0 && unpersisted.length === 0) return outcome
        const taken = await acquireLock(root, now())
        if (!taken.ok) return { ...outcome, ok: false, failed: taken.reason }
        const fail = (reason: string): FlushOutcome => {
          outcome.ok = false
          outcome.failed ??= reason
          return outcome
        }
        try {
          const disk = await replayFile(file, mode, scope, limits, rules)
          if (!disk.ok) return fail(disk.reason)
          const persist = async (line: JournalLine): Promise<boolean> => {
            try {
              await io.appendLine(file, line)
            } catch (error) {
              fail(`the journal \`${file}\` could not be appended: ${messageOf(error)}`)
              return false
            }
            const before = disk.state.integrity.length
            disk.state.apply(line)
            if (disk.state.integrity.length > before) {
              outcome.conflicts.push(...disk.state.integrity.slice(before).map((failure) => structuredClone(failure)))
            } else {
              outcome.persisted += 1
            }
            return true
          }

          // Lines already applied in memory. One the disk already carries with the
          // same payload (an append that failed after its bytes were written) is
          // not appended again.
          while (unpersisted.length > 0) {
            const line = unpersisted[0]!
            const request = disk.state.requests.get(line.physicalId)
            // A refused admission whose \`issued\` line never reached the file has
            // nothing to settle.
            if (request === undefined && line.type === "settled" && line.settlement.kind === "not-issued") {
              unpersisted.shift()
              continue
            }
            const onDisk =
              line.type === "settled"
                ? request !== undefined && sameJson(disk.state.settlementOf(request), line.settlement)
                : request?.late !== undefined && sameJson(request.late, line.tokens)
            if (!onDisk && !(await persist(line))) return outcome
            unpersisted.shift()
          }

          const keep: LateUsageReport[] = []
          while (held.length > 0) {
            const report = held[0]!
            const physicalId = disk.state.byExecution.get(report.executionId)
            if (physicalId === undefined) {
              outcome.unmatched.push(structuredClone(report))
              keep.push(report)
              held.shift()
              continue
            }
            const request = disk.state.requests.get(physicalId)!
            if (!(request.late !== undefined && sameJson(request.late, report.tokens))) {
              const line: LateLine = { type: "late", physicalId, executionId: report.executionId, tokens: report.tokens }
              if (!(await persist(line))) {
                held = [...keep, ...held]
                return outcome
              }
              state.apply(line)
            }
            held.shift()
          }
          held = keep
          if (state.halt !== null && state.haltMarker.file === null) {
            try {
              await writeHaltMarker(markerPath, state)
            } catch (error) {
              state.haltMarker = { file: null, error: messageOf(error) }
            }
          }
          return outcome
        } finally {
          const releaseError = await taken.lock.release()
          if (releaseError !== null) fail(releaseError)
        }
      },
    }
  }

  watchHalt()
  return { ok: true, journal }
}

/**
 * Write the arm governor's halt marker for a latched journal halt, without
 * overwrite: a marker already there is the halt, and is kept as it was written.
 */
async function writeHaltMarker(markerPath: string, state: JournalState): Promise<void> {
  const record = {
    halted: true,
    haltReason: state.halt,
    source: "paired journal",
    stop: state.stop,
    integrity: state.integrity,
    // Story 2-7c — ADDITIVE, so a marker written for an accounting halt still
    // tells the next reader that a process or a file operation is unaccounted
    // for. The two need different recovery steps.
    operational: [...state.operational],
    ...(state.mode === "attempts" ? { accounting: "attempts" } : {}),
    ...(state.mode === "attempts" && state.scope === "adversarial" ? { scope: "adversarial" } : {}),
    ...(state.scope === "debate-variants" ? { scope: "debate-variants" } : {}),
  }
  try {
    const handle = await open(markerPath, "wx", 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(record, undefined, 2)}\n`, "utf8")
      await handle.sync()
    } finally {
      await handle.close()
    }
    await syncDirectory(dirname(markerPath))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  state.haltMarker = { file: markerPath, error: null }
}

/** Append one line and flush it to stable storage before resolving. */
async function appendLine(file: string, line: JournalLine): Promise<void> {
  const handle = await open(file, "a", 0o600)
  try {
    await handle.appendFile(`${JSON.stringify(line)}\n`, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * Flush a directory's entries to stable storage, so a file just created, linked
 * or renamed inside it survives a crash. Rejects when it could not.
 */
export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
