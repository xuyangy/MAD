#!/usr/bin/env bun
/**
 * Story 2-8b — the gated paired launcher.
 *
 *   bun run paired --live --pin router/claude-sonnet-4-5 \
 *     --provider-url https://router.example/v1 --provider-key-env ROUTER_API_KEY \
 *     --provider-model claude-sonnet-4-5 --provider-model gpt-5 --provider-model gemini-2.5-pro \
 *     --directory /scratch/mad-labelled-change --out /scratch/mad-paired-2026-09-23
 *
 * It runs the protocol's three paired blocks (`ablation/paired.ts`) over the
 * sealed labelled change, and only after a preflight in ONE FIXED SEQUENCE in
 * which each stage gates the next. With `--check` in place of `--live` it runs
 * stages 1 to 3 and stops: no reservation, no schedule, no model session; an
 * OPEN authorization gate the run would be refused on is reported and consulted
 * as if closed, and each api-key provider is asked for its model list
 * (`providerReachability`):
 *
 * 1. **Offline checks.** Flags, containment, the bundle root, the frozen
 *    protocol, the paired gate table (`ablation/paired-gates.ts`), the provider
 *    block, the measured host binary (read and hashed against `MEASURED_HOST`,
 *    never started; stage 2 hands the host that path, which re-resolves and
 *    hashes it before spawning), the Tools
 *    wiring and the first worktree-identity comparison, all before the run's
 *    reservation is written. Every
 *    independent check runs and every failure prints together; a check whose
 *    prerequisite failed prints `not evaluated: <prerequisite>`. No host is
 *    started, no opencode client exists and no network call is made until all of
 *    them pass.
 * 2. **Managed host, client and roster.** The managed host
 *    (`ablation/managed-host.ts`) is started with the provider block from the
 *    `--provider-*` flags, whose provider id is the one in `--pin`, or with one
 *    block per `--provider-id` group, each at its own relay route, and refused
 *    unless it is the measured build running the generated config. The client is
 *    created against it and the shipped default roster resolved from it with
 *    `--pin` as its pin. A pin that did not fill a slot, or a roster short of its
 *    slots, refuses. No model session, no billable request.
 * 3. **The recheck**, immediately before the schedule: the worktree identity, the
 *    `--out` containment and the bundle root, checked again.
 * 4. **`createSchedule`, then `runPairedBlocks`.**
 *
 * A failure at any stage exits 1 with no schedule and no bill. Nothing is written
 * under `--out` or into `--directory` before stage 3 passes. The preflight
 * creates a private scratch directory holding the reference copy, removed on
 * success, on refusal, on a thrown error and on SIGINT/SIGTERM.
 *
 * ## The host is MAD's own
 *
 * `--server` is refused. The launcher never trusts a host it did not start: the
 * request-accounting facts behind paired gate 1 were measured on one opencode
 * build with one shape of config, and the managed host is that build running
 * that config or nothing. It is stopped, and its exit confirmed, on every exit
 * path from stage 2 on; a stop that cannot be confirmed prints the process id
 * and exits 1.
 *
 * ## Authority lives in the repository
 *
 * Readiness is `PAIRED_GATES` and nothing else: no flag, environment variable or
 * file read at run time can close a gate. While any gate the evaluation phase
 * requires on the selected route (`api-key` unless `--provider-mode oauth`) is
 * OPEN, or `ablation/paired-gates.ts` differs from HEAD, this command refuses at
 * stage 1. Stage 1 also reads MAD's own code revision, before any reservation,
 * and refuses on every route unless it is known and clean: any entry of
 * `git status` (staged, unstaged or untracked and not ignored) refuses
 * (`dirtyRevisionReasons`, ablation/bundle.ts), so every value held in a
 * git-visible file of the checkout is HEAD's. Not held to HEAD: ignored files,
 * the opencode binary resolved on PATH (checked separately, by its hash), the
 * prepared, data and bundle directories outside the repository, the environment
 * and the flags, and any change made after stage 1 reads the checkout. A gate
 * that covers only the other route is printed and never consulted. The
 * schedule's `config.gates` records the committed blob, the route
 * and every gate's status. On the api-key route the launcher hands the runner
 * `route: "api-key"`, which the sealed config does not repeat: it writes `route`
 * only for the oauth route, so the api-key route is sealed only through
 * `config.gates`.
 *
 * ## One run per authorization, on both routes
 *
 * Gate 4 authorizes `EVALUATION_RUN` on the oauth route and gate 9 authorizes
 * `API_KEY_EVALUATION_RUN` on the api-key route, each one named run. Stage 1's
 * "authorized evaluation run" check holds the route's run to the shared
 * run-identity rules (`ablation/launch-contract.ts`), then refuses while its
 * reservation exists on disk (ignored or untracked included) or at HEAD, or
 * while an earlier run's reservation or evidence is not committed. After the
 * code-revision check and before stage 2, the launcher creates that reservation
 * exclusively with `reserveExclusive`, so of two starts only one proceeds; nothing
 * removes it. The api-key reservation records the run, `route: "api-key"`,
 * `createdAt`, the gate table's blob, the pins, every provider's
 * `--provider-model` list, each provider's id, URL, credential variable name and
 * models (`providers`, also sealed as `config.providers`) and `--out`.
 *
 * ## The change is the sealed one, and the worktree is proved
 *
 * `SEEDED_CHANGE` and `LABELLED_CHANGE_SEAL` go to both `createSchedule` and
 * `runPairedBlocks`; the change is never read from the worktree, and `--target` is refused as
 * a second authority on what is reviewed. `--directory` is compared with a
 * reference copy written by the materializer's own `writeLabelledTree` (see
 * `worktreeIdentity`). Every git call runs through the 2-7c bounded launcher
 * (`adapters/opencode/blame-exec.ts`) with no `GIT_*` environment variable, no
 * fsmonitor and no hooks. A change made to the worktree after the stage-3
 * recheck, during the paid run, is not detected here.
 *
 * ## The Tools port is the production one
 *
 * The Tools factory reports the adapter it built and both blame deadlines; the
 * launcher requires `opencodeTools` with the shipped deadlines, which is what the
 * default factory builds (no override). `config.tools` records the same three
 * facts. When the port reports unconfirmed blame cleanup, the run is aborted
 * through its signal and the process id is printed.
 *
 * ## The debate-variants design
 *
 *   bun run paired --live --design debate-variants --pin … --provider-url … \
 *     --provider-key-env … --provider-model … --directory … --out …
 *
 * `--design debate-variants` (`ablation/DEBATE-VARIANTS.md`) runs on the api-key
 * route only; with `--provider-mode oauth` it is a flag refusal. Stage 1 then
 * checks the frozen protocol `VARIANT_PROTOCOL` pins (its file, id, version and
 * hash must all be the pin's; the shipped pin is version 2, frozen on
 * 2026-11-20),
 * the gates of phase `debate-variants` (gates 13 and 14 and the shared
 * engineering gates 1, 2, 5 and 6; gate 9 never stands in for gate 14), and
 * `VARIANT_EVALUATION_RUN` by the shared run-identity rules, then reserves that
 * run's own reservation, recording the protocol it verified. Stages 2 and 3 are
 * the evaluation's, except that stage 2 starts the relay with protocol v2's
 * rate-limit re-sends (`PROTOCOL_V2_RATE_LIMIT_RETRY`, D9) exactly when the
 * verified protocol defines them (`variantProtocolRetriesRateLimits`), and
 * prints which rule the run is under; the runner opens its journal by the same
 * rule from the schedule sealed under that protocol. Stage 4 seals the three-arm schedule (`createVariantSchedule`)
 * under the verified protocol, with `config.gates` naming the phase, refuses
 * before the runner when the sealed protocol is not the verified one, and runs
 * the nine slots (`runVariantBlocks`). Exit 0 only when the runner's result
 * reads `complete: true`.
 *
 * ## The OAuth route (story 2-8c3b)
 *
 *   bun run paired --live --provider-mode oauth \
 *     --oauth-provider openai --oauth-provider anthropic --oauth-provider github-copilot \
 *     --pin openai/gpt-6-sol --pin anthropic/claude-sonnet-5 --pin github-copilot/gpt-6-luna \
 *     --oauth-data-dir ~/.local/share/mad-opencode-oauth --oauth-prepared /scratch/mad-oauth-prepared \
 *     --directory /scratch/mad-labelled-change --out /scratch/mad-paired-oauth
 *
 * `--provider-mode oauth` runs the managed host on opencode's own sign-ins
 * (`ablation/managed-host.ts`, OAuth mode). It takes one `--pin` per
 * `--oauth-provider`, all distinct, and refuses every `--provider-*` credential
 * flag; the api-key mode refuses every `--oauth-*` flag. It starts no relay and
 * no meter. Stage 1 checks the gates for route `oauth`, the frozen protocol v2
 * (`PROTOCOL_V2_FILE`, whose hash must be `EVALUATION_PROTOCOL.frozenHash`, the
 * protocol the paired evaluation ran under), the prepared payloads against
 * `OAUTH_PAYLOAD`, the measured host binary (`identifyBinary` with
 * `startManagedHost`'s defaults: read and hashed against `MEASURED_HOST`, never
 * started) and the auth symlink (`lstat` and `readlink` only), and every OAuth
 * refusal names each failed check's reason in its one aggregated diagnostic. The
 * binary check narrows the window before the spawn and does not close it: stage 2
 * spawns the real path stage 1 identified (`stageOneBinary`,
 * `ablation/launch-contract.ts`) and hashes it again before it spawns, after the
 * reservation exists. Stage 1 also checks `EVALUATION_RUN` against the shared
 * run-identity rules. The reservation is written by `reserveExclusive`. Stage 2 resolves the roster
 * with the lenses `security` and `reliability`. Stage 4 seals `accounting:
 * "attempts"` and `route: "oauth"` under protocol v2. After the host is stopped
 * the auth symlink and the seeded config lock are checked again, and a failure
 * there exits 1 whatever the run's result was.
 *
 * Exit codes: 0 when the three blocks ran and the runner's result reads
 * `complete: true`; 1 for every refusal and every incomplete run; 130 when
 * SIGINT or SIGTERM arrives during stages 1-3, after the scratch copy is removed
 * and any managed host is stopped. An interrupt during stage 4 aborts the run
 * through its signal and exits 1.
 */

import { rmSync } from "node:fs"
import { lstat, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join, posix, resolve } from "node:path"

import { realRefusalFor, refusalFor } from "../adapters/opencode/artifacts.ts"
import { runBoundedBlame, type BlameExecOutcome, type SpawnBlame, type SpawnedBlame } from "../adapters/opencode/blame-exec.ts"
import { OpencodeModelBackend, type OpencodeBackendOptions } from "../adapters/opencode/model-backend.ts"
import { PROTOCOL_V2_RATE_LIMIT_RETRY, PROTOCOL_V3_RESEND, RELAY_EVENTS_FILE, startRequestMeter, type RequestMeter, type RequestMeterOptions } from "../ablation/request-meter.ts"
import { DEFAULT_DISCOVERY_SLOTS } from "../adapters/opencode/plugin.ts"
import { enumerateCandidates, OPENCODE_HOST_GUIDANCE, OPENCODE_PROVIDER_CONFIG_KEY } from "../adapters/opencode/roster.ts"
import {
  DEFAULT_BLAME_CLEANUP_TIMEOUT_MS,
  DEFAULT_BLAME_TIMEOUT_MS,
  opencodeTools,
  type BlameCleanupUnresolved,
  type OpencodeToolsOptions,
} from "../adapters/opencode/tools.ts"
import { boundedCodeRevisionLines, codeRevisionFrom, DIRTY_REVISION_NEXT_STEP, dirtyRevisionReasons } from "../ablation/bundle.ts"
import { unknownValue, type CodeRevision, type Maybe } from "../ablation/manifest.ts"
import { runPairedBlocks, type PairedPhaseContext } from "../ablation/paired.ts"
import {
  identifyBinary,
  OAUTH_PAYLOAD,
  credentialLengthProblem,
  MIN_CREDENTIAL_LENGTH,
  OPENAI_COMPATIBLE_NPM,
  oauthRouteProblems,
  providerBlocksProblems,
  redactText,
  secretForms,
  startManagedHost,
  type BinaryIdentityOptions,
  type ManagedHost,
  type ManagedHostOptions,
  type ManagedHostStart,
  type OAuthRoute,
  type ProviderBlock,
  type StopOutcome,
} from "../ablation/managed-host.ts"
import { authLinkPaths, dataDirProblems, overlapProblem, verifyPrepared, type PayloadPins } from "../ablation/oauth-payload.ts"
import { storeGuard } from "../ablation/oauth-store.ts"
import {
  API_KEY_EVALUATION_RUN,
  apiKeyEvaluationEvidencePattern,
  apiKeyEvaluationReservation,
  EVALUATION_PROTOCOL,
  EVALUATION_RUN,
  evaluationReservation,
  gatePreflight,
  PAIRED_GATES,
  VARIANT_EVALUATION_RUN,
  VARIANT_PROTOCOL,
  VARIANT_ROUTE,
  variantEvaluationEvidencePattern,
  variantEvaluationReservation,
  variantProtocolPinProblem,
  type ApiKeyEvaluationRun,
  type EvaluationPriorRun,
  type GatePhase,
  type GateRoute,
  type PairedGate,
  type VariantEvaluationRun,
} from "../ablation/paired-gates.ts"
import { runVariantBlocks } from "../ablation/variant-runner.ts"
import { createVariantSchedule } from "../ablation/variant-schedule.ts"
import { variantProtocolRules, type VariantProtocolRules } from "../ablation/variants.ts"
import { isLaunchEvidenceFile, LAUNCH_EVIDENCE_DIR, launchIdentityProblems, reserveExclusive, stageOneBinary, type ReserveResult } from "../ablation/launch-contract.ts"
import {
  createSchedule,
  readFrozenProtocol,
  SCHEDULE_FILE,
  START_MARKER_FILE,
  type CoinFace,
  type PairedConfig,
  type ProviderRecord,
} from "../ablation/schedule.ts"
import { normalizeModelIdentity } from "../core/domain/lineage.ts"
import type { Candidate, Roster } from "../core/domain/roster.ts"
import type { Warning } from "../core/domain/warning.ts"
import { systemClock, type Clock } from "../core/ports/clock.ts"
import type { LateUsageReporter } from "../core/ports/late-usage.ts"
import type { ModelBackend } from "../core/ports/model-backend.ts"
import type { Tools } from "../core/ports/tools.ts"
import { selectRoster, type Pin } from "../core/roster/select.ts"
import { SEEDED_CHANGE } from "../fixtures/seeded-defects/material.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import { writeLabelledTree, type GitResult, type RunGit } from "./materialize-labelled-change.ts"

/** This repository: the reviewed worktree may neither be it, sit inside it, nor contain it. */
export const REPO_ROOT = resolve(import.meta.dir, "..")
export const PROTOCOL_FILE = join(REPO_ROOT, "_bmad-output/specs/spec-mad-orchestrator/evaluation-protocol.md")
/** Story 2-8c3b — the protocol the OAuth route seals under: attempt accounting is defined only by v2. */
export const PROTOCOL_V2_FILE = join(REPO_ROOT, EVALUATION_PROTOCOL.path)
/**
 * Story 2-8d — how long each of the managed host's verification reads may take
 * (`/global/health`, and `/config` and `/config/providers` for each directory).
 * Each read is bounded on its own, so the reads in sequence may take several
 * times this before stage 2 refuses; startup and stop keep their own bounds.
 * The OAuth evaluation's run 1 was refused when `GET /config` for the labelled
 * change gave no answer within the host's 10000 ms default; repetitions with
 * no model session, on real and on placeholder sign-ins, answered within 0.5 s
 * (`ablation/evidence/paired-oauth-evaluation-run-1-diagnosis-2026-10-02.json`),
 * so the cause is not established.
 */
export const PAIRED_HOST_REQUEST_MS = 60_000

/**
 * Story 2-8d — the host tools every paired turn is offered: read-only exploration
 * of --directory and the answer tool, as opencode's per-call allowlist. It keeps
 * every other tool NAME, including one a later host build adds, away from a turn.
 * A permission ask raised inside Read, Glob or Grep (run 4's waiting
 * `external_directory` ask was one) is what the managed host's `permission`
 * block denies, not this list (`ablation/evidence/host-permission-asks-2026-10-05.json`).
 */
export const PAIRED_HOST_TOOLS: Readonly<Record<string, boolean>> = {
  "*": false,
  read: true,
  glob: true,
  grep: true,
  StructuredOutput: true,
}

/**
 * The preflight's git deadlines: fixed constants, not flags. Each git call in the
 * reference build and the identity comparison is killed at the first and given
 * the second to confirm it went, the same pair `opencodeTools` gives a blame.
 */
export const PREFLIGHT_GIT_DEADLINE_MS = 60_000
export const PREFLIGHT_GIT_CLEANUP_MS = 5_000

/**
 * Settings every preflight git call carries, ahead of its own arguments. A
 * repository's own config could otherwise run code during a read (an fsmonitor
 * program, a hook) or change what git reports. `/dev/null/…` can never exist,
 * so no hook is ever found there.
 */
export const PREFLIGHT_GIT_SETTINGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null/mad-no-hooks"] as const

/** The adapter the production Tools port is, as the factory reports it. */
export const PRODUCTION_TOOLS_ADAPTER = "opencodeTools (adapters/opencode/tools.ts)"

/** The Tools port a factory built, and what it reports it was built with. */
export interface ToolsWiring {
  tools: Tools
  adapter: string
  blameTimeoutMs: number
  blameCleanupTimeoutMs: number
}

/** Builds the Tools port. The default is `opencodeTools` with the options exactly as given. */
export type ToolsFactory = (options: OpencodeToolsOptions) => ToolsWiring | undefined

// `gitReadPolicy: "inherit"` AFTER the spread, so no caller option can replace
// it: paired blocks keep their historical git behaviour and do not measure the
// plugin's read policy (`adapters/opencode/git-read-policy.ts`).
export const productionTools: ToolsFactory = (options) => ({
  tools: opencodeTools({ ...options, gitReadPolicy: "inherit" }),
  adapter: PRODUCTION_TOOLS_ADAPTER,
  blameTimeoutMs: options.blameTimeoutMs ?? DEFAULT_BLAME_TIMEOUT_MS,
  blameCleanupTimeoutMs: options.blameCleanupTimeoutMs ?? DEFAULT_BLAME_CLEANUP_TIMEOUT_MS,
})

/** The gate table, as the repository holds it. */
export const GATE_TABLE_FILE = "ablation/paired-gates.ts"

/** Whether the gate table is the committed one, and if so its blob at HEAD. */
export type GateTableState = { ok: true; blob: string } | { ok: false; why: string }

/**
 * A gate closes only by a reviewed change, so the table the launcher reads must be
 * the one committed at HEAD: no staged, unstaged or untracked change to it. This
 * is one case of the launchers' wider rule (`dirtyRevisionReasons` in
 * ablation/bundle.ts): the whole git-visible checkout is held to HEAD. This
 * check also gives the table's blob, which the reservation and the schedule
 * record.
 */
export async function gateTableState(git: RunGit, root: string): Promise<GateTableState> {
  const status = await git(root, ["status", "--porcelain=v1", "--untracked-files=all", "--", GATE_TABLE_FILE])
  if (status.exitCode !== 0) {
    return { ok: false, why: `\`git status\` on ${GATE_TABLE_FILE} exited ${status.exitCode}: ${status.stderr.trim() || "no detail"}` }
  }
  if (status.stdout.trim().length > 0) {
    return { ok: false, why: `${GATE_TABLE_FILE} differs from HEAD (\`${status.stdout.trim()}\`); a gate closes only by a committed change` }
  }
  const blob = await git(root, ["rev-parse", `HEAD:${GATE_TABLE_FILE}`])
  if (blob.exitCode !== 0) {
    return { ok: false, why: `${GATE_TABLE_FILE} is not in HEAD: ${blob.stderr.trim() || "no detail"}` }
  }
  return { ok: true, blob: blob.stdout.trim() }
}

/**
 * Where either route's evaluation reservation lives and whether HEAD
 * holds it. The shipped values are this repository and `git ls-tree HEAD`.
 */
export interface EvaluationReservationSeam {
  root: string
  committed: (relative: string) => Promise<boolean>
}

/** What the OAuth evaluation's reservation records. No secret: the run, the gate table's blob, the pins and `--out`. */
export interface EvaluationReservation {
  run: number
  story: "2-8d"
  createdAt: string
  gateTableBlob: string
  pins: string[]
  out: string
}

/** The OAuth evaluation run gate 4 authorizes: the shape of `EVALUATION_RUN`. */
export interface EvaluationRun {
  run: number
  pins: readonly string[]
  reservation: string
  prior: readonly EvaluationPriorRun[]
}

/**
 * Why `run` is not a run gate 4 can authorize: the shared run-identity rules
 * (`ablation/launch-contract.ts`) with a floor of 1 and `evaluationReservation`,
 * and the paired extra: `pins` is a non-empty list of distinct
 * `provider/model` pins.
 */
export function evaluationIdentityProblems(run: EvaluationRun = EVALUATION_RUN): string[] {
  return launchIdentityProblems(run, {
    label: "EVALUATION_RUN",
    floor: 1,
    reservationOf: evaluationReservation,
    ownReservation: true,
    extra: (identity) => {
      const pins: unknown = identity.pins
      const exact =
        Array.isArray(pins) &&
        pins.length > 0 &&
        pins.every((pin: unknown) => typeof pin === "string" && /^[^/\s]+\/\S+$/.test(pin)) &&
        new Set(pins).size === pins.length
      return exact ? [] : [`EVALUATION_RUN.pins ${JSON.stringify(pins)} is not a non-empty list of distinct \`provider/model\` pins`]
    },
  })
}

/**
 * Story 2-8d — stage 1 on the OAuth route: `run` (`EVALUATION_RUN`) passes
 * `evaluationIdentityProblems`, and only then: the pins are exactly
 * `run.pins`, in order; its reservation exists neither on disk (ignored or
 * untracked included) nor at HEAD; and every earlier run's reservation and
 * evidence are committed at HEAD. Reads only the repository.
 */
export async function evaluationRunProblems(pins: readonly string[], seam: EvaluationReservationSeam, run: EvaluationRun = EVALUATION_RUN): Promise<string[]> {
  const identity = evaluationIdentityProblems(run)
  if (identity.length > 0) return identity
  const problems: string[] = []
  const authorized: readonly string[] = run.pins
  if (pins.length !== authorized.length || pins.some((pin, index) => pin !== authorized[index])) {
    problems.push(
      `the --pin list ${pins.length === 0 ? "(none)" : pins.join(", ")} is not the roster gate 4 authorizes, in this order: ` +
        `${authorized.join(", ")} (the first pin is also small_model)`,
    )
  }
  problems.push(...(await reservationStateProblems(4, run, seam)))
  return problems
}

/**
 * The reservation state both routes check at stage 1, for the run gate `gate`
 * authorizes: its reservation exists neither on disk (ignored or untracked
 * included) nor at HEAD, and every earlier run's reservation and evidence are
 * committed at HEAD. Reads only the repository.
 */
async function reservationStateProblems(
  gate: 4 | 9 | 14,
  run: { run: number; reservation: string; prior: readonly { run: number; reservation: string; evidence: string }[] },
  seam: EvaluationReservationSeam,
): Promise<string[]> {
  const problems: string[] = []
  const relative = run.reservation
  const used = `gate ${gate}'s one authorized evaluation (run ${run.run}) was already used, whether it succeeded, failed or was interrupted`
  const present = await presence(join(seam.root, relative))
  if (present === "present") problems.push(`the reservation \`${relative}\` already exists: ${used}`)
  else if (present !== "absent") problems.push(present)
  try {
    if (await seam.committed(relative)) problems.push(`the reservation \`${relative}\` is committed at HEAD: ${used}`)
  } catch (error) {
    problems.push(`whether the reservation \`${relative}\` is committed could not be established: ${messageOf(error)}`)
  }
  for (const prior of run.prior) {
    for (const [what, path] of [["reservation", prior.reservation], ["evidence", prior.evidence]] as const) {
      try {
        if (!(await seam.committed(path))) {
          problems.push(`run ${prior.run}'s ${what} \`${path}\` is not committed at HEAD: an earlier run must stay on record before run ${run.run} is reserved`)
        }
      } catch (error) {
        problems.push(`whether run ${prior.run}'s ${what} \`${path}\` is committed could not be established: ${messageOf(error)}`)
      }
    }
  }
  return problems
}

/**
 * Creates the OAuth evaluation's reservation exclusively (`wx`: O_CREAT|O_EXCL),
 * so of two invocations only one can create it; the other is refused. Never
 * removed.
 */
export async function reserveEvaluationRun(root: string, reservation: EvaluationReservation, run: EvaluationRun = EVALUATION_RUN): Promise<ReserveResult> {
  return reserveExclusive(root, run.reservation, reservation, {
    exists: (relative) => `the reservation \`${relative}\` already exists: another invocation reserved gate 4's one authorized evaluation first`,
    failed: (relative, message) => `the reservation \`${relative}\` could not be created (${message})`,
  })
}

/** What the api-key evaluation's reservation records. No secret: the run, the route, the gate table's blob, the pins, the `--provider-model` list and `--out`. */
export interface ApiKeyEvaluationReservation {
  run: number
  route: "api-key"
  createdAt: string
  gateTableBlob: string
  pins: string[]
  /** Every provider's models, in order. */
  models: string[]
  /** Each provider: its id, URL, credential variable NAME and models. Never a credential. */
  providers: ProviderRecord[]
  out: string
}

/**
 * Why `run` is not a run gate 9 can authorize: the shared run-identity rules
 * (`ablation/launch-contract.ts`) with a floor of 1 and
 * `apiKeyEvaluationReservation`, and one extra: each prior run's evidence
 * carries that run's dated api-key evaluation name
 * (`apiKeyEvaluationEvidencePattern`). The extra reads entries only when the
 * shared rules accepted the prior list, and names only evidence they accepted
 * as a file in `ablation/evidence`, so no problem is reported twice. Gate 9
 * authorizes no roster, so no pin is checked.
 */
export function apiKeyEvaluationIdentityProblems(run: ApiKeyEvaluationRun = API_KEY_EVALUATION_RUN): string[] {
  return launchIdentityProblems(run, {
    label: "API_KEY_EVALUATION_RUN",
    floor: 1,
    reservationOf: apiKeyEvaluationReservation,
    ownReservation: true,
    extra: (identity, shape) => {
      const problems: string[] = []
      // Entry checks only on a list the shared rules accepted, so a rejected list adds no entry-level line.
      if (!shape.wellFormed) return problems
      for (const prior of identity.prior as unknown as Record<string, unknown>[]) {
        const priorRun = prior.run as number
        const evidence = prior.evidence
        // Evidence the shared rules already refused is not named a second time.
        if (isLaunchEvidenceFile(evidence) && !apiKeyEvaluationEvidencePattern(priorRun).test(posix.basename(evidence))) {
          problems.push(
            `API_KEY_EVALUATION_RUN.prior names run ${priorRun}'s evidence \`${evidence}\`, which is not run ${priorRun}'s api-key evaluation evidence name in ${LAUNCH_EVIDENCE_DIR}`,
          )
        }
      }
      return problems
    },
  })
}

/**
 * Stage 1 on the api-key route: `run` (`API_KEY_EVALUATION_RUN`) passes
 * `apiKeyEvaluationIdentityProblems`, and only then: its reservation exists
 * neither on disk (ignored or untracked included) nor at HEAD, and every
 * earlier run's reservation and evidence are committed at HEAD. Reads only the
 * repository.
 */
export async function apiKeyEvaluationRunProblems(seam: EvaluationReservationSeam, run: ApiKeyEvaluationRun = API_KEY_EVALUATION_RUN): Promise<string[]> {
  const identity = apiKeyEvaluationIdentityProblems(run)
  if (identity.length > 0) return identity
  return reservationStateProblems(9, run, seam)
}

/**
 * Creates the api-key evaluation's reservation exclusively (`wx`:
 * O_CREAT|O_EXCL), so of two invocations only one can create it; the other is
 * refused. Never removed.
 */
export async function reserveApiKeyEvaluationRun(
  root: string,
  reservation: ApiKeyEvaluationReservation,
  run: ApiKeyEvaluationRun = API_KEY_EVALUATION_RUN,
): Promise<ReserveResult> {
  return reserveExclusive(root, run.reservation, reservation, {
    exists: (relative) => `the reservation \`${relative}\` already exists: another invocation reserved gate 9's one authorized evaluation first`,
    failed: (relative, message) => `the reservation \`${relative}\` could not be created (${message})`,
  })
}

/**
 * What the debate-variants run's reservation records. No secret: the run, the
 * design, the route, the gate table's blob, the frozen protocol it was
 * authorized under, the pins, the `--provider-model` list and `--out`.
 */
export interface VariantEvaluationReservation {
  run: number
  design: "debate-variants"
  route: "api-key"
  createdAt: string
  gateTableBlob: string
  protocol: { id: string; version: number; hash: string }
  pins: string[]
  /** Every provider's models, in order. */
  models: string[]
  /** Each provider: its id, URL, credential variable NAME and models. Never a credential. */
  providers: ProviderRecord[]
  out: string
}

/** The shared run-identity rules (`launchIdentityProblems`) for `VARIANT_EVALUATION_RUN`, with its own reservation and evidence names. */
export function variantEvaluationIdentityProblems(run: VariantEvaluationRun = VARIANT_EVALUATION_RUN): string[] {
  return launchIdentityProblems(run, {
    label: "VARIANT_EVALUATION_RUN",
    floor: 1,
    reservationOf: variantEvaluationReservation,
    ownReservation: true,
    extra: (identity, shape) => {
      const problems: string[] = []
      if (!shape.wellFormed) return problems
      for (const prior of identity.prior as unknown as Record<string, unknown>[]) {
        const priorRun = prior.run as number
        const evidence = prior.evidence
        if (isLaunchEvidenceFile(evidence) && !variantEvaluationEvidencePattern(priorRun).test(posix.basename(evidence))) {
          problems.push(
            `VARIANT_EVALUATION_RUN.prior names run ${priorRun}'s evidence \`${evidence}\`, which is not run ${priorRun}'s debate-variants evaluation evidence name in ${LAUNCH_EVIDENCE_DIR}`,
          )
        }
      }
      return problems
    },
  })
}

/** Stage 1 for `--design debate-variants`: the run passes its identity rules, then its reservation is unused (gate 14's). */
export async function variantEvaluationRunProblems(seam: EvaluationReservationSeam, run: VariantEvaluationRun = VARIANT_EVALUATION_RUN): Promise<string[]> {
  const identity = variantEvaluationIdentityProblems(run)
  if (identity.length > 0) return identity
  return reservationStateProblems(14, run, seam)
}

/** Creates the debate-variants run's reservation exclusively, as the routing runs' are. Never removed. */
export async function reserveVariantEvaluationRun(
  root: string,
  reservation: VariantEvaluationReservation,
  run: VariantEvaluationRun = VARIANT_EVALUATION_RUN,
): Promise<ReserveResult> {
  return reserveExclusive(root, run.reservation, reservation, {
    exists: (relative) => `the reservation \`${relative}\` already exists: another invocation reserved gate 14's one authorized debate-variants run first`,
    failed: (relative, message) => `the reservation \`${relative}\` could not be created (${message})`,
  })
}

/** The api-key route: the relay to one api-key provider, and the launcher's default. */
export const LAUNCH_ROUTE: GateRoute = "api-key"

/** Story 2-8c3b — which route `--provider-mode` selects. */
export type ProviderMode = "api-key" | "oauth"
export function routeFor(mode: ProviderMode): GateRoute {
  return mode === "oauth" ? "oauth" : LAUNCH_ROUTE
}

/** Story 2-8c3b — the lens slots the OAuth route's roster carries, which protocol v2's prefix of 10 attempts is sized for. */
export const OAUTH_LENSES = ["security", "reliability"] as const

/** The `config.gates` identity: the committed table's blob, the route it was checked for and every gate's status. */
export function gatesIdentity(blob: string, gates: readonly PairedGate[], route: GateRoute): string {
  return `${GATE_TABLE_FILE} blob ${blob}; route ${route}; ${gates.map((gate) => `gate ${gate.number} ${gate.status}`).join(", ")}`
}

/** The `config.gates` identity of a debate-variants schedule: the same, naming the phase it was checked for. */
export function variantGatesIdentity(blob: string, gates: readonly PairedGate[]): string {
  return `${GATE_TABLE_FILE} blob ${blob}; phase debate-variants; route ${VARIANT_ROUTE}; ${gates.map((gate) => `gate ${gate.number} ${gate.status}`).join(", ")}`
}

/** The `config.tools` identity: the adapter and both blame deadlines, as the factory reported them. */
export function toolsIdentity(wiring: ToolsWiring): string {
  return (
    `${wiring.adapter}; blame deadline ${wiring.blameTimeoutMs} ms; ` +
    `blame cleanup budget ${wiring.blameCleanupTimeoutMs} ms`
  )
}

/**
 * Why the factory's report is not the production Tools port with its shipped
 * deadlines, or `null`. It checks what the factory REPORTS; the shipped default
 * factory reports what it passed to `opencodeTools`, which is no override.
 */
export function toolsWiringProblem(wiring: ToolsWiring | undefined): string | null {
  if (wiring === undefined || wiring.tools === undefined) {
    return "no Tools port was built, so the run would drive no production Tools port"
  }
  const problems: string[] = []
  if (wiring.adapter !== PRODUCTION_TOOLS_ADAPTER) problems.push(`the adapter is \`${wiring.adapter}\`, not ${PRODUCTION_TOOLS_ADAPTER}`)
  if (wiring.blameTimeoutMs !== DEFAULT_BLAME_TIMEOUT_MS) {
    problems.push(`the blame deadline is ${wiring.blameTimeoutMs} ms, not the shipped ${DEFAULT_BLAME_TIMEOUT_MS} ms`)
  }
  if (wiring.blameCleanupTimeoutMs !== DEFAULT_BLAME_CLEANUP_TIMEOUT_MS) {
    problems.push(
      `the blame cleanup budget is ${wiring.blameCleanupTimeoutMs} ms, not the shipped ${DEFAULT_BLAME_CLEANUP_TIMEOUT_MS} ms`,
    )
  }
  return problems.length === 0 ? null : problems.join("; ")
}

/** How the launcher listens for SIGINT/SIGTERM. The default is `process`. */
export interface SignalSource {
  on(signal: "SIGINT" | "SIGTERM", handler: () => void): unknown
  off(signal: "SIGINT" | "SIGTERM", handler: () => void): unknown
}

/** The two steps of stage 4, replaceable only so a test can make one throw. */
export interface Runner {
  createSchedule: typeof createSchedule
  runPairedBlocks: typeof runPairedBlocks
  createVariantSchedule: typeof createVariantSchedule
  runVariantBlocks: typeof runVariantBlocks
}

/** What `main` takes from outside. Every default is the shipped behaviour. */
export interface PairedOverrides {
  gates?: readonly PairedGate[]
  /** Test-only: how `--check` asks each provider for its model list. Defaults to `fetch`. */
  providerFetch?: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>
  /** Starts the managed host. Defaults to `startManagedHost`. */
  startHost?: (options: ManagedHostOptions) => Promise<ManagedHostStart>
  /** Story 2-8c3b, test-only: the protocol file the OAuth route reads. Defaults to `PROTOCOL_V2_FILE`. */
  protocolV2File?: string
  /** Test-only: the hash the OAuth route's frozen protocol v2 must carry. Defaults to `EVALUATION_PROTOCOL.frozenHash`, the protocol the paired evaluation ran under. */
  protocolHash?: string
  /** Test-only: how stage 1 finds and identifies the opencode binary, on either route. Defaults to `identifyBinary`'s own, which are `startManagedHost`'s. */
  hostBinary?: BinaryIdentityOptions
  /** Story 2-8c3b, test-only: the pins the prepared directory is verified against. Defaults to `OAUTH_PAYLOAD`. */
  payloadPins?: PayloadPins
  /** Story 2-8c3b, test-only: the home the auth symlink must point into. Defaults to `os.homedir()`. */
  home?: string
  /** Starts the relay between the host and the provider. Defaults to `startRequestMeter`. */
  startMeter?: (options: RequestMeterOptions) => RequestMeter
  /** Where the credential variable is read. Defaults to `process.env`. */
  env?: Record<string, string | undefined>
  createClient?: (init: { baseUrl: string; directory: string }) => unknown
  /** Builds the stage-4 model backend. Defaults to `new OpencodeModelBackend(options)`. */
  createBackend?: (options: OpencodeBackendOptions) => ModelBackend
  enumerate?: (client: unknown) => Promise<Candidate[]>
  backendFor?: (context: PairedPhaseContext, lateUsage: LateUsageReporter, roster: Roster) => ModelBackend
  tools?: ToolsFactory
  clock?: Clock
  coin?: () => CoinFace
  codeRevision?: () => Promise<Maybe<CodeRevision>>
  /** Whether the gate table is committed. Defaults to `gateTableState` over this repository. */
  gateTable?: () => Promise<GateTableState>
  /** Test-only: where either route's evaluation reservation is checked and made. Defaults to this repository. */
  evaluationReservation?: EvaluationReservationSeam
  /** Test-only: the run gate 9 authorizes on the api-key route. Defaults to `API_KEY_EVALUATION_RUN`. */
  apiKeyEvaluationRun?: ApiKeyEvaluationRun
  /** Test-only: the debate-variants protocol file. Defaults to `VARIANT_PROTOCOL.path` in this repository. */
  variantProtocolFile?: string
  /** Test-only: the debate-variants protocol pin. Defaults to `VARIANT_PROTOCOL`. */
  variantProtocol?: typeof VARIANT_PROTOCOL
  /** Test-only: the run gate 14 authorizes. Defaults to `VARIANT_EVALUATION_RUN`. */
  variantEvaluationRun?: VariantEvaluationRun
  /** The bounded launcher's spawn, for the preflight's git calls. Defaults to `preflightSpawn`. */
  spawnGit?: SpawnBlame
  /** Test-only: the preflight's git deadlines. The shipped values are the constants above. */
  gitDeadlineMs?: number
  gitCleanupMs?: number
  /** Where the private scratch directory is created. Defaults to the system temp directory. */
  scratchParent?: string
  /** Called at stage 3 before the recheck, so a test can change something between stages. */
  beforeRecheck?: () => Promise<void>
  signals?: SignalSource
  /** What an interrupt during stages 1-3 exits with. Defaults to `process.exit`. */
  exit?: (code: number) => void
  runner?: Partial<Runner>
}

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

const VALUE_FLAGS = new Set([
  "pin",
  "directory",
  "out",
  "provider-id",
  "provider-url",
  "provider-key-env",
  "provider-model",
  "server",
  "target",
  "provider-mode",
  "oauth-provider",
  "oauth-data-dir",
  "oauth-prepared",
  "design",
])
const API_KEY_FLAGS = ["provider-id", "provider-url", "provider-key-env", "provider-model"] as const
const OAUTH_FLAGS = ["oauth-provider", "oauth-data-dir", "oauth-prepared"] as const
const KNOWN_FLAGS = new Set<string>(["live", "check", ...VALUE_FLAGS])

export const matchesFlag = (arg: string, name: string) => arg === `--${name}` || arg.startsWith(`--${name}=`)

export type FlagValue = { ok: true; value: string | undefined } | { ok: false; message: string; short: string }

export function valueFlag(args: readonly string[], name: string): FlagValue {
  const indices = args.flatMap((arg, index) => (matchesFlag(arg, name) ? [index] : []))
  if (indices.length === 0) return { ok: true, value: undefined }
  if (indices.length > 1) {
    return {
      ok: false,
      short: `given ${indices.length} times`,
      message: `--${name} was given ${indices.length} times. Pass it once; MAD will not guess which value is in force.`,
    }
  }
  const arg = args[indices[0]!]!
  const eq = arg.indexOf("=")
  const raw = eq >= 0 ? arg.slice(eq + 1) : args[indices[0]! + 1]
  if (raw === undefined || raw.trim() === "" || raw.startsWith("-")) {
    return { ok: false, short: "no value", message: `--${name} needs a value. Nothing readable followed it.` }
  }
  return { ok: true, value: raw.trim() }
}

/** `provider/model`, split at the first slash; neither side may be blank. */
export function parsePin(value: string): Pin | undefined {
  const cut = value.indexOf("/")
  if (cut < 0) return undefined
  const providerId = value.slice(0, cut).trim()
  const modelId = value.slice(cut + 1).trim()
  return providerId.length === 0 || modelId.length === 0 ? undefined : { providerId, modelId }
}

export interface ParsedFlags {
  problems: string[]
  /**
   * `--check`: stages 1 to 3 against the real host and providers, then stop. No reservation is made, no schedule is
   * sealed and no model session is opened; an OPEN authorization gate is reported, not refused.
   */
  check: boolean
  /** `--design`: the routing evaluation (`routing`, the default) or `debate-variants`. */
  design: "routing" | "debate-variants"
  /** Story 2-8c3b — `--provider-mode`, `api-key` when absent. */
  mode: ProviderMode
  /** The api-key mode's one `--pin`. Absent in OAuth mode, whose pins are all in `pins`. */
  pin?: Pin
  /** Every readable `--pin`, in order: one in the api-key mode, one per OAuth provider in OAuth mode. */
  pins: Pin[]
  /** Story 2-8c3b — the OAuth route's flags, when every one was readable. */
  oauth?: { providers: string[]; dataDir: string; prepared: string }
  directory?: string
  out?: string
  /** The managed host's provider blocks, one per provider, when every `--provider-*` flag and `--pin` were readable. */
  providers?: ProviderBlock[]
  /**
   * Whether the providers were named with `--provider-id` groups, each reached through its own relay route, rather
   * than given as the one provider whose id is the pin's.
   */
  namedProviders: boolean
  /** Why `--directory` or `--out` is unusable, in the words a dependent check prints. */
  unusable: { directory?: string; out?: string }
}

/** Parse `argv` as `Bun.argv` gives it: the runtime and the script first, then the arguments. */
export function parseFlags(argv: readonly string[]): ParsedFlags {
  const args = argv.slice(2)
  const problems: string[] = []
  const parsed: ParsedFlags = { problems, check: false, design: "routing", mode: "api-key", pins: [], namedProviders: false, unusable: {} }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg.startsWith("--")) {
      const name = arg.slice(2).split("=")[0]!
      if (!KNOWN_FLAGS.has(name)) {
        problems.push(
          `\`${arg}\` is not a flag this command knows. It takes --live or --check, --pin, --directory, --out, --provider-id, --provider-url, ` +
            "--provider-key-env, --provider-model and --design only; with --provider-mode oauth, --oauth-provider, --oauth-data-dir " +
            "and --oauth-prepared in place of the --provider-* flags.",
        )
      } else if (VALUE_FLAGS.has(name) && !arg.includes("=") && args[index + 1] !== undefined && !args[index + 1]!.startsWith("-")) {
        index += 1
      }
      continue
    }
    problems.push(`unexpected argument \`${arg}\`. Every argument this command takes is a --flag; nothing positional is read.`)
  }

  const live = args.filter((arg) => matchesFlag(arg, "live"))
  const check = args.filter((arg) => matchesFlag(arg, "check"))
  if (live.length === 0 && check.length === 0) {
    problems.push(
      "--live or --check is required. --live runs against real providers once every gate is closed, and says so by name; " +
        "--check runs stages 1 to 3 and stops, reserving, scheduling and billing nothing.",
    )
  } else if (live.length > 0 && check.length > 0) {
    problems.push("--live and --check exclude each other: --check reserves nothing and runs no model session. Pass one.")
  } else {
    const [name, given] = live.length > 0 ? ["live", live] : ["check", check]
    if (given.some((arg) => arg !== `--${name}`)) {
      problems.push(`--${name} takes no value; it received \`${given.find((arg) => arg !== `--${name}`)}\`.`)
    } else if (given.length > 1) {
      problems.push(`--${name} was given ${given.length} times. Pass it once.`)
    }
  }
  parsed.check = check.length > 0 && live.length === 0

  const mode = valueFlag(args, "provider-mode")
  if (!mode.ok) problems.push(mode.message)
  else if (mode.value !== undefined && mode.value !== "api-key" && mode.value !== "oauth") {
    problems.push(`--provider-mode is api-key or oauth. It received \`${mode.value}\`.`)
  } else if (mode.value === "oauth") parsed.mode = "oauth"

  const design = valueFlag(args, "design")
  if (!design.ok) problems.push(design.message)
  else if (design.value !== undefined && design.value !== "routing" && design.value !== "debate-variants") {
    problems.push(`--design is routing or debate-variants. It received \`${design.value}\`.`)
  } else if (design.value === "debate-variants") {
    parsed.design = "debate-variants"
    // The debate-variants design runs on the api-key route only; refused here, before anything is checked or reserved.
    if (parsed.mode !== "api-key") problems.push("--design debate-variants runs on the api-key route only; drop --provider-mode oauth.")
  }

  if (parsed.mode === "api-key") {
    const pin = valueFlag(args, "pin")
    if (!pin.ok) problems.push(pin.message)
    else if (pin.value === undefined) problems.push("--pin provider/model is required. MAD names no model; you name the pinned slot.")
    else {
      const value = parsePin(pin.value)
      if (value === undefined) problems.push(`--pin must be provider/model. It received \`${pin.value}\`.`)
      else {
        parsed.pin = value
        parsed.pins = [value]
      }
    }
  }

  for (const name of ["directory", "out"] as const) {
    const flag = valueFlag(args, name)
    if (!flag.ok) {
      problems.push(flag.message)
      parsed.unusable[name] = `--${name} (rejected: ${flag.short})`
    } else if (flag.value === undefined) {
      problems.push(
        name === "directory"
          ? "--directory is required: the materialized labelled change the models' sessions open files in."
          : "--out is required: the bundle root the schedule, journal and evidence are written to.",
      )
      parsed.unusable[name] = `--${name}`
    } else if (!isAbsolute(flag.value)) {
      problems.push(`--${name} must be an absolute path. It received \`${flag.value}\`, which would resolve against the current directory.`)
      parsed.unusable[name] = `--${name} (rejected: not absolute)`
    } else parsed[name] = resolve(flag.value)
  }

  if (parsed.mode === "oauth") parseOAuthFlags(args, parsed)
  else parseApiKeyFlags(args, parsed)

  if (args.some((arg) => matchesFlag(arg, "server"))) {
    problems.push(
      "--server is refused: the launcher starts its own managed host (ablation/managed-host.ts), bound to the measured " +
        "opencode build and a config it generates, and never trusts a host it did not start. Drop it and pass the " +
        "--provider-* flags.",
    )
  }

  if (args.some((arg) => matchesFlag(arg, "target"))) {
    problems.push(
      "--target is refused: the launcher reviews the sealed labelled change itself and never reads a ref range, " +
        "so --target would be a second authority on what is reviewed. Drop it.",
    )
  }
  return parsed
}

/** Every `--provider-model` value in `args`, in order; a flag with no readable value is named in `problems`. */
function providerModels(args: readonly string[], problems: string[], where: string): string[] {
  const models: string[] = []
  for (const [index, arg] of args.entries()) {
    if (!matchesFlag(arg, "provider-model")) continue
    const eq = arg.indexOf("=")
    const raw = eq >= 0 ? arg.slice(eq + 1) : args[index + 1]
    if (raw === undefined || raw.trim() === "" || raw.startsWith("-")) problems.push(`${where}--provider-model needs a value. Nothing readable followed it.`)
    // Not trimmed: a padded model id is refused by the provider-block check rather than silently repaired.
    else models.push(raw)
  }
  return models
}

/**
 * The api-key mode's `--provider-*` flags; every `--oauth-*` flag is refused.
 *
 * Without `--provider-id` they describe one provider, whose id is the pin's:
 * `--provider-url` and `--provider-key-env` once each, `--provider-model` once
 * per model. With `--provider-id` they describe several: each `--provider-id`
 * starts a group, and the `--provider-url`, `--provider-key-env` and
 * `--provider-model` flags up to the next `--provider-id` belong to it, by the
 * same rules. No `--provider-*` flag may come before the first `--provider-id`,
 * and no two groups may read their credential from the same variable, so one
 * key is never sent to two upstreams.
 */
function parseApiKeyFlags(args: readonly string[], parsed: ParsedFlags): void {
  const problems = parsed.problems
  for (const name of OAUTH_FLAGS) {
    if (args.some((arg) => matchesFlag(arg, name))) {
      problems.push(`--${name} belongs to --provider-mode oauth; the api-key mode takes the --provider-* flags. Drop it, or pass --provider-mode oauth.`)
    }
  }
  const starts = args.flatMap((arg, index) => (matchesFlag(arg, "provider-id") ? [index] : []))
  if (starts.length === 0) {
    const url = valueFlag(args, "provider-url")
    const keyEnv = valueFlag(args, "provider-key-env")
    if (!url.ok) problems.push(url.message)
    else if (url.value === undefined) problems.push("--provider-url is required: the OpenAI-compatible endpoint the managed host's one provider reaches.")
    if (!keyEnv.ok) problems.push(keyEnv.message)
    else if (keyEnv.value === undefined) {
      problems.push("--provider-key-env is required: the NAME of the environment variable holding the provider's credential.")
    }
    const models = providerModels(args, problems, "")
    if (models.length === 0 && !args.some((arg) => matchesFlag(arg, "provider-model"))) {
      problems.push("--provider-model is required, once per model the managed host's provider offers.")
    }
    if (parsed.pin !== undefined && url.ok && url.value !== undefined && keyEnv.ok && keyEnv.value !== undefined && models.length > 0) {
      parsed.providers = [{ id: parsed.pin.providerId, npm: OPENAI_COMPATIBLE_NPM, baseURL: url.value, apiKeyEnv: keyEnv.value, models }]
    }
    return
  }

  parsed.namedProviders = true
  for (const name of ["provider-url", "provider-key-env", "provider-model"]) {
    if (args.slice(0, starts[0]).some((arg) => matchesFlag(arg, name))) {
      problems.push(
        `--${name} comes before the first --provider-id. With --provider-id, each --provider-url, --provider-key-env and ` +
          "--provider-model belongs to the --provider-id before it.",
      )
    }
  }
  const blocks: ProviderBlock[] = []
  let readable = true
  for (const [index, start] of starts.entries()) {
    const group = args.slice(start, starts[index + 1] ?? args.length)
    const id = valueFlag(group, "provider-id")
    if (!id.ok || id.value === undefined) {
      problems.push(`provider group ${index + 1}: ${id.ok ? "--provider-id needs a value." : id.message}`)
      readable = false
      continue
    }
    const where = `provider group ${index + 1} (\`${id.value}\`): `
    const url = valueFlag(group, "provider-url")
    const keyEnv = valueFlag(group, "provider-key-env")
    if (!url.ok) problems.push(`${where}${url.message}`)
    else if (url.value === undefined) problems.push(`${where}--provider-url is required: the OpenAI-compatible endpoint this provider reaches.`)
    if (!keyEnv.ok) problems.push(`${where}${keyEnv.message}`)
    else if (keyEnv.value === undefined) {
      problems.push(`${where}--provider-key-env is required: the NAME of the environment variable holding this provider's credential.`)
    }
    const models = providerModels(group, problems, where)
    if (models.length === 0 && !group.some((arg) => matchesFlag(arg, "provider-model"))) {
      problems.push(`${where}--provider-model is required, once per model this provider offers.`)
    }
    if (url.ok && url.value !== undefined && keyEnv.ok && keyEnv.value !== undefined && models.length > 0) {
      blocks.push({ id: id.value, npm: OPENAI_COMPATIBLE_NPM, baseURL: url.value, apiKeyEnv: keyEnv.value, models })
    } else readable = false
  }
  const byVariable = new Map<string, string>()
  for (const block of blocks) {
    const earlier = byVariable.get(block.apiKeyEnv)
    if (earlier !== undefined) {
      problems.push(
        `--provider-key-env \`${block.apiKeyEnv}\` is given for providers \`${earlier}\` and \`${block.id}\`; each provider reads its ` +
          "own credential variable, so one key is never sent to two upstreams.",
      )
    } else byVariable.set(block.apiKeyEnv, block.id)
  }
  if (readable && parsed.pin !== undefined) parsed.providers = blocks
}

/**
 * Story 2-8c3b — the OAuth mode's flags: repeated `--oauth-provider`, one `--pin`
 * per provider (all distinct), `--oauth-data-dir` and `--oauth-prepared`. Every
 * `--provider-*` flag is refused: the OAuth host holds no credential.
 */
function parseOAuthFlags(args: readonly string[], parsed: ParsedFlags): void {
  const problems = parsed.problems
  const mixed = API_KEY_FLAGS.filter((name) => args.some((arg) => matchesFlag(arg, name)))
  for (const name of mixed) {
    problems.push(`--${name} belongs to the api-key mode; --provider-mode oauth runs on opencode's own sign-ins and takes no credential. Drop it.`)
  }
  const repeated = (name: string): string[] | undefined => {
    const values: string[] = []
    let unreadable = false
    for (const [index, arg] of args.entries()) {
      if (!matchesFlag(arg, name)) continue
      const eq = arg.indexOf("=")
      const raw = eq >= 0 ? arg.slice(eq + 1) : args[index + 1]
      if (raw === undefined || raw.trim() === "" || raw.startsWith("-")) {
        problems.push(`--${name} needs a value. Nothing readable followed it.`)
        unreadable = true
      } else values.push(raw.trim())
    }
    return unreadable ? undefined : values
  }
  const providers = repeated("oauth-provider")
  if (providers !== undefined && providers.length === 0) problems.push("--oauth-provider is required, once per provider opencode signs in to.")
  const duplicate = providers?.find((id, index) => providers.indexOf(id) !== index)
  if (duplicate !== undefined) problems.push(`--oauth-provider \`${duplicate}\` was given twice; name each provider once.`)

  const pinValues = repeated("pin")
  const pins: Pin[] = []
  if (pinValues !== undefined && pinValues.length === 0) problems.push("--pin provider/model is required, once per --oauth-provider. MAD names no model; you name each pinned slot.")
  for (const value of pinValues ?? []) {
    const pin = parsePin(value)
    if (pin === undefined) problems.push(`--pin must be provider/model. It received \`${value}\`.`)
    else pins.push(pin)
  }
  const pinLabels = pins.map((pin) => `${pin.providerId}/${pin.modelId}`)
  const repeatedPin = pinLabels.find((label, index) => pinLabels.indexOf(label) !== index)
  if (repeatedPin !== undefined) problems.push(`--pin ${repeatedPin} was given twice; every pin is distinct.`)
  if (providers !== undefined && pinValues !== undefined && pins.length === pinValues.length) {
    for (const id of providers) {
      const count = pins.filter((pin) => pin.providerId === id).length
      if (count !== 1) problems.push(`--oauth-provider ${id} has ${count} --pin(s); exactly one per OAuth provider is required.`)
    }
    for (const pin of pins) {
      if (!providers.includes(pin.providerId)) problems.push(`--pin ${pin.providerId}/${pin.modelId} names a provider that is not an --oauth-provider.`)
    }
  }
  parsed.pins = pins

  const paths: Partial<Record<"oauth-data-dir" | "oauth-prepared", string>> = {}
  for (const name of ["oauth-data-dir", "oauth-prepared"] as const) {
    const flag = valueFlag(args, name)
    if (!flag.ok) problems.push(flag.message)
    else if (flag.value === undefined) {
      problems.push(
        name === "oauth-data-dir"
          ? "--oauth-data-dir is required: the dedicated opencode data directory whose opencode/auth.json links to your sign-ins."
          : "--oauth-prepared is required: the directory `bun run oauth-prepare --out <dir>` built.",
      )
    } else if (!isAbsolute(flag.value)) problems.push(`--${name} must be an absolute path. It received \`${flag.value}\`.`)
    else paths[name] = resolve(flag.value)
  }
  if (
    mixed.length === 0 &&
    providers !== undefined &&
    providers.length > 0 &&
    pins.length === providers.length &&
    paths["oauth-data-dir"] !== undefined &&
    paths["oauth-prepared"] !== undefined &&
    !problems.some((problem) => problem.startsWith("--pin") || problem.startsWith("--oauth-provider"))
  ) {
    parsed.oauth = { providers, dataDir: paths["oauth-data-dir"], prepared: paths["oauth-prepared"] }
  }
}

// ---------------------------------------------------------------------------
// The bounded git runner
// ---------------------------------------------------------------------------

/** A preflight git call that did not return. Carries the launcher's own account. */
export class PreflightGitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PreflightGitError"
  }
}

/** This process's environment with every `GIT_*` variable removed, and `PWD` set to `cwd`. */
export function preflightGitEnv(env: Record<string, string | undefined>, cwd: string): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !key.toUpperCase().startsWith("GIT_")) clean[key] = value
  }
  return { ...clean, PWD: cwd }
}

/**
 * The preflight's spawn: `runBoundedBlame`'s default shape (no standard input,
 * piped output, `PWD` matching the working directory) with every `GIT_*`
 * variable stripped, so a `GIT_DIR`, `GIT_INDEX_FILE` or `GIT_CONFIG_*` in the
 * operator's shell cannot point a comparison at another repository or config.
 */
export const preflightSpawn: SpawnBlame = (request) =>
  Bun.spawn({
    cmd: request.cmd,
    cwd: request.cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: preflightGitEnv(process.env, request.cwd),
  }) as unknown as SpawnedBlame

/** Why a bounded outcome is not a returned process, or `null` when it returned. */
export function nonReturnedReason(command: string, outcome: BlameExecOutcome): string | null {
  switch (outcome.kind) {
    case "returned":
      return null
    case "launch-failed":
      return `\`${command}\` could not be started: ${outcome.why}`
    case "refused":
      return `\`${command}\` was not launched: ${outcome.why}`
    case "observation-failed":
      return outcome.cleanup.kind === "confirmed"
        ? `\`${command}\` could not be observed (${outcome.why}); termination was confirmed (process ${outcome.pid})`
        : `\`${command}\` could not be observed (${outcome.why}); termination is UNCONFIRMED — check process ${outcome.pid} by hand`
    case "terminated":
      return `\`${command}\` timed out and was killed; termination was confirmed (process ${outcome.pid}): ${outcome.why}`
    case "cleanup-unresolved":
      return (
        `\`${command}\` timed out; termination is UNCONFIRMED and the process may still be running — ` +
        `check process ${outcome.pid} by hand: ${outcome.why}`
      )
    case "stopped":
      // This launcher passes no stop signal, so a stop is a wiring fault.
      return outcome.launched
        ? `\`${command}\` was stopped by a signal this launcher never passes: ${outcome.why}`
        : `\`${command}\` was not launched: a stop signal this launcher never passes had fired`
    default: {
      const unhandled: never = outcome
      return `\`${command}\` ended with an outcome this launcher does not know: ${JSON.stringify(unhandled)}`
    }
  }
}

/** Git run through the bounded launcher, as the preflight runs it. Story 2-8c5's pilot reads the gate table's state through it too. */
export function boundedGit(options: { spawn: SpawnBlame; deadlineMs: number; cleanupMs: number }): RunGit {
  return async (cwd, args, stdin): Promise<GitResult> => {
    const command = `git ${args.join(" ")}`
    if (stdin !== undefined) throw new PreflightGitError(`\`${command}\` needs standard input, which the bounded launcher does not give`)
    const outcome = await runBoundedBlame({
      argv: ["git", ...PREFLIGHT_GIT_SETTINGS, ...args],
      cwd,
      deadlineMs: options.deadlineMs,
      cleanupMs: options.cleanupMs,
      spawn: options.spawn,
    })
    const reason = nonReturnedReason(command, outcome)
    if (reason !== null || outcome.kind !== "returned") throw new PreflightGitError(reason ?? command)
    return { exitCode: outcome.exitCode, stdout: outcome.stdout, stderr: outcome.stderrFailure ?? outcome.stderr }
  }
}

// ---------------------------------------------------------------------------
// Worktree identity
// ---------------------------------------------------------------------------

type EntryType = "file" | "directory" | "symlink" | "FIFO" | "socket" | "device"

interface Entry {
  type: EntryType
  size: number
  links: number
  executable: boolean
}

/**
 * Every entry under `root` except its top-level `.git`, by lstat. With `limit`,
 * the walk stops and returns `overflow` once it has seen more entries than that.
 * This bounds how many entries are walked; it does not bound a slow mount.
 */
async function entriesOf(root: string, limit?: number): Promise<{ entries: Map<string, Entry>; overflow: boolean }> {
  const entries = new Map<string, Entry>()
  const walk = async (relative: string): Promise<boolean> => {
    const names = (await readdir(join(root, relative))).sort()
    for (const name of names) {
      if (relative === "" && name === ".git") continue
      const path = relative === "" ? name : `${relative}/${name}`
      const info = await lstat(join(root, path))
      const type: EntryType = info.isSymbolicLink()
        ? "symlink"
        : info.isFile()
          ? "file"
          : info.isDirectory()
            ? "directory"
            : info.isFIFO()
              ? "FIFO"
              : info.isSocket()
                ? "socket"
                : "device"
      entries.set(path, { type, size: info.size, links: info.nlink, executable: (info.mode & 0o111) !== 0 })
      if (limit !== undefined && entries.size > limit) return false
      if (type === "directory" && !(await walk(path))) return false
    }
    return true
  }
  const complete = await walk("")
  return { entries, overflow: !complete }
}

const article = (type: EntryType) => (type === "file" ? "a regular file" : `a ${type}`)

/** Every file under `dir`, relative, with its bytes; an absent directory is empty. */
async function filesUnder(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  const walk = async (relative: string): Promise<void> => {
    let names: string[]
    try {
      names = (await readdir(join(dir, relative))).sort()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    for (const name of names) {
      const path = relative === "" ? name : `${relative}/${name}`
      const info = await lstat(join(dir, path))
      if (info.isDirectory()) await walk(path)
      else files.set(path, info.isFile() ? await readFile(join(dir, path)) : Buffer.from(`<${info.isSymbolicLink() ? "symlink" : "special"}>`))
    }
  }
  await walk("")
  return files
}

/** `text` with every spelling of `root` (as given, and its real path) replaced by `<root>`. */
async function withRoot(text: string, root: string): Promise<string> {
  const spellings = new Set([root, await realpath(root).catch(() => root)])
  let out = text
  for (const spelling of [...spellings].sort((a, b) => b.length - a.length)) out = out.split(spelling).join("<root>")
  return out
}

const COMMIT_FIELDS = ["author name", "author email", "committer name", "committer email", "message"] as const

/**
 * Every way `directory` differs from the reference copy, each difference named.
 * Empty means the worktree is exactly the sealed labelled change:
 *
 * - outside `.git`: the same paths, each a regular file (with one link) or a
 *   directory, the same size, bytes and executable bit — the bit is compared on
 *   disk, not through the handed repository's `core.fileMode`;
 * - inside `.git`, what the model can read or what changes git's answers: the
 *   local config (the root path normalized), `.git/info/`, and no hook that is
 *   not a git `*.sample`;
 * - through git: `HEAD^{tree}`, the porcelain status, exactly one commit, and
 *   that commit's author, committer and message. Its dates are not compared:
 *   every materialization is made at a different time.
 */
export async function worktreeIdentity(directory: string, reference: string, git: RunGit): Promise<string[]> {
  const root = await lstat(directory).catch(() => undefined)
  if (root === undefined || !root.isDirectory()) {
    return [
      `\`${directory}\` ${root === undefined ? "does not exist" : "is not a directory"}. Materialize the sealed change there ` +
        `first: bun run materialize-change --out ${directory}`,
    ]
  }
  const problems: string[] = []
  const gitDir = await lstat(join(directory, ".git")).catch(() => undefined)
  const gitDirOk = gitDir !== undefined && !gitDir.isSymbolicLink() && gitDir.isDirectory()
  if (!gitDirOk) {
    problems.push(
      `\`${join(directory, ".git")}\` is ${gitDir === undefined ? "missing" : gitDir.isSymbolicLink() ? "a symlink" : "not a directory"}; ` +
        "the sealed materialization is a repository with its own .git directory",
    )
  }

  const sealed = (await entriesOf(reference)).entries
  const walked = await entriesOf(directory, sealed.size)
  const handed = walked.entries
  if (walked.overflow) {
    problems.push(
      `the worktree holds more than ${sealed.size} entries outside .git, and the sealed tree holds exactly ${sealed.size}; ` +
        "the walk stopped there, so only the entries seen before it stopped are named below",
    )
  }
  for (const [path, entry] of handed) {
    if (entry.type !== "file" && entry.type !== "directory") {
      problems.push(`\`${path}\` is ${article(entry.type)}; only regular files and directories are allowed outside .git`)
      continue
    }
    const expected = sealed.get(path)
    if (expected === undefined) {
      problems.push(`\`${path}\` is not in the sealed tree (an extra ${entry.type === "file" ? "file" : "directory"})`)
    } else if (expected.type !== entry.type) {
      problems.push(`\`${path}\` is ${article(entry.type)} where the sealed tree has ${article(expected.type)}`)
    } else if (entry.type === "file") {
      if (entry.links > 1) problems.push(`\`${path}\` has ${entry.links} hard links; a sealed file has exactly one`)
      if (entry.executable !== expected.executable) {
        problems.push(`\`${path}\`'s executable bit is ${entry.executable ? "set" : "clear"}; the sealed file's is ${expected.executable ? "set" : "clear"}`)
      }
      if (entry.size > expected.size) {
        problems.push(`\`${path}\` is larger than its sealed counterpart (${entry.size} bytes, sealed ${expected.size}); not read`)
      } else if (entry.size !== expected.size) {
        problems.push(`\`${path}\` differs in content from the sealed tree (${entry.size} bytes, sealed ${expected.size})`)
      } else {
        const [a, b] = await Promise.all([readFile(join(directory, path)), readFile(join(reference, path))])
        if (!a.equals(b)) problems.push(`\`${path}\` differs in content from the sealed tree`)
      }
    }
  }
  // A stopped walk did not see every path, so what it did not reach is not called missing.
  if (!walked.overflow) {
    for (const path of sealed.keys()) {
      if (!handed.has(path)) problems.push(`\`${path}\` is missing`)
    }
  }
  if (!gitDirOk || walked.overflow) return problems

  // ---- inside .git ----
  const [handedInfo, sealedInfo] = await Promise.all([filesUnder(join(directory, ".git", "info")), filesUnder(join(reference, ".git", "info"))])
  for (const path of new Set([...handedInfo.keys(), ...sealedInfo.keys()])) {
    const a = handedInfo.get(path)
    const b = sealedInfo.get(path)
    if (a === undefined) problems.push(`\`.git/info/${path}\` is missing`)
    else if (b === undefined) problems.push(`\`.git/info/${path}\` is not in the sealed repository`)
    else if (!a.equals(b)) problems.push(`\`.git/info/${path}\` differs from the sealed repository's`)
  }
  const hooks = await readdir(join(directory, ".git", "hooks")).catch(() => [] as string[])
  for (const hook of hooks.sort()) {
    if (!hook.endsWith(".sample")) problems.push(`\`.git/hooks/${hook}\` is a hook that is not a git sample; the sealed repository has none`)
  }

  const read = async (cwd: string, args: string[], allow: number[] = [0]): Promise<string> => {
    const result = await git(cwd, args)
    if (!allow.includes(result.exitCode)) {
      throw new PreflightGitError(`\`git ${args.join(" ")}\` in \`${cwd}\` exited ${result.exitCode}: ${result.stderr.trim() || "no detail"}`)
    }
    return result.stdout
  }
  const config = ["config", "--local", "--list"]
  const [handedConfig, sealedConfig] = [
    await withRoot(await read(directory, config), directory),
    await withRoot(await read(reference, config), reference),
  ]
  if (handedConfig !== sealedConfig) {
    const a = new Set(handedConfig.split("\n").filter(Boolean))
    const b = new Set(sealedConfig.split("\n").filter(Boolean))
    const extra = [...a].filter((line) => !b.has(line))
    const missing = [...b].filter((line) => !a.has(line))
    problems.push(
      `\`git config --local --list\` differs from the sealed repository's` +
        `${extra.length > 0 ? `; not sealed: ${extra.join(", ")}` : ""}${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}`,
    )
  }

  const tree = ["rev-parse", "HEAD^{tree}"]
  const status = ["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all"]
  const [handedTree, sealedTree] = [(await read(directory, tree)).trim(), (await read(reference, tree)).trim()]
  if (handedTree !== sealedTree) problems.push(`HEAD^{tree} is ${handedTree}; the sealed materialization's is ${sealedTree}`)
  const [handedStatus, sealedStatus] = [await read(directory, status), await read(reference, status)]
  if (handedStatus !== sealedStatus) {
    problems.push(
      `\`git status --porcelain=v1 --untracked-files=all\` differs:\n` +
        `    worktree: ${JSON.stringify(handedStatus)}\n    sealed:   ${JSON.stringify(sealedStatus)}`,
    )
  }
  const count = (await read(directory, ["rev-list", "--all", "--count"])).trim()
  if (count !== "1") {
    problems.push(`${count} commits are reachable from the worktree's refs (expected 1: the materializer makes one base commit)`)
  }
  // Author and committer names and emails and the message; dates vary by materialization and are not compared.
  const metadata = ["log", "-1", "--format=%an%x00%ae%x00%cn%x00%ce%x00%B"]
  const [handedCommit, sealedCommit] = [(await read(directory, metadata)).split("\0"), (await read(reference, metadata)).split("\0")]
  for (const [index, field] of COMMIT_FIELDS.entries()) {
    if (handedCommit[index] !== sealedCommit[index]) {
      problems.push(
        `the commit's ${field} is ${JSON.stringify(handedCommit[index] ?? "")}; the sealed commit's is ${JSON.stringify(sealedCommit[index] ?? "")}`,
      )
    }
  }
  return problems
}

// ---------------------------------------------------------------------------
// Checks shared by stages 1 and 3
// ---------------------------------------------------------------------------

export type Check =
  | { name: string; state: "pass"; detail: string[] }
  | { name: string; state: "fail"; detail: string[] }
  | { name: string; state: "not-evaluated"; prerequisite: string }

export const pass = (name: string, detail: string[] = []): Check => ({ name, state: "pass", detail })
export const fail = (name: string, detail: string[]): Check => ({ name, state: "fail", detail })
export const notEvaluated = (name: string, prerequisite: string): Check => ({ name, state: "not-evaluated", prerequisite })

export async function contained(inner: string, outer: string): Promise<boolean> {
  return refusalFor(inner, outer) !== undefined || (await realRefusalFor(inner, outer)) !== undefined
}

/** A check that threw is a failed check, so every other check still prints. */
export async function guarded(name: string, run: () => Promise<Check>): Promise<Check> {
  try {
    return await run()
  } catch (error) {
    return fail(name, [`the check could not be made: ${messageOf(error)}`])
  }
}

export async function presence(file: string): Promise<"absent" | "present" | string> {
  try {
    await lstat(file)
    return "present"
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ENOENT" ? "absent" : `whether \`${file}\` exists could not be established: ${messageOf(error)}`
  }
}

async function outContainment(out: string, directory: string): Promise<Check> {
  return guarded("--out containment", async () => {
    const problems: string[] = []
    if (await contained(out, REPO_ROOT)) problems.push(`\`${out}\` is inside this repository (AD-16); name a bundle root outside it`)
    if (await contained(out, directory)) {
      problems.push(`\`${out}\` is inside --directory; the bundle would be written into the reviewed worktree (AD-16)`)
    }
    return problems.length === 0 ? pass("--out containment") : fail("--out containment", problems)
  })
}

/** The bundle root check, and which of the runner's files are already there. */
async function bundleRoot(out: string): Promise<{ check: Check; preexisting: string[] }> {
  const preexisting: string[] = []
  const check = await guarded("bundle root", async () => {
    const problems: string[] = []
    const root = await lstat(out).catch(() => undefined)
    if (root !== undefined && !root.isDirectory()) problems.push(`\`${out}\` exists and is not a directory`)
    else {
      for (const [file, what] of [
        [SCHEDULE_FILE, "a schedule is never re-tossed"],
        [START_MARKER_FILE, "a started schedule is never run again"],
      ] as const) {
        const state = await presence(join(out, file))
        if (state === "present") {
          preexisting.push(join(out, file))
          problems.push(`\`${join(out, file)}\` already exists; ${what}. Start from a new bundle root.`)
        } else if (state !== "absent") problems.push(state)
      }
    }
    return problems.length === 0 ? pass("bundle root", [`\`${out}\` holds no schedule and no start marker`]) : fail("bundle root", problems)
  })
  return { check, preexisting }
}

export function printCheck(check: Check): void {
  if (check.state === "not-evaluated") {
    console.log(`  ${check.name} — not evaluated: ${check.prerequisite}`)
    return
  }
  console.log(`  ${check.state === "pass" ? "PASS" : "FAIL"}  ${check.name}`)
  for (const line of check.detail) console.log(`        ${line}`)
}

/**
 * A preflight refusal: what was refused, why, and the next step. The trailer
 * states what THIS invocation did not do, and names any runner file that was
 * already in the bundle root and left untouched.
 */
function refusal(stage: string, reasons: string[], next: string, preexisting: string[] = [], code = 1): number {
  console.log(
    `\nREFUSED at ${stage}.\n` +
      reasons.map((reason) => `  - ${reason}\n`).join("") +
      "Nothing was scheduled and nothing was billed by this invocation: it tossed no coin, wrote no start marker,\n" +
      "and wrote nothing under --out or into --directory.\n" +
      (preexisting.length === 0 ? "" : `Already in the bundle root, and left untouched: ${preexisting.join(", ")}.\n`) +
      `Next step: ${next}`,
  )
  return code
}

/** The next step for a `createSchedule` refusal, matched to its reason. */
function scheduleNextStep(reason: string): string {
  if (reason.includes("another writer holds")) {
    return "confirm that no runner is active on this bundle root, then remove its paired.lock; or start from a new bundle root."
  }
  if (reason.includes("already exists")) return "a schedule is never re-tossed: start from a new bundle root."
  if (reason.includes("protocol")) return "restore the frozen protocol file exactly as frozen (protocol v1 is never edited), then run again."
  return "fix the cause named above and start from a new bundle root."
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

/**
 * The managed host from the moment it is spawned: `stop` is handed over by
 * `onSpawn` before any check runs, so an interrupt during startup can stop it;
 * `host` is set once it is verified.
 */
interface ManagedSlot {
  stop?: () => Promise<StopOutcome>
  host?: ManagedHost
  stopped?: Promise<boolean>
  /** The credential's forms, set before the host is started; every error printed after that is redacted with them. */
  secrets?: string[]
  /** The relay, started before the host and stopped after it. */
  meter?: RequestMeter
  meterStopped?: Promise<void>
  /** Set once a live run's stage 4 begins: where the relay's events are written when it stops (`RELAY_EVENTS_FILE`). */
  relayEventsFile?: string
  /** Story 2-8c3b — set for the OAuth route before the host is started. */
  oauth?: { dataDir: string }
}

/** Stop the relay, once. It holds the credential, so every way out stops it. */
function stopMeter(managed: ManagedSlot): Promise<void> {
  if (managed.meter === undefined) return Promise.resolve()
  const meter = managed.meter
  managed.meterStopped ??= meter.stop().then(
    async () => {
      const events = meter.events()
      // Every reason in an event was redacted when it was recorded; the events carry no credential.
      if (managed.relayEventsFile !== undefined) {
        try {
          await writeFile(managed.relayEventsFile, events.map((event) => `${JSON.stringify(event)}\n`).join(""), { flag: "wx" })
          console.log(`\nRelay events written: ${managed.relayEventsFile} (${events.length})`)
        } catch (error) {
          console.log(`\nRELAY EVENTS NOT WRITTEN to ${managed.relayEventsFile}: ${managedMessage(managed, error)}`)
        }
      }
      const refused = events.filter((event) => event.outcome === "refused")
      console.log(`\nRelay stopped: ${events.length - refused.length} request(s) forwarded, ${refused.length} refused.`)
      for (const event of refused) console.log(`  refused ${event.path} (session ${event.session ?? "none"}): ${event.reason}`)
      // Protocol v2 and v3 (D9): every request settled zero on a pre-body error, its wait, every re-send, and each chain's end.
      for (const event of events) {
        if (event.waitPlannedMs !== undefined) {
          const waited = event.waitOutcome === undefined ? "not begun" : `${event.waitOutcome} after ${event.waitedMs} ms`
          console.log(
            `  rate-limited step ${event.step} (session ${event.session ?? "none"}): HTTP ${event.status ?? 429} settled zero; wait planned ${event.waitPlannedMs} ms, ${waited}`,
          )
        }
        if (event.chainEnd !== undefined) {
          console.log(`  chain ended at step ${event.step} (session ${event.session ?? "none"}): HTTP ${event.status ?? "none"} settled zero, not re-sent (${event.chainEnd})`)
        }
        if (event.retryOf !== undefined) console.log(`  re-sent step ${event.retryOf} as step ${event.step} (session ${event.session ?? "none"}): HTTP ${event.status ?? "none"}`)
      }
    },
    (error: unknown) => console.log(`\nRELAY STOP FAILED: ${messageOf(error)}`),
  )
  return managed.meterStopped
}

/** An error's message, redacted with the managed host's credential once one is known. */
function managedMessage(managed: ManagedSlot, error: unknown): string {
  return redactText(messageOf(error), managed.secrets ?? [])
}

/**
 * Stop the managed host, if one was spawned, and print the outcome once. True
 * when no host is left unconfirmed. It never rejects: a stop that rejects is
 * reported as UNCONFIRMED. Before stopping, it prints what the host's plugin
 * install left, because stopping removes the host's directories.
 */
function stopManaged(managed: ManagedSlot): Promise<boolean> {
  const stop = managed.stop ?? managed.host?.stop
  if (stop === undefined) return stopMeter(managed).then(() => true)
  managed.stopped ??= (async () => {
    if (managed.host !== undefined) {
      const plugin = await managed.host.pluginInstall().catch((error: unknown) => ({ installed: false as const, why: messageOf(error) }))
      console.log(
        plugin.installed
          ? `\nThe managed host's plugin install left @opencode-ai/plugin ${plugin.version} in its config directory.`
          : `\nThe managed host's plugin install left nothing: ${plugin.why}.`,
      )
    }
    let outcome: StopOutcome
    try {
      outcome = await stop()
    } catch (error) {
      outcome = { confirmed: false, pid: managed.host?.pid ?? 0, why: `the stop rejected: ${messageOf(error)}` }
    }
    console.log(
      outcome.confirmed
        ? `\nManaged host stopped: process ${outcome.pid} ${outcome.how}.`
        : `\nMANAGED HOST STOP UNCONFIRMED — check process ${outcome.pid} by hand before anything else runs: ${outcome.why}.`,
    )
    await stopMeter(managed)
    // The OAuth route: the auth symlink and the seeded config lock, checked after the host exited. A failure fails the exit code.
    const post = outcome.postStop
    if (post !== undefined) {
      for (const line of post.held) console.log(`  after the stop: ${line}`)
      for (const problem of post.problems) console.log(`POST-STOP CHECK FAILED — ${problem}. The data directory ${managed.oauth?.dataDir ?? ""} was kept as it is.`)
    }
    return outcome.confirmed && (post === undefined || post.problems.length === 0)
  })()
  return managed.stopped
}

/**
 * The command. The managed host, once stage 2 has spawned it, is stopped on every
 * way out of `launch` — a return, a refusal or a throw — and a stop that cannot be
 * confirmed exits 1 whatever the run's own result was. A throw is printed after
 * the stop, so a failing stop cannot hide it.
 */
export async function main(argv: readonly string[] = Bun.argv, overrides: PairedOverrides = {}): Promise<number> {
  const managed: ManagedSlot = {}
  const signals: SignalSource = overrides.signals ?? process
  let code: number
  try {
    code = await launch(argv, overrides, managed)
  } catch (error) {
    await stopHolding(managed, signals)
    console.log(`\nINCOMPLETE — the launcher threw: ${managedMessage(managed, error)}`)
    return 1
  }
  return (await stopHolding(managed, signals)) ? code : 1
}

/**
 * `stopManaged`, with SIGINT and SIGTERM held while it runs: `launch` has taken its
 * own handlers off, and a default signal would end the launcher before the
 * credentialed host's exit is confirmed.
 */
async function stopHolding(managed: ManagedSlot, signals: SignalSource): Promise<boolean> {
  if (managed.stop === undefined && managed.host === undefined && managed.meter === undefined) return true
  const hold = (): void => {
    console.log("\nINTERRUPTED — the managed host is already being stopped; waiting for its exit to be confirmed.")
  }
  signals.on("SIGINT", hold)
  signals.on("SIGTERM", hold)
  try {
    return await stopManaged(managed)
  } finally {
    signals.off("SIGINT", hold)
    signals.off("SIGTERM", hold)
  }
}

async function launch(argv: readonly string[], overrides: PairedOverrides, managed: ManagedSlot): Promise<number> {
  const gates = overrides.gates ?? PAIRED_GATES
  const env = overrides.env ?? process.env
  const clock = overrides.clock ?? systemClock()
  const git = boundedGit({
    spawn: overrides.spawnGit ?? preflightSpawn,
    deadlineMs: overrides.gitDeadlineMs ?? PREFLIGHT_GIT_DEADLINE_MS,
    cleanupMs: overrides.gitCleanupMs ?? PREFLIGHT_GIT_CLEANUP_MS,
  })
  const signals: SignalSource = overrides.signals ?? process
  const exit = overrides.exit ?? ((code: number) => process.exit(code))
  const runner: Runner = {
    createSchedule: overrides.runner?.createSchedule ?? createSchedule,
    runPairedBlocks: overrides.runner?.runPairedBlocks ?? runPairedBlocks,
    createVariantSchedule: overrides.runner?.createVariantSchedule ?? createVariantSchedule,
    runVariantBlocks: overrides.runner?.runVariantBlocks ?? runVariantBlocks,
  }
  const controller = new AbortController()
  const unresolved: BlameCleanupUnresolved[] = []
  const onCleanupUnresolved = (fact: BlameCleanupUnresolved): void => {
    unresolved.push(fact)
    console.log(
      `\nBLAME CLEANUP UNCONFIRMED — ${fact.operation}: ${fact.why}. The run is being aborted. ` +
        `Check process ${fact.pid} by hand before anything else runs against this worktree.`,
    )
    controller.abort(new Error(`blame cleanup was not confirmed for process ${fact.pid}`))
  }

  let scratch: string | undefined
  let interrupted = false
  // SIGINT/SIGTERM during stages 1-3: remove the scratch copy, stop the managed host if stage 2 started it, and exit.
  const preflightInterrupt = (): void => {
    interrupted = true
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
    console.log(
      "\nINTERRUPTED during the preflight. The scratch copy was removed; nothing was scheduled and nothing was billed.\n" +
        "Next step: run the command again when ready.",
    )
    if (managed.stop === undefined && managed.host === undefined) exit(130)
    else void stopManaged(managed).then(() => exit(130))
  }
  signals.on("SIGINT", preflightInterrupt)
  signals.on("SIGTERM", preflightInterrupt)

  let prepared: {
    /** Every `--pin`: one on the api-key route, one per provider on the OAuth route. */
    pins: Pin[]
    directory: string
    out: string
    host: ManagedHost
    wiring: ToolsWiring
    roster: Roster
    warnings: Warning[]
    gatesBlob: string
    mode: ProviderMode
    /** MAD's own revision, read before any reservation is written. */
    codeRevision: Maybe<CodeRevision>
    design: "routing" | "debate-variants"
    /** The debate-variants design's frozen protocol, as stage 1 verified it against the pin. */
    variantProtocol?: { file: string; id: string; version: number; hash: string }
    /** The debate-variants design's `config.gates`, captured when its preflight passed. */
    variantGates?: string
    /** The api-key route's providers as stage 1 checked them; absent on the OAuth route. */
    providers?: ProviderBlock[]
  }
  try {
    // ---- STAGE 1: offline checks ----
    console.log("bun run paired — stage 1 of 4: offline checks (no client, no network call, nothing written)")
    const flags = parseFlags(argv)
    const checks: Check[] = []
    checks.push(flags.problems.length === 0 ? pass("flags") : fail("flags", flags.problems))

    const { directory, out } = flags
    const directoryMissing = flags.unusable.directory ?? "--directory"
    const outMissing = flags.unusable.out ?? "--out"
    let directoryContained = true
    if (directory === undefined) checks.push(notEvaluated("--directory containment", directoryMissing))
    else {
      checks.push(
        await guarded("--directory containment", async () => {
          directoryContained = (await contained(directory, REPO_ROOT)) || (await contained(REPO_ROOT, directory))
          return directoryContained
            ? fail("--directory containment", [
                `\`${directory}\` is this repository, is inside it, or contains it. A model's session can open any file ` +
                  "under --directory, and this repository holds the answer key (`fixtures/seeded-defects/labels.ts`). " +
                  "Materialize the change elsewhere: bun run materialize-change --out /scratch/mad-labelled-change",
              ])
            : pass("--directory containment", [`\`${directory}\` is outside this repository and does not contain it`])
        }),
      )
    }

    if (out === undefined) checks.push(notEvaluated("--out containment", outMissing))
    else if (directory === undefined) checks.push(notEvaluated("--out containment", directoryMissing))
    else checks.push(await outContainment(out, directory))

    let preexisting: string[] = []
    if (out === undefined) checks.push(notEvaluated("bundle root", outMissing))
    else {
      const root = await bundleRoot(out)
      preexisting = root.preexisting
      checks.push(root.check)
    }

    const oauthMode = flags.mode === "oauth"
    const variant = flags.design === "debate-variants"
    const route = routeFor(flags.mode)
    const variantPin = overrides.variantProtocol ?? VARIANT_PROTOCOL
    const variantProtocolFile = overrides.variantProtocolFile ?? join(REPO_ROOT, VARIANT_PROTOCOL.path)
    let verifiedVariantProtocol: { file: string; id: string; version: number; hash: string } | undefined
    checks.push(
      await guarded("frozen protocol", async () => {
        if (variant) {
          // The pin in the committed gate table is the authority; the file must be exactly what it pins.
          const pinProblem = variantProtocolPinProblem(variantPin)
          if (pinProblem !== null) return fail("frozen protocol", [pinProblem])
          const protocol = await readFrozenProtocol(variantProtocolFile)
          if (!protocol.ok) return fail("frozen protocol", [`the debate-variants protocol is not frozen: ${protocol.reason}`])
          const problems: string[] = []
          if (protocol.id !== variantPin.id) problems.push(`the frozen protocol read is ${protocol.id}, and the pin names ${variantPin.id}`)
          if (protocol.version !== variantPin.version) problems.push(`the frozen protocol read is version ${protocol.version}, and the pin names version ${variantPin.version}`)
          if (protocol.hash !== variantPin.frozenHash) problems.push(`the frozen protocol read has hash ${protocol.hash}, and the pin names ${variantPin.frozenHash}`)
          if (problems.length > 0) return fail("frozen protocol", problems)
          verifiedVariantProtocol = { file: variantProtocolFile, id: protocol.id, version: protocol.version, hash: protocol.hash }
          return pass("frozen protocol", [`${protocol.id} v${protocol.version} ${protocol.hash}, the protocol \`VARIANT_PROTOCOL\` pins`])
        }
        if (oauthMode) {
          const protocol = await readFrozenProtocol(overrides.protocolV2File ?? PROTOCOL_V2_FILE)
          if (!protocol.ok) return fail("frozen protocol", [`protocol v2 is not frozen: ${protocol.reason}`])
          if (protocol.version !== 2) {
            return fail("frozen protocol", [`the OAuth route needs protocol v2, and the frozen protocol read is ${protocol.id} v${protocol.version}`])
          }
          const expected = overrides.protocolHash ?? EVALUATION_PROTOCOL.frozenHash
          // The pin is credited only when it is the expectation; an injected hash is named as injected.
          const pinned = overrides.protocolHash === undefined
          const expectation = pinned
            ? `the paired evaluation ran under ${expected} (\`EVALUATION_PROTOCOL.frozenHash\`); a re-frozen v2 is not the protocol the paired evaluation ran under`
            : `the injected expected hash is ${expected} (not \`EVALUATION_PROTOCOL.frozenHash\`)`
          return protocol.hash === expected
            ? pass("frozen protocol", [
                `${protocol.id} v${protocol.version} ${protocol.hash}, ` +
                  (pinned ? "the hash the paired evaluation ran under (`EVALUATION_PROTOCOL.frozenHash`)" : "the injected expected hash (not `EVALUATION_PROTOCOL.frozenHash`)"),
              ])
            : fail("frozen protocol", [`the frozen protocol v2 read has hash ${protocol.hash}, and ${expectation}`])
        }
        const protocol = await readFrozenProtocol(PROTOCOL_FILE)
        return protocol.ok
          ? pass("frozen protocol", [`${protocol.id} v${protocol.version} ${protocol.hash}`])
          : fail("frozen protocol", [protocol.reason])
      }),
    )

    const phase: GatePhase = variant ? "debate-variants" : "evaluation"
    // The variant gate identity is the statuses this preflight read, captured now and sealed as read.
    const variantGateStatuses = gates.map((gate) => ({ ...gate }))
    // `--check` authorizes nothing and reserves nothing, so an OPEN authorization gate is reported rather than refused;
    // every engineering gate is held exactly as for a run.
    const refusing = new Set(
      (variant ? gatePreflight(gates, phase, route, undefined, undefined, variantPin) : gatePreflight(gates, phase, route)).problems.map(
        (problem) => Number(/^gate (\d+) /.exec(problem)?.[1]),
      ),
    )
    const unauthorized = flags.check
      ? gates.filter((gate) => gate.kind === "authorization" && gate.status === "OPEN" && refusing.has(gate.number))
      : []
    const consulted = unauthorized.length === 0 ? gates : gates.map((gate) => (unauthorized.includes(gate) ? { ...gate, status: "CLOSED" as const, evidence: CHECK_ONLY_EVIDENCE } : gate))
    const gateCheck = variant ? gatePreflight(consulted, phase, route, undefined, undefined, variantPin) : gatePreflight(consulted, phase, route)
    let table: GateTableState
    try {
      table = await (overrides.gateTable ?? (() => gateTableState(git, REPO_ROOT)))()
    } catch (error) {
      table = { ok: false, why: `whether ${GATE_TABLE_FILE} is committed could not be established: ${messageOf(error)}` }
    }
    checks.push(
      table.ok
        ? pass("gate table committed", [`${GATE_TABLE_FILE} is HEAD's blob ${table.blob}`])
        : fail("gate table committed", [table.why]),
    )
    if (unauthorized.length > 0) {
      console.log(
        `  check: ${unauthorized.map((gate) => `gate ${gate.number} (${gate.name})`).join(", ")} is OPEN; --check consults it ` +
          "as if closed and reserves nothing, and a live run still needs its owner to close it",
      )
    }
    checks.push(
      gateCheck.ok
        ? pass(`paired gates (ablation/paired-gates.ts, phase ${phase})`, gateCheck.lines)
        : fail(`paired gates (ablation/paired-gates.ts, phase ${phase})`, [
            ...gateCheck.lines,
            ...gateCheck.problems.map((problem) => `REFUSED: ${problem}`),
            "A gate closes only by a reviewed, committed change to ablation/paired-gates.ts; no flag, variable or file can close one.",
          ]),
    )

    /** Each provider's credential, in the order of `providers`, once every one passed. */
    let credentials: string[] | undefined
    const providers = flags.providers
    let oauthRoute: OAuthRoute | undefined
    // The real path stage 1 identified; stage 2 hands it to the host, which re-resolves and hashes it before spawning.
    let identifiedBinary: string | undefined
    const home = overrides.home ?? homedir()
    const reservationSeam: EvaluationReservationSeam = overrides.evaluationReservation ?? {
      root: REPO_ROOT,
      committed: async (relative) => {
        const listed = await git(REPO_ROOT, ["ls-tree", "--name-only", "HEAD", "--", relative])
        if (listed.exitCode !== 0) throw new Error(`\`git ls-tree\` exited ${listed.exitCode}: ${listed.stderr.trim() || "no detail"}`)
        return listed.stdout.trim().length > 0
      },
    }
    const pinNames = flags.pins.map((pin) => `${pin.providerId}/${pin.modelId}`)
    const apiKeyRun = overrides.apiKeyEvaluationRun ?? API_KEY_EVALUATION_RUN
    const variantRun = overrides.variantEvaluationRun ?? VARIANT_EVALUATION_RUN
    if (oauthMode) {
      oauthRoute = await oauthChecks(flags, home, overrides.payloadPins ?? OAUTH_PAYLOAD, checks, [
        { name: "--directory", path: directory },
        { name: "--out", path: out },
      ])
      // The binary stage 2 would spawn, identified as `startManagedHost` identifies it: read, hashed, never started.
      checks.push(
        await guarded("measured host binary", async () => {
          const identified = await identifyBinary(overrides.hostBinary ?? {})
          if (identified.ok) identifiedBinary = identified.binary
          return identified.ok
            ? pass("measured host binary", [`\`${identified.binary}\` has sha256 ${identified.sha256}, the measured build's; read only, not started`])
            : fail("measured host binary", [identified.reason])
        }),
      )
      checks.push(
        await guarded("authorized evaluation run", async () => {
          const problems = await evaluationRunProblems(pinNames, reservationSeam)
          return problems.length === 0
            ? pass("authorized evaluation run", [
                `the pins ${pinNames.join(", ")} are gate 4's authorized roster, in order`,
                `run ${EVALUATION_RUN.run}'s reservation \`${EVALUATION_RUN.reservation}\` is unused; it is created before the host starts`,
              ])
            : fail("authorized evaluation run", problems)
        }),
      )
    } else {
      if (providers === undefined) checks.push(notEvaluated("managed host provider block", "--pin and the --provider-* flags"))
      else {
        const problems = providerBlocksProblems(providers)
        // The pin names one provider: the one provider, or one of the --provider-id groups.
        const pinned = flags.pin === undefined ? undefined : providers.find((block) => block.id === flags.pin!.providerId)
        if (flags.pin !== undefined && pinned === undefined) {
          problems.push(
            `the pin \`${flags.pin.providerId}/${flags.pin.modelId}\` names provider \`${flags.pin.providerId}\`, which no --provider-id ` +
              `names (${providers.map((block) => `\`${block.id}\``).join(", ")})`,
          )
        }
        // The pin's model must be one its provider block configures, under the
        // identity rule selection uses (`normalizeModelIdentity`), so a pin no
        // configured model can satisfy refuses here, before the reservation and
        // the host. Stage 2 still checks the host's own roster.
        // `normalizeModelIdentity` drops a router's vendor path (`nvidia/` in `nvidia/m:free`), so a pin that
        // names one must also match it, and configured ids under other vendor paths with the pin's identity refuse:
        // selection would collapse them into one and might keep another vendor's.
        if (flags.pin !== undefined && pinned !== undefined) {
          const pin = flags.pin
          const wanted = normalizeModelIdentity(pin.modelId)
          if (!pinned.models.some((model) => normalizeModelIdentity(model) === wanted && sameVendorPath(pin.modelId, model))) {
            problems.push(
              `the pin \`${pin.providerId}/${pin.modelId}\` names a model no --provider-model configures ` +
                `(${pinned.models.map((model) => `\`${model}\``).join(", ")}); add it with --provider-model, or pin one of those models`,
            )
          }
          if (pin.modelId.includes("/")) {
            const others = pinned.models.filter((model) => normalizeModelIdentity(model) === wanted && !sameVendorPath(pin.modelId, model))
            if (others.length > 0 && pinned.models.some((model) => normalizeModelIdentity(model) === wanted && sameVendorPath(pin.modelId, model))) {
              problems.push(
                `the pin \`${pin.providerId}/${pin.modelId}\` names one vendor path, but --provider-model also configures ` +
                  `${others.map((model) => `\`${model}\``).join(", ")}, the same model under selection's identity rule (\`${wanted}\`) and another vendor; configure one of them`,
              )
            }
          }
          // Selection dedupes across providers too, so another provider configuring the pin's model could take its slot.
          for (const other of providers) {
            if (other === pinned) continue
            const same = other.models.filter((model) => normalizeModelIdentity(model) === wanted)
            if (same.length > 0) {
              problems.push(
                `the pin \`${pin.providerId}/${pin.modelId}\` is also configured by provider \`${other.id}\` ` +
                  `(${same.map((model) => `\`${model}\``).join(", ")}), the same model under selection's identity rule (\`${wanted}\`); configure it under one provider`,
              )
            }
          }
        }
        const read: string[] = []
        for (const block of providers) {
          const value = env[block.apiKeyEnv]
          if (value === undefined || value.trim().length === 0) {
            problems.push(`the credential variable \`${block.apiKeyEnv}\` is not set in this environment, or is empty or blank`)
          } else if (credentialLengthProblem(value) !== null) {
            // The value is never printed; it is used as given once it passes.
            problems.push(
              `the credential variable \`${block.apiKeyEnv}\` holds a value shorter than ${MIN_CREDENTIAL_LENGTH} characters ` +
                "once leading and trailing whitespace is ignored; set it to a credential at least that long",
            )
          } else {
            problems.push(...credentialRouteProblems(block, value))
            const earlier = providers.findIndex((candidate, at) => at < read.length && read[at] === value)
            if (earlier >= 0) {
              problems.push(
                `providers \`${providers[earlier]!.id}\` and \`${block.id}\` read the same credential (from \`${providers[earlier]!.apiKeyEnv}\` ` +
                  `and \`${block.apiKeyEnv}\`); each provider takes its own, so one key is never sent to two upstreams`,
              )
            }
          }
          read.push(value ?? "")
        }
        if (problems.length === 0) credentials = read
        checks.push(
          problems.length === 0
            ? pass(
                "managed host provider block",
                providers.map(
                  (block) =>
                    `provider \`${block.id}\` (${block.npm}) at ${block.baseURL}; credential from \`${block.apiKeyEnv}\`; ` +
                    `models ${block.models.join(", ")}`,
                ),
              )
            : fail("managed host provider block", problems),
        )
      }
      // The binary stage 2 would spawn, identified before anything is reserved: read and hashed, never started.
      checks.push(
        await guarded("measured host binary", async () => {
          const identified = await identifyBinary(overrides.hostBinary ?? {})
          if (identified.ok) identifiedBinary = identified.binary
          return identified.ok
            ? pass("measured host binary", [`\`${identified.binary}\` has sha256 ${identified.sha256}, the measured build's; read only, not started`])
            : fail("measured host binary", [identified.reason])
        }),
      )
      checks.push(
        await guarded("authorized evaluation run", async () => {
          if (variant) {
            const problems = await variantEvaluationRunProblems(reservationSeam, variantRun)
            return problems.length === 0
              ? pass("authorized evaluation run", [
                  `gate 14 authorizes run ${variantRun.run} (VARIANT_EVALUATION_RUN) and no roster; gate 9 does not stand in for it`,
                  `run ${variantRun.run}'s reservation \`${variantRun.reservation}\` is unused; it is created before the relay and the host start`,
                ])
              : fail("authorized evaluation run", problems)
          }
          const problems = await apiKeyEvaluationRunProblems(reservationSeam, apiKeyRun)
          return problems.length === 0
            ? pass("authorized evaluation run", [
                `gate 9 authorizes run ${apiKeyRun.run} (API_KEY_EVALUATION_RUN) and no roster`,
                `run ${apiKeyRun.run}'s reservation \`${apiKeyRun.reservation}\` is unused; it is created before the relay and the host start`,
              ])
            : fail("authorized evaluation run", problems)
        }),
      )
    }

    let wiring: ToolsWiring | undefined
    if (directory === undefined) checks.push(notEvaluated("production Tools wiring", directoryMissing))
    else {
      let problem: string | null
      try {
        wiring = (overrides.tools ?? productionTools)({ worktree: directory, onCleanupUnresolved })
        problem = toolsWiringProblem(wiring)
      } catch (error) {
        problem = `the Tools port could not be built: ${messageOf(error)}`
      }
      checks.push(
        problem === null
          ? pass("production Tools wiring", [`config.tools: ${toolsIdentity(wiring!)}`])
          : fail("production Tools wiring", [problem]),
      )
    }

    let reference: string | undefined
    const identityName = "worktree identity (first comparison)"
    if (directory === undefined) checks.push(notEvaluated(identityName, directoryMissing))
    else if (directoryContained) checks.push(notEvaluated(identityName, "--directory containment"))
    else {
      try {
        scratch = await mkdtemp(join(overrides.scratchParent ?? tmpdir(), "mad-paired-reference-"))
        const diffFile = join(scratch, "change.diff")
        await writeFile(diffFile, SEEDED_CHANGE.diff, "utf8")
        const built = await writeLabelledTree({ root: join(scratch, "reference"), git, diffFile })
        if (!built.ok) {
          checks.push(fail(identityName, [`the reference copy could not be built: \`${built.step}\` failed: ${built.detail}`]))
        } else {
          reference = join(scratch, "reference")
          const problems = await worktreeIdentity(directory, reference, git)
          checks.push(
            problems.length === 0
              ? pass(identityName, [`\`${directory}\` is exactly the sealed labelled change ${LABELLED_CHANGE_SEAL.version}`])
              : fail(identityName, problems),
          )
        }
      } catch (error) {
        checks.push(fail(identityName, [messageOf(error)]))
      }
    }

    for (const check of checks) printCheck(check)
    const failed = checks.filter((check) => check.state === "fail")
    const skipped = checks.filter((check) => check.state === "not-evaluated")
    if (
      failed.length > 0 ||
      skipped.length > 0 ||
      interrupted ||
      (oauthMode
        ? flags.pins.length === 0 || oauthRoute === undefined
        : flags.pin === undefined || providers === undefined || credentials === undefined || identifiedBinary === undefined) ||
      directory === undefined ||
      out === undefined ||
      wiring === undefined ||
      reference === undefined ||
      !table.ok ||
      (variant && verifiedVariantProtocol === undefined)
    ) {
      return refusal(
        "stage 1 (offline checks)",
        [
          // The OAuth route names each failed check's reason, so its one diagnostic lists every gate and the protocol.
          ...failed.map((check) => (oauthMode && check.state === "fail" ? `${check.name} failed: ${failureReason(check)}` : `${check.name} failed`)),
          ...skipped.map((check) => (check.state === "not-evaluated" ? `${check.name} was not evaluated (${check.prerequisite})` : check.name)),
        ],
        "fix every failure printed above and run the command again. An OPEN gate is closed only by its owner, " +
          "through a reviewed, committed change to ablation/paired-gates.ts.",
        preexisting,
      )
    }

    // MAD's own revision, read through the same bounded runner in this repository, before the reservation is written
    // so the run's own reservation is not in it; `codeRevisionFrom` turns every failure, a non-returned git included,
    // into an explicit unknown.
    let codeRevision: Maybe<CodeRevision>
    try {
      codeRevision = await (overrides.codeRevision ?? (() => codeRevisionFrom((_command, args) => git(REPO_ROOT, args))))()
    } catch (error) {
      codeRevision = unknownValue(`the code revision could not be read: ${messageOf(error)}`)
    }
    for (const line of boundedCodeRevisionLines(codeRevision)) console.log(`  ${line}`)
    if (interrupted) return refusal("stage 1 (offline checks)", ["the preflight was interrupted"], "run the command again when ready.", preexisting, 130)
    // A run whose code is not identified would produce a bundle no reader can compare; no flag overrides this.
    if (codeRevision.kind === "unknown") {
      return refusal(
        "stage 1 (code revision)",
        [`the code revision is unknown: ${codeRevision.why}`],
        "fix what made the code revision unknown (it is named above) and run the command again.",
        preexisting,
      )
    }
    // Every route launches only from a clean checkout of HEAD: the gate table's own check is one case of this.
    const dirty = dirtyRevisionReasons(codeRevision.value)
    if (dirty.length > 0) return refusal("stage 1 (code revision)", dirty, DIRTY_REVISION_NEXT_STEP, preexisting)

    // Story 2-8d: the OAuth route uses gate 4's one authorization here, before any host or network activity.
    if (flags.check) {
      console.log("  check: no reservation is made; the run's authorization stays unused")
    } else if (oauthMode) {
      const reserved = await reserveEvaluationRun(reservationSeam.root, {
        run: EVALUATION_RUN.run,
        story: "2-8d",
        createdAt: new Date().toISOString(),
        gateTableBlob: table.blob,
        pins: pinNames,
        out,
      })
      if (!reserved.ok) {
        return refusal(
          "stage 1 (evaluation reservation)",
          [reserved.why],
          "gate 4 authorizes one OAuth evaluation; a further run needs the budget owner's new authorization in a reviewed change.",
          preexisting,
        )
      }
      console.log(`  reserved gate 4's evaluation run ${EVALUATION_RUN.run}: ${EVALUATION_RUN.reservation} (never removed)`)
    } else if (variant) {
      // The debate-variants design uses gate 14's one authorization here, before the relay or the host starts.
      const record: VariantEvaluationReservation = {
        run: variantRun.run,
        design: "debate-variants",
        route: "api-key",
        createdAt: new Date().toISOString(),
        gateTableBlob: table.blob,
        protocol: { id: verifiedVariantProtocol!.id, version: verifiedVariantProtocol!.version, hash: verifiedVariantProtocol!.hash },
        pins: pinNames,
        models: providers!.flatMap((block) => block.models),
        providers: providerRecords(providers!),
        out,
      }
      const reserved = await reserveVariantEvaluationRun(reservationSeam.root, record, variantRun)
      if (!reserved.ok) {
        return refusal(
          "stage 1 (evaluation reservation)",
          [reserved.why],
          "gate 14 authorizes one debate-variants run; a further run needs the budget owner's new authorization in a reviewed change.",
          preexisting,
        )
      }
      console.log(`  reserved gate 14's debate-variants run ${variantRun.run}: ${variantRun.reservation} (never removed)`)
    } else {
      // The api-key route uses gate 9's one authorization here, before the relay or the host starts.
      const record: ApiKeyEvaluationReservation = {
        run: apiKeyRun.run,
        route: "api-key",
        createdAt: new Date().toISOString(),
        gateTableBlob: table.blob,
        pins: pinNames,
        models: providers!.flatMap((block) => block.models),
        providers: providerRecords(providers!),
        out,
      }
      const reserved = await reserveApiKeyEvaluationRun(reservationSeam.root, record, apiKeyRun)
      if (!reserved.ok) {
        return refusal(
          "stage 1 (evaluation reservation)",
          [reserved.why],
          "gate 9 authorizes one api-key evaluation; a further run needs the budget owner's new authorization in a reviewed change.",
          preexisting,
        )
      }
      console.log(`  reserved gate 9's evaluation run ${apiKeyRun.run}: ${apiKeyRun.reservation} (never removed)`)
    }

    // ---- STAGE 2: managed host, client and roster ----
    console.log(
      oauthMode
        ? "\nbun run paired — stage 2 of 4: managed host, opencode client and roster (no model session; at startup the host " +
            "connects to api.githubcopilot.com with the real sign-in, before any admission)"
        : "\nbun run paired — stage 2 of 4: managed host, opencode client and roster (no model session, no billable request)",
    )
    let started: ManagedHostStart
    managed.secrets = oauthMode ? [] : credentials!.flatMap((value) => secretForms(value))
    if (oauthRoute !== undefined) {
      managed.oauth = { dataDir: oauthRoute.dataDir }
      // No relay and no meter: the host signs in through the data directory's auth symlink and holds no credential here.
      try {
        started = await (overrides.startHost ?? startManagedHost)({
          mode: "oauth",
          oauth: oauthRoute,
          ...stageOneBinary(identifiedBinary, overrides.hostBinary),
          verifyDirectories: [directory],
          requestMs: PAIRED_HOST_REQUEST_MS,
          signals: null,
          onSpawn: (spawned) => {
            managed.stop = spawned.stop
          },
        })
      } catch (error) {
        started = { ok: false, reason: `the managed host could not be started: ${messageOf(error)}`, stopped: null }
      }
    } else {
      try {
        // The relay holds the credential and forwards to the provider; the host is
        // pointed at the relay and given only a placeholder key.
        // Protocol v2 (D9): the relay re-sends a pre-body 429 only for a debate-variants run under a pinned protocol
        // that defines it; the runner opens the journal by the same rule from the schedule sealed under that protocol.
        const rules: VariantProtocolRules | undefined = variant && verifiedVariantProtocol !== undefined ? variantProtocolRules(verifiedVariantProtocol) : undefined
        const rateLimitRetry = rules?.resend === "v3" ? PROTOCOL_V3_RESEND : rules?.resend === "v2" ? PROTOCOL_V2_RATE_LIMIT_RETRY : undefined
        // One unnamed provider keeps the relay's one upstream; --provider-id groups each get a named route.
        const meter = (overrides.startMeter ?? startRequestMeter)({
          ...(flags.namedProviders
            ? { upstreams: providers!.map((block, index) => ({ id: block.id, url: block.baseURL, credential: credentials![index]! })) }
            : { upstream: providers![0]!.baseURL, credential: credentials![0]! }),
          ...(rateLimitRetry === undefined ? {} : { rateLimitRetry }),
          ...(rules?.usageReading === "additive" ? { usageReading: "additive" as const } : {}),
        })
        managed.meter = meter
        const hostBlocks = flags.namedProviders
          ? providers!.map((block) => ({ ...block, baseURL: meter.baseURLFor(block.id) }))
          : [{ ...providers![0]!, baseURL: meter.baseURL }]
        for (const [index, block] of hostBlocks.entries()) {
          console.log(`  relay ${block.baseURL} -> ${providers![index]!.baseURL} (the host holds the relay's key, not the credential)`)
        }
        if (variant && verifiedVariantProtocol !== undefined) {
          const pinned = `${verifiedVariantProtocol.id} v${verifiedVariantProtocol.version}`
          console.log(
            rules?.resend === "v3"
              ? `  provider errors: a pre-body HTTP ${PROTOCOL_V3_RESEND.statuses!.join("/")} is a known zero, re-sent to the same model ` +
                  "at most five times (10/30/60/120/240 s when none is named, each wait at most 300 s; a longer named wait ends the " +
                  `chain); the chain's last stays a known zero and fails its attempt; usage is read additively; turn deadline ` +
                  `${rules.turnTimeoutMs! / 1000} s (${pinned}, D9)`
              : rules?.resend === "v2"
                ? `  rate limits: a pre-body HTTP 429 is a known zero, re-sent to the same model at most three times; a 429 to the third re-send settles unknown and halts (${pinned}, D9)`
                : `  rate limits: an HTTP 429 settles unknown and halts (${pinned} defines no re-sends)`,
          )
        }
        started = await (overrides.startHost ?? startManagedHost)({
          ...(flags.namedProviders ? { blocks: hostBlocks } : { block: hostBlocks[0]! }),
          credential: meter.hostKey,
          // The real path stage 1 identified; the host re-resolves and hashes it again before it spawns.
          ...stageOneBinary(identifiedBinary, overrides.hostBinary),
          verifyDirectories: [directory],
          requestMs: PAIRED_HOST_REQUEST_MS,
          signals: null,
          onSpawn: (spawned) => {
            managed.stop = spawned.stop
          },
        })
      } catch (error) {
        started = {
          ok: false,
          reason: redactText(`the managed host could not be started: ${messageOf(error)}`, managed.secrets),
          stopped: null,
        }
      }
    }
    if (!started.ok) {
      return refusal(
        "stage 2 (managed host)",
        [
          started.reason,
          ...(started.stopped !== null && !started.stopped.confirmed
            ? [`the refused host's exit is UNCONFIRMED: check process ${started.stopped.pid} by hand (${started.stopped.why})`]
            : []),
          ...(started.stopped?.postStop?.problems ?? []).map((problem) => `POST-STOP CHECK FAILED — ${problem}`),
        ],
        oauthMode
          ? "run the command on the measured opencode build (`MEASURED_HOST` in ablation/managed-host.ts) with a prepared " +
              "directory from `bun run oauth-prepare` and every roster model signed in and listed, and run it again."
          : "run the command on the measured opencode build (`MEASURED_HOST` in ablation/managed-host.ts) with an " +
              "OpenAI-compatible --provider-url, and run it again.",
      )
    }
    const host = started.host
    managed.host = host
    managed.stop ??= host.stop
    if (interrupted) return refusal("stage 2 (managed host)", ["the preflight was interrupted while the host was starting"], "run the command again.")
    console.log(`  managed host ${host.url}: process ${host.pid}, opencode ${host.version}, binary sha256 ${host.sha256}`)
    let roster: Roster
    let warnings: Warning[]
    try {
      const client = await (overrides.createClient ?? defaultCreateClient)({ baseUrl: host.url, directory })
      const candidates = await (overrides.enumerate ?? ((value: unknown) => enumerateCandidates(value as never)))(client)
      const resolved = selectRoster(candidates, {
        slots: DEFAULT_DISCOVERY_SLOTS,
        pins: flags.pins,
        providerConfigKey: OPENCODE_PROVIDER_CONFIG_KEY,
        hostGuidance: OPENCODE_HOST_GUIDANCE,
        // The api-key route keeps its lens-free roster; protocol v2's prefix of 10 attempts is sized for these two lenses.
        ...(oauthMode ? { lenses: OAUTH_LENSES } : {}),
      })
      roster = resolved.roster
      warnings = resolved.warnings
    } catch (error) {
      return refusal(
        "stage 2 (client and roster)",
        [`the roster could not be resolved from the managed host at ${host.url}: ${managedMessage(managed, error)}`],
        "check that --provider-url answers and that each --provider-model is a model it serves, and run the command again.",
      )
    }
    for (const slot of roster.slots) console.log(`  ${slot.slot}: ${slot.providerId}/${slot.modelId}`)
    // `--check` asks each real provider for its model list with its own credential: no completion, nothing billed.
    if (flags.check && !oauthMode) {
      const reach = await providerReachability(providers!, credentials!, overrides.providerFetch ?? fetch)
      for (const line of reach.lines) console.log(`  ${line}`)
      if (reach.problems.length > 0) {
        return refusal(
          "stage 2 (provider reachability)",
          reach.problems,
          "fix each provider's URL, credential variable or model ids, and run the check again.",
        )
      }
    }
    for (const warning of warnings) console.log(`  warning ${warning.code}: ${warning.message}`)
    const rosterProblems = oauthMode || flags.pin === undefined ? oauthRosterProblems(roster, warnings, flags.pins) : rosterProblemsFor(roster, warnings, flags.pin)
    if (rosterProblems.length > 0) {
      return refusal(
        "stage 2 (client and roster)",
        rosterProblems,
        oauthMode
          ? "pin one model each provider's registry lists, with enough distinct models for every slot and both lenses, and run the command again."
          : "name the pinned model and enough distinct models with --provider-model, or pin one of the --provider-model " +
              "models, and run the command again.",
      )
    }

    // ---- STAGE 3: worktree identity recheck ----
    console.log("\nbun run paired — stage 3 of 4: recheck (worktree identity, --out containment, bundle root)")
    await overrides.beforeRecheck?.()
    let recheck: string[]
    try {
      recheck = interrupted ? ["the preflight was interrupted"] : await worktreeIdentity(directory, reference, git)
    } catch (error) {
      recheck = [managedMessage(managed, error)]
    }
    const outAgain = await outContainment(out, directory)
    const rootAgain = await bundleRoot(out)
    // The debate-variants design also rechecks that the committed gate table is still the one stage 1 verified.
    let tableAgain: string | null = null
    if (variant) {
      let state: GateTableState
      try {
        state = await (overrides.gateTable ?? (() => gateTableState(git, REPO_ROOT)))()
      } catch (error) {
        state = { ok: false, why: `whether ${GATE_TABLE_FILE} is committed could not be established: ${messageOf(error)}` }
      }
      if (!state.ok) tableAgain = `the committed gate table could not be confirmed at the recheck: ${state.why}`
      else if (state.blob !== table.blob) tableAgain = `the committed gate table is blob ${state.blob} at the recheck, not stage 1's ${table.blob}`
    }
    const failures = [
      ...(tableAgain === null ? [] : [tableAgain]),
      ...(recheck.length > 0 ? ["--directory changed after the first comparison and is no longer the sealed labelled change"] : []),
      ...(outAgain.state === "fail" ? ["--out containment failed at the recheck"] : []),
      ...(rootAgain.check.state === "fail" ? ["the bundle root changed after stage 1"] : []),
    ]
    for (const line of recheck) console.log(`  ${line}`)
    printCheck(outAgain)
    printCheck(rootAgain.check)
    if (failures.length > 0) {
      return refusal(
        "stage 3 (recheck: worktree identity, --out containment, bundle root)",
        failures,
        "leave --directory and --out untouched between the checks (materialize a fresh worktree with " +
          "bun run materialize-change --out <new directory> if it changed), and run the command again.",
        rootAgain.preexisting,
      )
    }
    console.log(`  PASS  \`${directory}\` is still exactly the sealed labelled change`)
    if (interrupted) return refusal("stage 3 (recheck)", ["the preflight was interrupted"], "run the command again.")
    if (flags.check) {
      console.log(
        "\nCHECK PASSED: stages 1 to 3 passed against the real host" +
          (oauthMode ? "" : " and providers") +
          ". Nothing was reserved, scheduled or billed; the host and relay are stopped next. " +
          "A live run repeats every check and still needs every gate closed.",
      )
      return 0
    }
    prepared = {
      pins: flags.pins,
      directory,
      out,
      host,
      wiring,
      roster,
      warnings,
      gatesBlob: table.blob,
      mode: flags.mode,
      codeRevision,
      design: flags.design,
      ...(verifiedVariantProtocol === undefined ? {} : { variantProtocol: verifiedVariantProtocol }),
      ...(variant ? { variantGates: variantGatesIdentity(table.blob, variantGateStatuses) } : {}),
      ...(flags.providers === undefined || oauthMode ? {} : { providers: flags.providers }),
    }
  } finally {
    // The scratch copy is removed while the handlers are still on, so no interrupt lands between the two stages' handlers.
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true })
    signals.off("SIGINT", preflightInterrupt)
    signals.off("SIGTERM", preflightInterrupt)
  }

  // An interrupt that landed after the recheck, before the handlers came off: nothing is scheduled.
  if (interrupted) return refusal("stage 3 (recheck)", ["the preflight was interrupted"], "run the command again.")

  // ---- STAGE 4: schedule, then the three blocks ----
  const variantDesign = prepared.design === "debate-variants"
  console.log(
    variantDesign
      ? "\nbun run paired — stage 4 of 4: createVariantSchedule, then runVariantBlocks"
      : "\nbun run paired — stage 4 of 4: createSchedule, then runPairedBlocks",
  )
  const { directory, out, wiring, roster, warnings, gatesBlob, mode, codeRevision } = prepared
  // Armed only once this run's schedule is sealed in `out`, so a refused schedule leaves `out` as it found it.
  const armRelayEvents = (): void => {
    if (managed.meter !== undefined) managed.relayEventsFile = join(out, RELAY_EVENTS_FILE)
  }
  // SIGINT/SIGTERM during the run: abort through the runner's signal, which keeps every piece of evidence.
  const runInterrupt = (): void => {
    console.log(
      "\nINTERRUPTED — aborting the run through its signal; the evidence written so far is kept.\n" +
        `Next step: once it stops, read what ran: bun run eval-read --bundle ${out}`,
    )
    controller.abort(new Error("the operator interrupted the run"))
  }
  signals.on("SIGINT", runInterrupt)
  signals.on("SIGTERM", runInterrupt)
  try {
    return await (variantDesign ? stageFourVariant() : stageFour())
  } catch (error) {
    const marker = await presence(join(out, START_MARKER_FILE))
    console.log(
      `\nINCOMPLETE — stage 4 threw: ${managedMessage(managed, error)}\n` +
        (marker === "present"
          ? `The start marker exists, so the schedule is spent and its evidence is kept. Read it: bun run eval-read --bundle ${out}\n`
          : marker === "absent"
            ? "No start marker exists, so nothing was billed.\n"
            : `${marker}, so whether anything was billed is unknown. Read the bundle: bun run eval-read --bundle ${out}\n`) +
        unresolved.map((fact) => `BLAME CLEANUP UNCONFIRMED: check process ${fact.pid} by hand (${fact.operation}: ${fact.why}).\n`).join("") +
        "Next step: keep the bundle root as it is and start any new evaluation from a new bundle root.",
    )
    return 1
  } finally {
    signals.off("SIGINT", runInterrupt)
    signals.off("SIGTERM", runInterrupt)
  }

  /** The backend every phase gets: the injected one, or the opencode adapter on the managed host. */
  function phaseBackend(context: PairedPhaseContext, lateUsage: LateUsageReporter, resolved: Roster): ModelBackend {
    if (overrides.backendFor !== undefined) return overrides.backendFor(context, lateUsage, resolved)
    // The verified debate-variants protocol's turn deadline, when it sets one (v3); absent, the adapter's default.
    const protocol = prepared.design === "debate-variants" ? prepared.variantProtocol : undefined
    const turnTimeoutMs = protocol === undefined ? undefined : variantProtocolRules(protocol).turnTimeoutMs
    return (overrides.createBackend ?? ((options: OpencodeBackendOptions) => new OpencodeModelBackend(options)))({
      serverUrl: prepared.host.url,
      directory,
      slots: [...resolved.slots, ...resolved.lensSlots],
      lateUsage,
      // One journal holds every phase's execution ids, and each phase gets its own backend.
      executionIdPrefix: `block-${context.block}-${context.phase}/`,
      tools: PAIRED_HOST_TOOLS,
      ...(managed.meter === undefined ? {} : { meter: managed.meter }),
      // Protocol v3 (D9) seals a turn deadline long enough for its re-send waits; earlier versions keep the adapter's.
      ...(turnTimeoutMs === undefined ? {} : { timeoutMs: turnTimeoutMs }),
    })
  }

  /**
   * Stage 4 for `--design debate-variants`: seal the three-arm schedule under
   * the protocol stage 1 verified and the variant gate identity, refuse when the
   * sealed protocol is not that one, then run the nine slots.
   */
  async function stageFourVariant(): Promise<number> {
    const verified = prepared.variantProtocol!
    const config: PairedConfig = {
      provenance: "live",
      tools: toolsIdentity(wiring),
      gates: prepared.variantGates!,
      route: "api-key",
      providers: providerRecords(prepared.providers!),
    }
    const base = { bundleRoot: out, protocolFile: verified.file, fixture: LABELLED_CHANGE_SEAL, codeRevision, roster, change: SEEDED_CHANGE, config }
    const expectedProtocol = { id: verified.id, version: verified.version, hash: verified.hash }
    const created = await runner.createVariantSchedule({ ...base, createdAt: clock.now(), expectedProtocol })
    if (!created.ok) {
      console.log(`\nREFUSED by createVariantSchedule: ${created.reason}\nNothing was billed. Next step: ${scheduleNextStep(created.reason)}`)
      return 1
    }
    const sealed = created.schedule.protocol
    if (sealed.id !== verified.id || sealed.version !== verified.version || sealed.hash !== verified.hash) {
      console.log(
        `\nREFUSED: the schedule was sealed under ${sealed.id} v${sealed.version} ${sealed.hash}, not the protocol stage 1 verified ` +
          `(${verified.id} v${verified.version} ${verified.hash}). Nothing was billed. The sealed schedule stays at ${created.file} as ` +
          "evidence. Next step: restore the pinned protocol and start from a new bundle root.",
      )
      return 1
    }
    console.log(`  schedule sealed at ${created.file} (draw ${created.schedule.draw}; ${created.schedule.order.map((arms, index) => `block ${index + 1}: ${arms.join(", ")}`).join("; ")})`)
    armRelayEvents()

    const outcome = await runner.runVariantBlocks({
      ...base,
      // The runner holds the bundle lock while it checks these, before its start marker.
      expected: { scheduleHash: created.schedule.scheduleHash, protocol: expectedProtocol },
      worktree: directory,
      priorWarnings: warnings,
      clock,
      tools: wiring.tools,
      signal: controller.signal,
      backendFor: (context, lateUsage) => phaseBackend(context, lateUsage, roster),
    })
    if (!outcome.ok) {
      console.log(
        `\nREFUSED by runVariantBlocks before its start marker: ${outcome.reason}\n` +
          `Nothing was billed. The sealed schedule stays at ${created.file} as evidence. Next step: fix the cause and ` +
          "start from a new bundle root.",
      )
      return 1
    }
    const flushed = await outcome.reconciliation.flush()
    console.log("\nSlots:")
    for (const slot of outcome.slots) console.log(`  block ${slot.block} ${slot.arm} (${slot.position}): ${slot.status} — ${slot.reason}`)
    const bill = outcome.bill
    console.log(`\nBill: ${bill.requests.length} request(s) journaled; halt: ${bill.halt ?? "none"}; stop: ${bill.stop ?? "none"}`)
    console.log(
      `Late usage flush: ${flushed.persisted} persisted, ${flushed.conflicts.length} conflict(s), ` +
        `${flushed.unmatched.length} unmatched${flushed.failed === null ? "" : `; failed: ${flushed.failed}`}`,
    )
    for (const warning of outcome.warnings) console.log(`warning: ${warning}`)
    for (const fact of unresolved) {
      console.log(`BLAME CLEANUP UNCONFIRMED: check process ${fact.pid} by hand (${fact.operation}: ${fact.why}).`)
    }
    console.log(
      (outcome.complete
        ? "\nThe runner's result reads `complete: true`: all nine slots completed, with no halt, stop, or unknown or in-flight request.\n"
        : "\nThe run is INCOMPLETE (`complete: false`): every slot above names its reason, and the evidence is kept.\n") +
        "A change made to --directory during the run is not detected by this command.\n" +
        `Read it: bun run eval-read --bundle ${out}`,
    )
    return outcome.complete ? 0 : 1
  }

  async function stageFour(): Promise<number> {
    const config: PairedConfig = {
      provenance: "live",
      tools: toolsIdentity(wiring),
      gates: gatesIdentity(gatesBlob, gates, routeFor(mode)),
      route: routeFor(mode),
      // The OAuth route has no relay, so it counts admitted attempts, under protocol v2.
      ...(mode === "oauth" ? { accounting: "attempts" as const } : { providers: providerRecords(prepared.providers!) }),
    }
    const base = {
      bundleRoot: out,
      protocolFile: mode === "oauth" ? (overrides.protocolV2File ?? PROTOCOL_V2_FILE) : PROTOCOL_FILE,
      fixture: LABELLED_CHANGE_SEAL,
      codeRevision,
      roster,
      change: SEEDED_CHANGE,
      config,
    }
    const created = await runner.createSchedule({
      ...base,
      createdAt: clock.now(),
      ...(overrides.coin === undefined ? {} : { coin: overrides.coin }),
    })
    if (!created.ok) {
      console.log(`\nREFUSED by createSchedule: ${created.reason}\nNothing was billed. Next step: ${scheduleNextStep(created.reason)}`)
      return 1
    }
    console.log(`  schedule sealed at ${created.file} (coin ${created.schedule.coin}, first arms ${created.schedule.firstArms.join(", ")})`)
    armRelayEvents()

    const backendFor =
      overrides.backendFor ??
      ((context: PairedPhaseContext, lateUsage: LateUsageReporter, resolved: Roster): ModelBackend =>
        (overrides.createBackend ?? ((options: OpencodeBackendOptions) => new OpencodeModelBackend(options)))({
          serverUrl: prepared.host.url,
          directory,
          slots: [...resolved.slots, ...resolved.lensSlots],
          lateUsage,
          // One journal holds every phase's execution ids, and each phase gets its own backend.
          executionIdPrefix: `block-${context.block}-${context.phase}/`,
          tools: PAIRED_HOST_TOOLS,
          ...(managed.meter === undefined ? {} : { meter: managed.meter }),
        }))
    const outcome = await runner.runPairedBlocks({
      ...base,
      worktree: directory,
      priorWarnings: warnings,
      clock,
      tools: wiring.tools,
      signal: controller.signal,
      backendFor: (context, lateUsage) => backendFor(context, lateUsage, roster),
    })
    if (!outcome.ok) {
      console.log(
        `\nREFUSED by runPairedBlocks before its start marker: ${outcome.reason}\n` +
          `Nothing was billed. The sealed schedule stays at ${created.file} as evidence. Next step: fix the cause and ` +
          "start from a new bundle root.",
      )
      return 1
    }

    const flushed = await outcome.reconciliation.flush()
    console.log("\nSlots:")
    for (const slot of outcome.slots) {
      console.log(`  block ${slot.block} ${slot.arm.toUpperCase()} (${slot.position}): ${slot.status} — ${slot.reason}`)
    }
    const bill = outcome.bill
    console.log(`\nBill: ${bill.requests.length} request(s) journaled; halt: ${bill.halt ?? "none"}; stop: ${bill.stop ?? "none"}`)
    console.log(
      `Late usage flush: ${flushed.persisted} persisted, ${flushed.conflicts.length} conflict(s), ` +
        `${flushed.unmatched.length} unmatched${flushed.failed === null ? "" : `; failed: ${flushed.failed}`}`,
    )
    for (const warning of outcome.warnings) console.log(`warning: ${warning}`)
    for (const fact of unresolved) {
      console.log(`BLAME CLEANUP UNCONFIRMED: check process ${fact.pid} by hand (${fact.operation}: ${fact.why}).`)
    }
    console.log(
      (outcome.complete
        ? "\nThe runner's result reads `complete: true`: all six slots completed, with no halt, stop, or unknown or in-flight request.\n"
        : "\nThe run is INCOMPLETE (`complete: false`): every slot above names its reason, and the evidence is kept.\n") +
        "A change made to --directory during the run is not detected by this command.\n" +
        `Read it: bun run eval-read --bundle ${out}`,
    )
    return outcome.complete ? 0 : 1
  }
}


/**
 * Story 2-8c3b — stage 1's OAuth checks, each pushed onto `checks` and each
 * guarded, so a thrown check is a FAIL line: the route, the prepared payloads
 * against the pins, and the data directory (its shape and auth symlink, by
 * `lstat`, `readdir` and `readlink` only, and its real path disjoint from the
 * user's own opencode store, the prepared directory and `others`), and, only once
 * that data directory check passed, the store guard (story 2-8c4: the named tables
 * of its opencode database counted on a read-only connection, every count 0). The
 * route, when every check passed.
 */
async function oauthChecks(
  flags: ParsedFlags,
  home: string,
  pins: PayloadPins,
  checks: Check[],
  others: { name: string; path: string | undefined }[],
): Promise<OAuthRoute | undefined> {
  if (flags.oauth === undefined) {
    for (const name of ["OAuth route", "OAuth prepared payloads", "OAuth data directory", "OAuth store"]) checks.push(notEvaluated(name, "--pin and the --oauth-* flags"))
    return undefined
  }
  const route: OAuthRoute = {
    providers: flags.oauth.providers,
    models: flags.pins,
    dataDir: flags.oauth.dataDir,
    prepared: flags.oauth.prepared,
    home,
    pins,
  }
  const problems = oauthRouteProblems(route)
  checks.push(
    problems.length === 0
      ? pass("OAuth route", [`providers ${route.providers.join(", ")}; pins ${flags.pins.map((pin) => `${pin.providerId}/${pin.modelId}`).join(", ")}; no relay, no credential`])
      : fail("OAuth route", problems),
  )
  const payloads = await guarded("OAuth prepared payloads", async () => {
    const verified = await verifyPrepared(route.prepared, pins)
    return verified.ok
      ? pass("OAuth prepared payloads", [
          `\`${route.prepared}\`: anthropic-auth tree ${verified.measured.anthropicAuth.treeDigest}, config seed tree ` +
            `${verified.measured.configSeed.treeDigest}, catalogue ${verified.measured.catalogueSha256}; each as pinned in OAUTH_PAYLOAD`,
        ])
      : fail("OAuth prepared payloads", verified.problems)
  })
  checks.push(payloads)
  const dataDir = await guarded("OAuth data directory", async () => {
    const found = await dataDirProblems(route.dataDir, home)
    for (const other of [
      { name: "user's own opencode data directory", path: join(home, ".local", "share", "opencode") },
      { name: "prepared directory", path: route.prepared },
      ...others,
    ]) {
      if (other.path === undefined) continue
      const overlap = await overlapProblem({ name: "OAuth data directory", path: route.dataDir }, { name: other.name, path: other.path })
      if (overlap !== null) found.push(overlap)
    }
    const { link, target } = authLinkPaths(route.dataDir, home)
    return found.length === 0
      ? pass("OAuth data directory", [`\`${link}\` is a symlink to \`${target}\` (checked by lstat and readlink; not opened); the directory overlaps nothing it must not`])
      : fail("OAuth data directory", found)
  })
  checks.push(dataDir)
  // The store is opened only in a data directory proven disjoint from the user's own opencode store.
  const store =
    dataDir.state === "pass"
      ? await guarded("OAuth store", async () => {
          const guard = await storeGuard(route.dataDir)
          return guard.ok ? pass("OAuth store", [guard.line]) : fail("OAuth store", guard.problems)
        })
      : notEvaluated("OAuth store", "the OAuth data directory check did not pass, so no database was opened")
  checks.push(store)
  return problems.length === 0 && payloads.state === "pass" && dataDir.state === "pass" && store.state === "pass" ? route : undefined
}

/**
 * A failed check's reason in one line, for the OAuth route's aggregated diagnostic.
 * A check that states its refusals (`REFUSED: …` lines, as the gate check does) is
 * reduced to those, each whole; any other check keeps every detail line.
 */
export function failureReason(check: Extract<Check, { state: "fail" }>): string {
  const refused = check.detail.filter((line) => line.startsWith("REFUSED: ")).map((line) => line.slice("REFUSED: ".length))
  return (refused.length > 0 ? refused : check.detail).join("; ")
}

/**
 * Story 2-8c3b — why the OAuth roster is not the default roster with every pin
 * holding a slot and the two lens slots `security` and `reliability`.
 */
export function oauthRosterProblems(roster: Roster, warnings: readonly Warning[], pins: readonly Pin[]): string[] {
  const problems = [...new Set(pins.flatMap((pin) => rosterProblemsFor(roster, warnings, pin)))]
  // Story 2-8d: on this route each provider is its own sign-in and its own authorization, so a pin must be served by the
  // provider it names. Dedupe gives one model offered by several providers one slot (AD-4); a pinned slot takes the
  // provider the pin names, and `rosterProblemsFor` accepts a pin naming any provider of its slot, so this is a backstop.
  for (const pin of pins) {
    const identity = normalizeModelIdentity(pin.modelId)
    const provider = pin.providerId.toLowerCase()
    const slot = roster.slots.find(
      (entry) =>
        entry.identity === identity &&
        (entry.providerId.toLowerCase() === provider || entry.alsoAvailableVia.some((via) => via.toLowerCase() === provider)),
    )
    if (slot !== undefined && slot.providerId.toLowerCase() !== provider) {
      problems.push(
        `the pin ${pin.providerId}/${pin.modelId} fills slot ${slot.slot} through ${slot.providerId} (${slot.providerId}/${slot.modelId}), ` +
          `not through ${pin.providerId}: one model offered by several providers holds one slot, and the OAuth route refuses a ` +
          "pin served by a provider it does not name",
      )
    }
  }
  const lenses = roster.lensSlots.map((slot) => slot.lens).sort()
  if (JSON.stringify(lenses) !== JSON.stringify([...OAUTH_LENSES].sort())) {
    problems.push(`the roster's lens slots are ${JSON.stringify(lenses)}; the OAuth route needs exactly ${OAUTH_LENSES.join(" and ")}`)
  }
  return problems
}

/**
 * Whether `configured` carries the vendor path a pinned model id names: everything before its last `/`,
 * compared without case. A pin with no `/` in its model id names none, so any configured id matches.
 */
export function sameVendorPath(pinned: string, configured: string): boolean {
  const cut = pinned.lastIndexOf("/")
  if (cut < 0) return true
  const other = configured.lastIndexOf("/")
  return other >= 0 && configured.slice(0, other).toLowerCase() === pinned.slice(0, cut).toLowerCase()
}

/**
 * Why the resolved roster is not the shipped default roster with `--pin` as its
 * pin: the pin did not fill a slot, or the roster is short of its slots.
 * `selectRoster` only warns about either; the launcher refuses.
 */
export function rosterProblemsFor(roster: Roster, warnings: readonly Warning[], pin: Pin): string[] {
  const problems: string[] = []
  const identity = normalizeModelIdentity(pin.modelId)
  const provider = pin.providerId.toLowerCase()
  const pinned = roster.slots.some(
    (slot) =>
      slot.identity === identity &&
      sameVendorPath(pin.modelId, slot.modelId) &&
      (slot.providerId.toLowerCase() === provider || slot.alsoAvailableVia.some((via) => via.toLowerCase() === provider)),
  )
  if (!pinned) problems.push(`the pinned model ${pin.providerId}/${pin.modelId} holds no slot in the resolved roster`)
  if (roster.slots.length < DEFAULT_DISCOVERY_SLOTS) {
    problems.push(`the roster holds ${roster.slots.length} of the ${DEFAULT_DISCOVERY_SLOTS} discovery slots it needs`)
  }
  for (const warning of warnings) {
    if (warning.code === "roster-pin-unhonoured" || warning.code === "roster-underfilled") {
      problems.push(`selectRoster warned ${warning.code}: ${warning.message}`)
    }
  }
  return problems
}

/** The evidence `--check` lends an OPEN authorization gate it consults as closed; it is never recorded. */
const CHECK_ONLY_EVIDENCE = "--check consults this OPEN authorization gate as closed and reserves nothing"

/** How long `--check` waits for one provider's model list. */
export const PROVIDER_CHECK_MS = 15_000

/**
 * `--check`, stage 2: each provider's `GET <url>/models` with its own credential, and every configured model in what it
 * lists (an id may carry a `models/` prefix, as Google's does). Not a completion, so nothing is billed; it shows the
 * URL answers, the credential is accepted and the models are offered, which stage 2 of a run cannot, since the host's
 * registry is MAD's own config. A provider that answers without a list is reported, and nothing is assumed.
 */
export async function providerReachability(
  providers: readonly ProviderBlock[],
  credentials: readonly string[],
  send: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>,
): Promise<{ lines: string[]; problems: string[] }> {
  const lines: string[] = []
  const problems: string[] = []
  const secrets = credentials.flatMap((credential) => secretForms(credential))
  for (const [index, provider] of providers.entries()) {
    const url = `${provider.baseURL.replace(/\/+$/, "")}/models`
    let listed: Set<string>
    try {
      const response = await send(url, { headers: { authorization: `Bearer ${credentials[index]!}` }, signal: AbortSignal.timeout(PROVIDER_CHECK_MS) })
      if (!response.ok) {
        problems.push(`provider \`${provider.id}\`: ${url} answered HTTP ${response.status} with the credential from \`${provider.apiKeyEnv}\``)
        continue
      }
      const body = (await response.json()) as { data?: unknown }
      if (!Array.isArray(body.data)) {
        problems.push(`provider \`${provider.id}\`: ${url} answered without a model list, so its models could not be checked`)
        continue
      }
      listed = new Set(
        body.data.flatMap((entry) => {
          const id = (entry as { id?: unknown } | null)?.id
          return typeof id === "string" ? [id.replace(/^models\//, "")] : []
        }),
      )
    } catch (error) {
      problems.push(`provider \`${provider.id}\`: ${url} could not be read: ${redactText(messageOf(error), secrets)}`)
      continue
    }
    const missing = provider.models.filter((model) => !listed.has(model))
    if (missing.length > 0) {
      problems.push(`provider \`${provider.id}\` does not list ${missing.map((model) => `\`${model}\``).join(", ")} at ${url}`)
    } else {
      lines.push(`PASS  provider \`${provider.id}\` at ${url} accepts \`${provider.apiKeyEnv}\` and lists ${provider.models.join(", ")}`)
    }
  }
  return { lines, problems }
}

/** The providers as a reservation and a sealed schedule record them: no credential, only the variable's NAME. */
export function providerRecords(blocks: readonly ProviderBlock[]): ProviderRecord[] {
  return blocks.map((block) => ({ id: block.id, url: block.baseURL, keyEnv: block.apiKeyEnv, models: [...block.models] }))
}

/** OpenRouter's API host; every OpenRouter key starts with `sk-or-`. */
const OPENROUTER_HOST = "openrouter.ai"
const OPENROUTER_KEY_PREFIX = "sk-or-"

/**
 * Why `credential` must not be sent to `block`'s URL, one reason each: an
 * OpenRouter key (`sk-or-`) only goes to openrouter.ai, and openrouter.ai only
 * gets an OpenRouter key, so two providers' credential variables given the
 * wrong way round refuse before the key leaves this process. The credential is
 * never named, only its variable.
 */
export function credentialRouteProblems(block: ProviderBlock, credential: string): string[] {
  let host: string
  try {
    host = new URL(block.baseURL).hostname.toLowerCase()
  } catch {
    return []
  }
  const toOpenRouter = host === OPENROUTER_HOST || host.endsWith(`.${OPENROUTER_HOST}`)
  const openRouterKey = credential.trim().startsWith(OPENROUTER_KEY_PREFIX)
  if (openRouterKey && !toOpenRouter) {
    return [`the credential variable \`${block.apiKeyEnv}\` holds an OpenRouter key (\`${OPENROUTER_KEY_PREFIX}\`), and provider \`${block.id}\` would send it to ${host}, not ${OPENROUTER_HOST}`]
  }
  if (toOpenRouter && !openRouterKey) {
    return [`provider \`${block.id}\` reaches ${OPENROUTER_HOST}, and its credential variable \`${block.apiKeyEnv}\` does not hold an OpenRouter key (\`${OPENROUTER_KEY_PREFIX}\`)`]
  }
  return []
}

async function defaultCreateClient(init: { baseUrl: string; directory: string }): Promise<unknown> {
  const { createOpencodeClient } = await import("@opencode-ai/sdk/v2")
  return createOpencodeClient(init)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

if (import.meta.main) process.exit(await main())
