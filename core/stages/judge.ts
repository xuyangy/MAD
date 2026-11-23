/**
 * Stage 5 — JUDGE (CAP-5).
 *
 * The stage that DECIDES. Four stages ran before it and none of them wrote a
 * verdict: discovery raised claims, clustering counted who agreed, routing chose
 * who argues, debate produced the argument. This one reads all of that and says
 * whether the defect is real.
 *
 * Writes `evidence`, `factCheck`, `logicEval` and `verdict`, appends its own
 * entries to `history`, and — only when the budget runs out — writes
 * `unresolved`. Nothing else (AD-8). It does not write `severity` (AD-10), does
 * not write `exit` (debate's), does not write `rank` (output's), and NEVER
 * removes a finding: `judge-ruled-invalid` is reported as such, not hidden.
 *
 * ## Decomposition is the point, not decoration
 *
 * `pipeline-stages.md` §5: "A pipeline of narrow specialists, not one
 * authoritative model. Decomposition is what dissolves the expensive-lead-model
 * premise." Each turn is asked one small question, in its own context, under its
 * own narrow instruction. The alternative — one prompt asking a strong model to
 * read everything and rule — is the design this project exists to replace, and it
 * is exactly what a well-meaning simplification here would rebuild.
 *
 * ## Two modes, DERIVED from `route` and stored nowhere
 *
 * - **adjudicate** (`route: "debate"`) — arrived with a transcript. Anonymize,
 *   extract, then fact-check and logic-evaluate in parallel, then aggregate.
 *   Four billed turns.
 * - **verify-independently** (`route: "judge"`) — threshold-skipped or
 *   lens-sourced, never challenged by anything. ONE billed turn: the
 *   Fact-Checker, which is the finding's first and only skeptic and therefore
 *   rules as well as checks. No extractor (there is no transcript to extract
 *   from), no Logic Evaluator (there is no argument to evaluate), and no
 *   aggregator (there is nothing to aggregate — one input is not a panel).
 *
 * A `judgeMode` field would be a second source of truth one rename from
 * disagreeing with `route` (AD-8 gives routing two fields, and the deferred-work
 * ledger records the condition on which to revisit that).
 *
 * ## Three rules that look like details and are not
 *
 * 1. **FACT OUTRANKS LOGIC.** The Logic Evaluator is advisory, it is forbidden
 *    from checking facts, and the aggregator is TOLD which of its inputs came
 *    from the repo. A logic rating that quietly became a second opinion about
 *    the code would be weighed against the real one with nothing to separate them.
 * 2. **A FACT-CHECK THAT USED NO TOOLS IS NOT ONE** (AD-13). Capability is read
 *    per slot from the backend; the checker also reports what it opened. Either
 *    absence marks the check UNVERIFIED, tells the aggregator so in words, and
 *    raises a warning. The run is never refused — that is what AD-13 forbids.
 * 3. **AN AUTHOR'S WITHDRAWAL COSTS NOTHING.** Debate records a withdrawal as the
 *    author's position and exits `converged`; the judge writes
 *    `withdrawn-by-author` and spends no turn. Fact-checking a claim its own
 *    author has dropped buys nothing.
 *
 * ## AD-18 — four more spans, and they are the widest in the pipeline
 *
 * The anonymized transcript, the extracted evidence, the fact-check report and
 * the logic rating are all model-authored prose, and the first two are prose
 * whose only job was to persuade. The extractor is deliberately biased toward
 * keeping too much, so whatever an attacker got into the diff and then into the
 * argument is what it most reliably carries forward. All four are labelled
 * material spans built HERE, in the envelope, never in the instruction text
 * (`core/prompt/material.ts`), and each has a label of its OWN — a report
 * labelled as something it is not would be a lie told on MAD's fence line. The
 * finding's own claim and reasoning reuse span 2 rather than getting a fifth.
 *
 * What is NOT in a span, because MAD computed it: the co-discovery fraction, the
 * severity, which participant raised the finding, and the VERIFIED/UNVERIFIED
 * attestation on the fact-check. Framing MAD's own statements as material would
 * tell the model to disregard the only lines in front of it that are facts about
 * the run rather than claims made inside it.
 *
 * ## Not batched, deliberately
 *
 * `cost-model.md` lists no batching lever for the judge, and lever 1's stated
 * risk — one bad answer corrupting many findings at once — is worse in the stage
 * that writes the verdict than in the one that argues. Four turns per contested
 * finding is the price of the decomposition CAP-5 asks for. Whether a batched
 * judge is affordable is a measurement, and measurement of the budget surface is
 * story 8's; it is filed in `deferred-work.md` rather than guessed at here.
 */

import {
  coveredByRefusalWords,
  coveringRefusal,
  describeRefusal,
  excludedByDetail,
  type Refusal,
  type SlotRefusal,
} from "../domain/refusal.ts"
import { stopCauseOf, stoppedTheRun } from "../domain/stop-cause.ts"
import { z } from "zod"

import {
  ceilingClause,
  mayISpend,
  recordRefusedStep,
  recordStepCapStop,
  stoppedOnUnknownUsage,
  recordTurn,
  recordUnknownTurn,
  unknownUsageCount,
  type BudgetLedger,
} from "../budget/ledger.ts"
import type { ConcurrencyLimiter } from "../budget/limiter.ts"
import {
  appendEntry,
  effectiveSeverity,
  severityRank,
  type Finding,
  type Verdict,
} from "../domain/finding.ts"
import { modelNameOf, type Roster } from "../domain/roster.ts"
import type { JudgeCounts, StepCapStop } from "../domain/run-record.ts"
import { hostAbortedWarning, type Warning } from "../domain/warning.ts"
import { anonymize, type AnonymizedTranscript } from "../judge/anonymize.ts"
import {
  BLAME_KIND,
  BLAME_OUTCOME,
  blameFailureOutcome,
  MAX_BLAME_ROWS,
  parseBlamePorcelain,
  renderBlameCitation,
} from "../judge/blame.ts"
import { assignJudgeSlots, JUDGE_ROLES, type JudgeRole, type JudgeSlots } from "../judge/slots.ts"
import { resolveInstructions } from "../instructions/registry.ts"
import type { InstructionSet } from "../instructions/types.ts"
import type { AdmittedTurn, RequestAdmission, SettleRequest } from "../ports/admission.ts"
import type { Clock } from "../ports/clock.ts"
import { cancelledTurn, endedBeforePrompt, type Envelope, type ModelBackend, type TurnFailure } from "../ports/model-backend.ts"
import {
  awaitObservationWrite,
  deadlineProblem,
  observationTimeoutReason,
} from "../ports/observation-wait.ts"
import type {
  ToolCallContext,
  ToolObservation,
  ToolObservationFailure,
  ToolObservationWrite,
  ToolRequestState,
  ToolTerminalOutcome,
} from "../ports/tool-observation.ts"
import { toolFailureEvidence } from "../ports/tool-observation.ts"
import type { Tools } from "../ports/tools.ts"
import { settlementOf, stageGatedTurn } from "./settlement.ts"
import { material, oneLine } from "../prompt/material.ts"
import { exitReasonOf } from "./debate.ts"

/**
 * CAP-5 — `Reflect.apply` as it was when this module loaded. The blame call
 * goes through it so that, after the last stop check, nothing the port can
 * inject is consulted: not the method's own `call` or `apply`, and not a
 * replaced global.
 */
const reflectApply = Reflect.apply

// ---------------------------------------------------------------------------
// Envelopes (AD-12) — each constrains ONLY what MAD computes on
// ---------------------------------------------------------------------------

/**
 * AD-11 — `evidence` is prose and passes through unparsed. `pointers` is a list
 * because MAD renders it as a list and a reader needs the items separable.
 *
 * `.optional()` and NOT `.default([])`, for `debate.ts`'s documented reason:
 * `z.toJSONSchema` puts a defaulted field in the JSON Schema `required` list, so
 * under a provider that enforces structured output strictly a model that pointed
 * at nothing would have its whole turn rejected over a legitimately empty list.
 */
export const evidenceEnvelopeSchema = z.object({
  // `.min(1)` (code review 2026-08-28). A bare `z.string()` accepted `""`, and
  // the fact-check builder branches on `evidence === undefined` — so an empty
  // extraction produced an empty labelled span AND suppressed the raw-transcript
  // fallback, leaving the checker with neither. An extractor that returned
  // nothing is a DROP-OUT (AD-12 salvages the raw payload), not a finding with no
  // evidence.
  evidence: z.string().min(1),
  pointers: z.array(z.string()).optional(),
})

/** What the aggregator says actually backed the decision (CAP-6). */
export const EVIDENCE_KINDS = ["line-cite", "trace", "failing-test", "assertion-only"] as const
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

/** The verdicts a MODEL may return. `withdrawn-by-author` is MAD's, never a model's. */
export const RULED_VERDICTS = ["upheld", "judge-ruled-invalid", "not-adjudicated"] as const

/**
 * AD-13 — `checks` is the field MAD computes on: an empty list means the checker
 * opened nothing, which makes the result UNVERIFIED however confident the prose.
 *
 * `verdict` and `evidenceKind` are optional because they belong to ONE of the two
 * modes. In verify-independently mode the Fact-Checker is the finding's only
 * skeptic and rules; in adjudicate mode the aggregator rules and the envelope
 * tells the checker to leave both out. One schema rather than two because the
 * instruction is one, and a second schema would need a second instruction to
 * describe it.
 */
export const factCheckEnvelopeSchema = z.object({
  checks: z.array(z.string()).optional(),
  // `.min(1)` for `evidence`'s reason (code review 2026-08-28): an empty report
  // renders an empty labelled span and an empty `What the check against the code
  // found` heading, both of which claim a step produced content.
  findings: z.string().min(1),
  unchecked: z.array(z.string()).optional(),
  verdict: z.enum(RULED_VERDICTS).optional(),
  evidenceKind: z.enum(EVIDENCE_KINDS).optional(),
})

/** AD-11 — the rating is prose. MAD computes on none of it; it is advisory. */
export const logicEvalEnvelopeSchema = z.object({
  assessment: z.string().min(1),
})

export const aggregateEnvelopeSchema = z.object({
  verdict: z.enum(RULED_VERDICTS),
  reasoning: z.string(),
  evidenceKind: z.enum(EVIDENCE_KINDS),
})

export type EvidenceEnvelope = z.infer<typeof evidenceEnvelopeSchema>
export type FactCheckEnvelope = z.infer<typeof factCheckEnvelopeSchema>
export type LogicEvalEnvelope = z.infer<typeof logicEvalEnvelopeSchema>
export type AggregateEnvelope = z.infer<typeof aggregateEnvelopeSchema>

// ---------------------------------------------------------------------------
// Stage I/O
// ---------------------------------------------------------------------------

export interface JudgeInput {
  /**
   * Plan item B6 — the reasoning variant every turn of this stage asks the host
   * for, retries and replacements included. Absent: no variant is sent.
   */
  variant?: string
  /**
   * The CANONICAL findings, already routed and debated. Mutated in place (AD-7)
   * and returned unfiltered — this stage decides about findings and drops none.
   */
  findings: Finding[]
  roster: Roster
  /**
   * AD-6a/AD-6b — the slots that ANSWERED discovery. A slot that already failed
   * twice judges nothing: a judge turn from a dead model is a warning, not a
   * verdict.
   */
  answeredSlots: readonly string[]
  /**
   * Refusals an earlier stage saw, each with the slot that received it. A slot
   * one covers (`refusalCovers`) is excluded from the first finding on, as a
   * refusal this stage sees on one finding excludes covered slots from every
   * later finding. Optional: absent, only this stage's own refusals apply.
   * `review()` passes debate's; discovery's act through `answeredSlots`
   * instead, which already leaves out the slots they cover.
   */
  refusals?: readonly SlotRefusal[]
  backend: ModelBackend
  /**
   * AD-13's FIRST route (CAP-8, story 10) — the repo-facing port the CORE
   * drives. Optional, and its absence is not a degradation: a run with no
   * `Tools` falls back to AD-13's SECOND route, where the backend's own agent
   * has the tools, and the record says which route ran. `backend` is the other
   * required port and this sits beside it for that reason.
   *
   * The core DRIVES it and never constructs one (AD-1). Only `blame` is called.
   */
  tools?: Tools
  /** The material under review — the same framed change every earlier stage saw. */
  input: string
  clock: Clock
  /** AD-15 — the one accountant. Asked before every turn, never after. */
  ledger: BudgetLedger
  /**
   * Seeds the anonymizer's permutation together with the finding id, so two runs
   * over one input produce one record. Defaulted rather than required because a
   * caller driving one stage in a test has no run id to hand.
   */
  runId?: string
  /**
   * AD-11 — the four role sets, defaulted from the registry and never inlined.
   * Injectable per role so a test can script one without reaching into the
   * registry, exactly as `DebateInput.instructions` is.
   */
  instructions?: Partial<Record<JudgeRole, InstructionSet>>
  /**
   * AD-15 amended — the budget's PEAK half. Optional for the reason the other
   * two stages' is optional; `review()` always passes one.
   */
  limiter?: ConcurrencyLimiter
  /** AD-2 amended / AD-6f — the user's stop. */
  signal?: AbortSignal
  /**
   * Story 2-5c — the experiment's per-request admission. Optional; absent, the
   * stage gates exactly as it does without it. Present, every role's every
   * attempt also asks `mayISpend` and then this port. See `runJudgeTurn`.
   */
  admission?: RequestAdmission
  /**
   * Story 2-7a — the tool-action observer (`core/ports/tool-observation.ts`).
   *
   * Optional. ABSENT, this stage takes exactly the branches it takes without it,
   * mints no id, raises no warning, and every byte of the record and the
   * rendered run is unchanged. Present, the four blame decision points below are
   * recorded as tool-action facts beside — never instead of — the history
   * entries a human reads.
   *
   * It observes; it decides nothing. No verdict, no count and no citation reads
   * it, and `factChecksMadExecuted` is untouched by it.
   */
  toolObservation?: ToolObservation
  /**
   * Story 2-7c — how long ONE observer write may take before it is abandoned.
   *
   * A CONSTRUCTION SEAM, NOT A DIAL. `core/ports/observation-wait.ts` holds the
   * shipped constant and every caller in the tree takes it; this option exists
   * so a test can use a deadline it does not have to wait out, and there is no
   * flag, config key or environment variable behind it. Absent an observer it is
   * never read, so an ordinary run starts no timer at all.
   */
  observationTimeoutMs?: number
}

export interface JudgeStageResult extends JudgeCounts {
  /** The same array, judged in place. The judge never filters. */
  findings: Finding[]
  warnings: Warning[]
  /**
   * AD-6f — whether this stage stopped issuing turns because the run was
   * cancelled. The stage strands its own findings (it owns `unresolved`, AD-8);
   * `review()` raises the one run-level warning that names the stage.
   */
  cancelled: boolean
}

// ---------------------------------------------------------------------------
// One turn, plus its one retry
// ---------------------------------------------------------------------------

interface TurnOutcome<T> {
  refused: false
  envelope: Envelope<T>
  attempts: number
}

/**
 * Story 2-5c — an attempt the ledger or the experiment's admission refused, so
 * it was never issued. A local value and never a fabricated failure envelope:
 * that would name a working model as lost. Every call site takes the
 * budget-exhausted path for it.
 */
interface RefusedTurn {
  refused: true
  /** The billed count: 1 when a retry was refused after a failed first attempt. */
  attempts: number
  /** The admission's reason. Absent when the run's own ledger refused. */
  admissionReason?: string
  /** The first attempt's real failure, when the refused attempt was its retry. */
  failure?: Envelope<unknown>
}

/** The most characters a drop-out warning spends on a payload's shape. */
const PAYLOAD_SHAPE_CAP = 600

/**
 * The shape of a payload that failed its schema, for a drop-out warning: each
 * top-level field with its type, a string's length, an array's item count, and
 * one level of a nested object's fields. Field names are the only model text it
 * keeps: each is cut to 40 characters and passed through `oneLine`, so no line
 * break of any form reaches the report row the warning is printed on. At most 20
 * fields are listed per object, and the whole shape is cut at
 * `PAYLOAD_SHAPE_CAP` characters with a marker saying so. Without it a
 * `schema-invalid` drop-out says only which field the validator missed, and the
 * payload itself is gone once the host's store is emptied.
 */
export function payloadShape(raw: unknown): string {
  const shape = shapeOf(raw, 0)
  return shape.length <= PAYLOAD_SHAPE_CAP ? shape : `${shape.slice(0, PAYLOAD_SHAPE_CAP)}… (shape cut at ${PAYLOAD_SHAPE_CAP} characters)`
}

function shapeOf(raw: unknown, depth: number): string {
  if (raw === null) return "null"
  if (Array.isArray(raw)) return `array(${raw.length})`
  if (typeof raw === "string") return `string(${raw.length})`
  if (typeof raw !== "object") return typeof raw
  const entries = Object.entries(raw as Record<string, unknown>)
  if (depth > 1) return `object(${entries.length} field(s))`
  const shown = entries
    .slice(0, 20)
    .map(([key, value]) => `${JSON.stringify(oneLine(key.length > 40 ? `${key.slice(0, 40)}…` : key))}: ${shapeOf(value, depth + 1)}`)
  const more = entries.length > 20 ? `, … ${entries.length - 20} more` : ""
  return `object {${shown.join(", ")}${more}}`
}

/**
 * One turn plus, on failure, exactly one retry (AD-6b, AD-12) — `discover.ts`
 * and `debate.ts` have the same shape, and it is repeated rather than shared
 * because each stage names its own ledger `stage` and each has its own schema.
 */
async function runJudgeTurn<T>(
  input: JudgeInput,
  slot: string,
  instructions: string,
  prompt: string,
  schema: z.ZodType<T>,
  /**
   * AC3 (story 2.3) — where a session MAD could not delete is written down.
   * `core/stages/discover.ts`'s `runWithOneRetry` carries the argument for why
   * it is a parameter and not a field on the returned envelope: the retry
   * discards the first attempt's envelope, and a session still on the host must
   * not be discarded with it.
   */
  cleanups: { slot: string; why: string }[],
): Promise<TurnOutcome<T> | RefusedTurn> {
  let last: Envelope<T> | undefined
  /** Protocol v3 (D5b): the tool steps the step cap stopped in this turn, marked answered if the turn answers. */
  const stopsThisTurn: StepCapStop[] = []
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // AD-2 amended / AD-6f — never issue a turn the user stopped, and never
    // retry one. `core/stages/discover.ts` carries the full argument; the loop
    // over findings below checks the signal again, per finding, so a stop does
    // not have to wait for the current finding's four roles to run out.
    if (input.signal?.aborted) {
      // `attempts: 0`, not 1 — see `discover.ts`'s `runWithOneRetry` for the
      // argument and the Spec Change Log for the decision. A turn the core
      // refused to issue was never billed, and `attempts` is the billed count.
      return { refused: false, envelope: cancelledTurn<T>(slot), attempts: attempt - 1 }
    }
    // Story 2-5c — PER-ATTEMPT GATES, only when an evaluation supplied an
    // admission: the ledger's question, then the experiment's, for every role and
    // every retry. The call sites' own gates still run. After admission resolves
    // the signal is read again, and nothing is awaited between that check and
    // `runTurn`.
    let settle: SettleRequest | undefined
    let admitted: AdmittedTurn | undefined
    if (input.admission !== undefined) {
      const failure = last === undefined ? {} : { failure: last as Envelope<unknown> }
      if (!mayISpend(input.ledger, "judge")) return { refused: true, attempts: attempt - 1, ...failure }
      const decision = await input.admission.admit({ stage: "judge", slot, attempt })
      if (!decision.ok) return { refused: true, attempts: attempt - 1, admissionReason: decision.reason, ...failure }
      if (input.signal?.aborted) {
        await decision.settle({ kind: "not-issued" })
        return { refused: false, envelope: cancelledTurn<T>(slot), attempts: attempt - 1 }
      }
      settle = decision.settle
      admitted = stageGatedTurn(
        decision.turn,
        () => mayISpend(input.ledger, "judge"),
        "judge",
        (reason) => recordRefusedStep(input.ledger, "judge", reason),
        () => void stopsThisTurn.push(recordStepCapStop(input.ledger, "judge", slot, attempt)),
      )
    }
    let envelope: Envelope<T>
    let threw = false
    try {
      envelope = await input.backend.runTurn(
        slot,
        instructions,
        prompt,
        schema,
        input.signal,
        admitted,
        input.variant === undefined ? undefined : { variant: input.variant },
      )
    } catch (error) {
      // A backend is supposed to return failures, not throw them (spine,
      // Errors). One judge role throwing must not cost the finding its verdict,
      // let alone cost the stage the rest of the findings.
      threw = true
      envelope = {
        ok: false,
        slot,
        failure: "transport-error",
        message: error instanceof Error ? error.message : "backend threw a non-Error value",
      }
    }
    // FR10 / AC1 (story 2.3) — THE ORDERED RECORD: unknown marker first, else
    // `tokens`, else nothing. `core/stages/discover.ts` carries the full
    // argument — the fabricated `emptyTokenUsage()` this replaces, why the
    // marker wins when a backend sends both, and why it is `else` and not two
    // `if`s. The rule is the same here, and the retry loop is untouched:
    // unquantified usage never authorizes a retry
    // (`evaluation-protocol.md:311-327`).
    if (envelope.usageUnknown) {
      recordUnknownTurn(input.ledger, {
        slot,
        stage: "judge",
        attempt,
        executionId: envelope.usageUnknown.executionId,
        why: envelope.usageUnknown.why,
      })
    } else if (envelope.tokens) {
      recordTurn(input.ledger, { slot, stage: "judge", attempt, tokens: envelope.tokens })
    }
    if (settle !== undefined) await settle(settlementOf(envelope, threw))
    if (envelope.cleanupUnresolved) cleanups.push({ slot, why: envelope.cleanupUnresolved.why })
    if (envelope.ok) {
      for (const stop of stopsThisTurn) stop.answered = true
      return { refused: false, envelope, attempts: attempt }
    }
    // A turn the backend ended before its prompt was sent is not an attempt.
    if (envelope.failure === "cancelled") {
      return { refused: false, envelope, attempts: endedBeforePrompt(envelope) ? attempt - 1 : attempt }
    }
    // Ledger #7 — a host-reported abort gets no second attempt.
    if (envelope.failure === "host-aborted") return { refused: false, envelope, attempts: attempt }
    // A REFUSED REQUEST IS NOT RETRIED, as in `discover.ts`'s `runWithOneRetry`:
    // an attempt the backend classified as a refusal (`Refusal`) ends the slot's
    // attempts, on the first attempt or the retry. Its usage is recorded above.
    // `refused` stays false: that field means an admission or budget refusal,
    // not a request the provider refused.
    if (envelope.refusal !== undefined) return { refused: false, envelope, attempts: attempt }
    last = envelope
  }
  return { refused: false, envelope: last!, attempts: 2 }
}

// ---------------------------------------------------------------------------
// Prompts — where AD-18's four new spans are built
// ---------------------------------------------------------------------------

/**
 * The finding itself, as span 2 — the SAME label `core/stages/debate.ts` uses,
 * reused rather than duplicated so the two cannot drift into two framings of one
 * kind of text.
 *
 * EVERY CELL GOES THROUGH `oneLine`. These lines are MAD's own frame INSIDE the
 * span, so a `claim` carrying a line break plus a plausible `Reasoning: …` forges
 * a MAD-labelled line the fence cannot stop — the forgery impersonates the frame
 * from inside the span rather than escaping it. `locus.file` is a discovery
 * model's free string and is a cell like any other.
 */
function findingSpan(finding: Finding): string {
  const { startLine, endLine } = finding.locus
  const file = oneLine(finding.locus.file)
  const locus =
    startLine === undefined
      ? file
      : endLine === undefined || endLine === startLine
        ? `${file}:${startLine}`
        : `${file}:${startLine}-${endLine}`
  const lines = [`File: ${locus}`, `Claim: ${oneLine(finding.claim)}`]
  if (finding.reasoning.trim().length > 0) {
    lines.push(`Reasoning: ${oneLine(finding.reasoning)}`)
  }
  return material("finding locus, claim and reasoning", lines.join("\n"))
}

/**
 * AD-9 — co-discovery renders as a fraction with its denominator, and a
 * lens-sourced finding renders "not applicable", never `0` and never `1/1`.
 *
 * It is MAD-COMPUTED, so it sits outside every span. `pipeline-stages.md` §5
 * keeps it visible to the judge on purpose: how many models raised something
 * unprompted is evidence about the finding, unlike who they were, which is what
 * the anonymizer removes.
 */
function coDiscoveryLine(finding: Finding): string {
  if (finding.source === "lens") {
    return `Co-discovery: not applicable — this finding was found by a prompted search, so it claims no unprompted agreement.`
  }
  const co = finding.coDiscovery
  if (!co) return `Co-discovery: not recorded.`
  return `Co-discovery: ${co.raised} of ${co.answered} reviewers raised this independently.`
}

/**
 * AD-10 — severity is stated and immediately fenced off: the judge is told the
 * number so it can weigh how much the answer matters, and told not to revisit it
 * because routing already depended on it.
 *
 * WHO RECORDED IT IS CONDITIONAL (code review 2026-08-28). `effectiveSeverity` is
 * `clusterSeverity ?? severity`, and `clusterSeverity` is the highest severity
 * across a cluster's members, set only when it differs from the canonical's own
 * (`finding.ts:248`). On a merged finding the number therefore came from a
 * DIFFERENT reviewer than the one whose claim is shown two lines below it.
 * "As recorded by the reviewer who raised it" is then false — MAD stating
 * something untrue about its own run (AD-6), in the one block that exists to
 * carry facts MAD computed.
 */
function severityLine(finding: Finding): string {
  const merged =
    finding.clusterSeverity !== undefined && finding.clusterSeverity !== finding.severity
  return merged
    ? `Severity: ${effectiveSeverity(finding)} — the highest recorded across the reviewers whose ` +
        `findings were merged into this one, which is not necessarily the reviewer whose claim ` +
        `is shown below. It is not yours to change.`
    : `Severity, as recorded by the reviewer who raised it: ${effectiveSeverity(finding)}. It is ` +
        `not yours to change.`
}

/**
 * WHAT KIND OF ROOM this came out of, said only when that changes what the
 * transcript means (code review 2026-08-28).
 *
 * `converged` is three different rooms wearing one word. `finding.ts:121` spells
 * the difference out — `uncontested` is "ONE voice was ever heard… not the same
 * fact as agreement and must never render as one", `unsure` is unanimous
 * uncertainty — and the story's Design Note names telling them apart as the whole
 * reason `ExitReason` became a typed field. Story 6 shipped reading it in exactly
 * one place, for `withdrawn`, so an uncontested finding took the full four-turn
 * path and its Logic Evaluator was asked to rate "each side" of a one-sided room.
 *
 * MAD-computed, so it sits outside every span. Emitted ONLY for the two reasons
 * that mislead: an ordinary argued finding's prompt is byte-identical to what
 * story 6 shipped, which keeps story 9's control arm unmoved everywhere the
 * distinction does not apply.
 */
function roomLine(finding: Finding): string[] {
  if (finding.exit !== "converged") return []
  switch (exitReasonOf(finding)) {
    case "uncontested":
      return [
        `The room did NOT contest this: only the participant who raised it ever spoke. Nobody ` +
          `disagreed because nobody else answered, which is not agreement.`,
      ]
    case "unsure":
      return [
        `Every standing position in the room was UNSURE. That is unanimous uncertainty, not a ` +
          `settled question.`,
      ]
    default:
      return []
  }
}

/**
 * The header every judge turn shares: what MAD is asking about, and the facts
 * MAD itself computed.
 *
 * `withChange` (code review 2026-08-28). The Logic Evaluator gets no diff, so it
 * must not get the HEADING either. `preamble` used to end with
 * `# The change under review` unconditionally and `buildLogicEvalPrompt` then
 * supplied no body, so that prompt rendered a MAD-authored heading with nothing
 * under it — content asserted and not there (AD-6), read by a model that has just
 * been told it cannot open the repository. The existing test asserts only that the
 * span LABEL is absent, which an empty heading satisfies.
 */
function preamble(
  finding: Finding,
  heading: string,
  mode: string,
  withChange = true,
): string[] {
  const lines = [
    heading,
    ``,
    `You are looking at ONE claimed defect. ${mode}`,
    ``,
    coDiscoveryLine(finding),
    severityLine(finding),
    ...roomLine(finding),
    ``,
  ]
  if (withChange) lines.push(`# The change under review`, ``)
  return lines
}

/**
 * Span 4 — the anonymized exchange. `A`/`B`/`C` in a randomized order, with the
 * author's letter named separately because "a finding dies only when its author
 * withdraws" is a rule the judge has to be able to apply.
 */
function transcriptSection(transcript: AnonymizedTranscript): string[] {
  if (transcript.empty) return []
  const who =
    transcript.authorLabel === undefined
      ? `The participant who raised the finding never answered in the exchange.`
      : `Participant ${transcript.authorLabel} is the one who raised the finding.`
  return [
    ``,
    `# The exchange`,
    ``,
    // MAD-authored, so it gets NO span: framing MAD's own sentence as material
    // would tell the model to disregard the one line here that is a fact about
    // the room rather than a claim made inside it.
    who,
    ``,
    material("anonymized debate transcript", transcript.rows.join("\n")),
    // B5 — MAD's own record of position changes, outside the span: letters,
    // round numbers, MAD ids and counts only (`anonymize`'s `referenceNotes`).
    ...(transcript.referenceNotes.length === 0
      ? []
      : [
          ``,
          `# Position changes MAD recorded`,
          ``,
          `MAD recorded these facts about position changes. A citation shows that the cited entry was shown ` +
            `to the speaker, not that it persuaded them; neither these facts nor their absence is a rule for ` +
            `your answer.`,
          ...transcript.referenceNotes,
        ]),
  ]
}

/**
 * B5 — the debate's open questions, for the Fact-Checker only: inside their own
 * span, one escaped row each, under the transcript's anonymized letters.
 */
function openQuestionsSection(transcript: AnonymizedTranscript): string[] {
  if (transcript.openQuestions.length === 0) return []
  return [
    ``,
    `# Open questions from the debate`,
    ``,
    material("open questions from the debate", transcript.openQuestions.join("\n")),
  ]
}

/** Span 5 — the extractor's own prose, plus the pointers it kept. */
function evidenceSection(evidence: string | undefined): string[] {
  if (evidence === undefined) return []
  return [``, `# Evidence extracted from the exchange`, ``, material("extracted evidence", evidence)]
}

/**
 * `evidence` + `pointers`, as ONE body for span 5.
 *
 * The pointers are a MAD-formatted list inside the span, so each is a cell and is
 * escaped and quoted for the reason the transcript rows are: a pointer carrying a
 * line break would forge a row of MAD's shape inside a correctly labelled block.
 */
function evidenceBody(envelope: EvidenceEnvelope): string {
  // THE PROSE IS NOT CELL-ESCAPED, and that is a decision rather than an
  // omission (code review 2026-08-27). Prose containing its own
  // `Places pointed at:` line would render a second list of MAD's shape inside
  // the span — but both halves have ONE author, the extractor, so nothing is
  // impersonated: a fabricated pointer in the prose is a fabricated pointer the
  // same model could have put in `pointers`. What cell escaping exists to stop is
  // one party forging another's row (a debate turn nobody took) or content
  // falsifying a MAD attestation (a file count that disagrees with the list), and
  // neither is reachable here — MAD attests nothing about these pointers, it
  // relays them. Escaping the prose would collapse its paragraphs and make the
  // one span the aggregator most needs to read unreadable.
  const pointers = envelope.pointers ?? []
  // The PROSE is a block and is not collapsed: it is meant to be read as prose,
  // and collapsing its paragraphs would make it unreadable for the reason
  // collapsing a diff would. Nothing frames it for content to forge. The pointer
  // list below it IS a MAD-owned frame, so its items are escaped one by one.
  if (pointers.length === 0) return envelope.evidence
  return [
    envelope.evidence,
    ``,
    `Places pointed at:`,
    ...pointers.map((pointer) => `- ${oneLine(pointer)}`),
  ].join("\n")
}

function buildExtractPrompt(
  input: JudgeInput,
  finding: Finding,
  transcript: AnonymizedTranscript,
): string {
  return [
    ...preamble(
      finding,
      `# Extract the evidence`,
      `A reviewer raised it and it was argued. Pull the evidence out of that argument.`,
    ),
    input.input,
    ``,
    `# The finding`,
    ``,
    findingSpan(finding),
    ...transcriptSection(transcript),
  ].join("\n")
}

/**
 * The `git blame` MAD ran itself, as its own labelled section (story 10).
 *
 * TWO PARTS AND THE SPLIT IS AD-18. The sentence saying MAD ran the command is
 * MAD's, and it sits OUTSIDE the span — it is the only line in the section that
 * is a fact about the RUN, and framing it as material would tell the model to
 * weigh MAD's own attestation as somebody's evidence. The blame body is
 * repository text written by whoever wrote those commits, so it goes INSIDE.
 *
 * Absent when MAD ran nothing, and an absent section is the honest render of
 * that: an empty heading is a claim that something was withheld.
 */
function blameSection(blame: string | undefined): string[] {
  if (blame === undefined) return []
  return [
    ``,
    `# What \`git blame\` says about the lines this finding cites`,
    ``,
    `MAD ran this command itself. It is not a check any model reported having run: it is the ` +
      `repository's own record of who last changed those lines, when, and under what commit ` +
      `message. Where it contradicts the finding, it outranks the finding.`,
    ``,
    material("git blame output", blame),
  ]
}

function buildFactCheckPrompt(
  input: JudgeInput,
  finding: Finding,
  transcript: AnonymizedTranscript,
  evidence: string | undefined,
  argued: boolean,
  blame: string | undefined,
): string {
  return [
    ...preamble(
      finding,
      `# Check it against the code`,
      argued
        ? `It was ARGUED. A later step decides the verdict — do not state one.`
        : `It was NEVER ARGUED. Nobody has challenged it and there is no later step: you are its first and only skeptic, so state a verdict as well.`,
    ),
    input.input,
    ``,
    `# The finding`,
    ``,
    findingSpan(finding),
    ...evidenceSection(evidence),
    // BEFORE the transcript fallback, so the executed evidence is read before the
    // argument it is there to test.
    ...blameSection(blame),
    // The raw transcript goes to the fact-checker ONLY when there is no extracted
    // evidence to give it instead — the extractor's turn dropped out. Sending
    // both would double the tokens for one argument and give the checker two
    // versions of it to reconcile.
    ...(evidence === undefined ? transcriptSection(transcript) : []),
    // B5 — on both paths, whether or not the transcript is shown.
    ...openQuestionsSection(transcript),
  ].join("\n")
}

function buildLogicEvalPrompt(
  finding: Finding,
  transcript: AnonymizedTranscript,
  evidence: string | undefined,
): string {
  return [
    ...preamble(
      finding,
      `# Rate the reasoning`,
      `Judge how well each side argued. You cannot open the repository; a separate step has.`,
      // NO change under review, AND NO HEADING FOR IT (code review 2026-08-28).
      // The Logic Evaluator is forbidden from checking facts, and handing it the
      // diff is an invitation to try — the one input that would let it
      // manufacture the tool-less second opinion the instruction exists to
      // prevent. The heading has to go with the body: an empty section is a
      // claim that the change was withheld.
      false,
    ),
    `# The finding`,
    ``,
    findingSpan(finding),
    ...transcriptSection(transcript),
    ...evidenceSection(evidence),
  ].join("\n")
}

/**
 * `factCheck` here is the checker's OWN words and nothing else — MAD's
 * VERIFIED/UNVERIFIED attestation is added below, OUTSIDE the span (AD-18).
 * Passing the prefixed string would put MAD's own sentence inside a block whose
 * notice tells the model to weigh it as somebody's evidence.
 */
function buildAggregatePrompt(
  input: JudgeInput,
  finding: Finding,
  evidence: string | undefined,
  factCheck: string | undefined,
  factVerified: boolean,
  logicEval: string | undefined,
  blame: string | undefined,
  madExecuted: boolean,
): string {
  const lines = [
    ...preamble(finding, `# Decide it`, `Decide whether the defect is real.`),
    input.input,
    ``,
    `# The finding`,
    ``,
    findingSpan(finding),
    ...evidenceSection(evidence),
  ]

  lines.push(``, `# What the check against the code found`, ``)
  if (factCheck === undefined) {
    // AD-6 — a missing input is stated, never silently treated as an empty one.
    lines.push(`The check did not complete: the model that was asked to run it did not answer.`)
  } else {
    // MAD's OWN attestation, outside the span, because MAD computed it: the slot
    // reported no tool capability, or the checker reported opening nothing.
    // THREE BRANCHES, not two (story 10). The third is the one that is not a
    // claim: MAD ran `git blame` over the cited lines itself, so the evidence
    // below the report was executed rather than reported. The other two are
    // unchanged and AD-13's second route still reaches them.
    lines.push(
      madExecuted
        ? `This check was VERIFIED BY MAD: MAD ran \`git blame\` over the lines this finding cites, itself. That output is below, and it is executed evidence rather than a check a model reported having run.`
        : factVerified
          ? `This check was VERIFIED: files were opened or commands were run. MAD did not run any of them itself — this is the checker's own report of what it did.`
          : `This check was UNVERIFIED: nothing was opened and nothing was run, so no fact has been established by it.`,
      ``,
      material("code check report", factCheck),
    )
  }

  lines.push(...blameSection(blame))

  if (logicEval !== undefined) {
    lines.push(
      ``,
      `# How well each side argued`,
      ``,
      `This is advisory and it loses to the check above wherever the two disagree.`,
      ``,
      material("argument quality rating", logicEval),
    )
  }

  return lines.join("\n")
}

// ---------------------------------------------------------------------------
// The stage
// ---------------------------------------------------------------------------

/**
 * How many failures a warning MESSAGE names before it stops listing and starts
 * counting. Shared by the two accumulating warnings this stage raises — the
 * blame failures and the trace failures — because the reason is the same one in
 * both: a message that lists fifty of anything teaches the reader to skip the
 * block. Named for failures rather than for blame, since it is no longer only
 * blame's.
 */
const MAX_FAILURES_SHOWN = 5

function failureExamples(failures: readonly string[]): string {
  const shown = failures.slice(0, MAX_FAILURES_SHOWN)
  const rest = failures.length - shown.length
  return `${shown.join("; ")}${rest > 0 ? ` (+${rest} more, all of them in this warning's detail).` : "."}`
}

/**
 * How many trace failures the warning's DETAIL keeps.
 *
 * Unlike the blame failures, this list is bounded: one broken sink fails every
 * write of every finding, so an unbounded detail would grow with the size of the
 * run and carry fifty copies of one sentence. The TOTAL is always exact and is
 * reported separately — a capped list plus an exact count says more than an
 * uncapped list of duplicates.
 */
const MAX_OBSERVATION_FAILURES_KEPT = 20

/** One trace failure, as the warning's message names it. */
function observationFailureLine(failure: ToolObservationFailure): string {
  const where = failure.observationId === undefined ? failure.where : `${failure.where} ${failure.observationId}`
  return `${where}/${failure.write} — ${oneLine(failure.why)}`
}

/** MAD's own words for what a check without tools is worth (AD-13). */
const UNVERIFIED_PREFIX = "UNVERIFIED (no file was opened and no command was run) — "
const VERIFIED_PREFIX = "VERIFIED (self-reported: the checker says it opened files or ran commands) — "
/**
 * The THIRD prefix (story 10, CAP-8) — and the only one of the three that is not
 * a claim about a model.
 *
 * `VERIFIED_PREFIX` above says a check happened because the slot declares tool
 * capability and the checker reported using it; both halves are things a model
 * asserts about itself. This one says a check happened because MAD ran the
 * command. The two must be tellable apart on the finding's own row, which is why
 * there are three strings rather than one string and a boolean nobody renders.
 */
const MAD_EXECUTED_PREFIX = "VERIFIED BY MAD (`git blame` run by MAD over the cited lines) — "

function instructionFor(input: JudgeInput, role: JudgeRole): InstructionSet {
  return input.instructions?.[role] ?? resolveInstructions({ taskType: "coding", role })
}

/**
 * Descending severity, stable within a band.
 *
 * The array is NEVER reordered — `rank` is output's field and this stage does not
 * touch it. Only the VISIT order changes, and it changes for AD-6d's sake: when
 * the budget runs out mid-stage, the tokens that were left went to the worst
 * findings rather than to whichever happened to be first in the array. It is
 * deterministic, so two runs over one input strand the same set.
 */
function visitOrder(findings: readonly Finding[]): Finding[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        severityRank(effectiveSeverity(b.finding)) - severityRank(effectiveSeverity(a.finding)) ||
        a.index - b.index,
    )
    .map((entry) => entry.finding)
}

/** The author withdrew in debate, so there is nothing left to adjudicate. */
function authorWithdrew(finding: Finding): boolean {
  return finding.exit === "converged" && exitReasonOf(finding) === "withdrawn"
}

export async function judge(input: JudgeInput): Promise<JudgeStageResult> {
  const { findings, clock, ledger } = input
  const runId = input.runId ?? "run"
  const warnings: Warning[] = []

  // REFUSED BEFORE THE STAGE DOES ANYTHING. `observationTimeoutMs` is a
  // construction seam with a shipped default, and every invalid value —
  // zero, negative, `NaN`, past the timer ceiling — schedules for right now, so a
  // stage that accepted one would abandon every observation while appearing to
  // bound them. A caller that passes one has a bug, and a bug at a seam is worth
  // a throw rather than a run whose trace is silently empty.
  if (input.observationTimeoutMs !== undefined) {
    const problem = deadlineProblem("JudgeInput.observationTimeoutMs", input.observationTimeoutMs)
    if (problem !== null) throw new RangeError(problem)
  }

  // Story 2.3 — the two facts a judge turn carries that are not a verdict.
  // `core/stages/discover.ts` carries the argument for both: the unknowns live
  // on the LEDGER, which is the run's one record of money, and this marks its
  // high-water point so the tail is exactly what judging recorded; cleanups have
  // no home on the record, so the stage carries them to the warning it raises.
  const unknownBefore = unknownUsageCount(ledger)
  const cleanups: { slot: string; why: string }[] = []

  const counts = {
    judged: 0,
    adjudicated: 0,
    verifiedIndependently: 0,
    factChecksDroppedOut: 0,
    notExamined: 0,
    withdrawnByAuthor: 0,
    upheld: 0,
    ruledInvalid: 0,
    notAdjudicated: 0,
    unresolved: 0,
    // AD-6f — the cancellation share of `unresolved`, kept as a count rather
    // than derived at the end, so the record carries the split the two warnings
    // and the JUDGE summary all print.
    unresolvedByCancellation: 0,
    factChecksUnverified: 0,
    /**
     * CAP-8 (story 10) — fact-checks where MAD RAN THE CHECK ITSELF.
     *
     * Its own number beside `factChecksUnverified` rather than folded into it,
     * on the `factChecksDroppedOut` vs `factChecksUnverified` precedent: two
     * adjacent facts never share one counter. "Nothing was established" and
     * "MAD executed the evidence rather than being told about it" are different
     * facts about the same check, and a reader discounting a run needs both.
     */
    factChecksMadExecuted: 0,
    turns: 0,
    attempts: 0,
  }

  const droppedOut: string[] = []
  /** Refusals seen so far, earlier stages' first; see `excludeCovered`. */
  const refusals: SlotRefusal[] = [...(input.refusals ?? [])]
  const untooled: string[] = []
  /**
   * AD-6 / T4 — every `git blame` MAD tried to run and could not, one entry per
   * finding, folded into ONE `blame-unavailable` warning at the end of the stage.
   *
   * Accumulated rather than raised per finding for `untooled`'s and
   * `droppedOut`'s reason exactly: a warning per finding over a run where the
   * worktree is not a git repository would print the same fact fifty times and
   * teach the reader to skip the warning block, which is the one outcome AD-6
   * cannot afford. Each finding still carries its OWN history entry, so a reader
   * scanning one row sees it there.
   */
  const blameFailures: string[] = []

  /**
   * Story 2-7a — every observation this stage could not write, folded into ONE
   * `tool-observation-failed` warning.
   *
   * SEPARATE FROM `blameFailures` IN CONTROL FLOW, not merely in wording. An
   * observer that rejects has said nothing about git: reporting it under
   * `blame-unavailable` would tell a reader the repository's history was missing
   * from a verdict it was in fact present for, and would put a trace bug in
   * MAD's voice as a repository fact.
   */
  const observationFailures: ToolObservationFailure[] = []
  /** Exact, even where the list above stopped keeping examples. */
  let observationFailureCount = 0

  /**
   * Keep a trace failure: the count always, the failure itself up to the bound.
   *
   * The core's own failures are kept HERE rather than pushed through the
   * observer's `failed`, because the observer is the thing that just failed and
   * a record that depends on it would be lost exactly when it is needed. The
   * adapter has no such fallback — it holds no run record — so its failures come
   * back through `takeFailures` below and land in this same list.
   */
  const keepObservationFailure = (failure: ToolObservationFailure): void => {
    observationFailureCount += 1
    if (observationFailures.length < MAX_OBSERVATION_FAILURES_KEPT) observationFailures.push(failure)
  }

  /**
   * Write one tool-action fact, or record that it could not be written.
   *
   * AWAITED BY EVERY CALLER, AND BOUNDED (story 2-7c). A SUCCESSFUL request
   * write is durable before the judge awaits the call it describes or moves to
   * the next finding. The call itself starts first (trace version 2), so an
   * adapter may write its invocation just before the request; the trace reader
   * joins the two and still treats any other unjoined invocation as an
   * integrity failure rather than a race.
   *
   * WHAT A TIMEOUT CHANGES IS THE FAILED PATH ONLY. Past the deadline the write
   * is abandoned, the observation is INCOMPLETE — never a durable success — and
   * the judge continues under the failure semantics that already existed: the
   * failure is kept here, the stage raises `tool-observation-failed`, and no
   * verdict, count or citation moves. Before this bound the alternative was not
   * a stronger guarantee but an unbounded stall, one finding at a time.
   */
  const observe = async (
    write: ToolObservationWrite,
    observationId: string,
    send: (sink: ToolObservation) => Promise<void>,
  ): Promise<void> => {
    const sink = input.toolObservation
    if (sink === undefined) return
    const outcome = await awaitObservationWrite(() => send(sink), { ...(input.observationTimeoutMs === undefined ? {} : { timeoutMs: input.observationTimeoutMs }) })
    if (outcome.kind === "settled") return
    keepObservationFailure({
      where: "core",
      write,
      observationId,
      why:
        outcome.kind === "timed-out"
          ? observationTimeoutReason(write, outcome.ms)
          : outcome.error instanceof Error
            ? outcome.error.message
            : String(outcome.error),
    })
  }

  // AD-6b — the MODEL behind a slot id. ONE helper, in `core/domain/roster.ts`,
  // shared with `core/stages/debate.ts` rather than copied into it (story 7, code
  // review 2026-08-30). Only its `roster.slots` term is reachable from here:
  // `core/judge/slots.ts` builds the eligible set from the pool alone, so no lens
  // slot ever takes a judge role and no lens slot can drop out of this stage.
  const modelOf = (slot: string): string => modelNameOf(input.roster, slot)

  /**
   * Which of the three exhaustion facts applies to this finding.
   *
   * The discriminator is TURNS, not which finding the gate happened to refuse on
   * — and that is the whole subtlety. The gate is checked at the TOP of a
   * finding's work, so the finding it refuses on is usually one that never got a
   * turn; calling that "while it was being judged" would be false of exactly the
   * common case. `turnsBefore` is the count as this finding started, so
   * `counts.turns > turnsBefore` means this finding really did spend something.
   */
  let turnsBefore = 0
  const strandedWhere = (): StrandedWhere => {
    // Under the unknown-usage stop the budget may be far from spent, so the clause names no budget.
    const unknownStop = stoppedOnUnknownUsage(ledger)
    if (counts.turns === 0) {
      return unknownStop
        ? `before judging could start — the run had stopped spending by the time judging began`
        : `before judging could start — the budget was already spent by the time judging began`
    }
    return counts.turns > turnsBefore
      ? `while it was being judged`
      : unknownStop
        ? `before it could be judged at all — the run had stopped spending before its turn`
        : `before it could be judged at all — an earlier finding used the last of the budget`
  }

  /** One place records a verdict, so it cannot be written without its entry. */
  const recordVerdict = (finding: Finding, verdict: Verdict, body: string, actor = "mad"): void => {
    finding.verdict = verdict
    appendEntry(finding, {
      stage: "judge",
      actor,
      at: clock.now(),
      kind: `judge-verdict-${verdict}`,
      body,
    })
    if (verdict === "upheld") counts.upheld += 1
    else if (verdict === "judge-ruled-invalid") counts.ruledInvalid += 1
    else if (verdict === "withdrawn-by-author") counts.withdrawnByAuthor += 1
    else counts.notAdjudicated += 1
  }

  /**
   * AD-6b — a turn that failed twice, or was refused on its only attempt, is
   * reported once per slot, by name, AND THE SLOT IS DROPPED FOR THE REST OF
   * THE STAGE.
   *
   * Warning-only was the shape until code review 2026-08-27, and it repeated
   * exactly the defect story 5's review found in debate: a dead model stayed in
   * the rotation and cost two attempts on every remaining finding, silently,
   * because the duplicate warning was suppressed and nothing else changed. The
   * judge visits every finding, so the waste is per finding rather than per
   * round — twenty findings past a dead slot is forty billed calls to a model
   * the run has already reported as gone.
   *
   * Dropping it is also what makes the warning TRUE: it says the run continued
   * without the slot, and now it does. The trade — a transient failure is not
   * retried on a later finding — is the trade AD-6b already makes inside one
   * turn, applied at the stage's granularity rather than contradicted at it.
   */
  const noteDropOut = (
    slot: string,
    role: JudgeRole,
    failure: { message: string; raw?: unknown; refusal?: Refusal },
    { retryRefused = false, attempts }: { retryRefused?: boolean; attempts?: number } = {},
  ): void => {
    if (failure.refusal !== undefined) refusals.push({ slot, refusal: failure.refusal })
    if (droppedOut.includes(slot)) return
    droppedOut.push(slot)
    const { message, refusal } = failure
    const shape = failure.raw === undefined ? undefined : payloadShape(failure.raw)
    // A REFUSED request (`Refusal`) on the first attempt was not retried, and
    // the warning says so rather than counting two attempts.
    const refusedOnly = !retryRefused && refusal !== undefined && attempts !== undefined && attempts < 2
    const lost = retryRefused
      ? `failed once, and its retry was refused, on the ${role} step and`
      : refusedOnly
        ? `was refused on its only attempt on the ${role} step (${describeRefusal(refusal)}), so it was not ` +
          `retried, and`
        : `failed twice on the ${role} step and`
    warnings.push({
      code: "model-dropped-out",
      stage: "judge",
      // AD-6b — THE MODEL, NOT ONLY THE SLOT (story 7). The wording here already
      // said "the model behind \`discovery-2\`" and then printed the slot id,
      // which named the thing it had just told the reader was not the point. A
      // reader had to cross-reference the ROSTER block by eye to learn which
      // model actually failed; AD-6(b) asks for "a warning naming it". The slot
      // is kept beside the model because every other line of the run — the
      // roster block, `raised by:`, the transcript — identifies a participant
      // by it. `discover.ts` set this shape first.
      message:
        `JUDGE TURN LOST: \`${modelOf(slot)}\` (slot ${slot}) ${lost} ` +
        `the run continued without it. Any finding it was asked about is decided on what the other ` +
        `steps produced, which is less than it should have been. (${message})` +
        (shape === undefined ? "" : ` The payload it returned: ${shape}.`),
      // `attempts` only when a retry was refused, which only an admission can do,
      // or when the turn carried a refusal: an ordinary failure's warning keeps
      // its shape.
      detail: {
        slot,
        model: modelOf(slot),
        role,
        message,
        ...(retryRefused ? { attempts: 1 } : refusal !== undefined && attempts !== undefined ? { attempts } : {}),
        ...(refusal === undefined
          ? {}
          : { refusal: { kind: refusal.kind, basis: refusal.basis, scope: refusal.scope } }),
        ...(shape === undefined ? {} : { payloadShape: shape }),
      },
    })
  }


  /**
   * A refusal covers every other slot on its route, or on its provider at
   * provider scope (`refusalCovers`). Before each finding's roles are
   * assigned, every eligible pool slot a refusal seen so far covers joins
   * `droppedOut`, warned about once. Roles already assigned for a finding keep
   * their slots, so a refusal seen on one finding applies from the next.
   */
  const excludeCovered = (): void => {
    if (refusals.length === 0) return
    for (const rosterSlot of input.roster.slots) {
      if (!input.answeredSlots.includes(rosterSlot.slot) || droppedOut.includes(rosterSlot.slot)) continue
      const by = coveringRefusal(refusals, rosterSlot)
      if (by === undefined) continue
      droppedOut.push(rosterSlot.slot)
      warnings.push({
        code: "model-dropped-out",
        stage: "judge",
        message:
          `MODEL DROPPED OUT OF JUDGING: \`${modelOf(rosterSlot.slot)}\` (slot ${rosterSlot.slot}) ` +
          `${coveredByRefusalWords(by)}. It takes no judge role on this finding or any later one.`,
        detail: { slot: rosterSlot.slot, model: modelOf(rosterSlot.slot), excludedBy: excludedByDetail(by) },
      })
    }
  }

  const ordered = visitOrder(findings)
  let exhausted = false
  /**
   * Story 2-5c — the experiment admission's reason, when an admission refusal
   * latched `exhausted` first. Every finding stranded on that latch is stranded
   * for this reason, and the run's own cap is not named.
   */
  let refusedBy: string | undefined
  let unavailable = false
  // AD-6f — a THIRD reason to stop, kept apart from `exhausted` for the reason
  // `core/stages/debate.ts` records at its own gate: "the budget ran out" and
  // "you pressed stop" are different facts, and one flag would print the first
  // over every run that was really the second.
  let cancelled = false

  // DECLARED BELOW THE STATE IT MUTATES (code review 2026-08-31). `stoppedHere`
  // closes over `cancelled` and `counts.unresolvedByCancellation`, and it used to
  // sit roughly thirty lines ABOVE the `let cancelled` it writes — working only
  // because the closure is never invoked until after that declaration has
  // executed. That is a temporal-dead-zone `ReferenceError` one refactor away,
  // and this file already places `turnsBefore` and `strandedWhere` below the
  // state they own.
  /**
   * AD-2 amended / AD-6f — A CANCELLED TURN IS NOT A DROP-OUT, and this stage
   * has four places it would silently become one.
   *
   * The per-finding gate above stops the run BETWEEN findings. This is the other
   * half: the stop can land between two of one finding's four role turns, and
   * every one of those four branches has an `else` that either blames the model
   * (`noteDropOut`) or writes a verdict from what the other steps produced. Both
   * are wrong here. Nothing failed, so no model is named; and a verdict assembled
   * out of a judging pass the user interrupted is a DECIDED finding on the page,
   * which is the exact "renders like a finished one" failure AD-6(f) exists to
   * prevent, applied one finding at a time.
   *
   * Returns whether the caller must abandon this finding. It strands it with the
   * cancellation reason and latches the flag, so every later finding takes the
   * gate above without issuing anything.
   */
  const stoppedHere = (finding: Finding, envelope: Envelope<unknown>): boolean => {
    if (envelope.ok || envelope.failure !== "cancelled") return false
    cancelled = true
    counts.unresolved += 1
    counts.unresolvedByCancellation += 1
    strandCancelled(finding, clock.now(), cancelledWhere())
    return true
  }

  /**
   * Story 2-5c — a role turn the admission refused takes the budget gate's path:
   * latch `exhausted`, count the finding unresolved and strand it. The call site
   * counted an allocation before issuing; it is returned when nothing was issued,
   * so the stranding sentence and `turns` match a gate that refused before asking.
   */
  /**
   * A role turn the stop cancelled before any attempt was issued returns its
   * allocation, as a refused one does in `refuseTurn`, so `turns` counts only
   * turns that asked a model. A refused outcome is left to the refusal branches.
   */
  const returnUnissued = (outcome: TurnOutcome<unknown> | RefusedTurn | undefined): void => {
    if (outcome === undefined || outcome.refused) return
    if (!outcome.envelope.ok && outcome.envelope.failure === "cancelled" && outcome.attempts === 0) counts.turns -= 1
  }

  const refuseTurn = (finding: Finding, outcome: RefusedTurn, slot: string, role: JudgeRole): void => {
    if (outcome.attempts === 0) counts.turns -= 1
    noteRefusedFailure(outcome, slot, role)
    if (!exhausted) refusedBy = outcome.admissionReason
    exhausted = true
    counts.unresolved += 1
    strand(finding, ledger, clock.now(), strandedWhere(), refusedBy)
  }

  /**
   * Ledger #7 — the one door every role's failure branch goes through. A turn
   * the host reported aborted is NOT a drop-out: the slot is not added to
   * `droppedOut`, so it keeps its role on later findings, and the model is not
   * named as failing. The caller's fallback (a `not-adjudicated` verdict, a
   * finding decided on what the other steps produced) runs either way, because
   * the turn still gave no answer.
   */
  const noteLost = (
    slot: string,
    role: JudgeRole,
    envelope: { failure: TurnFailure; message: string; raw?: unknown; refusal?: Refusal },
    attempts: number,
    finding: Finding,
  ): void => {
    if (envelope.failure === "host-aborted") {
      warnings.push(
        hostAbortedWarning({
          stage: "judge",
          slot,
          model: modelOf(slot),
          attempts,
          error: envelope.message,
          turn: `judge ${role}`,
          consequence:
            `any finding it was asked about is decided on what the other steps produced, or left ` +
            `not adjudicated, and the slot keeps its role on later findings.`,
          // `finding` lets the renderer tell a verdict this abort left unsettled
          // from one the evidence did not decide.
          extra: { role, finding: finding.id },
        }),
      )
      return
    }
    noteDropOut(slot, role, envelope, { attempts })
  }

  /**
   * A retry refused after a real failure keeps that failure: the model is named
   * as it would be after two failures, with the retry named as refused.
   */
  const noteRefusedFailure = (outcome: RefusedTurn, slot: string, role: JudgeRole): void => {
    if (outcome.failure !== undefined && !outcome.failure.ok) {
      noteDropOut(slot, role, outcome.failure, { retryRefused: true })
    }
  }

  const { signal } = input
  /**
   * AD-15 amended — every turn this stage issues goes through the budget's peak
   * half, including the two that fan out together below.
   *
   * IT IS ONLY EVER TWO TURNS HERE, and it is still routed through the limiter:
   * "applied wherever a stage fans out" is a rule a reader can check, and an
   * exception carved out for a small fan-out is a rule that has to be re-argued
   * at every call site. The judge is also the stage that runs LAST, so its two
   * turns per finding are competing with nothing else — the limiter costs it
   * nothing and keeps one statement true everywhere.
   */
  const withSlot = <T>(turn: () => Promise<T>): Promise<T> =>
    input.limiter ? input.limiter.run(turn) : turn()

  /**
   * The same three-way distinction `strandedWhere` draws, for the other cause.
   *
   * It is written out rather than shared because the two sentences differ in
   * more than a noun: a budget that ran out before judging began says "raise the
   * budget", and a stop before judging began says nothing of the kind. Sharing
   * the shape and interpolating the cause would produce "an earlier finding used
   * the last of the cancellation", which is how a template ends up saying
   * something nobody wrote.
   */
  const cancelledWhere = (): CancelledWhere => {
    if (counts.turns === 0) return `before judging could start`
    return counts.turns > turnsBefore ? `while it was being judged` : `before it could be judged`
  }

  for (const finding of ordered) {
    // Already dead: the budget ran out in debate. Its `unresolved` belongs to
    // that stage and is not rewritten here, and no turn is spent on it.
    if (finding.unresolved) continue
    // Never routed. `review()` always routes, so this is reachable only from a
    // caller driving the stage directly — and deciding a finding the pipeline
    // never triaged would invent a mode rather than derive one.
    if (finding.route === undefined) continue

    // The FREE verdict comes before the exhaustion check, and the order is the
    // point (code review 2026-08-27). A withdrawn finding costs no turn, so
    // reporting "the budget ran out" for one the run could decide for nothing is
    // false in the flattering direction — it blames the budget for a decision
    // that was never going to need it.
    if (authorWithdrew(finding)) {
      counts.judged += 1
      recordVerdict(
        finding,
        "withdrawn-by-author",
        `The reviewer who raised this withdrew it during the exchange. Recorded, not deleted — a ` +
          `withdrawn finding stays visible so a reader can see it was raised and dropped. No judge ` +
          `turn was spent on it.`,
      )
      continue
    }

    // AD-6f — CHECKED PER FINDING, and it yields to `exhausted` when the budget
    // latched FIRST (code review 2026-08-31).
    //
    // The original argument for putting this above the budget gate still holds
    // and is why the gate is here at all: cancellation is the one condition that
    // can become true between two findings without MAD doing anything, and a
    // finding stranded by a stop must not be told the budget ran out WHEN THE
    // BUDGET IS FINE. But that argument says nothing about the case where the
    // budget is not fine. With the gates in the old order, a run that exhausted
    // its budget and was THEN stopped reported "cancelled" for every remaining
    // finding here while `debate.ts` reported "budget" for its own — one run,
    // one situation, two causes, decided by nothing but which stage the reader
    // happened to be looking at.
    //
    // FIRST CAUSE TO LATCH WINS, which is the rule the frozen matrix already
    // states for a finding ("a finding already stranded by the budget keeps the
    // budget reason") lifted from the finding to the run. `exhausted` latches
    // when the budget gate first refuses, so testing it here makes the two
    // stages agree without either of them re-reading the other's flag.
    if (!exhausted && (cancelled || signal?.aborted)) {
      cancelled = true
      counts.judged += 1
      // RESET FIRST, for `exhausted`'s reason exactly (code review 2026-08-27):
      // `turnsBefore` is the count as THIS finding started, and this finding
      // starts having spent nothing.
      turnsBefore = counts.turns
      counts.unresolved += 1
      counts.unresolvedByCancellation += 1
      strandCancelled(finding, clock.now(), cancelledWhere())
      continue
    }

    if (exhausted) {
      counts.judged += 1
      // RESET FIRST (code review 2026-08-27). `turnsBefore` is the count as the
      // CURRENT finding started, and this finding starts having spent nothing.
      // Left at the previous finding's value, a finding that never got a turn was
      // told it ran out "while it was being judged" — true of the finding the gate
      // actually stopped on, false of every one after it.
      turnsBefore = counts.turns
      counts.unresolved += 1
      strand(finding, ledger, clock.now(), strandedWhere(), refusedBy)
      continue
    }

    counts.judged += 1
    turnsBefore = counts.turns

    excludeCovered()
    const slots = assignJudgeSlots({
      roster: input.roster,
      // The slots that answered discovery MINUS the ones that have since died in
      // this stage. Recomputed per finding rather than once, because the set
      // shrinks as the stage runs.
      answeredSlots: input.answeredSlots.filter((slot) => !droppedOut.includes(slot)),
      hasTools: (slot) => input.backend.capabilities(slot).tools,
      finding,
    })
    if (!slots) {
      // Nothing left that can judge — either no pool slot answered discovery at
      // all, or every one that did has since dropped out of this stage.
      //
      // CONTINUE, NOT BREAK (code review 2026-08-28). `break` left the loop, and
      // the loop is where the FREE verdicts are written: `authorWithdrew` is
      // checked at the top precisely because a withdrawal needs no model. Visit
      // order is severity-descending, so `break` made "does this withdrawn
      // finding get its verdict" depend on where it happened to sort against the
      // first slot-less one — and every finding below the break also vanished
      // from `judged`, so the count no reader could check disagreed with the
      // prose warning that replaced it.
      //
      // `assignJudgeSlots` is pure and spends nothing, so re-asking it per
      // finding costs a comparison, not a turn. It can also start SUCCEEDING
      // again — it never does today, but a stage whose skip condition is
      // re-evaluated cannot silently outlive its cause.
      unavailable = true
      counts.notExamined += 1
      // AD-6 — AND IT SAYS SO ON ITS OWN ROW (story 7). Until this entry existed
      // the skip wrote no `unresolved`, no `verdict` and nothing to `history`, so
      // the finding landed in the RESOLVED list with `renderJudge` silent — and a
      // silent `judge:` line is exactly what a finding the judge examined and left
      // undecided looks like. The JUDGE summary carried the count, but a reader
      // scanning one finding had no way to tell which of them it was.
      //
      // A HISTORY ENTRY, not a field and not a count: `history` is append-only and
      // already the judge's (AD-7/AD-8), `counts.notExamined` above is unchanged,
      // and no `Finding` field is added. MAD-authored throughout, so no span
      // (AD-18). `evidenceRank` matches three other kinds and not this one, so
      // ordering is untouched.
      appendEntry(finding, {
        stage: "judge",
        actor: "mad",
        at: clock.now(),
        kind: "judge-not-examined",
        body:
          `NEVER EXAMINED: no reviewer model was left to check, weigh or decide this finding — ` +
          `either none from the main pool answered discovery, or every one that did has since ` +
          `failed. It is reported exactly as it was raised.`,
      })
      continue
    }

    const transcript = anonymize(finding, `${runId}:${finding.id}`)
    // AC #1 — "the record shows anonymized debaters in a randomized order"
    // (code review 2026-08-28).
    //
    // `anonymize()` has always RETURNED `labels`, and its own doc comment says it
    // does so "for a human debugging a verdict" — but story 6 shipped with no
    // reader outside the tests, so the letters existed only inside prompts and in
    // whatever model prose happened to quote them. A verdict a reader cannot map
    // back to who argued it is the criterion unmet.
    //
    // A HISTORY ENTRY rather than a new field: `history` is append-only and
    // already the judge's (AD-7/AD-8), so this costs no domain field and no
    // second writer, and the mapping sits next to the verdict it explains.
    // MAD-authored throughout — the letters and slot ids are both MAD's, so no
    // span (AD-18); slot ids are cells in a MAD-owned frame, so each is escaped.
    if (!transcript.empty) {
      appendEntry(finding, {
        stage: "judge",
        actor: "mad",
        at: clock.now(),
        kind: "judge-anonymized",
        body: [
          `The exchange was shown to the judge with identities replaced, in an order seeded from ` +
            `the run id and this finding's id.`,
          ...[...transcript.labels.entries()].map(
            ([slot, label]) => `- ${label} = ${oneLine(slot)}`,
          ),
        ].join("\n"),
      })
    }
    /**
     * WHETHER THERE IS AN ARGUMENT TO WEIGH — and it is not the same question as
     * which way `route` sent the finding (code review 2026-08-27).
     *
     * `pipeline-stages.md` §5 defines adjudicate as "contested finding, ARRIVES
     * WITH A TRANSCRIPT", and the story's own matrix says the same. A finding
     * routed to debate whose room never produced a position — `exit: "stalled"`
     * with reason `silent`, which `debate.ts` settles before its first round —
     * arrives with no transcript at all. Deriving the mode from `route` alone
     * spent an extractor turn and a logic-evaluator turn on an empty exchange,
     * and told both models "it was argued", which was false.
     *
     * `deferred-work.md` recorded the condition on which to revisit "the mode is
     * derived from `route`": *"if the two ever stop being one-to-one — a third
     * mode, or a debate exit that changes the mode"*. This is that, and the
     * answer is still not a stored `judgeMode` field: it is derived from the
     * record, from two fields instead of one.
     */
    const argued = finding.route === "debate" && !transcript.empty

    let evidence: string | undefined
    let factCheckProse: string | undefined
    /** The checker's OWN words, with no MAD attestation in front of them (AD-18). */
    let factCheckMaterial: string | undefined
    let factVerified = false
    let logicEvalProse: string | undefined

    // ---- adjudicate: the extractor ----
    if (argued) {
      if (!mayISpend(ledger, "judge")) {
        exhausted = true
        counts.unresolved += 1
        strand(finding, ledger, clock.now(), strandedWhere(), refusedBy)
        continue
      }
      counts.turns += 1
      const slot = slots.byRole["evidence-extract"]
      const outcome = await withSlot(() =>
        runJudgeTurn(
          input,
          slot,
          instructionFor(input, "evidence-extract").text,
          buildExtractPrompt(input, finding, transcript),
          evidenceEnvelopeSchema,
          cleanups,
        ),
      )
      counts.attempts += outcome.attempts
      returnUnissued(outcome)
      if (outcome.refused) {
        refuseTurn(finding, outcome, slot, "evidence-extract")
        continue
      }
      if (outcome.envelope.ok) {
        evidence = evidenceBody(outcome.envelope.value)
        finding.evidence = evidence
        appendEntry(finding, {
          stage: "judge",
          actor: slot,
          at: clock.now(),
          kind: "judge-evidence",
          body: evidence,
        })
      } else if (stoppedHere(finding, outcome.envelope)) {
        continue
      } else {
        noteLost(slot, "evidence-extract", outcome.envelope, outcome.attempts, finding)
      }
    }

    // ---- the fact-check, and in adjudicate mode the logic evaluation beside it ----
    if (!mayISpend(ledger, "judge")) {
      exhausted = true
      counts.unresolved += 1
      strand(finding, ledger, clock.now(), strandedWhere(), refusedBy)
      continue
    }

    // ---- AD-13's FIRST route: MAD runs `git blame` itself (CAP-8, story 10) ----
    //
    // IT IS NOT A TURN. It costs wall-clock, not tokens, so it does not pass
    // through `mayISpend`, does not increment `counts.turns` and does not
    // increment `counts.attempts`. The No-new-dial constraint stands: if this
    // ever needs bounding, AD-15's existing ledger is where it is bounded, not
    // an eleventh dial. `scripts/lint-dependency-direction.ts`'s
    // `STAGE_MUST_NOT_METER` tripwire is what fails the build if that is ever
    // got wrong here.
    //
    // IT SITS BELOW THE BUDGET GATE ON PURPOSE. A finding the budget stranded
    // gets no blame either — there is no fact-check left for the citation to
    // reach, and running a command for a finding nobody will judge spends the
    // user's wall-clock on nothing.
    //
    // FOUR OUTCOMES AND ALL FOUR ARE RECORDED, because T3 and T4 are the same
    // requirement seen twice: the record must say which route ran, and a failure
    // must never read as "blame found no contradiction".
    let blameCitation: string | undefined
    let madExecuted = false
    /** CAP-5 — the `Tools` implementation marked the blame's failure as the run's stop. */
    let blameStopped = false
    const locus = finding.locus
    const blameAt = (): string =>
      locus === undefined
        ? `(no locus)`
        : `${oneLine(locus.file)}:${locus.startLine ?? "?"}-${locus.endLine ?? "?"}`

    // THE SAME FOUR OUTCOMES, ALSO RECORDED AS TOOL-ACTION FACTS (story 2-7a).
    //
    // `evaluation-protocol.md` §5 counts tool REQUESTS and tool EXECUTIONS
    // separately, and neither is readable from the entries below: the path and
    // the range survive only inside their English prose, and an entry saying a
    // citation was produced is not the same claim as "git ran". So each branch
    // also writes a request event and one terminal reading, phrased in
    // `core/judge/blame.ts` so this block chooses a branch and not a wording.
    //
    // NOTHING HERE IS MINTED WHEN NO OBSERVER IS PRESENT — not an id, not a
    // timestamp — because an id drawn from the clock would move every id after
    // it and the run's bytes with it.
    const callContext: ToolCallContext | undefined =
      input.toolObservation === undefined
        ? undefined
        : { runId, findingId: finding.id, observationId: clock.id("observation"), tool: "blame" }
    const observeRequest = async (request: ToolRequestState): Promise<void> => {
      if (callContext === undefined) return
      await observe("request", callContext.observationId, (sink) =>
        sink.request({ context: callContext, request, at: clock.now() }),
      )
    }
    const observeOutcome = async (outcome: ToolTerminalOutcome): Promise<void> => {
      if (callContext === undefined) return
      await observe("outcome", callContext.observationId, (sink) =>
        sink.outcome({ context: callContext, outcome, at: clock.now() }),
      )
    }

    // READ ONCE: the port is read a single time here, and its method and the
    // locus's fields once below, all before the stop is checked for the last time.
    const tools = input.tools
    if (tools === undefined) {
      await observeRequest({ kind: "unavailable", why: "no-port" })
      // AD-13's SECOND route, unchanged and still valid — this is not a
      // degradation and raises no warning. It is recorded because it is the ONLY
      // place the record says which of the two routes ran.
      appendEntry(finding, {
        stage: "judge",
        actor: "mad",
        at: clock.now(),
        kind: BLAME_KIND.noPort,
        body:
          `MAD RAN NOTHING ITSELF: no repository tool port was available to this run, so the ` +
          `check below is whatever the checking model did with its own tools and reported ` +
          `having done. That is a valid route and it is not proof.`,
      })
      await observeOutcome(BLAME_OUTCOME.noPort())
    } else if (locus === undefined || locus.startLine === undefined || locus.endLine === undefined) {
      await observeRequest({ kind: "not-made", why: "no-locus" })
      // A legal state, not an error: `core/domain/finding.ts` says a finding with
      // no single site carries `file` only. Recorded distinguishably from "blame
      // ran and found no contradiction", which is the whole point of the entry.
      appendEntry(finding, {
        stage: "judge",
        actor: "mad",
        at: clock.now(),
        kind: BLAME_KIND.noLocus,
        body:
          `NO LINES TO BLAME: this finding names no line range, so there was nothing for ` +
          `\`git blame\` to be run over. Nothing was checked against the repository's history ` +
          `and nothing was contradicted — those are different facts and this is the first.`,
      })
      await observeOutcome(BLAME_OUTCOME.noLocus())
    } else {
      // CAP-5 — WHERE THE STOP IS OBSERVED.
      //
      // - Before this finding is reached: the per-finding gate at the top of
      //   this loop, and on an argued finding `stoppedHere` on the extractor's
      //   cancelled envelope.
      // - Up to the call: the gate just below. Everything the call needs is
      //   read first, the port's method and the locus's fields included, so no
      //   getter runs between the gate and the call. A stop seen there strands
      //   the finding as the per-finding gate does, with no port call and no
      //   request recorded.
      // - From the call on: the port is called first, and only then is the
      //   `made` request written (tool-trace version 2), so a request recorded
      //   as made is always a call that happened. A stop raised while the
      //   request is written, by the observer itself included, lands after the
      //   call.
      // - Once the call is delegated, the stop is the `Tools` implementation's
      //   to observe: it launches nothing after the stop, sends SIGKILL to a
      //   running blame, returns no output once the stop has fired, and marks
      //   its failure `stopped`. The catch below reads that mark and strands the
      //   finding as cancelled, with no fact-check turn.
      // THE RANGE ASKED OF GIT IS BOUNDED, not only the citation rendered from
      // it (ledger triage 2026-09-09). `MAX_BLAME_ROWS` trimmed the OUTPUT, so
      // a finding citing lines 1-20000 still asked git to blame twenty thousand
      // lines and `parseBlamePorcelain` still parsed all of it, to throw away
      // all but forty. No new dial: this is the existing constant applied one
      // step earlier, where it is the same answer for the same reason — a
      // finding whose locus spans more lines than this is not pointing at a
      // line. The citation states the narrowing, because a head that names a
      // range git was never asked about is a false sentence.
      const file = locus.file
      const startLine = locus.startLine
      const askedEnd = Math.min(locus.endLine, startLine + MAX_BLAME_ROWS - 1)
      // THE METHOD IS READ BEFORE THE GATE. One that cannot be read, or is not
      // callable, is the port's own failure, but nothing was entered, so it is
      // not a call: no `made` request is recorded for it (see below).
      let blame: unknown
      let unreadable: string | undefined
      try {
        blame = tools.blame
        if (typeof blame !== "function") unreadable = `the port's blame is not callable (${typeof blame})`
      } catch (error) {
        unreadable = `the port's blame method could not be read: ${error instanceof Error ? error.message : String(error)}`
      }

      if (signal?.aborted) {
        cancelled = true
        counts.unresolved += 1
        counts.unresolvedByCancellation += 1
        strandCancelled(finding, clock.now(), cancelledWhere())
        continue
      }

      if (unreadable !== undefined) {
        // NO METHOD WAS ENTERED, SO NO REQUEST IS RECORDED: `made` means the
        // port was called. It is a blame failure like any other, with no
        // citation, and the `blame-unavailable` warning says so. With no
        // request there is no terminal reading either; a trace reader finds a
        // finding that reached the judge with no request event, and reads the
        // run as incomplete.
        blameFailures.push(`${blameAt()} — ${oneLine(unreadable)}`)
        appendEntry(finding, {
          stage: "judge",
          actor: "mad",
          at: clock.now(),
          kind: BLAME_KIND.failed,
          body:
            `GIT BLAME NOT RUN for ${blameAt()}: ${oneLine(unreadable)}, so MAD called nothing and ` +
            `produced no citation. This is NOT "the history contradicts nothing" — it is one class ` +
            `of evidence missing from any verdict reached on this finding.`,
        })
      } else {
        // THE CALL FIRST, IN THE GATE'S TURN, on the port it was read from.
        // `reflectApply` was captured at module load, so nothing injectable is
        // consulted between the check above and the call. A synchronous throw
        // becomes the call's rejection, and the rejection is handled at once, so
        // neither a failing port nor a request write that hangs leaves it
        // unhandled; the `await` below still sees it.
        let delegated: Promise<string>
        try {
          delegated = Promise.resolve(
            reflectApply(blame as Tools["blame"], tools, [file, startLine, askedEnd]) as Promise<string> | string,
          )
        } catch (error) {
          delegated = Promise.reject(error)
        }
        delegated.catch(() => undefined)

        // THEN THE REQUEST, NOW TRUE, AND AWAITED BEFORE THE ANSWER. A call whose
        // answer never comes back still has its request on record. A request
        // write that hangs, rejects or times out is kept as an observation
        // failure and does not alter the call. The range recorded is the one
        // ASKED OF GIT, clamp applied: a trace naming the finding's own end line
        // would name a range git was never asked about. The `Tools`
        // implementation may record its invocation before this request reaches
        // the trace; `ablation/adversarial-read.ts` joins the two in version-2
        // traces.
        await observeRequest({
          kind: "made",
          args: { path: file, startLine, endLine: askedEnd },
        })

        // ONE TERMINAL READING PER CALL, EMITTED BELOW THE `catch` RATHER THAN
        // INSIDE EITHER ARM. An observation failure must not be able to enter the
        // blame failure path, and the two are kept apart here in control flow
        // rather than by wording.
        let terminal: ToolTerminalOutcome | undefined
        try {
          const porcelain = await delegated
          const blamed = parseBlamePorcelain(porcelain)
          if (blamed.length === 0) {
            // GIT RAN AND SAID NOTHING USABLE, which is a failure and not an
            // absence of contradiction. Treated exactly as a throw is.
            blameFailures.push(`${blameAt()} — git blame produced no blamed lines`)
            appendEntry(finding, {
              stage: "judge",
              actor: "mad",
              at: clock.now(),
              kind: BLAME_KIND.failed,
              body:
                `GIT BLAME PRODUCED NOTHING for ${blameAt()}: the command ran and returned no ` +
                `blamed lines. No citation was produced, so nothing here was contradicted OR ` +
                `confirmed by the repository's history.`,
            })
            // ONE EXECUTION AND ONE FAILURE, not a non-execution. The command ran;
            // what it returned was unusable. `factChecksMadExecuted` keeps its own
            // meaning — usable citations — and is deliberately not reconciled with
            // this number.
            terminal = BLAME_OUTCOME.noRows()
          } else {
            blameCitation = renderBlameCitation(locus.file, locus.startLine, askedEnd, blamed)
            madExecuted = true
            counts.factChecksMadExecuted += 1
            // A HISTORY ENTRY, not a `Finding` field. AD-8's judge ownership list
            // is `evidence`, `factCheck`, `logicEval`, `verdict` plus history and
            // `unresolved`; widening it is a spine-level argument, not a story.
            // The judge already carries MAD-authored provenance this way three
            // times (`judge-anonymized`, `judge-not-examined`, the fact-check
            // pair), and `core/stages/output.ts` already reads history kinds, so
            // the renderer's extension point exists.
            appendEntry(finding, {
              stage: "judge",
              actor: "mad",
              at: clock.now(),
              kind: BLAME_KIND.executed,
              body: blameCitation,
            })
            terminal = BLAME_OUTCOME.executed()
          }
        } catch (error) {
          // A bad path, a line past end of file, an uncommitted line, a shallow
          // clone, a worktree that is not a git repository. The adapter refuses to
          // let a non-zero exit become empty output precisely so this branch is
          // reachable — `.nothrow()` alone would have delivered "" here and "" is
          // indistinguishable from "nothing contradicts the claim".
          const why = error instanceof Error ? error.message : String(error)
          if (toolFailureEvidence(error)?.stopped === true) {
            // CAP-5 — THE ADAPTER SAYS THE RUN'S STOP ENDED THIS CALL, and no
            // independent failure came first. That is a cancellation of this
            // finding, not a blame failure: no `blameFailures` entry, so no
            // `blame-unavailable` warning claims the finding was decided without
            // history. It is stranded below, after the terminal reading.
            blameStopped = true
            appendEntry(finding, {
              stage: "judge",
              actor: "mad",
              at: clock.now(),
              kind: BLAME_KIND.stopped,
              body:
                `GIT BLAME STOPPED for ${blameAt()}: ${oneLine(why)}. The run was cancelled, so no ` +
                `citation was produced and this finding is left undecided.`,
            })
          } else {
            blameFailures.push(`${blameAt()} — ${oneLine(why)}`)
            appendEntry(finding, {
              stage: "judge",
              actor: "mad",
              at: clock.now(),
              kind: BLAME_KIND.failed,
              body:
                `GIT BLAME FAILED for ${blameAt()}: ${oneLine(why)}. No citation was produced. This ` +
                `is NOT "the history contradicts nothing" — it is one class of evidence missing ` +
                `from any verdict reached on this finding.`,
            })
          }
          // WHAT THE ADAPTER KNEW, WHERE IT SAID SO. A `Tools` implementation may
          // attach the evidence the core cannot see — whether a shell ran at all —
          // and without it the reading is `unknown`. A thrown call is never read
          // as "git did not execute": that would turn a blind spot into a
          // measurement.
          terminal = blameFailureOutcome(error, oneLine(why))
        }
        if (terminal !== undefined) await observeOutcome(terminal)
      }
    }

    // CAP-5 — A STOPPED BLAME STRANDS THE FINDING AS CANCELLED, as
    // `stoppedHere` does, and no fact-check or later turn is allocated for it.
    // It was cancelled WHILE IT WAS BEING JUDGED: MAD had already launched work
    // for it, even when no model turn had been issued yet.
    if (blameStopped) {
      cancelled = true
      counts.unresolved += 1
      counts.unresolvedByCancellation += 1
      strandCancelled(finding, clock.now(), `while it was being judged`)
      continue
    }

    const factSlot = slots.byRole["fact-check"]
    counts.turns += 1
    const factPromise = withSlot(() =>
      runJudgeTurn(
        input,
        factSlot,
        instructionFor(input, "fact-check").text,
        buildFactCheckPrompt(input, finding, transcript, evidence, argued, blameCitation),
        factCheckEnvelopeSchema,
        cleanups,
      ),
    )

    // The two run in PARALLEL — `pipeline-stages.md`'s diagram branches them from
    // the extractor and rejoins at the aggregator, and they share no input the
    // other produces. One barrier, so the pair costs one round of latency.
    // ITS OWN GATE (code review 2026-08-28). One `mayISpend` above used to
    // authorise BOTH of these turns. `ledger.ts` tolerates that — it may exceed
    // the cap by the cost of turns already in flight — but AD-15 and this file's
    // own `ledger` field comment say "before every turn", and the extractor and
    // the aggregator each have one. A refusal here does not strand the finding:
    // the fact-check is already in flight and gets to finish, and the aggregator
    // gate below is what records the exhaustion. Asking costs nothing and
    // preserves the single parallel barrier.
    const logicSlot = slots.byRole["logic-eval"]
    let logicPromise: Promise<TurnOutcome<LogicEvalEnvelope> | RefusedTurn> | undefined
    if (argued && mayISpend(ledger, "judge")) {
      counts.turns += 1
      logicPromise = withSlot(() =>
        runJudgeTurn(
          input,
          logicSlot,
          instructionFor(input, "logic-eval").text,
          buildLogicEvalPrompt(finding, transcript, evidence),
          logicEvalEnvelopeSchema,
          cleanups,
        ),
      )
    }

    const [factResult, logicResult] = await Promise.all([factPromise, logicPromise])
    counts.attempts += factResult.attempts + (logicResult?.attempts ?? 0)
    returnUnissued(factResult)
    returnUnissued(logicResult)

    // Story 2-5c — a refused LOGIC evaluation is read like the gate that declines
    // to issue one: the finding is not stranded here, and the aggregator's gate
    // records any exhaustion. Its allocation is returned when nothing was issued.
    let logicOutcome: TurnOutcome<LogicEvalEnvelope> | undefined
    if (logicResult?.refused) {
      if (logicResult.attempts === 0) counts.turns -= 1
      noteRefusedFailure(logicResult, logicSlot, "logic-eval")
    } else {
      logicOutcome = logicResult
    }
    // A refused FACT-CHECK strands the finding on the budget path, after keeping
    // what the logic evaluation beside it came to: its assessment, or its
    // model's failure. A cancelled logic evaluation strands the finding as
    // cancelled instead, because the user's stop outranks the refusal.
    if (factResult.refused) {
      const logicEnvelope = logicOutcome?.envelope
      if (logicEnvelope?.ok) {
        finding.logicEval = logicEnvelope.value.assessment
        appendEntry(finding, {
          stage: "judge",
          actor: logicSlot,
          at: clock.now(),
          kind: "judge-logic-eval",
          body: logicEnvelope.value.assessment,
        })
      } else if (logicEnvelope !== undefined) {
        if (logicEnvelope.failure === "cancelled") {
          if (factResult.attempts === 0) counts.turns -= 1
          noteRefusedFailure(factResult, factSlot, "fact-check")
          stoppedHere(finding, logicEnvelope)
          continue
        }
        noteLost(logicSlot, "logic-eval", logicEnvelope, logicOutcome!.attempts, finding)
      }
      refuseTurn(finding, factResult, factSlot, "fact-check")
      continue
    }
    const factOutcome = factResult

    if (factOutcome.envelope.ok) {
      const value = factOutcome.envelope.value
      // AD-13, both halves: the SLOT must be able to use tools, and the checker
      // must report having used them. Either absence means no fact was
      // established, however confident the prose reads.
      // A BLANK CHECK IS NOT A CHECK (code review 2026-08-28). This was
      // `.length > 0`, so `checks: [""]` — or a list of whitespace — made
      // `factVerified` true and put MAD's VERIFIED attestation in front of a
      // report that opened nothing. AD-13's rule is that the checker reported
      // having used them; an empty string reports nothing.
      const usedTools = (value.checks ?? []).some((check) => check.trim().length > 0)
      // TWO BOOLEANS, NOT ONE WIDER ONE (story 10).
      //
      // `factVerified` keeps its meaning — A FACT WAS ESTABLISHED — and its four
      // consumers. MAD executing `git blame` establishes one, so it satisfies
      // that meaning on its own, without the slot's declared capability and
      // without the checker's self-report. `madExecuted` above carries the
      // DIFFERENT fact — WHICH ROUTE established it — because folding two facts
      // into one bool is exactly what `factChecksDroppedOut` and
      // `factChecksUnverified` were kept apart to avoid, and T3 needs the record
      // to answer both questions.
      factVerified = madExecuted || (slots.factCheckTooled && usedTools)
      if (!factVerified) {
        counts.factChecksUnverified += 1
        if (!untooled.includes(factSlot)) untooled.push(factSlot)
      }
      const checks = value.checks ?? []
      const unchecked = value.unchecked ?? []
      // TWO STRINGS, and the difference is AD-18 (code review 2026-08-27).
      //
      // The model's own report goes inside the span; MAD's VERIFIED/UNVERIFIED
      // attestation does NOT. This file's own header states the rule — "framing
      // MAD's own statements as material would tell the model to disregard the
      // only lines in front of it that are facts about the run" — and the first
      // draft broke it here, putting MAD's attestation inside a block whose
      // notice sentence tells the reader to weigh the contents as somebody's
      // evidence. The aggregator is told the attestation OUTSIDE the span, where
      // it is MAD speaking (see `buildAggregatePrompt`).
      //
      // `Checks run:` and `Could not check:` stay inside: those are MAD's frame
      // around the MODEL's cells, which is the ordinary case, and each cell is
      // escaped for the reason every other MAD-owned row's cells are.
      const reported = [
        value.findings,
        ...(checks.length > 0 ? [``, `Checks run:`, ...checks.map((c) => `- ${oneLine(c)}`)] : []),
        ...(unchecked.length > 0
          ? [``, `Could not check:`, ...unchecked.map((c) => `- ${oneLine(c)}`)]
          : []),
      ].join("\n")
      factCheckMaterial = reported
      // The FIELD keeps the attestation, because `core/stages/output.ts` renders
      // it to a human who has no other line saying whether anything was opened.
      factCheckProse = `${madExecuted ? MAD_EXECUTED_PREFIX : factVerified ? VERIFIED_PREFIX : UNVERIFIED_PREFIX}${reported}`
      finding.factCheck = factCheckProse
      appendEntry(finding, {
        stage: "judge",
        actor: factSlot,
        at: clock.now(),
        kind: factVerified ? "judge-fact-check-verified" : "judge-fact-check-unverified",
        body: factCheckProse,
      })

      // VERIFY-INDEPENDENTLY ENDS HERE. One turn, and the Fact-Checker is the
      // finding's first and only skeptic, so it rules as well as checks
      // (`pipeline-stages.md` §5). No aggregator: one input is not a panel.
      if (!argued) {
        counts.verifiedIndependently += 1
        recordVerdict(
          finding,
          value.verdict ?? "not-adjudicated",
          value.verdict === undefined
            ? `This finding was never argued, so the check against the code was also its only ` +
                `ruling — and it returned no ruling. Undecided, which is a fact about the review ` +
                `rather than about the finding.`
            : `Decided by the check against the code alone: this finding was never argued, so ` +
                `there was no reasoning to weigh against it. Evidence: ${value.evidenceKind ?? "assertion-only"}.`,
          factSlot,
        )
        continue
      }
    } else if (stoppedHere(finding, factOutcome.envelope)) {
      continue
    } else {
      noteLost(factSlot, "fact-check", factOutcome.envelope, factOutcome.attempts, finding)
      // COUNTED SEPARATELY (code review 2026-08-28). `verifiedIndependently` is
      // the MODE and still increments below, because the five mode buckets have
      // to sum to `judged` — but the summary used to print it as "N checked
      // independently" with nothing to contradict it, and in this branch nothing
      // was checked at all. `factChecksUnverified` does not cover this: that
      // counts checks that ANSWERED while opening nothing. This one never
      // answered.
      // A host-aborted check never answered either, but the line this count
      // renders points to the JUDGE TURN LOST warnings, which a host abort does
      // not produce. The renderer reports it from the judge-stage
      // `turn-host-aborted` warning.
      if (factOutcome.envelope.failure !== "host-aborted") counts.factChecksDroppedOut += 1
      if (!argued) {
        counts.verifiedIndependently += 1
        recordVerdict(
          finding,
          "not-adjudicated",
          madExecuted
            ? // MAD RAN THE COMMAND AND NO MODEL READ IT (code review 2026-09-09).
              // This branch used to say "Nothing was established either way" while
              // the run summary simultaneously reported a `git blame` MAD had run —
              // MAD contradicting itself in one report, which is the exact failure
              // this story exists to remove. The citation is real and it is in the
              // record; what is missing is a model's reading of it, and MAD does not
              // adjudicate a finding on its own (AD-10, AD-12).
              `This finding was never argued, and the one check that would have weighed it did ` +
              `not complete. MAD DID run \`git blame\` over the lines it cites and the citation ` +
              `is recorded below — but no model read that output, so nothing has been concluded ` +
              `from it. The evidence is here; the judgement is not.`
            : `This finding was never argued, and the one check that would have decided it did not ` +
              `complete. Nothing was established either way.`,
        )
        continue
      }
    }

    if (logicOutcome) {
      if (logicOutcome.envelope.ok) {
        logicEvalProse = logicOutcome.envelope.value.assessment
        finding.logicEval = logicEvalProse
        appendEntry(finding, {
          stage: "judge",
          actor: logicSlot,
          at: clock.now(),
          kind: "judge-logic-eval",
          body: logicEvalProse,
        })
      } else if (stoppedHere(finding, logicOutcome.envelope)) {
        continue
      } else {
        noteLost(logicSlot, "logic-eval", logicOutcome.envelope, logicOutcome.attempts, finding)
      }
    }

    // ---- the aggregator ----
    if (!mayISpend(ledger, "judge")) {
      exhausted = true
      counts.unresolved += 1
      strand(finding, ledger, clock.now(), strandedWhere(), refusedBy)
      continue
    }

    const aggregateSlot = slots.byRole.aggregate
    counts.turns += 1
    const aggregateOutcome = await withSlot(() =>
      runJudgeTurn(
        input,
        aggregateSlot,
        instructionFor(input, "aggregate").text,
        buildAggregatePrompt(
          input,
          finding,
          evidence,
          factCheckMaterial,
          factVerified,
          logicEvalProse,
          blameCitation,
          madExecuted,
        ),
        aggregateEnvelopeSchema,
        cleanups,
      ),
    )
    counts.attempts += aggregateOutcome.attempts
    returnUnissued(aggregateOutcome)
    if (aggregateOutcome.refused) {
      refuseTurn(finding, aggregateOutcome, aggregateSlot, "aggregate")
      continue
    }

    if (aggregateOutcome.envelope.ok) {
      // COUNTED AFTER THE TURN CAME BACK, not before it was issued (code review
      // 2026-08-31). `counts.adjudicated += 1` used to sit above the aggregate
      // turn, so a finding the user's stop caught at the aggregator was counted
      // as adjudicated AND stranded as unresolved — a cancelled run claiming it
      // decided findings it never decided. The budget gate a few lines up has
      // always avoided this by refusing before the increment; cancellation now
      // does the same by incrementing after.
      counts.adjudicated += 1
      const value = aggregateOutcome.envelope.value
      recordVerdict(
        finding,
        value.verdict,
        `${value.reasoning}\n\nEvidence: ${value.evidenceKind}.`,
        aggregateSlot,
      )
    } else if (stoppedHere(finding, aggregateOutcome.envelope)) {
      continue
    } else {
      // A drop-out still WRITES a verdict (`not-adjudicated`), so the finding
      // did go through the aggregator and is counted; only the cancelled branch
      // above returns without one.
      counts.adjudicated += 1
      noteLost(aggregateSlot, "aggregate", aggregateOutcome.envelope, aggregateOutcome.attempts, finding)
      // A missing ruling is not a ruling. `not-adjudicated` is the honest value
      // and the warning above names the model that was supposed to produce one.
      recordVerdict(
        finding,
        "not-adjudicated",
        `The step that decides the verdict did not complete, so this was never decided. What the ` +
          `earlier steps found is recorded above and is all there is.`,
      )
    }
  }

  if (unavailable) {
    warnings.push({
      code: "judge-unavailable",
      stage: "judge",
      // WORDED FOR BOTH WAYS IT IS REACHED (code review 2026-08-27). Dropping a
      // dead slot for the rest of the stage made this reachable PARTWAY through,
      // so "every finding below is unverified" became an overstatement the moment
      // any finding had already been judged. It now says what is true in both
      // cases: whatever was left is undecided by anybody.
      //
      // IT NOW CARRIES A NUMBER (code review 2026-08-28). Prose saying "any
      // finding below without a verdict" gave a reader nothing to check the
      // prose against, and budget exhaustion — the other way a finding goes
      // undecided — has had a counted bucket all along.
      message:
        `JUDGING STOPPED: no reviewer model was left to check, weigh or decide anything — either ` +
        `none from the main pool answered, or every one that did has since failed or was stopped ` +
        `by a refusal another slot received that covers it. ` +
        `${counts.notExamined} finding(s) were never examined by anyone and are reported exactly ` +
        `as they were raised. Findings whose author withdrew were still decided: that costs no ` +
        `model turn.`,
      detail: {
        answeredSlots: [...input.answeredSlots],
        droppedOutInJudging: [...droppedOut],
        judged: counts.judged,
        notExamined: counts.notExamined,
      },
    })
  }

  if (untooled.length > 0) {
    warnings.push({
      code: "fact-check-untooled",
      stage: "judge",
      message:
        `FACT-CHECKS WERE NOT VERIFIED: ${counts.factChecksUnverified} check(s) ran without opening ` +
        `a file or running a command, so nothing they say is confirmed against the code. Either no ` +
        `model in the roster can use tools, or the one asked did not use them. A check made by ` +
        `reasoning alone reads exactly like one that read the code, which is why this is reported ` +
        `rather than left for you to notice.`,
      detail: { slots: untooled, unverified: counts.factChecksUnverified },
    })
  }

  // AD-6 / T4 (story 10) — ONE WARNING, NAMING EVERY BLAME THAT FAILED.
  //
  // Its own code rather than `fact-check-untooled`: that code asserts that no
  // model could use tools, which on a run where the checker's own agent had
  // tools and used them would be a falsehood in MAD's own voice. What failed
  // here was MAD's OWN execution, and the fact a reader needs is that the run
  // is short of the one class of evidence MAD does not take a model's word for.
  if (blameFailures.length > 0) {
    warnings.push({
      code: "blame-unavailable",
      stage: "judge",
      message:
        `MAD COULD NOT RUN \`git blame\`: ${blameFailures.length} attempt(s) failed, so no citation ` +
        `was produced for those findings, and any verdict reached on them was reached without the ` +
        `repository's own record of who last changed the lines they cite. THIS IS NOT "the history contradicts nothing" — nothing was read either way. ` +
        `A bad path, a line past the end of a file, an uncommitted line and a shallow clone all ` +
        `land here. Failures: ${failureExamples(blameFailures)}`,
      // THE FULL LIST LIVES HERE, and only here (code review 2026-09-09). The
      // message used to join every failure into itself, so a run over a
      // non-git worktree printed one line per finding inside a single warning
      // and buried the sentence above it — the same "teach the reader to skip
      // the block" failure this accumulation exists to avoid, reintroduced one
      // level down. `detail` is the field for the whole set; the message shows
      // enough to recognise the shape and says how many it did not show.
      detail: { failures: [...blameFailures] },
    })
  }

  // STORY 2-7a — A TRACE THAT COULD NOT BE WRITTEN, UNDER ITS OWN CODE.
  //
  // Its own code rather than `blame-unavailable` for that warning's own reason,
  // one layer up: `blame-unavailable` asserts that the repository's history is
  // missing from a verdict, which on a run where every blame ran and only the
  // OBSERVER failed would be a falsehood in MAD's own voice. What failed here is
  // MAD's record of what it did, and the fact a reader needs is that the run's
  // tool-action trace is incomplete — never that the run's evidence is.
  //
  // It says nothing about what an incomplete trace does to an evaluation's
  // coverage. That is the reader's judgement (story 2-7b), and a stage that
  // guessed at it would be computing a denominator here.
  //
  // THE ADAPTER'S FAILURES COME BACK HERE, and they have to: this stage is the
  // only layer with a run record to raise a warning into, and the adapter is the
  // only layer that knows whether a shell ran. Without this drain, a run whose
  // every `invoked` and `shellOutcome` write failed would render byte-identical
  // to a fully traced one — a trace with a hole in exactly the half that carries
  // the executions, and nothing anywhere saying so.
  //
  // `takeFailures` is contracted not to throw, and is guarded anyway: an
  // observer that breaks on the way to reporting its own breakage is still a
  // fact about this run's trace.
  if (input.toolObservation !== undefined) {
    try {
      for (const failure of input.toolObservation.takeFailures()) keepObservationFailure(failure)
    } catch (error) {
      keepObservationFailure({
        where: "core",
        write: "outcome",
        why:
          `the observer could not report its own failures: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  if (observationFailureCount > 0) {
    const lines = observationFailures.map(observationFailureLine)
    const unlisted = observationFailureCount - observationFailures.length
    warnings.push({
      code: "tool-observation-failed",
      stage: "judge",
      message:
        `MAD COULD NOT RECORD WHAT IT DID WITH ITS TOOLS: ${observationFailureCount} ` +
        `tool-action observation(s) failed to write. THE VERDICTS ARE UNAFFECTED and so is ` +
        `every citation — this is the run's TRACE, not its evidence. A tool-action count read ` +
        `from this run is missing at least that many events, and missing is not zero. ` +
        `Failures: ${failureExamples(lines)}`,
      // THE COUNT IS EXACT AND THE LIST IS BOUNDED, and the two are separate
      // fields so a reader is never left inferring one from the other. Each
      // kept failure names the layer, the write and the observation it belonged
      // to, because "twenty writes failed" and "which twenty" are different
      // facts and only the second tells a reader what the trace is missing.
      detail: { total: observationFailureCount, unlisted, failures: [...observationFailures] },
    })
  }

  // TWO CAUSES, TWO WARNINGS, AND THE COUNTS MUST NOT OVERLAP (AD-6f, story 7A).
  // `counts.unresolved` is the field the summary and the UNRESOLVED section both
  // read, so both causes increment it — but a warning that reported the total
  // under either heading would tell a reader the budget stranded findings the
  // user's own stop stranded, or the reverse. The budget's share is therefore
  // the remainder, and the two numbers sum to `counts.unresolved` by
  // construction rather than by a second count that could drift.
  const strandedByBudget = counts.unresolved - counts.unresolvedByCancellation
  if (strandedByBudget > 0 && refusedBy !== undefined) {
    // Story 2-5c — the experiment's admission refused, not the run's cap, so the
    // cap is not named as the cause.
    warnings.push({
      code: "unresolved-findings",
      stage: "judge",
      message:
        `ADMISSION REFUSED IN JUDGING: ${strandedByBudget} finding(s) were still undecided when the ` +
        `experiment's admission refused the next request (${refusedBy}). They are reported in the ` +
        `UNRESOLVED section with the evidence they accumulated — nothing was dropped.`,
      detail: { cap: ledger.cap, unresolved: strandedByBudget, admission: refusedBy },
    })
  } else if (strandedByBudget > 0 && stoppedOnUnknownUsage(ledger)) {
    // The run's own gate refused because a turn's usage was not reported, whatever was spent.
    warnings.push({
      code: "unresolved-findings",
      stage: "judge",
      message:
        `UNKNOWN-USAGE STOP IN JUDGING: ${strandedByBudget} finding(s) were still undecided when the ` +
        `run stopped spending because a turn's usage was not reported. They are reported in the UNRESOLVED ` +
        `section with the evidence they accumulated — nothing was dropped.`,
      detail: { cap: ledger.cap, unresolved: strandedByBudget, unknownUsageStop: true },
    })
  } else if (strandedByBudget > 0) {
    warnings.push({
      code: "unresolved-findings",
      stage: "judge",
      message:
        `BUDGET EXHAUSTED IN JUDGING: ${strandedByBudget} finding(s) were still undecided when the ` +
        `token cap of ${ledger.cap} was reached. They are reported in the UNRESOLVED section with ` +
        `the evidence they accumulated — nothing was dropped.`,
      detail: { cap: ledger.cap, unresolved: strandedByBudget },
    })
  }
  if (counts.unresolvedByCancellation > 0) {
    warnings.push({
      code: "unresolved-findings",
      stage: "judge",
      message:
        `RUN CANCELLED DURING JUDGING: ${counts.unresolvedByCancellation} finding(s) were still undecided when ` +
        `${stoppedTheRun(stopCauseOf(input.signal))}. They are reported in the UNRESOLVED section with whatever earlier steps ` +
        `produced for them — nothing was dropped, and no model was asked again.`,
      detail: { cause: "cancelled", unresolved: counts.unresolvedByCancellation },
    })
  }

  // FR10 / AC1 (story 2.3) — WHAT JUDGING BILLED AND COULD NOT COUNT.
  //
  // ONE WARNING FOR THE STAGE, not one per turn: the judge issues up to four
  // roles per finding, so a host that stopped reporting usage would otherwise
  // raise a warning per role per finding and teach the reader to skip the block
  // — the accumulation rule the `blame-unavailable` warning above states.
  const unquantified = ledger.unknownUsage.slice(unknownBefore)
  if (unquantified.length > 0) {
    const why = [...new Set(unquantified.map((entry) => entry.why))]
    warnings.push({
      code: "usage-unquantified",
      stage: "judge",
      // No model, no provider, and no number on the gap — `discover.ts` gives
      // the reasoning for all three.
      message:
        `USAGE UNQUANTIFIED: ${unquantified.length} judge turn(s) have usage MAD cannot count ` +
        `(${why.join("; ")}). Those turns may have been billed and cannot be assumed free: the ` +
        `TOKENS total for this run is OBSERVED spend and excludes any usage they were not reported ` +
        `for, and MAD does not fill the gap in.`,
      detail: {
        turns: unquantified.length,
        executions: unquantified.map((entry) => ({
          slot: entry.slot,
          attempt: entry.attempt,
          executionId: entry.executionId,
          why: entry.why,
        })),
      },
    })
  }

  // AC3 (story 2.3) — sessions still on the host. A DISCLOSURE, in a
  // disclosure's voice: no model named, no turn called failed, and every verdict
  // reported above stands exactly as it was reached.
  if (cleanups.length > 0) {
    const why = [...new Set(cleanups.map((cleanup) => cleanup.why))]
    warnings.push({
      code: "session-cleanup-unresolved",
      stage: "judge",
      message:
        `SESSION NOT DELETED: ${cleanups.length} session(s) MAD opened during judging could not ` +
        `be deleted (${why.join("; ")}). Nothing about the verdicts ` +
        `changed — the same checks ran and the same rulings were recorded — but those sessions ` +
        `may still be on the host.`,
      detail: {
        sessions: cleanups.length,
        slots: [...new Set(cleanups.map((cleanup) => cleanup.slot))],
        reasons: why,
      },
    })
  }

  return { findings, warnings, cancelled, ...counts }
}

/**
 * THREE DIFFERENT FACTS, and they must not share a sentence.
 *
 * Debate learned this the same way (`debate.ts`: "after round 0 of 3" is not
 * English and not true). A run that never had the budget to start judging, a
 * finding the gate refused partway through, and a finding that never got its
 * turn because an earlier one used the last of it are three distinct things a
 * reader acts on differently — the first says raise the budget, the last says the
 * budget was nearly enough.
 */
type StrandedWhere =
  | `before judging could start — the budget was already spent by the time judging began`
  | `before judging could start — the run had stopped spending by the time judging began`
  | `while it was being judged`
  | `before it could be judged at all — an earlier finding used the last of the budget`
  | `before it could be judged at all — the run had stopped spending before its turn`

/**
 * AD-6d — mark one finding as undecided because the money ran out.
 *
 * It keeps whatever it accumulated: a finding that got as far as its fact-check
 * shows that fact-check in the unresolved section, which is the difference
 * between "we ran out before looking" and "we looked and ran out before ruling".
 * It gets NO verdict, because none was reached.
 *
 * `admissionReason` is set when the experiment's admission refused rather than
 * the run's ledger (story 2-5c). The reason then names that refusal and not the
 * cap, which did not refuse.
 */
function strand(
  finding: Finding,
  ledger: BudgetLedger,
  at: string,
  where: StrandedWhere,
  admissionReason?: string,
): void {
  const cause =
    admissionReason === undefined
      ? // AD-15 (story 8) — shared with debate so the two stages cannot drift in
        // what they tell the user. The judge's ceiling IS the cap by construction
        // (the judge's share is 1, and a share below 1 would make part of the
        // stated cap unreachable), so this renders exactly as it always has
        // in every reachable case; it is shared for the drift, not for the wording.
        ceilingClause(ledger, "judge")
      : `the experiment's admission refused the next request (${admissionReason})`
  finding.unresolved = {
    diedAtStage: "judge",
    reason: `${cause} ${where}`,
  }
  appendEntry(finding, {
    stage: "judge",
    actor: "mad",
    at,
    kind: "judge-budget-exhausted",
    body:
      admissionReason === undefined
        ? `Judging stopped ${where}: ${stoppedOnUnknownUsage(ledger) ? "a turn's usage was not reported, so the run stopped spending" : "the token budget ran out"}. ` +
          `This finding was left undecided rather than dropped, and whatever earlier steps produced for it is recorded above.`
        : `Judging stopped ${where}: the experiment's admission refused the next request. This finding ` +
          `was left undecided rather than dropped, and whatever earlier steps produced for it is recorded above.`,
  })
}

/**
 * AD-6f — the three places a stop can land, and none of them mentions money.
 *
 * See `StrandedWhere` for why this distinction is drawn at all; see
 * `cancelledWhere` for why these sentences are their own and not the budget's
 * with a noun swapped.
 */
type CancelledWhere = `before judging could start` | `while it was being judged` | `before it could be judged`

/**
 * AD-6f — mark one finding as undecided because the USER stopped the run.
 *
 * `strand`'s sibling, and deliberately a separate function rather than a
 * parameter on it: the two produce different `unresolved.reason` text, which is
 * the string a reader sees in the UNRESOLVED section and the only thing that
 * tells them which of the two happened. A shared function with a cause flag
 * would put those two sentences one boolean apart, and AD-6(f)'s entire content
 * is that they must be tellable apart.
 *
 * Like `strand`, it keeps whatever the finding accumulated — a finding stopped
 * after its fact-check shows that fact-check — and gives it NO verdict, because
 * none was reached. It takes no ledger, because the budget is not why this
 * stopped and naming a cap here would be the flattering falsehood in reverse.
 */
function strandCancelled(finding: Finding, at: string, where: CancelledWhere): void {
  finding.unresolved = {
    diedAtStage: "judge",
    reason: `the run was cancelled ${where}`,
  }
  appendEntry(finding, {
    stage: "judge",
    actor: "mad",
    at,
    kind: "run-cancelled",
    body:
      `Judging stopped ${where}: the run was cancelled. This finding was left undecided rather ` +
      `than dropped, and whatever earlier steps produced for it is recorded above.`,
  })
}

/** Re-exported so a caller can enumerate the roles without importing two modules. */
export { JUDGE_ROLES, type JudgeRole, type JudgeSlots }
