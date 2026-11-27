/**
 * Story 2-8b — `bun run paired`, the gated paired launcher, driven through its
 * `main(argv, overrides)` seam over real git in temp directories.
 *
 * Every model backend here is scripted, every managed host is a scripted stand-in
 * that starts no process, and every roster comes from an injected candidate list:
 * no test starts an opencode host, creates a client that reaches a server, holds a
 * credential, starts a model session or sends a model request. The run path behind
 * the checks is exercised only with injected CLOSED gates; the shipped
 * `PAIRED_GATES` refuses.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { appendFile, chmod, link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import type { ZodType } from "zod"

import type { BlameExecOutcome, SpawnBlame, SpawnedBlame } from "../adapters/opencode/blame-exec.ts"
import type { OpencodeBackendOptions } from "../adapters/opencode/model-backend.ts"
import type { OpencodeToolsOptions } from "../adapters/opencode/tools.ts"
import { codeRevisionFrom, DIRTY_REVISION_NEXT_STEP } from "../ablation/bundle.ts"
import { cleanTempRepo } from "../ablation/git-repo.fixture.ts"
import { known, unknownValue } from "../ablation/manifest.ts"
import {
  hostConfig,
  MEASURED_HOST,
  OPENAI_COMPATIBLE_NPM,
  secretForms,
  startManagedHost,
  type ApiKeyHostOptions,
  type BinaryIdentityOptions,
  type ManagedHostOptions,
  type ManagedHostStart,
  type OAuthHostOptions,
  type ProviderBlock,
  type StopOutcome,
} from "../ablation/managed-host.ts"
import type { PairedPhaseContext } from "../ablation/paired.ts"
import { API_KEY_EVALUATION_RUN, EVALUATION_PROTOCOL, EVALUATION_RUN, PAIRED_GATES, type PairedGate } from "../ablation/paired-gates.ts"
import { PROTOCOL_V2_RATE_LIMIT_RETRY, PROTOCOL_V3_RESEND, RELAY_EVENTS_FILE, startRequestMeter, type RelayEvent, type RequestMeter, type RequestMeterOptions } from "../ablation/request-meter.ts"
import { readFrozenProtocol, SCHEDULE_FILE, SLOT_STATUS_FILE, START_MARKER_FILE, sha256, type PairedSchedule } from "../ablation/schedule.ts"
import { VARIANT_EVALUATION_RUN, VARIANT_PROTOCOL } from "../ablation/paired-gates.ts"
import type { VariantSchedule } from "../ablation/variant-schedule.ts"
import { VARIANT_PROTOCOL_ID } from "../ablation/variants.ts"
import { emptyTokenUsage } from "../core/domain/run-record.ts"
import { CODING_DISCOVERY_GENERALIST } from "../core/instructions/coding/discovery.ts"
import type { LateUsageReporter } from "../core/ports/late-usage.ts"
import type { AdmittedTurn } from "../core/ports/admission.ts"
import { cancelledTurn, type BackendCapabilities, type Envelope, type ModelBackend } from "../core/ports/model-backend.ts"
import { candidate, DEFAULT_JUDGE_ANSWERS, fakeClock, judgeRoleOf } from "../core/test-support/fakes.ts"
import { selectRoster } from "../core/roster/select.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import { main as evalReadMain } from "./eval-read.ts"
import { main as materializeMain } from "./materialize-labelled-change.ts"
import { AUTH_CONTENT_MARKER, fakeAuthLink, fakePrepared } from "../ablation/oauth-payload.fixture.ts"
import { fakeStore, ROW_CONTENT_MARKER } from "../ablation/oauth-store.fixture.ts"
import {
  apiKeyEvaluationIdentityProblems,
  apiKeyEvaluationRunProblems,
  credentialRouteProblems,
  providerReachability,
  evaluationIdentityProblems,
  evaluationRunProblems,
  GATE_TABLE_FILE,
  gatesIdentity,
  gateTableState,
  guarded,
  main,
  nonReturnedReason,
  oauthRosterProblems,
  parseFlags,
  PAIRED_HOST_REQUEST_MS,
  PAIRED_HOST_TOOLS,
  PREFLIGHT_GIT_SETTINGS,
  PROTOCOL_V2_FILE,
  preflightGitEnv,
  preflightSpawn,
  productionTools,
  reserveApiKeyEvaluationRun,
  reserveEvaluationRun,
  rosterProblemsFor,
  sameVendorPath,
  toolsIdentity,
  variantGatesIdentity,
  type ApiKeyEvaluationReservation,
  type EvaluationReservation,
  type PairedOverrides,
  type SignalSource,
  type ToolsFactory,
  variantEvaluationIdentityProblems,
} from "./paired.ts"
import { lineageOf, normalizeModelIdentity } from "../core/domain/lineage.ts"
import type { Roster } from "../core/domain/roster.ts"

const REPO_ROOT = resolve(import.meta.dir, "..")
const scratch: string[] = []

afterEach(async () => {
  while (scratch.length > 0) await rm(scratch.pop()!, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mad-paired-cli-"))
  scratch.push(dir)
  return dir
}

async function captured(run: () => Promise<number>): Promise<{ code: number; text: string }> {
  const lines: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "))
  }
  try {
    return { code: await run(), text: lines.join("\n") }
  } finally {
    console.log = original
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const spawned = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text()])
  if ((await spawned.exited) !== 0) throw new Error(`git ${args.join(" ")} failed: ${stderr}`)
  return stdout
}

/** A fresh materialized worktree, a fresh bundle root and an empty scratch parent. */
async function setup() {
  const parent = await tempDir()
  const directory = join(parent, "worktree")
  const materialized = await captured(() => materializeMain(["bun", "materialize", "--out", directory]))
  if (materialized.code !== 0) throw new Error(materialized.text)
  const out = join(parent, "bundle")
  const scratchParent = join(parent, "scratch")
  await mkdir(scratchParent)
  return { parent, directory, out, scratchParent }
}

/** The credential variable the launcher reads, and a marker value that is no provider's key. */
const KEY_ENV = "MAD_TEST_PROVIDER_KEY"
const KEY = "test-marker-not-a-credential"
const PROVIDER_URL = "http://127.0.0.1:1/v1"
const MODELS = ["claude-sonnet-4-5", "gpt-5", "gemini-2.5-pro"]
/**
 * The api-key route's one provider id. A real api-key host gets exactly one
 * provider block, named after the pin's provider and listing every
 * `--provider-model`, so the fixtures offer every model under this one id. It
 * is not a built-in provider id, which the host's registry check would refuse.
 */
const PROVIDER_ID = "relay"
const PIN = `${PROVIDER_ID}/claude-sonnet-4-5`

const argvFor = (directory: string, out: string, extra: string[] = []) => [
  "bun",
  "scripts/paired.ts",
  "--live",
  "--pin",
  PIN,
  "--provider-url",
  PROVIDER_URL,
  "--provider-key-env",
  KEY_ENV,
  ...MODELS.flatMap((model) => ["--provider-model", model]),
  "--directory",
  directory,
  "--out",
  out,
  ...extra,
]

const HOST_URL = "http://127.0.0.1:47001"

/**
 * Two providers named with --provider-id: OpenRouter with two models, the pin among them, and Google's
 * OpenAI-compatible endpoint with one. Each credential is a marker that is no provider's key; the OpenRouter one
 * has OpenRouter's key prefix, as the launcher's credential-route rule asks.
 */
const ROUTER_URL = "https://openrouter.ai/api/v1"
const GOOGLE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
const ROUTER_KEY_ENV = "MAD_TEST_ROUTER_KEY"
const GOOGLE_KEY_ENV = "MAD_TEST_GOOGLE_KEY"
const ROUTER_KEY = "sk-or-v1-test-marker-not-a-key-0123"
const GOOGLE_KEY = "google-test-marker-not-a-key-4567"
const ROUTER_MODELS = ["nvidia/nemotron-test:free", "baidu/ernie-test:free"]
const GOOGLE_MODELS = ["gemini-test-flash-lite"]
const NAMED_PIN = "router/nvidia/nemotron-test:free"
const namedProviderFlags = (router: string[] = ROUTER_MODELS, google: string[] = GOOGLE_MODELS) => [
  "--provider-id",
  "router",
  "--provider-url",
  ROUTER_URL,
  "--provider-key-env",
  ROUTER_KEY_ENV,
  ...router.flatMap((model) => ["--provider-model", model]),
  "--provider-id",
  "google",
  "--provider-url",
  GOOGLE_URL,
  "--provider-key-env",
  GOOGLE_KEY_ENV,
  ...google.flatMap((model) => ["--provider-model", model]),
]
const namedArgv = (directory: string, out: string, flags: string[] = namedProviderFlags(), extra: string[] = []) => [
  "bun",
  "scripts/paired.ts",
  "--live",
  "--pin",
  NAMED_PIN,
  ...flags,
  "--directory",
  directory,
  "--out",
  out,
  ...extra,
]
const NAMED_ENV = { [ROUTER_KEY_ENV]: ROUTER_KEY, [GOOGLE_KEY_ENV]: GOOGLE_KEY }
const namedCandidates = async () => [...ROUTER_MODELS.map((model) => candidate("router", model)), ...GOOGLE_MODELS.map((model) => candidate("google", model))]

/** The api-key options a host was started with; an OAuth start here is a test failure. */
function apiKeyOptions(asked: ManagedHostOptions): ApiKeyHostOptions {
  if (asked.mode === "oauth") throw new Error("the api-key launcher started an OAuth host")
  return asked
}
const GATES_BLOB = "0123456789abcdef0123456789abcdef01234567"

/** A managed host that starts no process: it records what it was asked to start and how often it was stopped. */
function scriptedHost(
  options: { stop?: StopOutcome; refuse?: string; refusedStop?: StopOutcome; whileStarting?: () => void; whileStopping?: () => void; stopRejects?: boolean } = {},
) {
  const started: ManagedHostOptions[] = []
  let stops = 0
  const stop = async (): Promise<StopOutcome> => {
    stops += 1
    options.whileStopping?.()
    if (options.stopRejects) throw new Error("the stop exploded")
    return options.stop ?? { confirmed: true, pid: 777, how: "exited (status 143) after SIGTERM" }
  }
  const startHost = async (asked: ManagedHostOptions): Promise<ManagedHostStart> => {
    started.push(asked)
    asked.onSpawn?.({ pid: 777, stop })
    options.whileStarting?.()
    if (options.refuse !== undefined) {
      return { ok: false, reason: options.refuse, stopped: options.refusedStop ?? { confirmed: true, pid: 777, how: "exited (status 143) after SIGTERM" } }
    }
    return {
      ok: true,
      host: {
        url: HOST_URL,
        pid: 777,
        binary: "/opt/opencode",
        sha256: MEASURED_HOST.sha256,
        version: MEASURED_HOST.version,
        config: hostConfig(apiKeyOptions(asked).block ?? apiKeyOptions(asked).blocks!),
        reportedConfig: {},
        environmentKeys: [],
        pluginInstall: async () => ({ installed: true, version: "1.18.32" }),
        stop,
      },
    }
  }
  return { startHost, started, stops: () => stops }
}

const closedGates: readonly PairedGate[] = PAIRED_GATES.map((gate) => ({
  ...gate,
  status: "CLOSED" as const,
  evidence: gate.evidence ?? "injected by scripts/paired.test.ts",
}))

const CRITICAL = {
  findings: [
    {
      claim: "The ledger entry is appended without awaiting the connection.",
      reasoning: "A failed append is silently dropped.",
      severity: "critical",
      file: "src/billing/ledger.ts",
      startLine: 9,
      endLine: 9,
    },
  ],
}

/** A role-aware scripted backend with unique execution ids across every phase. */
function scripted(before?: (context: PairedPhaseContext) => void) {
  const calls: PairedPhaseContext[] = []
  const backendFor = (context: PairedPhaseContext, _lateUsage: LateUsageReporter): ModelBackend => ({
    capabilities: (): BackendCapabilities => ({ tools: true }),
    async runTurn<T>(slot: string, instructions: string, _input: string, schema: ZodType<T>, signal?: AbortSignal): Promise<Envelope<T>> {
      if (signal?.aborted) return cancelledTurn<T>(slot)
      calls.push(context)
      before?.(context)
      if (signal?.aborted) return cancelledTurn<T>(slot)
      const role = judgeRoleOf(instructions)
      const payload =
        role !== undefined ? DEFAULT_JUDGE_ANSWERS[role] : instructions === CODING_DISCOVERY_GENERALIST.text ? CRITICAL : { turns: [] }
      const parsed = schema.safeParse(payload)
      if (!parsed.success) throw new Error("fake payload did not parse")
      return { ok: true, slot, value: parsed.data, tokens: { ...emptyTokenUsage(), input: 10, output: 20 } }
    },
  })
  return { calls, backendFor }
}

function overridesFor(
  env: { scratchParent: string },
  extra: PairedOverrides = {},
): {
  overrides: PairedOverrides
  clientCalls: unknown[]
  backend: ReturnType<typeof scripted>
  host: ReturnType<typeof scriptedHost>
  meter: ReturnType<typeof scriptedMeter>
} {
  const clientCalls: unknown[] = []
  const backend = scripted()
  const host = scriptedHost()
  const meter = scriptedMeter()
  return {
    clientCalls,
    backend,
    host,
    meter,
    overrides: {
      startHost: host.startHost,
      startMeter: meter.startMeter,
      env: { [KEY_ENV]: KEY },
      createClient: (init) => {
        clientCalls.push(init)
        return { fake: true }
      },
      enumerate: async () => MODELS.map((model) => candidate(PROVIDER_ID, model)),
      backendFor: (context, lateUsage) => backend.backendFor(context, lateUsage),
      clock: fakeClock("2026-09-23T00:00:00.000Z"),
      coin: () => "heads",
      codeRevision: async () => known({ commit: "abc123", dirty: false }),
      // The gate table's committed state is tested on its own below; here it reads as committed.
      gateTable: async () => ({ ok: true, blob: GATES_BLOB }),
      scratchParent: env.scratchParent,
      // Never this repository's ablation/evidence: a root beside the scratch parent, where a run past stage 1 writes its
      // reservation. Only the debate-variants run's earlier runs' files read as committed, as they are at HEAD.
      evaluationReservation: { root: join(dirname(env.scratchParent), "reservation-root"), committed: variantPriorRunsOnly },
      // The measured build, faked: stage 1 identifies it by reading and hashing, never by starting it.
      hostBinary: measuredBinary(),
      ...extra,
    },
  }
}

const RELAY_URL = "http://127.0.0.1:9/relay"
const RELAY_HOST_KEY = "mad-relay-host-key-test"

/** A relay that listens nowhere: it records what it was started with and how often it was stopped. */
function scriptedMeter(events: RelayEvent[] = []) {
  const started: RequestMeterOptions[] = []
  let stops = 0
  return {
    started,
    stops: () => stops,
    startMeter: (options: RequestMeterOptions): RequestMeter => {
      started.push(options)
      return {
        baseURL: RELAY_URL,
        baseURLFor: (id: string) => {
          if (options.upstreams?.some((upstream) => upstream.id === id) !== true) throw new Error(`the relay routes no provider \`${id}\``)
          return `${RELAY_URL}/p/${id}`
        },
        hostKey: RELAY_HOST_KEY,
        open: () => ({ close: async () => ({ kind: "usage", tokens: emptyTokenUsage(), physicalRequests: 0 }) }),
        events: () => events.map((event) => ({ ...event })),
        stop: async () => {
          stops += 1
        },
      }
    },
  }
}

/** A relay log for a run interrupted in stage 4: two forwarded requests, the second still unsettled. */
const INTERRUPTED_RELAY_EVENTS: RelayEvent[] = [
  { at: 1, session: "ses-1", path: "/chat/completions", outcome: "forwarded", step: 1, status: 200 },
  { at: 2, session: "ses-1", path: "/chat/completions", outcome: "forwarded", step: 2 },
]

/** The relay's events as the launcher wrote them to the bundle root. */
async function relayEventsWritten(out: string): Promise<RelayEvent[]> {
  return (await readFile(join(out, RELAY_EVENTS_FILE), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RelayEvent)
}

/** A HEAD that holds every earlier debate-variants run's reservation and evidence, and nothing else the guard asks about. */
const variantPriorRunsOnly = async (relative: string) => VARIANT_EVALUATION_RUN.prior.some((prior) => prior.reservation === relative || prior.evidence === relative)

async function nothingScheduled(out: string, scratchParent: string): Promise<void> {
  expect(existsSync(join(out, SCHEDULE_FILE))).toBe(false)
  expect(existsSync(join(out, START_MARKER_FILE))).toBe(false)
  expect(await readdir(scratchParent)).toEqual([])
}

describe("the shipped gate table", () => {
  test("prints every gate with its owner and status, names gate 9 the api-key refusal, creates no client and writes nothing", async () => {
    const env = await setup()
    const { overrides, clientCalls, backend, host } = overridesFor(env)
    // No `gates` override: `main` reads the shipped table itself.
    expect("gates" in overrides).toBe(false)
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))

    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  paired gates (ablation/paired-gates.ts, phase evaluation)")
    const nine = PAIRED_GATES.find((entry) => entry.number === 9)!
    expect(result.text).toContain(`REFUSED: gate 9 (${nine.name}) is OPEN; owner: ${nine.owner}`)
    // Gate 4 covers only the oauth route: printed, and never consulted here, OPEN or CLOSED.
    expect(result.text).not.toContain("REFUSED: gate 4 ")
    expect(result.text).toContain("gate 4 — evaluation spend authorization — authorization, required for evaluation on route oauth (not consulted for route api-key)")
    expect(result.text).not.toContain("REFUSED: gate 1 ")
    expect(result.text).not.toContain("REFUSED: gate 2 ")
    // Gate 7 covers only the oauth route, so the api-key launcher prints it and never consults it.
    expect(result.text).not.toContain("REFUSED: gate 7 ")
    expect(result.text).toContain(
      "gate 7 — OAuth attempt accounting — engineering, required for evaluation on route oauth (not consulted for route api-key)",
    )
    expect(result.text).toContain(
      "gate 3 — accounting-probe spend authorization — authorization, required for accounting-probe (not consulted for evaluation), owner the human budget owner — OPEN",
    )
    for (const gate of PAIRED_GATES) {
      expect(result.text).toContain(`gate ${gate.number} — ${gate.name}`)
      expect(result.text).toContain(`owner ${gate.owner} — ${gate.status}`)
    }
    for (const number of [3, 9]) {
      const gate = PAIRED_GATES.find((entry) => entry.number === number)!
      expect(gate.status).toBe("OPEN")
      expect(result.text).toContain(`gate ${number} — ${gate.name}`)
    }
    // Every other offline check still ran and passed: only the gates refuse.
    expect(result.text).toContain("PASS  worktree identity (first comparison)")
    expect(result.text).toContain("PASS  production Tools wiring")
    expect(result.text).toContain("REFUSED at stage 1 (offline checks)")
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    expect(backend.calls).toEqual([])
    expect(existsSync(env.out)).toBe(false)
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("the gate table must be the committed one", () => {
  const repoWithTable = async () => {
    const root = await tempDir()
    await git(root, ["init", "--quiet"])
    await mkdir(join(root, "ablation"))
    await writeFile(join(root, GATE_TABLE_FILE), "export const PAIRED_GATES = []\n")
    await git(root, ["add", "--all"])
    await git(root, [...IDENTITY, "commit", "--quiet", "--message", "table"])
    return root
  }
  const run = (root: string) => gateTableState(async (cwd, args) => {
    const spawned = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text()])
    return { exitCode: await spawned.exited, stdout, stderr }
  }, root)

  test("a committed table reads as HEAD's blob", async () => {
    const root = await repoWithTable()
    const state = await run(root)
    expect(state).toEqual({ ok: true, blob: (await git(root, ["rev-parse", `HEAD:${GATE_TABLE_FILE}`])).trim() })
  })

  test("an unstaged edit and a staged edit are both refused", async () => {
    const root = await repoWithTable()
    await appendFile(join(root, GATE_TABLE_FILE), "// gate 4 CLOSED\n")
    const unstaged = await run(root)
    expect(unstaged.ok).toBe(false)
    if (!unstaged.ok) expect(unstaged.why).toContain(`${GATE_TABLE_FILE} differs from HEAD`)
    await git(root, ["add", "--all"])
    expect((await run(root)).ok).toBe(false)
  })

  test("a table HEAD does not hold is refused", async () => {
    const root = await tempDir()
    await git(root, ["init", "--quiet"])
    await writeFile(join(root, "README"), "x\n")
    await git(root, ["add", "--all"])
    await git(root, [...IDENTITY, "commit", "--quiet", "--message", "no table"])
    const state = await run(root)
    expect(state.ok).toBe(false)
    if (!state.ok) expect(state.why).toContain(`${GATE_TABLE_FILE} is not in HEAD`)
  })

  test("with every gate CLOSED, an uncommitted table refuses at stage 1 and nothing is scheduled", async () => {
    const env = await setup()
    const { overrides, clientCalls, host } = overridesFor(env, {
      gates: closedGates,
      gateTable: async () => ({ ok: false, why: `${GATE_TABLE_FILE} differs from HEAD (\` M ${GATE_TABLE_FILE}\`)` }),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  gate table committed")
    expect(result.text).toContain(`${GATE_TABLE_FILE} differs from HEAD`)
    expect(result.text).toContain("REFUSED at stage 1 (offline checks)")
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("all checks pass (injected CLOSED gates, scripted backends)", () => {
  test("the schedule is sealed, three blocks run, exit 0, and eval-read reads the bundle", async () => {
    const env = await setup()
    const { overrides, clientCalls, host, meter } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    // The relay holds the credential and the provider URL; the host is pointed at
    // the relay and holds only the placeholder.
    expect(meter.started).toEqual([{ upstream: PROVIDER_URL, credential: KEY }])
    expect(host.started.map((asked) => ({ block: apiKeyOptions(asked).block, credential: apiKeyOptions(asked).credential, signals: asked.signals }))).toEqual([
      {
        block: { id: PROVIDER_ID, npm: OPENAI_COMPATIBLE_NPM, baseURL: RELAY_URL, apiKeyEnv: KEY_ENV, models: MODELS },
        credential: RELAY_HOST_KEY,
        signals: null,
      },
    ])
    expect(meter.stops()).toBe(1)
    expect(clientCalls).toEqual([{ baseUrl: HOST_URL, directory: env.directory }])
    expect(host.stops()).toBe(1)
    expect(result.text).toContain("Managed host stopped: process 777")
    expect(result.text).not.toContain(KEY)
    expect(result.text).toContain(`bun run eval-read --bundle ${env.out}`)
    expect(await readdir(env.scratchParent)).toEqual([])

    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as PairedSchedule
    expect(schedule.config.provenance).toBe("live")
    expect(schedule.fixture).toEqual(LABELLED_CHANGE_SEAL)
    expect(schedule.roster.slots.map((slot) => `${slot.providerId}/${slot.modelId}`)[0]).toBe(PIN)
    expect(schedule.config.gates).toBe(gatesIdentity(GATES_BLOB, closedGates, "api-key"))
    expect(String(schedule.config.gates)).toContain("gate 4 CLOSED")
    // The route is sealed: named in the gates identity, and the api-key default adds no config key.
    expect(String(schedule.config.gates)).toContain("; route api-key; ")
    expect("route" in schedule.config).toBe(false)
    expect("accounting" in schedule.config).toBe(false)
    const identity = String(schedule.config.tools)
    expect(identity).toBe(toolsIdentity(productionTools({ worktree: env.directory })!))
    expect(identity).toContain("opencodeTools")
    expect(identity).toContain("60000 ms")
    expect(identity).toContain("5000 ms")
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(true)

    const read = await captured(() => evalReadMain(["bun", "eval-read", "--bundle", env.out]))
    expect(read.code).toBe(0)
    expect(read.text).toContain("MAD PAIRED CONTRAST")
    expect(read.text).toContain("MAD EVALUATION REPORT")
    expect(read.text).not.toContain("MAD EVALUATION REPORT — SYNTHETIC")
  })
})

describe("the worktree is proved, not trusted", () => {
  const refusedFor = async (tamper: (directory: string) => Promise<void>) => {
    const env = await setup()
    await tamper(env.directory)
    const { overrides, clientCalls } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  worktree identity (first comparison)")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
    return result.text
  }

  test("one extra file is refused and named", async () => {
    const text = await refusedFor((directory) => writeFile(join(directory, "src", "extra.ts"), "export {}\n"))
    expect(text).toContain("`src/extra.ts` is not in the sealed tree")
  })

  test("one edited byte is refused and named", async () => {
    const text = await refusedFor(async (directory) => {
      const file = join(directory, "src", "billing", "ledger.ts")
      const bytes = await readFile(file)
      bytes[0] = bytes[0]! ^ 1
      await writeFile(file, bytes)
    })
    expect(text).toContain("`src/billing/ledger.ts` differs in content")
  })

  test("an extra empty commit is refused with the observed commit count", async () => {
    const text = await refusedFor((directory) =>
      git(directory, ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-q", "-m", "x"]).then(() => undefined),
    )
    expect(text).toContain("2 commits are reachable from the worktree's refs (expected 1")
  })

  test("a sealed file replaced by a symlink to a byte-equal file elsewhere is refused as a symlink", async () => {
    const elsewhere = await tempDir()
    const text = await refusedFor(async (directory) => {
      const file = join(directory, "src", "billing", "ledger.ts")
      const copy = join(elsewhere, "ledger.ts")
      await writeFile(copy, await readFile(file))
      await unlink(file)
      await symlink(copy, file)
    })
    expect(text).toContain("`src/billing/ledger.ts` is a symlink")
  })

  test("a change after the first comparison fails the stage-3 recheck, with no schedule", async () => {
    const env = await setup()
    const { overrides, clientCalls } = overridesFor(env, {
      gates: closedGates,
      beforeRecheck: () => writeFile(join(env.directory, "late.txt"), "late\n"),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(clientCalls.length).toBe(1)
    expect(result.text).toContain("REFUSED at stage 3 (recheck: worktree identity, --out containment, bundle root)")
    expect(result.text).toContain("`late.txt` is not in the sealed tree")
    await nothingScheduled(env.out, env.scratchParent)
  })
})

/** A child that never exits and whose stdout never ends — a descendant holding the pipe. */
function hangingSpawn(pid: number, dies: boolean) {
  return (): SpawnedBlame => {
    let exit: (code: number) => void = () => undefined
    let close: () => void = () => undefined
    let signalCode: string | null = null
    const held = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (dies) {
            const previous = close
            close = () => {
              previous()
              controller.close()
            }
          }
        },
      })
    const stdout = held()
    const stderr = held()
    return {
      pid,
      stdout,
      stderr,
      exited: new Promise<number>((resolve) => {
        exit = resolve
      }),
      exitCode: null,
      get signalCode() {
        return signalCode
      },
      kill() {
        if (!dies) return
        signalCode = "SIGKILL"
        close()
        exit(137)
      },
    }
  }
}

describe("a hanging git in the preflight", () => {
  test("cleanup that cannot be confirmed is refused within the bound and names the pid", async () => {
    const env = await setup()
    const { overrides, clientCalls } = overridesFor(env, {
      gates: closedGates,
      spawnGit: hangingSpawn(4242, false),
      gitDeadlineMs: 100,
      gitCleanupMs: 100,
    })
    const started = Date.now()
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(result.code).toBe(1)
    expect(result.text).toContain("termination is UNCONFIRMED")
    expect(result.text).toContain("check process 4242")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a confirmed termination is refused too, and says it was confirmed", async () => {
    const env = await setup()
    const { overrides, clientCalls } = overridesFor(env, {
      gates: closedGates,
      spawnGit: hangingSpawn(4343, true),
      gitDeadlineMs: 100,
      gitCleanupMs: 500,
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("termination was confirmed")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("flags", () => {
  const run = async (argv: string[], extra: PairedOverrides = {}) => {
    const env = await setup()
    const { overrides, clientCalls } = overridesFor(env, { gates: closedGates, ...extra })
    const result = await captured(() => main(argv, overrides))
    expect(result.code).toBe(1)
    expect(clientCalls).toEqual([])
    return { ...result, env }
  }

  test("a missing --directory prints the flag refusal and `not evaluated: --directory`", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, { gates: closedGates })
    const result = await captured(() =>
      main(["bun", "paired", "--live", "--pin", PIN, "--out", env.out], overrides),
    )
    expect(result.code).toBe(1)
    expect(result.text).toContain("--directory is required")
    expect(result.text).toContain("worktree identity (first comparison) — not evaluated: --directory")
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("--target is refused as a second authority", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvFor(env.directory, env.out, ["--target", "main...HEAD"]), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("--target is refused")
    expect(result.text).toContain("second authority")
  })

  test("each flag problem names its flag", async () => {
    const env = await setup()
    const cases: [string[], string][] = [
      [["bun", "paired", "--pin", "a/b", "--directory", env.directory, "--out", env.out], "--live or --check is required"],
      [["bun", "paired", "--live", "--directory", env.directory, "--out", env.out], "--pin provider/model is required"],
      [["bun", "paired", "--live", "--pin", "a/b", "--directory", env.directory], "--out is required"],
      [["bun", "paired", "--live", "--pin", "a/b", "--directory", env.directory, "--out", "relative/bundle"], "--out must be an absolute path"],
      [argvFor(env.directory, env.out, ["--out", "/tmp/other"]), "--out was given 2 times"],
      [argvFor(env.directory, env.out, ["--cap", "5"]), "`--cap` is not a flag this command knows"],
      ...[`${PROVIDER_ID}/ `, " /claude-sonnet-4-5", PROVIDER_ID].map((pin): [string[], string] => [
        argvFor(env.directory, env.out).map((arg) => (arg === PIN ? pin : arg)),
        // The flag value arrives trimmed, so the message shows it trimmed.
        `--pin must be provider/model. It received \`${pin.trim()}\`.`,
      ]),
    ]
    for (const [argv, message] of cases) {
      const { overrides, clientCalls } = overridesFor(env, { gates: closedGates })
      const result = await captured(() => main(argv, overrides))
      expect(result.code, message).toBe(1)
      expect(result.text, message).toContain(message)
      expect(clientCalls).toEqual([])
    }
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a --directory inside MAD is refused, and the identity comparison is not evaluated on it", async () => {
    const env = await setup()
    const { text } = await run(argvFor(join(REPO_ROOT, "fixtures"), env.out))
    expect(text).toContain("FAIL  --directory containment")
    expect(text).toContain("worktree identity (first comparison) — not evaluated: --directory containment")
  })

  test("an --out inside --directory is refused", async () => {
    const env = await setup()
    const { text } = await run(argvFor(env.directory, join(env.directory, "bundle")))
    expect(text).toContain("is inside --directory")
    expect(existsSync(join(env.directory, "bundle"))).toBe(false)
  })
})

describe("the Tools port is the production one", () => {
  const refusedWith = async (factory: ToolsFactory, message: string) => {
    const env = await setup()
    const { overrides, clientCalls } = overridesFor(env, { gates: closedGates, tools: factory })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  production Tools wiring")
    expect(result.text).toContain(message)
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  }

  test("a factory that builds no Tools port is refused before the coin toss", async () => {
    await refusedWith(() => undefined, "no Tools port was built")
  })

  test("an overridden blame deadline is refused before the coin toss", async () => {
    await refusedWith(
      (options) => productionTools({ ...options, blameTimeoutMs: 1_000 }),
      "the blame deadline is 1000 ms, not the shipped 60000 ms",
    )
  })

  test("unconfirmed blame cleanup mid-run aborts the run through its signal and prints the process id", async () => {
    const env = await setup()
    let report: OpencodeToolsOptions["onCleanupUnresolved"]
    let reported = false
    const backend = scripted((context) => {
      if (!reported && context.phase === "prefix") {
        reported = true
        report?.({ operation: "git blame", why: "the child did not exit within 5000 ms", pid: 4242 })
      }
    })
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      tools: (options) => {
        report = options.onCleanupUnresolved
        return productionTools(options)
      },
      backendFor: (context, lateUsage) => backend.backendFor(context, lateUsage),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("Check process 4242 by hand")
    expect(result.text).toContain("The run is INCOMPLETE")
    // Evidence is kept: the schedule, the start marker and the slot statuses.
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(true)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(true)
    expect(existsSync(join(env.out, SLOT_STATUS_FILE))).toBe(true)
    expect(backend.calls.some((call) => call.phase !== "prefix" || call.block > 1)).toBe(false)
  })
})

describe("an existing schedule or start marker", () => {
  for (const file of [SCHEDULE_FILE, START_MARKER_FILE]) {
    test(`\`${file}\` already in the bundle root is refused and nothing is re-tossed`, async () => {
      const env = await setup()
      await mkdir(env.out)
      await writeFile(join(env.out, file), "{}\n")
      const { overrides, clientCalls } = overridesFor(env, { gates: closedGates })
      const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain(`${file}\` already exists`)
      expect(clientCalls).toEqual([])
      expect((await readdir(env.out)).sort()).toEqual([file])
      expect(await readFile(join(env.out, file), "utf8")).toBe("{}\n")
    })
  }
})

describe("stage 2", () => {
  test("a roster that cannot be resolved exits 1 with no schedule", async () => {
    const env = await setup()
    const { overrides, backend } = overridesFor(env, {
      gates: closedGates,
      enumerate: async () => {
        throw new Error("connection refused")
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (client and roster)")
    expect(result.text).toContain("connection refused")
    expect(backend.calls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("the source keeps the four stages in order", () => {
  test("offline checks, client and roster, recheck, then schedule and runner", async () => {
    const source = await Bun.file(new URL("./paired.ts", import.meta.url)).text()
    const body = source.slice(source.indexOf("export async function main"))
    const markers = [
      "// ---- STAGE 1: offline checks ----",
      "gatePreflight(consulted",
      "toolsWiringProblem(wiring)",
      "worktreeIdentity(directory, reference, git)",
      "// ---- STAGE 2: managed host, client and roster ----",
      "startManagedHost)({",
      "defaultCreateClient",
      "selectRoster(",
      "rosterProblemsFor(roster, warnings, flags.pin)",
      "// ---- STAGE 3: worktree identity recheck ----",
      'recheck = interrupted ? ["the preflight was interrupted"] : await worktreeIdentity(directory, reference, git)',
      "const outAgain = await outContainment(out, directory)",
      "const rootAgain = await bundleRoot(out)",
      "// ---- STAGE 4: schedule, then the three blocks ----",
      "createSchedule(",
      "runPairedBlocks(",
    ]
    const at = markers.map((marker) => body.indexOf(marker))
    for (const [index, position] of at.entries()) expect(position, markers[index]).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  test("the launcher never reads the change through the host shell", async () => {
    const source = await Bun.file(new URL("./paired.ts", import.meta.url)).text()
    expect(source).not.toContain("adapters/opencode/repo.ts")
    expect(source).not.toContain("opencodeRepo")
    expect(source).toContain("change: SEEDED_CHANGE")
    // The source scan PAIRED_NON_GATES cites: the launcher, the runner and the schedule.
    for (const file of ["./paired.ts", "../ablation/paired.ts", "../ablation/schedule.ts"]) {
      const text = await Bun.file(new URL(file, import.meta.url)).text()
      expect(text, file).not.toContain("opencodeRepo")
      expect(text, file).not.toContain("repo.change(")
      expect(text, file).not.toContain("adapters/opencode/repo.ts")
    }
  })

  test("repo.ts reaches the launcher's import closure only for GitError and through plugin.ts's one constant", async () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" })
    const sourceOf = async (file: string) => (await Bun.file(file).text()).replace(/^#!.*\n/, "")
    const launcher = resolve(import.meta.dir, "paired.ts")
    const importers = new Map<string, string[]>()
    const seen = new Set<string>()
    const queue = [launcher]
    while (queue.length > 0) {
      const file = queue.shift()!
      if (seen.has(file)) continue
      seen.add(file)
      for (const found of transpiler.scanImports(await sourceOf(file))) {
        if (!found.path.startsWith(".")) continue
        const target = resolve(dirname(file), found.path)
        importers.set(target, [...(importers.get(target) ?? []), file])
        queue.push(target)
      }
    }
    const repo = resolve(REPO_ROOT, "adapters/opencode/repo.ts")
    const plugin = resolve(REPO_ROOT, "adapters/opencode/plugin.ts")
    const tools = resolve(REPO_ROOT, "adapters/opencode/tools.ts")
    expect([...(importers.get(repo) ?? [])].sort()).toEqual([plugin, tools].sort())
    expect(importers.get(plugin)).toEqual([launcher])
    const named = async (file: string, from: string) =>
      (await sourceOf(file)).match(new RegExp(`import \\{([^}]*)\\} from "${from.replace(/[./]/g, "\\$&")}"`))?.[1]?.trim()
    expect(await named(launcher, "../adapters/opencode/plugin.ts")).toBe("DEFAULT_DISCOVERY_SLOTS")
    expect(await named(tools, "./repo.ts")).toBe("GitError")
  })
})

// ---------------------------------------------------------------------------
// Review patch (2-8b): the identity check's inputs, the roster, stage 4 and flags
// ---------------------------------------------------------------------------

const IDENTITY = ["-c", "user.name=Tamperer", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false"]

/** Tamper with a fresh worktree, run with CLOSED gates, and return the refusal text. */
async function identityRefusal(tamper: (directory: string) => Promise<unknown>): Promise<string> {
  const env = await setup()
  await tamper(env.directory)
  const { overrides, clientCalls } = overridesFor(env, { gates: closedGates })
  const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
  expect(result.code).toBe(1)
  expect(result.text).toContain("FAIL  worktree identity (first comparison)")
  expect(clientCalls).toEqual([])
  await nothingScheduled(env.out, env.scratchParent)
  return result.text
}

describe("the identity check's git runs in a clean environment", () => {
  test("every GIT_* variable is stripped and PWD is the working directory", () => {
    const env = preflightGitEnv({ PATH: "/bin", GIT_DIR: "/x", GIT_WORK_TREE: "/y", git_config_global: "/z", HOME: "/h" }, "/cwd")
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", PWD: "/cwd" })
  })

  test("a GIT_DIR and GIT_INDEX_FILE in the operator's shell do not redirect the comparison", async () => {
    const env = await setup()
    const other = await setup()
    await git(other.directory, [...IDENTITY, "commit", "--allow-empty", "-q", "-m", "other"])
    const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE }
    process.env.GIT_DIR = join(other.directory, ".git")
    process.env.GIT_INDEX_FILE = join(other.directory, ".git", "index")
    try {
      const { overrides } = overridesFor(env)
      const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
      expect(result.text).toContain("PASS  worktree identity (first comparison)")
    } finally {
      if (saved.dir === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = saved.dir
      if (saved.index === undefined) delete process.env.GIT_INDEX_FILE
      else process.env.GIT_INDEX_FILE = saved.index
    }
  })

  test("every preflight git call carries core.fsmonitor=false and a hooks path that cannot exist", async () => {
    const env = await setup()
    const recorded: { cmd: string[]; cwd: string }[] = []
    const spawnGit: SpawnBlame = (request) => {
      recorded.push(request)
      return preflightSpawn(request)
    }
    const { overrides } = overridesFor(env, { spawnGit })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.text).toContain("PASS  worktree identity (first comparison)")
    expect(recorded.some((call) => call.cwd === env.directory)).toBe(true)
    for (const call of recorded) expect(call.cmd.slice(1, 1 + PREFLIGHT_GIT_SETTINGS.length)).toEqual([...PREFLIGHT_GIT_SETTINGS])
    expect(PREFLIGHT_GIT_SETTINGS).toContain("core.fsmonitor=false")
    expect(PREFLIGHT_GIT_SETTINGS.join(" ")).toContain("core.hooksPath=/dev/null/")
  })
})

describe("the identity check compares what the model can see inside .git", () => {
  test("a local config line the sealed repository lacks is refused and named", async () => {
    const text = await identityRefusal((directory) => git(directory, ["config", "user.name", "Evil"]))
    expect(text).toContain("`git config --local --list` differs from the sealed repository's; not sealed: user.name=Evil")
  })

  test("a file added under .git/info is refused and named", async () => {
    const text = await identityRefusal((directory) => writeFile(join(directory, ".git", "info", "attributes"), "* -diff\n"))
    expect(text).toContain("`.git/info/attributes` is not in the sealed repository")
  })

  test("a hook that is not a git sample is refused and named", async () => {
    const text = await identityRefusal(async (directory) => {
      await mkdir(join(directory, ".git", "hooks"), { recursive: true })
      await writeFile(join(directory, ".git", "hooks", "post-checkout"), "#!/bin/sh\n")
    })
    expect(text).toContain("`.git/hooks/post-checkout` is a hook that is not a git sample")
  })

  test("the commit's author is compared, and the field is named", async () => {
    const text = await identityRefusal((directory) =>
      git(directory, [...IDENTITY, "commit", "--amend", "--no-edit", "-q", "--author=Evil <evil@x.invalid>"]),
    )
    expect(text).toContain('the commit\'s author name is "Evil"; the sealed commit\'s is "MAD fixture"')
    expect(text).not.toContain("commits are reachable")
  })

  test("the commit's message is compared, and the field is named", async () => {
    const text = await identityRefusal((directory) =>
      git(directory, ["-c", "user.name=MAD fixture", "-c", "user.email=fixture@mad.invalid", "-c", "commit.gpgsign=false", "commit", "--amend", "-q", "-m", "look at src/billing"]),
    )
    expect(text).toContain("the commit's message is")
    expect(text).not.toContain("the commit's author name")
  })
})

describe("the identity check's filesystem rules", () => {
  test("a sealed file replaced by a hard link to a byte-equal copy is refused", async () => {
    const elsewhere = await tempDir()
    const text = await identityRefusal(async (directory) => {
      const file = join(directory, "src", "billing", "ledger.ts")
      const copy = join(elsewhere, "ledger.ts")
      await writeFile(copy, await readFile(file))
      await unlink(file)
      await link(copy, file)
    })
    expect(text).toContain("`src/billing/ledger.ts` has 2 hard links; a sealed file has exactly one")
  })

  test("a .git that is a symlink to a byte-equal repository elsewhere is refused", async () => {
    const elsewhere = await tempDir()
    const text = await identityRefusal(async (directory) => {
      await rename(join(directory, ".git"), join(elsewhere, ".git"))
      await symlink(join(elsewhere, ".git"), join(directory, ".git"))
    })
    expect(text).toContain(".git` is a symlink; the sealed materialization is a repository with its own .git directory")
  })

  test("a .git that is a gitfile (a linked worktree) is refused", async () => {
    const elsewhere = await tempDir()
    const text = await identityRefusal(async (directory) => {
      await rename(join(directory, ".git"), join(elsewhere, ".git"))
      await writeFile(join(directory, ".git"), `gitdir: ${join(elsewhere, ".git")}\n`)
    })
    expect(text).toContain(".git` is not a directory; the sealed materialization is a repository with its own .git directory")
  })

  test("a missing .git is refused", async () => {
    const text = await identityRefusal((directory) => rm(join(directory, ".git"), { recursive: true, force: true }))
    expect(text).toContain(".git` is missing; the sealed materialization is a repository with its own .git directory")
  })

  test("the executable bit is compared on disk", async () => {
    const text = await identityRefusal((directory) => chmod(join(directory, "src", "billing", "ledger.ts"), 0o755))
    expect(text).toContain("`src/billing/ledger.ts`'s executable bit is set; the sealed file's is clear")
  })

  test("a tree with more entries than the sealed one stops the walk and is refused", async () => {
    const text = await identityRefusal(async (directory) => {
      for (let index = 0; index < 20; index += 1) await writeFile(join(directory, `extra-${String(index).padStart(2, "0")}.txt`), "x\n")
    })
    expect(text).toContain("the worktree holds more than 5 entries outside .git, and the sealed tree holds exactly 5")
    expect(text).not.toContain("is missing")
  })

  test("a file larger than its sealed counterpart is refused without being read", async () => {
    const text = await identityRefusal((directory) => appendFile(join(directory, "src", "billing", "ledger.ts"), "// more\n"))
    expect(text).toContain("`src/billing/ledger.ts` is larger than its sealed counterpart")
    expect(text).toContain("not read")
  })

  test("a sealed file deleted is named as missing", async () => {
    const text = await identityRefusal((directory) => unlink(join(directory, "src", "billing", "refund.ts")))
    expect(text).toContain("`src/billing/refund.ts` is missing")
  })
})

describe("the identity check through git", () => {
  test("the change staged with `git add -A` is refused on the porcelain status", async () => {
    const text = await identityRefusal((directory) => git(directory, ["add", "-A"]))
    expect(text).toContain("`git status --porcelain=v1 --untracked-files=all` differs")
    expect(text).not.toContain("HEAD^{tree} is")
    expect(text).not.toContain("differs in content")
  })

  test("the change committed into the one commit is refused on HEAD^{tree}", async () => {
    const text = await identityRefusal(async (directory) => {
      await git(directory, ["add", "-A"])
      await git(directory, ["-c", "user.name=MAD fixture", "-c", "user.email=fixture@mad.invalid", "-c", "commit.gpgsign=false", "commit", "--amend", "--no-edit", "-q"])
    })
    expect(text).toContain("HEAD^{tree} is")
    expect(text).not.toContain("commits are reachable")
    expect(text).not.toContain("differs in content")
  })
})

describe("a hang in the comparison, not only in the reference build", () => {
  test("a git that hangs in the handed directory at stage 1 is refused and names the pid", async () => {
    const env = await setup()
    const hang = hangingSpawn(5151, false)
    const { overrides, clientCalls } = overridesFor(env, {
      gates: closedGates,
      spawnGit: (request) => (request.cwd === env.directory ? hang() : preflightSpawn(request)),
      gitDeadlineMs: 2_000,
      gitCleanupMs: 100,
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).not.toContain("the reference copy could not be built")
    expect(result.text).toContain("termination is UNCONFIRMED")
    expect(result.text).toContain("check process 5151")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a git that hangs during the stage-3 recheck is refused at stage 3", async () => {
    const env = await setup()
    const hang = hangingSpawn(5252, false)
    let rechecking = false
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      spawnGit: (request) => (rechecking && request.cwd === env.directory ? hang() : preflightSpawn(request)),
      gitDeadlineMs: 2_000,
      gitCleanupMs: 100,
      beforeRecheck: async () => {
        rechecking = true
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 3")
    expect(result.text).toContain("check process 5252")
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("the Tools report", () => {
  const refused = async (factory: ToolsFactory, message: string) => {
    const env = await setup()
    const { overrides } = overridesFor(env, { gates: closedGates, tools: factory })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  production Tools wiring")
    expect(result.text).toContain(message)
    await nothingScheduled(env.out, env.scratchParent)
  }

  test("a cleanup budget override is refused, naming the cleanup budget", async () => {
    await refused((options) => productionTools({ ...options, blameCleanupTimeoutMs: 100 }), "the blame cleanup budget is 100 ms, not the shipped 5000 ms")
  })

  test("an adapter that is not opencodeTools is refused", async () => {
    await refused((options) => ({ ...productionTools(options)!, adapter: "fake" }), "the adapter is `fake`")
  })
})

/**
 * Deferred-work 2150: the api-key pin's model must be one a --provider-model
 * configures, under selection's identity rule, or stage 1 refuses before the
 * reservation, relay and host. The provider id here is not a built-in one.
 */
describe("protocol v2's rate-limit retries are printed when the relay stops, and a routing launch never enables them", () => {
  test("a routing launch starts the relay without a rate-limit policy, and prints each rate-limited request, its wait and its re-send when the relay stops", async () => {
    const env = await setup()
    const meter = scriptedMeter([
      { at: 1, session: "ses-1", path: "/chat/completions", outcome: "forwarded", step: 1, status: 429, waitPlannedMs: 10_000, waitedMs: 10_002, waitOutcome: "completed" },
      { at: 2, session: "ses-1", path: "/chat/completions", outcome: "forwarded", step: 2, status: 200, retryOf: 1 },
    ])
    const { overrides } = overridesFor(env, { gates: closedGates, startMeter: meter.startMeter })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(meter.started.length).toBe(1)
    expect(meter.started[0]!.rateLimitRetry).toBeUndefined()
    expect(result.text).toContain("rate-limited step 1 (session ses-1): HTTP 429 settled zero; wait planned 10000 ms, completed after 10002 ms")
    expect(result.text).toContain("re-sent step 1 as step 2 (session ses-1): HTTP 200")
    // A routing run writes the relay's events to its bundle root too.
    const written = (await readFile(join(env.out, RELAY_EVENTS_FILE), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as RelayEvent)
    expect(written.map((event) => [event.session, event.step, event.status])).toEqual([
      ["ses-1", 1, 429],
      ["ses-1", 2, 200],
    ])
  })
})

describe("stage 1 refuses an api-key pin no --provider-model configures", () => {
  const argvWith = (env: { directory: string; out: string }, pin: string, models: string[], equals = false) => [
    "bun",
    "scripts/paired.ts",
    "--live",
    "--pin",
    pin,
    "--provider-url",
    PROVIDER_URL,
    "--provider-key-env",
    KEY_ENV,
    ...models.flatMap((model) => (equals ? [`--provider-model=${model}`] : ["--provider-model", model])),
    "--directory",
    env.directory,
    "--out",
    env.out,
  ]
  const relayCandidates = async () => [candidate("relay", "claude-sonnet-4-5"), candidate("relay", "gpt-5"), candidate("relay", "gemini-2.5-pro")]

  for (const equals of [false, true]) {
    test(`a pin whose model is not configured refuses at stage 1, naming the pin and the models (${equals ? "--provider-model=" : "--provider-model"} spelling)`, async () => {
      const env = await setup()
      const { overrides, host, meter, clientCalls, backend } = overridesFor(env, { gates: closedGates, enumerate: relayCandidates })
      const reservationRoot = join(dirname(env.scratchParent), "reservation-root")
      const result = await captured(() => main(argvWith(env, "relay/claude-opus-5-5", ["claude-sonnet-4-5", "gpt-5", "gemini-2.5-pro"], equals), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("FAIL  managed host provider block")
      expect(result.text).toContain(
        "the pin `relay/claude-opus-5-5` names a model no --provider-model configures (`claude-sonnet-4-5`, `gpt-5`, `gemini-2.5-pro`); add it with --provider-model, or pin one of those models",
      )
      expect(result.text).not.toContain(KEY)
      expect(result.text).not.toContain("stage 2 of 4")
      expect(existsSync(reservationRoot)).toBe(false)
      expect(meter.started).toEqual([])
      expect(host.started).toEqual([])
      expect(clientCalls).toEqual([])
      expect(backend.calls).toEqual([])
      expect(existsSync(env.out)).toBe(false)
      await nothingScheduled(env.out, env.scratchParent)
    })
  }

  for (const [label, pin] of [
    ["an exact match", "relay/claude-sonnet-4-5"],
    ["a dated alias of a configured model", "relay/claude-sonnet-4-5-20250929"],
  ] as const) {
    test(`${label} passes the stage-1 check, and stage 2 still checks the host's roster`, async () => {
      const env = await setup()
      // The host offers no matching model, so the run stops at stage 2's roster check, on the scripted host and relay.
      const { overrides, backend } = overridesFor(env, {
        gates: closedGates,
        enumerate: async () => [candidate("relay", "gpt-5"), candidate("relay", "gemini-2.5-pro"), candidate("relay", "mistral-large")],
      })
      const result = await captured(() => main(argvWith(env, pin, ["claude-sonnet-4-5", "gpt-5", "gemini-2.5-pro"]), overrides))
      expect(result.text).toContain("PASS  managed host provider block")
      expect(result.text).not.toContain("names a model no --provider-model configures")
      expect(result.code).toBe(1)
      expect(result.text).toContain("REFUSED at stage 2 (client and roster)")
      expect(result.text).toContain(`the pinned model ${pin} holds no slot`)
      expect(backend.calls).toEqual([])
    })
  }
  test("a router's `vendor/model` ids are accepted: the pin splits at its first `/`, and the host block and the roster carry the full ids", async () => {
    const env = await setup()
    const models = ["nvidia/nemotron-3.5-super-vl:free", "baidu/ernie-5.5-flash-preview:free", "dots-studio/dots-3-note-preview:free"]
    const { overrides, host } = overridesFor(env, { gates: closedGates, enumerate: async () => models.map((model) => candidate("relay", model)) })
    const result = await captured(() => main(argvWith(env, "relay/nvidia/nemotron-3.5-super-vl:free", models), overrides))
    expect(result.text).toContain("PASS  managed host provider block")
    expect(result.text).not.toContain("contains `/`")
    expect(result.text).not.toContain("has an empty `/`-separated segment")
    expect(result.text).not.toContain("holds no slot")
    expect(result.text).toContain("stage 3 of 4")
    expect(host.started.map((asked) => ("block" in asked ? [asked.block!.id, [...asked.block!.models]] : null))).toEqual([["relay", models]])
    // The pin is recorded and selected with its full model id, vendor path included.
    const reservation = JSON.parse(await readFile(join(dirname(env.scratchParent), "reservation-root", API_KEY_EVALUATION_RUN.reservation), "utf8")) as { pins: string[] }
    expect(reservation.pins).toEqual(["relay/nvidia/nemotron-3.5-super-vl:free"])
    expect(result.text).toContain("discovery-1: relay/nvidia/nemotron-3.5-super-vl:free")
  })

  test("a pin whose vendor path no --provider-model carries refuses at stage 1, though its leaf matches", async () => {
    const env = await setup()
    const models = ["nvidia/nemotron-3.5-super-vl:free", "baidu/ernie-5.5-flash-preview:free", "dots-studio/dots-3-note-preview:free"]
    const { overrides, host, meter } = overridesFor(env, { gates: closedGates, enumerate: async () => models.map((model) => candidate("relay", model)) })
    const result = await captured(() => main(argvWith(env, "relay/wrong/nemotron-3.5-super-vl:free", models), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the pin `relay/wrong/nemotron-3.5-super-vl:free` names a model no --provider-model configures")
    expect(existsSync(join(dirname(env.scratchParent), "reservation-root"))).toBe(false)
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
  })

  test("a vendor-qualified pin refuses at stage 1 when another vendor's id with its leaf is configured: selection would read them as one model", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvWith(env, "relay/nvidia/m1", ["nvidia/m1", "other/m1", "gpt-5"]), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(
      "the pin `relay/nvidia/m1` names one vendor path, but --provider-model also configures `other/m1`, the same model under selection's identity rule (`m1`) and another vendor; configure one of them",
    )
    expect(host.started).toEqual([])
  })

  test("an unqualified pin keeps its behaviour when a model and its dated alias are both configured", async () => {
    const env = await setup()
    const models = ["claude-sonnet-4-5", "claude-sonnet-4-5-20250929", "gpt-5", "gemini-2.5-pro"]
    const { overrides } = overridesFor(env, { gates: closedGates, enumerate: async () => models.map((model) => candidate("relay", model)) })
    const result = await captured(() => main(argvWith(env, "relay/claude-sonnet-4-5-20250929", models), overrides))
    expect(result.text).toContain("PASS  managed host provider block")
    expect(result.text).not.toContain("holds no slot")
    expect(result.text).toContain("stage 3 of 4")
  })

  test("the stage-2 roster check holds a vendor-qualified pin to its vendor path; an unqualified pin and a dated alias keep their behaviour", () => {
    const slot = (modelId: string) => ({ slot: "discovery-1", providerId: "relay", modelId, identity: normalizeModelIdentity(modelId), lineage: lineageOf(modelId), toolcall: true, alsoAvailableVia: [] })
    const roster = (modelId: string) => ({ slots: [slot(modelId), slot("x/gpt-5"), slot("x/gemini-2.5-pro")], lensSlots: [], distinctLineages: 0 }) as unknown as Roster
    const holds = (modelId: string, pin: string) => !rosterProblemsFor(roster(modelId), [], { providerId: "relay", modelId: pin }).some((problem) => problem.includes("holds no slot"))
    expect(holds("nvidia/nemotron-3.5-super-vl:free", "nvidia/nemotron-3.5-super-vl:free")).toBe(true)
    expect(holds("nvidia/nemotron-3.5-super-vl:free", "NVIDIA/nemotron-3.5-super-vl:free")).toBe(true)
    expect(holds("nvidia/nemotron-3.5-super-vl:free", "wrong/nemotron-3.5-super-vl:free")).toBe(false)
    expect(holds("nvidia/nemotron-3.5-super-vl:free", "nemotron-3.5-super-vl:free")).toBe(true)
    expect(holds("claude-sonnet-4-5", "claude-sonnet-4-5-20250929")).toBe(true)
    expect(holds("anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5-20250929")).toBe(true)
    expect(sameVendorPath("a/b/m", "a/b/m-2025")).toBe(true)
    expect(sameVendorPath("a/m", "m")).toBe(false)
  })

  test("a `--provider-model` with an empty `/`-separated segment refuses at stage 1", async () => {
    const env = await setup()
    const { overrides, host, meter } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvWith(env, "relay/nvidia/m1", ["nvidia/m1", "vendor//m2"]), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  managed host provider block")
    expect(result.text).toContain("the model id `vendor//m2` has an empty `/`-separated segment")
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
  })
})

/**
 * Deferred-work 2149: the provider credential must be at least
 * MIN_CREDENTIAL_LENGTH characters once trimmed, or stage 1 refuses before
 * anything starts; a credential that passes reaches the relay unchanged.
 */
describe("stage 1 refuses a credential too short to redact safely", () => {
  test("a short value refuses at stage 1, naming the variable and the minimum, never the value", async () => {
    const env = await setup()
    const marker = "  pairShortMk7  "
    const { overrides, host, meter, clientCalls, backend } = overridesFor(env, { gates: closedGates, env: { [KEY_ENV]: marker } })
    const reservationRoot = join(dirname(env.scratchParent), "reservation-root")
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  managed host provider block")
    expect(result.text).toContain(
      `the credential variable \`${KEY_ENV}\` holds a value shorter than 16 characters once leading and trailing whitespace is ignored; set it to a credential at least that long`,
    )
    expect(result.text).not.toContain("pairShortMk7")
    expect(result.text).not.toContain("stage 2 of 4")
    expect(existsSync(reservationRoot)).toBe(false)
    expect(meter.started).toEqual([])
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    expect(backend.calls).toEqual([])
    expect(existsSync(env.out)).toBe(false)
    await nothingScheduled(env.out, env.scratchParent)
  })

  for (const value of ["pairExactMk16chr", "  pairExactMk16chr  "]) {
    test(`a value of ${JSON.stringify(value)} passes stage 1 and reaches the relay exactly as given`, async () => {
      const env = await setup()
      // The host offers no matching model, so the run stops at stage 2 on the scripted relay and host.
      const { overrides, meter } = overridesFor(env, {
        gates: closedGates,
        env: { [KEY_ENV]: value },
        enumerate: async () => [candidate(PROVIDER_ID, "gpt-5")],
      })
      const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
      expect(result.text).toContain("PASS  managed host provider block")
      expect(result.text).toContain("REFUSED at stage 2 (client and roster)")
      expect(meter.started.map((options) => options.credential)).toEqual([value])
    })
  }
})

describe("stage 2 refuses a roster that does not honour the pin", () => {
  const refusedWith = async (candidates: ReturnType<typeof candidate>[], messages: string[]) => {
    const env = await setup()
    const { overrides, backend } = overridesFor(env, { gates: closedGates, enumerate: async () => candidates })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (client and roster)")
    for (const message of messages) expect(result.text).toContain(message)
    expect(backend.calls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  }

  test("a host that does not offer the pinned model", async () => {
    await refusedWith(
      [candidate(PROVIDER_ID, "gpt-5"), candidate(PROVIDER_ID, "gemini-2.5-pro"), candidate(PROVIDER_ID, "mistral-large")],
      [`the pinned model ${PIN} holds no slot`, "roster-pin-unhonoured"],
    )
  })

  test("a host too narrow to fill the default roster", async () => {
    await refusedWith(
      [candidate(PROVIDER_ID, "claude-sonnet-4-5"), candidate(PROVIDER_ID, "gpt-5")],
      ["the roster holds 2 of the 3 discovery slots it needs", "roster-underfilled"],
    )
  })
})

describe("stage 4 errors", () => {
  test("a throw after the start marker prints INCOMPLETE, the unconfirmed pid and the eval-read pointer", async () => {
    const env = await setup()
    let report: OpencodeToolsOptions["onCleanupUnresolved"]
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      tools: (options) => {
        report = options.onCleanupUnresolved
        return productionTools(options)
      },
      runner: {
        runPairedBlocks: async (input) => {
          await writeFile(join(input.bundleRoot, START_MARKER_FILE), "{}\n")
          report?.({ operation: "git blame", why: "not confirmed", pid: 6161 })
          throw new Error("the runner blew up")
        },
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("INCOMPLETE — stage 4 threw: the runner blew up")
    expect(result.text).toContain("BLAME CLEANUP UNCONFIRMED: check process 6161 by hand")
    expect(result.text).toContain(`bun run eval-read --bundle ${env.out}`)
  })

  test("a throw before any start marker says nothing was billed", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      runner: {
        createSchedule: async () => {
          throw new Error("disk full")
        },
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("INCOMPLETE — stage 4 threw: disk full")
    expect(result.text).toContain("No start marker exists, so nothing was billed.")
    expect(result.text).not.toContain("bun run eval-read --bundle")
  })

  test("a throw when the start marker's presence cannot be read does not claim nothing was billed", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      runner: {
        createSchedule: async () => {
          await mkdir(env.out)
          await chmod(env.out, 0o000)
          throw new Error("disk full")
        },
      },
    })
    try {
      const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("could not be established")
      expect(result.text).toContain("so whether anything was billed is unknown")
      expect(result.text).not.toContain("nothing was billed")
    } finally {
      await chmod(env.out, 0o755)
    }
  })

  test("a runPairedBlocks refusal before its start marker exits 1, keeps the schedule and says nothing was billed", async () => {
    const env = await setup()
    const { overrides, backend } = overridesFor(env, {
      gates: closedGates,
      runner: { runPairedBlocks: async () => ({ ok: false, reason: "the schedule does not match its binding" }) },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED by runPairedBlocks before its start marker: the schedule does not match its binding")
    expect(result.text).toContain("Nothing was billed.")
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(true)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(false)
    expect(backend.calls).toEqual([])
  })

  test("a createSchedule refusal gets a next step matched to its reason", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      runner: { createSchedule: async () => ({ ok: false, reason: "another writer holds `paired.lock`. One writer per bundle root" }) },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("confirm that no runner is active on this bundle root, then remove its paired.lock")
  })
})

/** A signal source that records handlers, so a test can invoke one without sending a real signal. */
function fakeSignals() {
  const handlers = new Map<string, Set<() => void>>()
  const source: SignalSource = {
    on: (signal, handler) => handlers.set(signal, (handlers.get(signal) ?? new Set()).add(handler)),
    off: (signal, handler) => handlers.get(signal)?.delete(handler),
  }
  const fire = (signal: "SIGINT" | "SIGTERM") => {
    for (const handler of [...(handlers.get(signal) ?? [])]) handler()
  }
  const count = () => [...handlers.values()].reduce((total, set) => total + set.size, 0)
  return { source, fire, count }
}

describe("operator interrupts", () => {
  test("SIGINT during a stage-4 backend turn aborts the run through the runner's signal, stops the managed host and the relay once each, keeps the relay's events and the start marker, and removes the handlers", async () => {
    // Test doubles only: the signal source, the managed host and the relay are fakes, so this pins the launcher's
    // own handling, not an OS signal's delivery or a real host's exit.
    const env = await setup()
    const signals = fakeSignals()
    const exits: number[] = []
    let fired = false
    const backend = scripted(() => {
      if (!fired) {
        fired = true
        signals.fire("SIGINT")
      }
    })
    const host = scriptedHost()
    const relayed = scriptedMeter(INTERRUPTED_RELAY_EVENTS)
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      signals: signals.source,
      startHost: host.startHost,
      startMeter: relayed.startMeter,
      exit: (code) => {
        exits.push(code)
      },
      backendFor: (context, lateUsage) => backend.backendFor(context, lateUsage),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(exits).toEqual([])
    expect(result.text).toContain("INTERRUPTED — aborting the run through its signal")
    expect(result.text).toContain("The run is INCOMPLETE (`complete: false`)")
    expect(result.text).not.toContain("INCOMPLETE — stage 4 threw")
    expect(backend.calls.some((call) => call.block > 1)).toBe(false)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(true)
    expect(host.stops()).toBe(1)
    expect(result.text).toContain("Managed host stopped: process 777")
    expect(relayed.stops()).toBe(1)
    expect(await relayEventsWritten(env.out)).toEqual(INTERRUPTED_RELAY_EVENTS)
    expect(result.text).toContain(`Relay events written: ${join(env.out, RELAY_EVENTS_FILE)} (${INTERRUPTED_RELAY_EVENTS.length})`)
    expect(signals.count()).toBe(0)
  })

  test("SIGTERM during the preflight removes the scratch copy and exits 130", async () => {
    const env = await setup()
    const signals = fakeSignals()
    const exits: number[] = []
    const stopsAtExit: number[] = []
    let scratchAfter: string[] | undefined
    const { overrides, host } = overridesFor(env, {
      gates: closedGates,
      signals: signals.source,
      exit: (code) => {
        exits.push(code)
        stopsAtExit.push(host.stops())
      },
      beforeRecheck: async () => {
        expect((await readdir(env.scratchParent)).length).toBe(1)
        signals.fire("SIGTERM")
        scratchAfter = await readdir(env.scratchParent)
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(exits).toEqual([130])
    // The managed host was stopped before the process exited.
    expect(stopsAtExit).toEqual([1])
    expect(host.stops()).toBe(1)
    expect(scratchAfter).toEqual([])
    expect(result.text).toContain("INTERRUPTED during the preflight")
    expect(result.code).toBe(1)
    expect(signals.count()).toBe(0)
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("stage 3 rechecks --out and the bundle root", () => {
  test("an --out swapped for a symlink into this repository after stage 1 is refused at stage 3", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      beforeRecheck: () => symlink(join(REPO_ROOT, "fixtures"), env.out),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 3")
    expect(result.text).toContain("--out containment failed at the recheck")
    expect(existsSync(join(REPO_ROOT, "fixtures", SCHEDULE_FILE))).toBe(false)
  })

  test("a start marker that appears after stage 1 is refused at stage 3 and left untouched", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      beforeRecheck: async () => {
        await mkdir(env.out)
        await writeFile(join(env.out, START_MARKER_FILE), "{}\n")
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the bundle root changed after stage 1")
    expect(result.text).toContain(`Already in the bundle root, and left untouched: ${join(env.out, START_MARKER_FILE)}`)
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(false)
  })
})

describe("refusal wording and small guards", () => {
  test("a refusal because a start marker exists does not claim that none exists", async () => {
    const env = await setup()
    await mkdir(env.out)
    await writeFile(join(env.out, START_MARKER_FILE), "{}\n")
    const { overrides } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).not.toContain("no start marker exists")
    expect(result.text).toContain("wrote no start marker")
    expect(result.text).toContain(`Already in the bundle root, and left untouched: ${join(env.out, START_MARKER_FILE)}`)
  })

  test("a check that throws is recorded as a failed check", async () => {
    const check = await guarded("frozen protocol", async () => {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
    })
    expect(check).toEqual({ name: "frozen protocol", state: "fail", detail: ["the check could not be made: EACCES: permission denied"] })
  })

  test("an outcome kind the launcher does not know yields a reason, never undefined", () => {
    const reason = nonReturnedReason("git status", { kind: "exploded" } as unknown as BlameExecOutcome)
    expect(reason).toContain("an outcome this launcher does not know")
  })

  test("the default code revision is MAD's own HEAD, not the worktree's", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, { gates: closedGates })
    delete overrides.codeRevision
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    const mad = (await git(REPO_ROOT, ["rev-parse", "HEAD"])).trim()
    const worktree = (await git(env.directory, ["rev-parse", "HEAD"])).trim()
    expect(mad).not.toBe(worktree)
    expect(result.text).toContain(`code revision: ${mad}, worktree `)
    // This repository's own checkout decides the outcome: a clean one launches and seals HEAD, a dirty one refuses.
    if (result.text.includes(`code revision: ${mad}, worktree clean`)) {
      expect(result.code, result.text).toBe(0)
      const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as PairedSchedule
      expect(schedule.codeRevision).toMatchObject({ kind: "known", value: { commit: mad, dirty: false } })
    } else {
      expect(result.code).toBe(1)
      expect(result.text).toContain("REFUSED at stage 1 (code revision).")
    }
  })
})

describe("flag refusals, continued", () => {
  const refusal = async (extra: (env: Awaited<ReturnType<typeof setup>>) => string[]) => {
    const env = await setup()
    const { overrides, clientCalls, host } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(extra(env), overrides))
    expect(result.code).toBe(1)
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
    return { text: result.text, env }
  }

  test("--server is refused: the launcher trusts no host it did not start", async () => {
    const { text } = await refusal((env) => argvFor(env.directory, env.out, ["--server", "http://localhost:4096"]))
    expect(text).toContain("--server is refused: the launcher starts its own managed host (ablation/managed-host.ts)")
  })

  test("--live=value is refused", async () => {
    const { text } = await refusal((env) => ["bun", "paired", "--live=yes", "--pin", "a/b", "--directory", env.directory, "--out", env.out])
    expect(text).toContain("--live takes no value; it received `--live=yes`.")
  })

  test("a relative --directory makes its dependants print why they were not evaluated", async () => {
    const { text } = await refusal((env) => ["bun", "paired", "--live", "--pin", "a/b", "--directory", "relative/tree", "--out", env.out])
    expect(text).toContain("--directory must be an absolute path")
    expect(text).toContain("worktree identity (first comparison) — not evaluated: --directory (rejected: not absolute)")
    expect(text).toContain("production Tools wiring — not evaluated: --directory (rejected: not absolute)")
  })

  test("a positional argument and a single-dash token are refused", async () => {
    const { text } = await refusal((env) => [...argvFor(env.directory, env.out), "extra", "-v"])
    expect(text).toContain("unexpected argument `extra`")
    expect(text).toContain("unexpected argument `-v`")
  })

  test("an --out inside this repository is refused by the AD-16 check and nothing is created", async () => {
    const out = join(REPO_ROOT, "paired-out-must-not-exist")
    const { text } = await refusal((env) => argvFor(env.directory, out))
    expect(text).toContain(`\`${out}\` is inside this repository (AD-16)`)
    expect(existsSync(out)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Story 2-8c: the managed host
// ---------------------------------------------------------------------------

describe("the managed host (story 2-8c)", () => {
  test("the provider flags are required, and each missing one is named, with no host started", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates })
    const argv = ["bun", "paired", "--live", "--pin", PIN, "--directory", env.directory, "--out", env.out]
    const result = await captured(() => main(argv, overrides))
    expect(result.code).toBe(1)
    for (const text of ["--provider-url is required", "--provider-key-env is required", "--provider-model is required"]) {
      expect(result.text).toContain(text)
    }
    expect(result.text).toContain("managed host provider block — not evaluated: --pin and the --provider-* flags")
    expect(host.started).toEqual([])
  })

  test("an unset credential variable and a bad provider URL are refused at stage 1, without printing a value", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates, env: {} })
    const argv = argvFor(env.directory, env.out).map((arg) => (arg === PROVIDER_URL ? "ftp://router.invalid/v1" : arg))
    const result = await captured(() => main(argv, overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  managed host provider block")
    expect(result.text).toContain(`the credential variable \`${KEY_ENV}\` is not set in this environment, or is empty`)
    expect(result.text).toContain("the provider URL `ftp://router.invalid/v1` is not an http(s) URL")
    expect(host.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a provider that is not openai-compatible is refused at stage 2 with the reason, and no client is created", async () => {
    const env = await setup()
    let spawned = false
    const { overrides, clientCalls, backend } = overridesFor(env, {
      gates: closedGates,
      startHost: (options) =>
        startManagedHost({
          ...apiKeyOptions(options),
          block: { ...apiKeyOptions(options).block!, npm: "@ai-sdk/anthropic" },
          spawn: () => {
            spawned = true
            throw new Error("no process may start in this test")
          },
        }),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (managed host)")
    expect(result.text).toContain("accepts only `@ai-sdk/openai-compatible`")
    expect(spawned).toBe(false)
    expect(clientCalls).toEqual([])
    expect(backend.calls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a host the managed-host check refuses is refused at stage 2, and nothing is scheduled", async () => {
    const env = await setup()
    const refusing = scriptedHost({ refuse: "the host is not the measured build (version 1.19.0)" })
    const { overrides, clientCalls } = overridesFor(env, { gates: closedGates, startHost: refusing.startHost })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the host is not the measured build (version 1.19.0)")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("the host is stopped when stage 2's roster refuses, when stage 3 refuses and when stage 4 throws", async () => {
    const roster = await setup()
    const narrow = overridesFor(roster, { gates: closedGates, enumerate: async () => [candidate(PROVIDER_ID, "claude-sonnet-4-5")] })
    expect((await captured(() => main(argvFor(roster.directory, roster.out), narrow.overrides))).code).toBe(1)
    expect(narrow.host.stops()).toBe(1)

    const recheck = await setup()
    const tampered = overridesFor(recheck, {
      gates: closedGates,
      beforeRecheck: () => writeFile(join(recheck.directory, "src", "late.ts"), "export {}\n"),
    })
    const third = await captured(() => main(argvFor(recheck.directory, recheck.out), tampered.overrides))
    expect(third.text).toContain("REFUSED at stage 3")
    expect(tampered.host.stops()).toBe(1)

    const thrown = await setup()
    const throwing = overridesFor(thrown, {
      gates: closedGates,
      runner: {
        createSchedule: () => {
          throw new Error("scheduler exploded")
        },
      },
    })
    const fourth = await captured(() => main(argvFor(thrown.directory, thrown.out), throwing.overrides))
    expect(fourth.code).toBe(1)
    expect(fourth.text).toContain("scheduler exploded")
    expect(throwing.host.stops()).toBe(1)
  })

  test("a host stop that cannot be confirmed prints the pid and exits 1, even after a complete run", async () => {
    const env = await setup()
    const stuck = scriptedHost({ stop: { confirmed: false, pid: 777, why: "no exit within 5000 ms of SIGKILL" } })
    const { overrides } = overridesFor(env, { gates: closedGates, startHost: stuck.startHost })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.text).toContain("`complete: true`")
    expect(result.text).toContain("MANAGED HOST STOP UNCONFIRMED — check process 777 by hand")
    expect(result.code).toBe(1)
  })

  test("the stage-4 backend is built against the managed host's URL and the reviewed directory", async () => {
    const env = await setup()
    const built: OpencodeBackendOptions[] = []
    const fake = scripted()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      createBackend: (options) => {
        built.push(options)
        return fake.backendFor({} as PairedPhaseContext, options.lateUsage!)
      },
    })
    delete overrides.backendFor
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    expect(built.length).toBeGreaterThan(0)
    for (const options of built) {
      expect(String(options.serverUrl)).toBe(HOST_URL)
      expect(options.directory).toBe(env.directory)
      // Every backend meters its turns through the one relay the launcher started.
      expect(options.meter?.open).toBeDefined()
      // Story 2-8d: every turn is offered read-only exploration and the answer tool, nothing that could ask, write or fetch.
      expect(options.tools).toEqual({ "*": false, read: true, glob: true, grep: true, StructuredOutput: true })
      expect(options.tools).toBe(PAIRED_HOST_TOOLS)
    }
    expect(new Set(built.map((options) => options.meter)).size).toBe(1)
    // One journal holds every phase's execution ids, so no two backends may share a prefix.
    const prefixes = built.map((options) => options.executionIdPrefix)
    expect(prefixes).toContain("block-1-prefix/")
    expect(new Set(prefixes).size).toBe(built.length)
  })

  test("a host that cannot start still stops the relay, which holds the credential", async () => {
    const env = await setup()
    const { overrides, meter } = overridesFor(env, {
      gates: closedGates,
      startHost: async () => {
        throw new Error("no opencode binary")
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(meter.stops()).toBe(1)
    expect(result.text).not.toContain(KEY)
  })

  test("the host's config is verified for the reviewed --directory too", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates })
    await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(host.started[0]!.verifyDirectories).toEqual([env.directory])
    expect(host.started[0]!.requestMs).toBe(PAIRED_HOST_REQUEST_MS)
  })

  test("a signal while the host is still starting stops it, exits 130, and nothing is scheduled", async () => {
    const env = await setup()
    const signals = fakeSignals()
    const exits: number[] = []
    const starting = scriptedHost({ whileStarting: () => signals.fire("SIGINT") })
    const { overrides, clientCalls } = overridesFor(env, {
      gates: closedGates,
      signals: signals.source,
      startHost: starting.startHost,
      exit: (code) => {
        exits.push(code)
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(exits).toEqual([130])
    expect(starting.stops()).toBe(1)
    expect(result.code).toBe(1)
    expect(result.text).toContain("the preflight was interrupted while the host was starting")
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a refused start whose host exit is unconfirmed names the pid", async () => {
    const env = await setup()
    const refusing = scriptedHost({ refuse: "the host is not the measured build", refusedStop: { confirmed: false, pid: 4321, why: "no exit within 5000 ms of SIGKILL" } })
    const { overrides } = overridesFor(env, { gates: closedGates, startHost: refusing.startHost })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the refused host's exit is UNCONFIRMED: check process 4321 by hand")
  })

  test("an error after the host has started is printed with the credential redacted", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      enumerate: async () => {
        throw new Error(`the host echoed its config: {"apiKey":"${KEY}"}`)
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the roster could not be resolved from the managed host")
    expect(result.text).toContain('{"apiKey":"[REDACTED]"}')
    expect(result.text).not.toContain(KEY)
  })

  test("a signal while main stops the host is held until the stop is confirmed", async () => {
    const env = await setup()
    const signals = fakeSignals()
    const exits: number[] = []
    let heldDuringStop = 0
    const host = scriptedHost({
      whileStopping: () => {
        heldDuringStop = signals.count()
        signals.fire("SIGTERM")
      },
    })
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      signals: signals.source,
      startHost: host.startHost,
      exit: (code) => {
        exits.push(code)
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(heldDuringStop).toBe(2)
    expect(exits).toEqual([])
    expect(result.text).toContain("the managed host is already being stopped; waiting for its exit to be confirmed")
    expect(result.text).toContain("Managed host stopped: process 777")
    expect(signals.count()).toBe(0)
  })

  test("a startHost that rejects is the stage-2 refusal, with the credential redacted", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      startHost: async () => {
        throw new Error(`boom ${KEY}`)
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (managed host)")
    expect(result.text).toContain("the managed host could not be started: boom [REDACTED]")
    expect(result.text).not.toContain(KEY)
  })

  test("a rejecting stop is reported UNCONFIRMED, and a launcher throw is still printed", async () => {
    const env = await setup()
    const rejecting = scriptedHost({ stopRejects: true })
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      startHost: rejecting.startHost,
      beforeRecheck: async () => {
        throw new Error("the recheck hook exploded")
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("MANAGED HOST STOP UNCONFIRMED — check process 777 by hand before anything else runs: the stop rejected: the stop exploded")
    expect(result.text).toContain("INCOMPLETE — the launcher threw: the recheck hook exploded")
  })

  test("a credential variable that holds only whitespace is refused like an empty one", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates, env: { [KEY_ENV]: "  \t " } })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`the credential variable \`${KEY_ENV}\` is not set in this environment, or is empty or blank`)
    expect(host.started).toEqual([])
  })

  test("the plugin install the host left is printed before it is stopped", async () => {
    const env = await setup()
    const { overrides } = overridesFor(env, { gates: closedGates })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.text).toContain("The managed host's plugin install left @opencode-ai/plugin 1.18.32 in its config directory.")
  })

  test("with the shipped gates and valid flags, gate 9 is named OPEN, exit 1, and no host or relay is started", async () => {
    const env = await setup()
    const { overrides, host, meter } = overridesFor(env)
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).not.toContain("REFUSED: gate 1 ")
    expect(result.text).toContain("REFUSED: gate 9 (api-key evaluation spend authorization) is OPEN")
    expect(result.text).not.toContain("REFUSED: gate 4 ")
    expect(result.text).toContain("PASS  managed host provider block")
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Story 2-8c3b — the OAuth route. A temporary prepared directory with pins
// measured from it, a temporary data directory and home, and a scripted host: no
// test here starts opencode or touches the user's opencode directories.
// ---------------------------------------------------------------------------

const OAUTH_PINS = ["openai/gpt-6-sol", "anthropic/claude-sonnet-5", "github-copilot/gpt-6-luna"]

/** Story 2-8d: a HEAD that holds every earlier OAuth evaluation run's files, and nothing else the guard asks about. */
const priorRunsOnly = async (relative: string) => EVALUATION_RUN.prior.some((prior) => prior.reservation === relative || prior.evidence === relative)

const oauthArgv = (directory: string, out: string, dataDir: string, prepared: string, extra: string[] = []) => [
  "bun",
  "scripts/paired.ts",
  "--live",
  "--provider-mode",
  "oauth",
  ...["openai", "anthropic", "github-copilot"].flatMap((id) => ["--oauth-provider", id]),
  ...OAUTH_PINS.flatMap((pin) => ["--pin", pin]),
  "--oauth-data-dir",
  dataDir,
  "--oauth-prepared",
  prepared,
  "--directory",
  directory,
  "--out",
  out,
  ...extra,
]

/** Protocol v2, re-frozen by its own hash rule into a temporary file, for a run that must get past stage 1. */
async function frozenV2(dir: string): Promise<string> {
  const draft = await readFile(PROTOCOL_V2_FILE, "utf8")
  const pending = draft.replace(/^status: .*$/m, "status: frozen").replace(/^frozen_hash: .*$/m, "frozen_hash: PENDING")
  const hash = `sha256:${new Bun.CryptoHasher("sha256").update(pending).digest("hex")}`
  const file = join(dir, "evaluation-protocol-v2.frozen.md")
  await writeFile(file, pending.replace("frozen_hash: PENDING", `frozen_hash: ${hash}`), "utf8")
  return file
}

/** A stand-in opencode binary that resolves to `path` and hashes to `sha256`; nothing is started. Each identification is recorded. */
function measuredBinary(path = "/stand-in/bin/opencode", sha256: string = MEASURED_HOST.sha256): BinaryIdentityOptions & { reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    binary: path,
    resolveBinary: async (input) => input,
    hashFile: async (file) => {
      reads.push(file)
      return sha256
    },
  }
}

/** An OAuth host that starts no process; its stop reports `postStop`. */
function oauthHost(postStop: { held: string[]; problems: string[] } = { held: ["the auth symlink is intact"], problems: [] }, refuse?: string) {
  const started: ManagedHostOptions[] = []
  let stops = 0
  const stop = async (): Promise<StopOutcome> => {
    stops += 1
    return { confirmed: true, pid: 778, how: "exited (status 143) after SIGTERM", postStop }
  }
  const startHost = async (asked: ManagedHostOptions): Promise<ManagedHostStart> => {
    started.push(asked)
    asked.onSpawn?.({ pid: 778, stop })
    if (refuse !== undefined) return { ok: false, reason: refuse, stopped: await stop() }
    return {
      ok: true,
      host: {
        url: HOST_URL,
        pid: 778,
        binary: "/opt/opencode",
        sha256: MEASURED_HOST.sha256,
        version: MEASURED_HOST.version,
        config: {},
        reportedConfig: {},
        environmentKeys: [],
        pluginInstall: async () => ({ installed: true, version: "1.18.5" }),
        stop,
      },
    }
  }
  return { startHost, started, stops: () => stops }
}

async function oauthSetup() {
  const env = await setup()
  const { prepared, pins } = await fakePrepared(env.parent)
  const auth = await fakeAuthLink(env.parent)
  return { ...env, prepared, pins, ...auth }
}

/** A scripted backend for the lens roster: a lens discovery turn is answered with the same finding as a pool one. */
const lensAwareBackend = (_context: PairedPhaseContext, _lateUsage: LateUsageReporter): ModelBackend => ({
  capabilities: (): BackendCapabilities => ({ tools: true }),
  async runTurn<T>(slot: string, instructions: string, _input: string, schema: ZodType<T>, signal?: AbortSignal): Promise<Envelope<T>> {
    if (signal?.aborted) return cancelledTurn<T>(slot)
    const role = judgeRoleOf(instructions)
    const payloads = role !== undefined ? [DEFAULT_JUDGE_ANSWERS[role]] : [CRITICAL, { turns: [] }]
    for (const payload of payloads) {
      const parsed = schema.safeParse(payload)
      if (parsed.success) return { ok: true, slot, value: parsed.data, tokens: { ...emptyTokenUsage(), input: 10, output: 20 } }
    }
    throw new Error("no fake payload parsed")
  },
})

function oauthOverrides(env: Awaited<ReturnType<typeof oauthSetup>>, host: ReturnType<typeof oauthHost>, extra: PairedOverrides = {}) {
  const base = overridesFor(env)
  return {
    ...base,
    overrides: {
      ...base.overrides,
      env: {},
      startHost: host.startHost,
      payloadPins: env.pins,
      home: env.home,
      hostBinary: measuredBinary(),
      enumerate: async () => [candidate("openai", "gpt-6-sol"), candidate("anthropic", "claude-sonnet-5"), candidate("github-copilot", "gpt-6-luna")],
      backendFor: lensAwareBackend,
      // Story 2-8d: never this repository's ablation/evidence.
      evaluationReservation: { root: join(env.parent, "reservation-root"), committed: priorRunsOnly },
      ...extra,
    } satisfies PairedOverrides,
  }
}

describe("the OAuth route: flags", () => {
  const args = (extra: string[]) => parseFlags(oauthArgv("/w", "/o", "/d", "/p", extra))
  test("valid OAuth flags give the route, every pin, and no provider block", () => {
    const parsed = args([])
    expect(parsed.problems).toEqual([])
    expect(parsed.mode).toBe("oauth")
    expect(parsed.oauth).toEqual({ providers: ["openai", "anthropic", "github-copilot"], dataDir: "/d", prepared: "/p" })
    expect(parsed.pins.map((pin) => `${pin.providerId}/${pin.modelId}`)).toEqual(OAUTH_PINS)
    expect(parsed.providers).toBeUndefined()
  })

  test("an api-key flag with --provider-mode oauth is refused at parse", () => {
    const parsed = args(["--provider-url", "http://127.0.0.1:1/v1"])
    expect(parsed.problems.join("\n")).toContain("--provider-url belongs to the api-key mode")
    expect(parsed.oauth).toBeUndefined()
  })

  test("an OAuth flag in the api-key mode is refused at parse", () => {
    const parsed = parseFlags(argvFor("/w", "/o", ["--oauth-data-dir", "/d"]))
    expect(parsed.problems.join("\n")).toContain("--oauth-data-dir belongs to --provider-mode oauth")
  })

  test("pins must be exactly one per OAuth provider, all distinct, and each an OAuth provider's", () => {
    const missing = parseFlags(oauthArgv("/w", "/o", "/d", "/p").filter((arg) => arg !== "github-copilot/gpt-6-luna" ).filter((arg, index, all) => !(arg === "--pin" && all[index + 1] === "--oauth-data-dir")))
    expect(missing.problems.join("\n")).toContain("--oauth-provider github-copilot has 0 --pin(s)")
    expect(args(["--pin", "anthropic/claude-sonnet-5"]).problems.join("\n")).toContain("--pin anthropic/claude-sonnet-5 was given twice")
    expect(args(["--pin", "google/gemini"]).problems.join("\n")).toContain("--pin google/gemini names a provider that is not an --oauth-provider")
    expect(args(["--oauth-provider", "openai"]).problems.join("\n")).toContain("--oauth-provider `openai` was given twice")
  })

  test("two different models pinned for one provider are refused, and no single pin stands for the run", () => {
    const parsed = args(["--pin", "openai/gpt-5"])
    expect(parsed.problems.join("\n")).toContain("--oauth-provider openai has 2 --pin(s); exactly one per OAuth provider is required.")
    expect(parsed.oauth).toBeUndefined()
    expect(args([]).pin).toBeUndefined()
  })

  test("the data and prepared directories are required and absolute, and the mode is api-key or oauth", () => {
    expect(parseFlags(oauthArgv("/w", "/o", "rel", "/p")).problems.join("\n")).toContain("--oauth-data-dir must be an absolute path")
    expect(parseFlags(["bun", "x", "--live", "--provider-mode", "relay"]).problems.join("\n")).toContain("--provider-mode is api-key or oauth")
  })
})

describe("the OAuth route: stage 1", () => {
  test("on the shipped tree it exits 1 with one diagnostic listing gate 4 OPEN, passes the frozen protocol v2, reserves nothing and starts no host", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides, clientCalls } = oauthOverrides(env, host)
    expect("gates" in overrides).toBe(false)
    expect("protocolV2File" in overrides).toBe(false)
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    const diagnostic = result.text.slice(result.text.indexOf("REFUSED at stage 1 (offline checks)."))
    expect(diagnostic).toContain("gate 4 (evaluation spend authorization) is OPEN")
    expect(diagnostic).not.toContain("gate 7 (OAuth attempt accounting) is OPEN")
    expect(diagnostic).not.toContain("gate 9 ")
    expect(result.text).toContain("gate 9 — api-key evaluation spend authorization — authorization, required for evaluation on route api-key (not consulted for route oauth)")
    expect(diagnostic).not.toContain("protocol v2 is not frozen")
    expect(result.text).toContain("PASS  frozen protocol")
    expect(result.text).toContain("PROTOCOL-mad-evaluation-v2 v2 sha256:")
    expect(diagnostic).not.toContain("gate 1 ")
    expect(result.text).toContain("PASS  OAuth prepared payloads")
    expect(result.text).toContain("PASS  OAuth data directory")
    expect(result.text).toContain("PASS  OAuth store")
    expect(result.text).toContain("no database yet, so the store is empty")
    expect(existsSync(join(env.parent, "reservation-root", EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    expect(result.text).not.toContain(AUTH_CONTENT_MARKER)
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("story 2-8c4 — the spike's leftover sessions refuse at stage 1 beside gate 4, by names and counts only, and no host starts", async () => {
    const env = await oauthSetup()
    await fakeStore(env.dataDir, { session: 3, message: 6 })
    const host = oauthHost()
    const { overrides, clientCalls } = oauthOverrides(env, host)
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    const diagnostic = result.text.slice(result.text.indexOf("REFUSED at stage 1 (offline checks)."))
    expect(diagnostic).toContain("session=3, message=6")
    expect(diagnostic).toContain("every named table must be empty")
    expect(diagnostic).toContain("gate 4 (evaluation spend authorization) is OPEN")
    expect(diagnostic).not.toContain("gate 7 (OAuth attempt accounting) is OPEN")
    expect(diagnostic).not.toContain("protocol v2 is not frozen")
    expect(result.text).toContain("OAuth store failed")
    expect(result.text).not.toContain(ROW_CONTENT_MARKER)
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
  })

  test("story 2-8c4 — a stored permission refuses at stage 1 even with every gate closed and v2 frozen", async () => {
    const env = await oauthSetup()
    await fakeStore(env.dataDir, { permission: 1 })
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("OAuth store failed")
    expect(result.text).toContain("holds permission=1")
    expect(host.started).toEqual([])
  })

  test("story 2-8c4 — a data directory inside the user's own opencode store fails its check, and the store guard is not evaluated, so no database there is opened", async () => {
    const env = await oauthSetup()
    const userStore = join(env.home, ".local", "share", "opencode")
    const dataDir = join(userStore, "nested")
    await mkdir(join(dataDir, "opencode"), { recursive: true })
    await symlink(join(userStore, "auth.json"), join(dataDir, "opencode", "auth.json"))
    await fakeStore(dataDir, { session: 3 })
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("OAuth data directory failed")
    expect(result.text).toContain("inside the user's own opencode data directory")
    expect(result.text).toContain("OAuth store — not evaluated: the OAuth data directory check did not pass, so no database was opened")
    expect(result.text).not.toContain("session=3")
    expect(host.started).toEqual([])
  })

  test("auth.json replaced by a regular file refuses at stage 1 by path, never by contents, and starts no host", async () => {
    const env = await oauthSetup()
    await unlink(env.link)
    await writeFile(env.link, `{"access":"${AUTH_CONTENT_MARKER}"}`)
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("OAuth data directory failed")
    expect(result.text).toContain(`\`${env.link}\` is a regular file`)
    expect(result.text).not.toContain(AUTH_CONTENT_MARKER)
    expect(host.started).toEqual([])
  })

  test("a changed payload refuses at stage 1, naming the digest, and starts no host", async () => {
    const env = await oauthSetup()
    await appendFile(join(env.prepared, "config-seed", "node_modules", "@opencode-ai", "plugin", "package.json"), " ")
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("OAuth prepared payloads failed: the config-directory seed: the tree digest of")
    expect(host.started).toEqual([])
  })
})

describe("the OAuth route: data-directory placement", () => {
  test("a data directory containing --out, or inside the prepared directory, refuses at stage 1", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const out = join(env.dataDir, "bundle")
    const result = await captured(() => main(oauthArgv(env.directory, out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("OAuth data directory failed")
    expect(result.text).toContain("which contains the --out")
    expect(host.started).toEqual([])
  })
})

describe("the OAuth route: a refusal after the spawn", () => {
  test("a host refused after it spawned reports its post-stop problems in the stage-2 refusal and exits 1", async () => {
    const env = await oauthSetup()
    const host = oauthHost({ held: [], problems: ["after the host exited, the auth symlink points elsewhere"] }, "the host's provider registry is not the OAuth route's")
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    const refusal = result.text.slice(result.text.indexOf("REFUSED at stage 2 (managed host)."))
    expect(refusal).toContain("the host's provider registry is not the OAuth route's")
    expect(refusal).toContain("POST-STOP CHECK FAILED — after the host exited, the auth symlink points elsewhere")
    await nothingScheduled(env.out, env.scratchParent)
  })
})

describe("the OAuth route: a run past stage 1 (injected CLOSED gates, a frozen v2 copy, scripted backends)", () => {
  test("the OAuth host, no meter, the lens roster, attempts on route oauth under v2, and exit 0", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides, meter } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(meter.started).toEqual([])
    const asked = host.started[0] as OAuthHostOptions
    expect(asked.mode).toBe("oauth")
    expect(asked.oauth).toEqual({
      providers: ["openai", "anthropic", "github-copilot"],
      models: OAUTH_PINS.map((pin) => ({ providerId: pin.split("/")[0]!, modelId: pin.split("/")[1]! })),
      dataDir: env.dataDir,
      prepared: env.prepared,
      home: env.home,
      pins: env.pins,
    })
    expect(asked.oauth.baseURLs).toBeUndefined()
    // Story 2-8d: each verification read may take PAIRED_HOST_REQUEST_MS, not the host's 10000 ms default.
    expect(PAIRED_HOST_REQUEST_MS).toBe(60_000)
    expect(asked.requestMs).toBe(PAIRED_HOST_REQUEST_MS)
    expect(host.stops()).toBe(1)
    expect(result.text).toContain("after the stop: the auth symlink is intact")
    expect(result.text).toContain("at startup the host connects to api.githubcopilot.com with the real sign-in, before any admission")
    expect(result.text).not.toContain("no model session, no billable request")

    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as PairedSchedule
    expect(schedule.config.accounting).toBe("attempts")
    expect(schedule.config.route).toBe("oauth")
    expect(schedule.config.gates).toBe(gatesIdentity(GATES_BLOB, closedGates, "oauth"))
    expect(schedule.protocol.version).toBe(2)
    expect(schedule.roster.lensSlots.map((slot) => slot.lens).sort()).toEqual(["reliability", "security"])
    expect(schedule.roster.slots.map((slot) => `${slot.providerId}/${slot.modelId}`).sort()).toEqual([...OAUTH_PINS].sort())
  })

  test("a symlink found retargeted after the stop fails the exit code, whatever the run's result", async () => {
    const env = await oauthSetup()
    const host = oauthHost({ held: [], problems: ["after the host exited, the auth symlink points elsewhere"] })
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("POST-STOP CHECK FAILED — after the host exited, the auth symlink points elsewhere.")
    expect(result.text).toContain(`The data directory ${env.dataDir} was kept as it is.`)
  })

  test("story 2-8c4 — a session left in the store after the stop fails the exit code", async () => {
    const env = await oauthSetup()
    const problem = "after the host exited, the OAuth store `/d/opencode/opencode.db` holds session=1, message=2; every named table must be empty"
    const host = oauthHost({ held: [], problems: [problem] })
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`POST-STOP CHECK FAILED — ${problem}.`)
  })
})

describe("story 2-8d — gate 4's one authorized OAuth evaluation: the roster and the reservation", () => {
  const notCommitted = priorRunsOnly
  const reservationOf = (root: string) => join(root, EVALUATION_RUN.reservation)
  const reorderedArgv = (env: Awaited<ReturnType<typeof oauthSetup>>, pins: readonly string[]) => {
    const argv = oauthArgv(env.directory, env.out, env.dataDir, env.prepared)
    const values = argv.flatMap((arg, index) => (arg === "--pin" ? [index + 1] : []))
    values.forEach((index, position) => {
      argv[index] = pins[position]!
    })
    return argv
  }

  test("EVALUATION_RUN is the roster the run proposal names, first pin first, and its reservation lives in ablation/evidence", () => {
    expect(EVALUATION_RUN.run).toBe(5)
    expect<string[]>([...EVALUATION_RUN.pins]).toEqual(OAUTH_PINS)
    expect(EVALUATION_RUN.reservation).toBe("ablation/evidence/paired-oauth-evaluation-run-5.reservation")
    expect(EVALUATION_RUN.prior).toEqual([
      { run: 1, reservation: "ablation/evidence/paired-oauth-evaluation-run-1.reservation", evidence: "ablation/evidence/paired-oauth-evaluation-run-1-2026-10-02.json" },
      { run: 2, reservation: "ablation/evidence/paired-oauth-evaluation-run-2.reservation", evidence: "ablation/evidence/paired-oauth-evaluation-run-2-2026-10-02.json" },
      { run: 3, reservation: "ablation/evidence/paired-oauth-evaluation-run-3.reservation", evidence: "ablation/evidence/paired-oauth-evaluation-run-3-2026-10-02.json" },
      { run: 4, reservation: "ablation/evidence/paired-oauth-evaluation-run-4.reservation", evidence: "ablation/evidence/paired-oauth-evaluation-run-4-2026-10-05.json" },
    ])
  })

  test("EVALUATION_RUN passes the shared identity rules; a malformed identity fails them, every problem listed, before any reservation check", async () => {
    expect(evaluationIdentityProblems()).toEqual([])
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    const bad = {
      ...EVALUATION_RUN,
      reservation: "ablation/evidence/elsewhere.reservation",
      prior: [EVALUATION_RUN.prior[0]!, { ...EVALUATION_RUN.prior[1]!, evidence: "docs/run-2.json" }, EVALUATION_RUN.prior[2]!, EVALUATION_RUN.prior[3]!],
    }
    const problems = await evaluationRunProblems(OAUTH_PINS, { root, committed: async () => { throw new Error("no reservation check may run") } }, bad)
    expect(problems).toEqual([
      `EVALUATION_RUN names its own reservation \`ablation/evidence/elsewhere.reservation\`, which is not \`${EVALUATION_RUN.reservation}\``,
      "EVALUATION_RUN.prior names run 2's evidence `docs/run-2.json`, which is not a file in ablation/evidence",
    ])
    const gapped = { ...EVALUATION_RUN, prior: [EVALUATION_RUN.prior[0]!, EVALUATION_RUN.prior[2]!, EVALUATION_RUN.prior[1]!, EVALUATION_RUN.prior[3]!] }
    expect(evaluationIdentityProblems(gapped)).toEqual(["EVALUATION_RUN.prior lists runs [1, 3, 2, 4], not exactly runs 1 to 4 before run 5: a gap, a duplicate, a reused run or an extra entry"])
    expect(evaluationIdentityProblems({ ...EVALUATION_RUN, pins: ["openai/gpt-6-sol", "openai/gpt-6-sol"] })).toEqual([
      'EVALUATION_RUN.pins ["openai/gpt-6-sol","openai/gpt-6-sol"] is not a non-empty list of distinct `provider/model` pins',
    ])
  })

  test("the authorized pins with no reservation anywhere pass", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    expect(await evaluationRunProblems(OAUTH_PINS, { root, committed: notCommitted })).toEqual([])
  })

  test("any other pin list refuses: another order, another model, one missing, one extra", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    for (const pins of [
      [OAUTH_PINS[1]!, OAUTH_PINS[0]!, OAUTH_PINS[2]!],
      ["openai/gpt-5", OAUTH_PINS[1]!, OAUTH_PINS[2]!],
      OAUTH_PINS.slice(0, 2),
      [...OAUTH_PINS, "openai/gpt-5"],
      [],
    ]) {
      const problems = await evaluationRunProblems(pins, { root, committed: notCommitted })
      expect(problems, pins.join(",")).toHaveLength(1)
      expect(problems[0]).toContain(`is not the roster gate 4 authorizes, in this order: ${OAUTH_PINS.join(", ")}`)
    }
  })

  test("a reservation on disk or at HEAD refuses, and an unestablished HEAD refuses", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    await mkdir(dirname(reservationOf(root)), { recursive: true })
    await writeFile(reservationOf(root), "{}\n")
    expect((await evaluationRunProblems(OAUTH_PINS, { root, committed: notCommitted })).join("\n")).toContain(
      `the reservation \`${EVALUATION_RUN.reservation}\` already exists: gate 4's one authorized evaluation (run 5) was already used`,
    )
    const empty = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    expect((await evaluationRunProblems(OAUTH_PINS, { root: empty, committed: async () => true })).join("\n")).toContain("is committed at HEAD")
    const thrown = await evaluationRunProblems(OAUTH_PINS, {
      root: empty,
      committed: async () => {
        throw new Error("git ls-tree exited 128")
      },
    })
    expect(thrown.join("\n")).toContain("whether the reservation")
    expect(thrown.join("\n")).toContain("could not be established: git ls-tree exited 128")
  })

  test("an earlier run's reservation or evidence missing from HEAD refuses, by run and file", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    const [prior] = EVALUATION_RUN.prior
    for (const missing of [prior!.reservation, prior!.evidence]) {
      const problems = await evaluationRunProblems(OAUTH_PINS, { root, committed: async (relative) => relative !== missing && (await priorRunsOnly(relative)) })
      expect(problems, missing).toHaveLength(1)
      expect(problems[0]).toContain(`run 1's ${missing === prior!.reservation ? "reservation" : "evidence"} \`${missing}\` is not committed at HEAD`)
    }
  })

  test("the shipped repository holds run 1's files at HEAD", async () => {
    for (const prior of EVALUATION_RUN.prior) {
      for (const path of [prior.reservation, prior.evidence]) expect(existsSync(join(REPO_ROOT, path)), path).toBe(true)
    }
  })

  test("reserveEvaluationRun creates the reservation exclusively and refuses a second", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-evaluation-run-"))
    const reservation: EvaluationReservation = { run: 5, story: "2-8d", createdAt: "2026-10-02T00:00:00.000Z", gateTableBlob: "abc", pins: OAUTH_PINS, out: "/o" }
    const first = await reserveEvaluationRun(root, reservation)
    expect(first).toEqual({ ok: true, path: reservationOf(root) })
    expect(JSON.parse(await readFile(reservationOf(root), "utf8"))).toEqual(reservation)
    const second = await reserveEvaluationRun(root, { ...reservation, out: "/other" })
    expect(second.ok).toBe(false)
    expect(second.ok ? "" : second.why).toContain("another invocation reserved gate 4's one authorized evaluation first")
    expect(JSON.parse(await readFile(reservationOf(root), "utf8"))).toEqual(reservation)
  })

  test("a run past stage 1 reserves before the host starts; a second run into a fresh --out is refused at stage 1 and starts no host", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "shared-reservation-root")
    const host = oauthHost()
    let reservedAtSpawn = false
    const startHost = host.startHost
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root, committed: notCommitted },
      startHost: async (asked) => {
        reservedAtSpawn = existsSync(reservationOf(root))
        return startHost(asked)
      },
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(reservedAtSpawn).toBe(true)
    expect(result.text).toContain(`reserved gate 4's evaluation run 5: ${EVALUATION_RUN.reservation} (never removed)`)
    const recorded = JSON.parse(await readFile(reservationOf(root), "utf8")) as EvaluationReservation
    expect(recorded).toMatchObject({ run: 5, story: "2-8d", gateTableBlob: GATES_BLOB, pins: OAUTH_PINS, out: env.out })

    const again = await oauthSetup()
    const secondHost = oauthHost()
    const { overrides: secondOverrides } = oauthOverrides(again, secondHost, {
      gates: closedGates,
      protocolV2File: await frozenV2(again.parent),
      evaluationReservation: { root, committed: notCommitted },
    })
    const refused = await captured(() => main(oauthArgv(again.directory, again.out, again.dataDir, again.prepared), secondOverrides))
    expect(refused.code).toBe(1)
    expect(refused.text).toContain("authorized evaluation run failed")
    expect(refused.text).toContain("gate 4's one authorized evaluation (run 5) was already used")
    expect(secondHost.started).toEqual([])
    await nothingScheduled(again.out, again.scratchParent)
    expect(JSON.parse(await readFile(reservationOf(root), "utf8"))).toEqual(recorded)
  })

  test("pins in another order refuse at stage 1, reserve nothing and start no host", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const reordered = [OAUTH_PINS[1]!, OAUTH_PINS[0]!, OAUTH_PINS[2]!]
    const result = await captured(() => main(reorderedArgv(env, reordered), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`is not the roster gate 4 authorizes, in this order: ${OAUTH_PINS.join(", ")}`)
    expect(existsSync(reservationOf(root))).toBe(false)
    expect(host.started).toEqual([])
  })

  test("any other stage-1 failure reserves nothing, so the authorization is unused", async () => {
    const env = await oauthSetup()
    await fakeStore(env.dataDir, { session: 1 })
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, protocolV2File: await frozenV2(env.parent) })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("PASS  authorized evaluation run")
    expect(result.text).toContain("OAuth store failed")
    expect(existsSync(reservationOf(root))).toBe(false)
    expect(host.started).toEqual([])
  })

  test("run 3's provider order: the pin github-copilot/gpt-6-luna now takes its slot through github-copilot and stage 2 passes", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      // openai lists gpt-6-luna before github-copilot does; dedupe gives the model one slot (AD-4), and the pin names its provider.
      enumerate: async () => [
        candidate("openai", "gpt-6-sol"),
        candidate("anthropic", "claude-sonnet-5"),
        candidate("openai", "gpt-6-luna"),
        candidate("github-copilot", "gpt-6-luna"),
      ],
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.text).toContain("discovery-3: github-copilot/gpt-6-luna")
    expect(result.text).not.toContain("discovery-3: openai/gpt-6-luna")
    expect(result.text).not.toContain("REFUSED at stage 2")
    expect(result.text).toContain("stage 3 of 4")
  })

  test("the OAuth roster check refuses a pin whose slot another provider serves, naming both", () => {
    // An unpinned selection keeps the provider listed first, which is the slot run 3 ran on.
    const { roster, warnings } = selectRoster(
      [candidate("openai", "gpt-6-sol"), candidate("anthropic", "claude-sonnet-5"), candidate("openai", "gpt-6-luna"), candidate("github-copilot", "gpt-6-luna")],
      { slots: 3, providerConfigKey: "provider", lenses: ["security", "reliability"] },
    )
    const pins = OAUTH_PINS.map((entry) => ({ providerId: entry.split("/")[0]!, modelId: entry.split("/")[1]! }))
    expect(oauthRosterProblems(roster, warnings, pins)).toContain(
      "the pin github-copilot/gpt-6-luna fills slot discovery-3 through openai (openai/gpt-6-luna), not through github-copilot: one model offered by several providers holds one slot, and the OAuth route refuses a pin served by a provider it does not name",
    )
  })

  test("the api-key route neither checks nor makes the OAuth evaluation's reservation; it makes gate 9's", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides } = overridesFor(env, { gates: closedGates, evaluationReservation: { root, committed: notCommitted } })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.text).not.toContain("gate 4's authorized roster")
    expect(existsSync(reservationOf(root))).toBe(false)
    expect(existsSync(join(root, API_KEY_EVALUATION_RUN.reservation))).toBe(true)
  })
})

describe("gate 9's one authorized api-key evaluation: the run and the reservation", () => {
  const apiKeyReservationOf = (root: string) => join(root, API_KEY_EVALUATION_RUN.reservation)
  const nothing = async () => false

  test("the shipped constant passes, and its reservation is absent from this repository on disk and at HEAD", async () => {
    expect(apiKeyEvaluationIdentityProblems()).toEqual([])
    expect(existsSync(join(REPO_ROOT, API_KEY_EVALUATION_RUN.reservation))).toBe(false)
    expect(await git(REPO_ROOT, ["ls-tree", "--name-only", "HEAD", "--", API_KEY_EVALUATION_RUN.reservation])).toBe("")
  })

  test("the shipped table refuses on gate 9 at stage 1; the identity check passes and nothing is written", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides, host, meter } = overridesFor(env, { evaluationReservation: { root, committed: nothing } })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED: gate 9 (api-key evaluation spend authorization) is OPEN")
    expect(result.text).toContain("PASS  authorized evaluation run")
    expect(existsSync(root)).toBe(false)
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
  })

  test("gates closed, fresh: the reservation is written before stage 2 with the record in key order; a second run refuses at stage 1 and starts no host", async () => {
    const env = await setup()
    const root = join(env.parent, "shared-reservation-root")
    let reservedAtRelay = false
    const first = overridesFor(env, { gates: closedGates, evaluationReservation: { root, committed: nothing } })
    const startMeter = first.overrides.startMeter!
    const result = await captured(() =>
      main(argvFor(env.directory, env.out), {
        ...first.overrides,
        startMeter: (options) => {
          reservedAtRelay = existsSync(apiKeyReservationOf(root))
          return startMeter(options)
        },
      }),
    )
    expect(result.code, result.text).toBe(0)
    expect(reservedAtRelay).toBe(true)
    expect(result.text).toContain(`reserved gate 9's evaluation run 1: ${API_KEY_EVALUATION_RUN.reservation} (never removed)`)
    expect(result.text.indexOf("reserved gate 9's evaluation run 1")).toBeLessThan(result.text.indexOf("stage 2 of 4"))
    const bytes = await readFile(apiKeyReservationOf(root), "utf8")
    const recorded = JSON.parse(bytes) as ApiKeyEvaluationReservation
    expect(Object.keys(recorded)).toEqual(["run", "route", "createdAt", "gateTableBlob", "pins", "models", "providers", "out"])
    // The one provider, by its credential variable's NAME; the credential is nowhere in the record.
    expect(recorded.providers).toEqual([{ id: PROVIDER_ID, url: PROVIDER_URL, keyEnv: KEY_ENV, models: MODELS }])
    expect(bytes).not.toContain(KEY)
    expect(recorded).toMatchObject({ run: 1, route: "api-key", gateTableBlob: GATES_BLOB, pins: [PIN], models: MODELS, out: env.out })
    expect(Number.isNaN(Date.parse(recorded.createdAt))).toBe(false)
    expect(bytes).toBe(`${JSON.stringify(recorded, null, 2)}\n`)

    const again = await setup()
    const second = overridesFor(again, { gates: closedGates, evaluationReservation: { root, committed: nothing } })
    const refused = await captured(() => main(argvFor(again.directory, again.out), second.overrides))
    expect(refused.code).toBe(1)
    expect(refused.text).toContain("authorized evaluation run failed")
    expect(refused.text).toContain(
      `the reservation \`${API_KEY_EVALUATION_RUN.reservation}\` already exists: gate 9's one authorized evaluation (run 1) was already used, whether it succeeded, failed or was interrupted`,
    )
    expect(second.host.started).toEqual([])
    expect(second.meter.started).toEqual([])
    await nothingScheduled(again.out, again.scratchParent)
    expect(await readFile(apiKeyReservationOf(root), "utf8")).toBe(bytes)
  })

  test("a reservation committed at HEAD refuses at stage 1 and starts no host", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides, host } = overridesFor(env, {
      gates: closedGates,
      evaluationReservation: { root, committed: async (relative) => relative === API_KEY_EVALUATION_RUN.reservation },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(
      `the reservation \`${API_KEY_EVALUATION_RUN.reservation}\` is committed at HEAD: gate 9's one authorized evaluation (run 1) was already used`,
    )
    expect(existsSync(apiKeyReservationOf(root))).toBe(false)
    expect(host.started).toEqual([])
  })

  test("race: a reservation created between stage 1 and the write refuses at the reservation and starts no host", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides, host, meter } = overridesFor(env, {
      gates: closedGates,
      evaluationReservation: { root, committed: nothing },
      codeRevision: async () => {
        await mkdir(dirname(apiKeyReservationOf(root)), { recursive: true })
        await writeFile(apiKeyReservationOf(root), "another invocation\n")
        return known({ commit: "abc123", dirty: false })
      },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("PASS  authorized evaluation run")
    expect(result.text).toContain("REFUSED at stage 1 (evaluation reservation)")
    expect(result.text).toContain("another invocation reserved gate 9's one authorized evaluation first")
    expect(result.text).toContain("gate 9 authorizes one api-key evaluation")
    expect(await readFile(apiKeyReservationOf(root), "utf8")).toBe("another invocation\n")
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a bad identity lists every problem, naming API_KEY_EVALUATION_RUN, before any reservation state is read", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-api-key-run-"))
    let asked = 0
    const seam = { root, committed: async () => (asked++, false) }
    const bad = { run: 2, reservation: "ablation/evidence/elsewhere.reservation", prior: [{ run: 1, reservation: "x", evidence: "docs/1.json" }] }
    expect(await apiKeyEvaluationRunProblems(seam, bad)).toEqual([
      `API_KEY_EVALUATION_RUN names its own reservation \`ablation/evidence/elsewhere.reservation\`, which is not \`ablation/evidence/paired-api-key-evaluation-run-2.reservation\``,
      "API_KEY_EVALUATION_RUN.prior names run 1's reservation `x`, not `ablation/evidence/paired-api-key-evaluation-run-1.reservation`",
      "API_KEY_EVALUATION_RUN.prior names run 1's evidence `docs/1.json`, which is not a file in ablation/evidence",
    ])
    expect(await apiKeyEvaluationRunProblems(seam, { ...API_KEY_EVALUATION_RUN, run: 1.5 })).toEqual(["API_KEY_EVALUATION_RUN names run 1.5, which is not an integer"])
    expect(asked).toBe(0)
    // A well-formed later run checks every earlier run's files at HEAD.
    const later = { run: 2, reservation: "ablation/evidence/paired-api-key-evaluation-run-2.reservation", prior: [{ run: 1, reservation: API_KEY_EVALUATION_RUN.reservation, evidence: "ablation/evidence/paired-api-key-evaluation-run-1-2026-11-02.json" }] }
    expect(await apiKeyEvaluationRunProblems(seam, later)).toEqual([
      `run 1's reservation \`${API_KEY_EVALUATION_RUN.reservation}\` is not committed at HEAD: an earlier run must stay on record before run 2 is reserved`,
      "run 1's evidence `ablation/evidence/paired-api-key-evaluation-run-1-2026-11-02.json` is not committed at HEAD: an earlier run must stay on record before run 2 is reserved",
    ])
  })

  test("a bad identity fails the stage-1 check and reserves nothing", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides, host } = overridesFor(env, {
      gates: closedGates,
      evaluationReservation: { root, committed: nothing },
      apiKeyEvaluationRun: { ...API_KEY_EVALUATION_RUN, run: 0 },
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("API_KEY_EVALUATION_RUN names run 0: the run is an integer of at least 1")
    expect(existsSync(root)).toBe(false)
    expect(host.started).toEqual([])
  })

  test("reserveApiKeyEvaluationRun creates the reservation exclusively and refuses a second", async () => {
    const root = await mkdtemp(join(tmpdir(), "mad-api-key-run-"))
    const reservation: ApiKeyEvaluationReservation = {
      run: 1,
      route: "api-key",
      createdAt: "2026-10-21T00:00:00.000Z",
      gateTableBlob: "abc",
      pins: [PIN],
      models: MODELS,
      providers: [{ id: PROVIDER_ID, url: PROVIDER_URL, keyEnv: KEY_ENV, models: MODELS }],
      out: "/o",
    }
    expect(await reserveApiKeyEvaluationRun(root, reservation)).toEqual({ ok: true, path: apiKeyReservationOf(root) })
    expect(await readFile(apiKeyReservationOf(root), "utf8")).toBe(`${JSON.stringify(reservation, null, 2)}\n`)
    const second = await reserveApiKeyEvaluationRun(root, { ...reservation, out: "/other" })
    expect(second.ok ? "" : second.why).toBe(
      `the reservation \`${API_KEY_EVALUATION_RUN.reservation}\` already exists: another invocation reserved gate 9's one authorized evaluation first`,
    )
  })

  test("the shipped constant is frozen", () => {
    expect(Object.isFrozen(API_KEY_EVALUATION_RUN)).toBe(true)
    expect(Object.isFrozen(API_KEY_EVALUATION_RUN.prior)).toBe(true)
  })

  test("a host that refuses at stage 2 exits 1 and leaves the reservation with its record: the authorization is used", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const refusing = scriptedHost({ refuse: "the managed host refused (test)" })
    const { overrides } = overridesFor(env, { gates: closedGates, evaluationReservation: { root, committed: nothing }, startHost: refusing.startHost })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (managed host)")
    expect(refusing.started).toHaveLength(1)
    const recorded = JSON.parse(await readFile(apiKeyReservationOf(root), "utf8")) as ApiKeyEvaluationReservation
    expect(recorded).toMatchObject({ run: 1, route: "api-key", gateTableBlob: GATES_BLOB, models: MODELS, out: env.out })
  })

  test("the reservation holds no secret: neither the credential nor any form of it", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides } = overridesFor(env, { gates: closedGates, evaluationReservation: { root, committed: nothing } })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    const bytes = await readFile(apiKeyReservationOf(root), "utf8")
    for (const form of secretForms(KEY)) expect(bytes, form).not.toContain(form)
    expect(bytes).not.toContain(KEY)
  })

  test("a dirty revision with the gates closed refuses at stage 1 (code revision) and reserves nothing", async () => {
    const env = await setup()
    const root = join(env.parent, "reservation-root")
    const { overrides, host } = overridesFor(env, {
      gates: closedGates,
      evaluationReservation: { root, committed: nothing },
      codeRevision: async () => known({ commit: "abc123", dirty: true, entries: [{ status: " M", path: "scripts/paired.ts", blob: null }] }),
    })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 1 (code revision)")
    expect(existsSync(apiKeyReservationOf(root))).toBe(false)
    expect(host.started).toEqual([])
  })
})

describe("the code revision is read before the reservation is written (retro item 1)", () => {
  test("the OAuth route reads the revision while no reservation exists and before any host; the schedule seals what was read", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const events: string[] = []
    const startHost = host.startHost
    const read = known({ commit: "abc123", dirty: false, entries: [] })
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root, committed: priorRunsOnly },
      codeRevision: async () => {
        events.push(`revision read; reservation ${existsSync(join(root, EVALUATION_RUN.reservation)) ? "present" : "absent"}`)
        return read
      },
      startHost: async (asked) => {
        events.push("host started")
        return startHost(asked)
      },
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(events).toEqual(["revision read; reservation absent", "host started"])
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as PairedSchedule
    expect(schedule.codeRevision).toEqual(read)
  })

  test("the api-key route reads the revision before any host too", async () => {
    const env = await setup()
    const events: string[] = []
    const { overrides, host } = overridesFor(env, { gates: closedGates })
    const startHost = overrides.startHost!
    overrides.codeRevision = async () => {
      events.push("revision read")
      return known({ commit: "abc123", dirty: false, entries: [] })
    }
    overrides.startHost = async (asked) => {
      events.push("host started")
      return startHost(asked)
    }
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    expect(events).toEqual(["revision read", "host started"])
    expect(host.started).toHaveLength(1)
  })

  test("in a clean git repository with the real revision reader and reservation writer, stage 1 passes and the sealed schedule says `dirty: false` while the reservation is untracked there", async () => {
    const env = await oauthSetup()
    const { repo, gitIn, sh, head } = await cleanTempRepo(await tempDir())
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root: repo, committed: priorRunsOnly },
      codeRevision: () => codeRevisionFrom(gitIn),
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain(`code revision: ${head}, worktree clean`)
    expect(existsSync(join(repo, EVALUATION_RUN.reservation))).toBe(true)
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as PairedSchedule
    expect(schedule.codeRevision).toEqual(known({ commit: head, dirty: false, entries: [] }))
    expect(await sh("status", "--porcelain", "--untracked-files=all")).toContain(`?? ${EVALUATION_RUN.reservation}`)
    // Read now, after the reservation, the same revision is dirty: the order is what kept the sealed one clean and let stage 1 pass.
    expect(await codeRevisionFrom(gitIn)).toMatchObject({ kind: "known", value: { commit: head, dirty: true } })
  })
})

describe("an unknown code revision refuses at stage 1 (retro item 1, review loop 1)", () => {
  for (const [name, codeRevision] of [
    ["returned unknown", async () => unknownValue("`git rev-parse HEAD` exited 128: fatal: not a git repository")],
    [
      "a seam that throws",
      async () => {
        throw new Error("the bounded git did not return")
      },
    ],
  ] as const) {
    test(`the OAuth route, ${name}: exit 1 naming the reason; no reservation, no host, nothing scheduled`, async () => {
      const env = await oauthSetup()
      const root = join(env.parent, "reservation-root")
      const host = oauthHost()
      const { overrides } = oauthOverrides(env, host, {
        gates: closedGates,
        protocolV2File: await frozenV2(env.parent),
        evaluationReservation: { root, committed: priorRunsOnly },
        codeRevision,
      })
      const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("REFUSED at stage 1 (code revision).")
      expect(result.text).toContain(name === "a seam that throws" ? "the code revision could not be read: the bounded git did not return" : "fatal: not a git repository")
      expect(result.text).not.toContain("stage 2 of 4")
      expect(existsSync(join(root, EVALUATION_RUN.reservation))).toBe(false)
      expect(host.started).toEqual([])
      await nothingScheduled(env.out, env.scratchParent)
    })
  }

  test("the api-key route refuses an unknown revision the same way, before any host", async () => {
    const env = await setup()
    const { overrides, host } = overridesFor(env, { gates: closedGates, codeRevision: async () => unknownValue("git was unavailable") })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the code revision is unknown: git was unavailable")
    expect(host.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("SIGINT while the revision is read: the interruption's own refusal, exit 130, even when the read is unknown; no reservation or host", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const signals = fakeSignals()
    const exits: number[] = []
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root, committed: priorRunsOnly },
      signals: signals.source,
      exit: (code) => {
        exits.push(code)
      },
      codeRevision: async () => {
        signals.fire("SIGINT")
        return unknownValue("git was interrupted")
      },
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(130)
    expect(exits).toEqual([130])
    expect(result.text).toContain("REFUSED at stage 1 (offline checks).")
    expect(result.text).toContain("the preflight was interrupted")
    expect(result.text).not.toContain("stage 1 (code revision)")
    expect(existsSync(join(root, EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
  })

  test("stage 1 prints the revision it read, entries JSON-quoted, before the dirty refusal", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      codeRevision: async () => known({ commit: "abc123", dirty: true, entries: [{ status: "??", path: 'we"ird', blob: null }] }),
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    const printed = result.text.indexOf("code revision: abc123, worktree dirty (1 entry recorded)")
    expect(printed).toBeGreaterThan(-1)
    expect(printed).toBeLessThan(result.text.indexOf("REFUSED at stage 1 (code revision)."))
    expect(result.text).toContain(`"??" ${JSON.stringify('we"ird')}: no file`)
    expect(result.text).toContain(`uncommitted: ?? ${JSON.stringify('we"ird')}`)
  })
})

describe("a dirty code revision refuses at stage 1 on every route", () => {
  for (const [name, entry] of [
    ["an uncommitted edit to the attempt allowances", { status: " M", path: "ablation/governor.ts", blob: "a".repeat(40) }],
    ["an uncommitted edit to the measured host and payload pins", { status: " M", path: "ablation/managed-host.ts", blob: "b".repeat(40) }],
    ["an unrelated untracked file that is not ignored", { status: "??", path: "notes/scratch.txt", blob: "c".repeat(40) }],
  ] as const) {
    test(`the OAuth route, ${name}: exit 1 listing the entry; no reservation, no host, nothing scheduled`, async () => {
      const env = await oauthSetup()
      const root = join(env.parent, "reservation-root")
      const host = oauthHost()
      const { overrides } = oauthOverrides(env, host, {
        gates: closedGates,
        protocolV2File: await frozenV2(env.parent),
        evaluationReservation: { root, committed: priorRunsOnly },
        codeRevision: async () => known({ commit: "abc123", dirty: true, entries: [entry] }),
      })
      const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("REFUSED at stage 1 (code revision).")
      expect(result.text).toContain("the worktree differs from HEAD abc123 (1 entry recorded)")
      expect(result.text).toContain(`uncommitted: ${entry.status} ${JSON.stringify(entry.path)}`)
      expect(result.text).toContain(DIRTY_REVISION_NEXT_STEP)
      expect(result.text).not.toContain("stage 2 of 4")
      expect(existsSync(join(root, EVALUATION_RUN.reservation))).toBe(false)
      expect(host.started).toEqual([])
      await nothingScheduled(env.out, env.scratchParent)
    })

    test(`the api-key route, ${name}: the same refusal, before any host`, async () => {
      const env = await setup()
      const { overrides, host } = overridesFor(env, { gates: closedGates, codeRevision: async () => known({ commit: "abc123", dirty: true, entries: [entry] }) })
      const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("REFUSED at stage 1 (code revision).")
      expect(result.text).toContain("the worktree differs from HEAD abc123 (1 entry recorded)")
      expect(result.text).toContain(`uncommitted: ${entry.status} ${JSON.stringify(entry.path)}`)
      expect(result.text).toContain(DIRTY_REVISION_NEXT_STEP)
      expect(result.text).not.toContain("stage 2 of 4")
      expect(host.started).toEqual([])
      await nothingScheduled(env.out, env.scratchParent)
    })
  }

  test("several entries: the count is plural and the entries are listed in the order the revision records them", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const entries = [
      { status: " M", path: "ablation/governor.ts", blob: "a".repeat(40) },
      { status: " M", path: "ablation/managed-host.ts", blob: "b".repeat(40) },
      { status: "??", path: "notes/scratch.txt", blob: "c".repeat(40) },
    ]
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root, committed: priorRunsOnly },
      codeRevision: async () => known({ commit: "abc123", dirty: true, entries }),
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("the worktree differs from HEAD abc123 (3 entries recorded)")
    const at = entries.map((entry) => result.text.indexOf(`  - uncommitted: ${entry.status} ${JSON.stringify(entry.path)}`))
    for (const index of at) expect(index).toBeGreaterThan(-1)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
    expect(existsSync(join(root, EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
  })

  test("SIGINT while a dirty revision is read: the interruption's own refusal, exit 130; nothing reserved, scheduled or started", async () => {
    const env = await oauthSetup()
    const root = join(env.parent, "reservation-root")
    const host = oauthHost()
    const signals = fakeSignals()
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root, committed: priorRunsOnly },
      signals: signals.source,
      exit: () => {},
      codeRevision: async () => {
        signals.fire("SIGINT")
        return known({ commit: "abc123", dirty: true, entries: [{ status: " M", path: "ablation/governor.ts", blob: "a".repeat(40) }] })
      },
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(130)
    expect(result.text).not.toContain("stage 1 (code revision)")
    expect(existsSync(join(root, EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a clean git repository turned dirty by one untracked file refuses with the real revision reader, and the reservation is absent there", async () => {
    const env = await oauthSetup()
    const { repo, gitIn, head } = await cleanTempRepo(await tempDir())
    await writeFile(join(repo, "stray.txt"), "not committed\n")
    const host = oauthHost()
    const { overrides } = oauthOverrides(env, host, {
      gates: closedGates,
      protocolV2File: await frozenV2(env.parent),
      evaluationReservation: { root: repo, committed: priorRunsOnly },
      codeRevision: () => codeRevisionFrom(gitIn),
    })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`code revision: ${head}, worktree dirty (1 entry recorded)`)
    expect(result.text).toContain("REFUSED at stage 1 (code revision).")
    expect(result.text).toContain('uncommitted: ?? "stray.txt"')
    expect(existsSync(join(repo, EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })
})

// ---------------------------------------------------------------------------
// Epic-2 retro item 3 — both routes identify the measured host binary at stage 1,
// before the reservation; the OAuth route also holds the frozen protocol v2 to the
// hash the paired evaluation ran under.
// ---------------------------------------------------------------------------

describe("the OAuth route's measured host binary and frozen protocol hash (retro item 3)", () => {
  const WRONG_SHA = "f".repeat(64)

  /** Protocol v2 with one added line, frozen by its own hash rule: a valid v2 whose hash is not `EVALUATION_PROTOCOL.frozenHash`. */
  async function refrozenV2(dir: string): Promise<{ file: string; hash: string }> {
    const draft = await readFile(PROTOCOL_V2_FILE, "utf8")
    const pending = `${draft.replace(/^frozen_hash: .*$/m, "frozen_hash: PENDING")}\nA line added after the freeze.\n`
    const hash = `sha256:${new Bun.CryptoHasher("sha256").update(pending).digest("hex")}`
    const file = join(dir, "evaluation-protocol-v2.refrozen.md")
    await writeFile(file, pending.replace("frozen_hash: PENDING", `frozen_hash: ${hash}`), "utf8")
    return { file, hash }
  }

  /** A run with CLOSED gates whose stage 1 must refuse: no reservation, no host, nothing scheduled. */
  async function refusedAtStage1(extra: PairedOverrides) {
    const env = await oauthSetup()
    const host = oauthHost()
    const { overrides, clientCalls } = oauthOverrides(env, host, { gates: closedGates, ...extra })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 1 (offline checks).")
    expect(existsSync(join(env.parent, "reservation-root", EVALUATION_RUN.reservation))).toBe(false)
    expect(host.started).toEqual([])
    expect(clientCalls).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
    return result
  }

  test("the shipped protocol file carries the pinned hash, and the binary that matches is read only; with gate 4 OPEN nothing starts", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const binary = measuredBinary()
    const { overrides } = oauthOverrides(env, host, { hostBinary: binary })
    expect("protocolV2File" in overrides).toBe(false)
    expect("protocolHash" in overrides).toBe(false)
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(
      `PASS  frozen protocol\n        PROTOCOL-mad-evaluation-v2 v2 ${EVALUATION_PROTOCOL.frozenHash}, the hash the paired evaluation ran under (\`EVALUATION_PROTOCOL.frozenHash\`)`,
    )
    expect(result.text).toContain(`PASS  measured host binary\n        \`/stand-in/bin/opencode\` has sha256 ${MEASURED_HOST.sha256}, the measured build's; read only, not started`)
    expect(binary.reads).toEqual(["/stand-in/bin/opencode"])
    expect(host.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("with CLOSED gates, a matching binary and the pinned hash, the run reaches its reservation as before", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const binary = measuredBinary()
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, hostBinary: binary })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("PASS  measured host binary")
    expect(result.text).toContain(`reserved gate 4's evaluation run ${EVALUATION_RUN.run}`)
    expect(existsSync(join(env.parent, "reservation-root", EVALUATION_RUN.reservation))).toBe(true)
    expect(binary.reads).toEqual(["/stand-in/bin/opencode"])
  })

  test("stage 2 starts the host on the real path stage 1 identified, with the stage-1 seam's resolveBinary and hashFile", async () => {
    const env = await oauthSetup()
    const host = oauthHost()
    const binary = { ...measuredBinary("/stand-in/bin/opencode"), resolveBinary: async (input: string) => (input === "/stand-in/bin/opencode" ? "/stand-in/real/opencode" : input) }
    const { overrides } = oauthOverrides(env, host, { gates: closedGates, hostBinary: binary })
    const result = await captured(() => main(oauthArgv(env.directory, env.out, env.dataDir, env.prepared), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("PASS  measured host binary\n        `/stand-in/real/opencode` has sha256")
    expect(host.started).toHaveLength(1)
    expect(host.started[0]!.binary).toBe("/stand-in/real/opencode")
    expect(host.started[0]!.resolveBinary).toBe(binary.resolveBinary)
    expect(host.started[0]!.hashFile).toBe(binary.hashFile)
    expect("measured" in host.started[0]!).toBe(false)
  })

  test("a binary that is not the measured build fails `measured host binary` with identifyBinary's reason; no reservation, no host", async () => {
    const binary = measuredBinary("/stand-in/other/opencode", WRONG_SHA)
    const result = await refusedAtStage1({ hostBinary: binary })
    expect(result.text).toContain("FAIL  measured host binary")
    expect(result.text).toContain(`measured host binary failed: the host is not the measured build`)
    expect(result.text).toContain(`the binary \`/stand-in/other/opencode\` has sha256 ${WRONG_SHA}; the measured build's is ${MEASURED_HOST.sha256}`)
  })

  test("a missing binary and an unreadable one each fail `measured host binary` with identifyBinary's reason; no reservation, no host", async () => {
    for (const [name, hostBinary, expected] of [
      ["missing", { binary: "/stand-in/missing/opencode", resolveBinary: async () => Promise.reject(new Error("ENOENT: no such file or directory")) }, "ENOENT"],
      [
        "unreadable",
        { binary: "/stand-in/locked/opencode", resolveBinary: async (input: string) => input, hashFile: async () => Promise.reject(new Error("EACCES: permission denied")) },
        "EACCES",
      ],
    ] as const) {
      const result = await refusedAtStage1({ hostBinary })
      expect(result.text, name).toContain("FAIL  measured host binary")
      const reason = result.text.slice(result.text.indexOf("measured host binary failed:"))
      expect(reason.split("\n")[0], name).toContain(expected)
    }
  })

  test("a re-frozen v2 with another hash fails `frozen protocol`, giving the expected and actual hashes; no reservation, no host", async () => {
    const parent = await tempDir()
    const refrozen = await refrozenV2(parent)
    // A valid frozen v2, so the launcher's refusal is the hash comparison and not the freeze or version check.
    expect(await readFrozenProtocol(refrozen.file)).toEqual({ ok: true, id: "PROTOCOL-mad-evaluation-v2", version: 2, hash: refrozen.hash })
    expect(refrozen.hash).not.toBe(EVALUATION_PROTOCOL.frozenHash)
    const result = await refusedAtStage1({ protocolV2File: refrozen.file })
    expect(result.text).toContain("FAIL  frozen protocol")
    expect(result.text).toContain(
      `the frozen protocol v2 read has hash ${refrozen.hash}, and the paired evaluation ran under ${EVALUATION_PROTOCOL.frozenHash} ` +
        "(`EVALUATION_PROTOCOL.frozenHash`); a re-frozen v2 is not the protocol the paired evaluation ran under",
    )
  })

  test("an injected expected hash is named as injected, never credited to EVALUATION_PROTOCOL, on a pass and on a failure", async () => {
    const parent = await tempDir()
    const refrozen = await refrozenV2(parent)
    const passing = await refusedAtStage1({ protocolV2File: refrozen.file, protocolHash: refrozen.hash, hostBinary: measuredBinary("/stand-in/other/opencode", WRONG_SHA) })
    expect(passing.text).toContain(
      `PASS  frozen protocol\n        PROTOCOL-mad-evaluation-v2 v2 ${refrozen.hash}, the injected expected hash (not \`EVALUATION_PROTOCOL.frozenHash\`)`,
    )
    expect(passing.text).not.toContain("the hash the paired evaluation ran under")
    const other = `sha256:${"1".repeat(64)}`
    const failing = await refusedAtStage1({ protocolV2File: refrozen.file, protocolHash: other })
    expect(failing.text).toContain(
      `the frozen protocol v2 read has hash ${refrozen.hash}, and the injected expected hash is ${other} (not \`EVALUATION_PROTOCOL.frozenHash\`)`,
    )
    expect(failing.text).not.toContain("the paired evaluation ran under")
  })

  test("PROTOCOL_V2_FILE is the file EVALUATION_PROTOCOL names", () => {
    expect(PROTOCOL_V2_FILE).toBe(join(REPO_ROOT, EVALUATION_PROTOCOL.path))
  })

  test("the api-key route identifies the binary at stage 1, before any reservation, relay or host; its frozen protocol is not held to the v2 pin", async () => {
    // A binary that cannot be identified refuses at stage 1 and nothing is reserved, started or scheduled.
    const refused = await setup()
    const tripwire: BinaryIdentityOptions = {
      binary: "/tripwire/opencode",
      resolveBinary: async () => {
        throw new Error("no such binary")
      },
    }
    const blocked = overridesFor(refused, { gates: closedGates, hostBinary: tripwire })
    const blockedResult = await captured(() => main(argvFor(refused.directory, refused.out), blocked.overrides))
    expect(blockedResult.code).toBe(1)
    expect(blockedResult.text).toContain("FAIL  measured host binary")
    expect(blockedResult.text).toContain("the opencode binary could not be identified: no such binary")
    expect(blocked.host.started).toEqual([])
    expect(blocked.meter.started).toEqual([])
    expect(existsSync(join(dirname(refused.scratchParent), "reservation-root", API_KEY_EVALUATION_RUN.reservation))).toBe(false)
    await nothingScheduled(refused.out, refused.scratchParent)

    // A build that is not the measured one refuses the same way.
    const other = await setup()
    const wrong = overridesFor(other, { gates: closedGates, hostBinary: measuredBinary("/stand-in/other/opencode", WRONG_SHA) })
    const wrongResult = await captured(() => main(argvFor(other.directory, other.out), wrong.overrides))
    expect(wrongResult.code).toBe(1)
    expect(wrongResult.text).toContain("the host is not the measured build")
    expect(wrong.host.started).toEqual([])

    // The measured build passes, stage 2 spawns the resolved path stage 1 identified (not the path it was given), and the v2 pin is not consulted.
    const env = await setup()
    const binary = { ...measuredBinary("/stand-in/bin/opencode"), resolveBinary: async (input: string) => (input === "/stand-in/bin/opencode" ? "/stand-in/real/opencode" : input) }
    const { overrides, host } = overridesFor(env, { gates: closedGates, hostBinary: binary, protocolHash: `sha256:${"0".repeat(64)}` })
    const result = await captured(() => main(argvFor(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("PASS  measured host binary")
    expect(result.text).toContain("PASS  frozen protocol")
    expect(host.started.map((asked) => asked.binary)).toEqual(["/stand-in/real/opencode"])
  })
})

describe("paired blocks keep the tool's historical git", () => {
  test("productionTools selects inherit, even when the caller asks for read-only", async () => {
    const seen: { cmd: string[]; env: unknown }[] = []
    const refusing: SpawnBlame = (request) => {
      seen.push({ cmd: request.cmd, env: request.env })
      throw new Error("no such file or directory")
    }
    const wiring = productionTools({ worktree: "/repo", spawn: refusing, gitReadPolicy: "read-only" })!

    await wiring.tools.blame("src/pay.ts", 1, 1).then(
      () => undefined,
      () => undefined,
    )

    // No filter preflight, no policy argv, no policy environment.
    expect(seen).toEqual([{ cmd: ["git", "blame", "-L", "1,1", "--porcelain", "--", "src/pay.ts"], env: undefined }])
  })
})

// ---------------------------------------------------------------------------
// --design debate-variants: the three-arm schedule behind its own authority
// ---------------------------------------------------------------------------

describe("--design debate-variants", () => {
  /** A temporary frozen debate-variants protocol, and the pin that names it. */
  async function frozenVariantProtocol(version = 1): Promise<{ file: string; pin: typeof VARIANT_PROTOCOL }> {
    const dir = await tempDir()
    const pending = `---\nid: ${VARIANT_PROTOCOL_ID}\nstatus: frozen\nversion: ${version}\nfrozen_hash: PENDING\n---\n\n# test\n`
    const file = join(dir, "debate-variants-protocol.md")
    const hash = sha256(pending)
    await writeFile(file, pending.replace("frozen_hash: PENDING", `frozen_hash: ${hash}`))
    return { file, pin: { ...VARIANT_PROTOCOL, version, frozenHash: hash } }
  }
  const variantArgv = (env: { directory: string; out: string }, extra: string[] = []) => argvFor(env.directory, env.out, ["--design", "debate-variants", ...extra])
  const reservationFile = (env: { scratchParent: string }) => join(dirname(env.scratchParent), "reservation-root", VARIANT_EVALUATION_RUN.reservation)

  test("with its gates closed and the pinned protocol, it seals the three-arm schedule, runs nine slots, reserves its own run, and eval-read reads it", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol()
    const { overrides, host, meter } = overridesFor(env, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: protocol.pin })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("phase debate-variants")
    expect(result.text).toContain("stage 4 of 4: createVariantSchedule, then runVariantBlocks")
    expect(result.text).toContain("all nine slots completed")
    expect(host.stops()).toBe(1)
    expect(meter.stops()).toBe(1)
    // Version 1 defines no rate-limit re-sends, so the relay is started without them.
    expect(meter.started).toEqual([{ upstream: PROVIDER_URL, credential: KEY }])
    expect(result.text).toContain(`rate limits: an HTTP 429 settles unknown and halts (${VARIANT_PROTOCOL_ID} v1 defines no re-sends)`)
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as VariantSchedule
    expect(schedule).toMatchObject({ scheduleVersion: 2, design: "debate-variants" })
    expect(schedule.protocol).toEqual({ id: VARIANT_PROTOCOL_ID, version: 1, hash: protocol.pin.frozenHash! })
    expect(schedule.config.gates).toBe(variantGatesIdentity(GATES_BLOB, closedGates))
    expect(String(schedule.config.gates)).toContain("; phase debate-variants; route api-key; ")
    const reservation = JSON.parse(await readFile(reservationFile(env), "utf8"))
    expect(reservation).toMatchObject({
      run: 4,
      design: "debate-variants",
      route: "api-key",
      gateTableBlob: GATES_BLOB,
      protocol: { id: VARIANT_PROTOCOL_ID, version: 1, hash: protocol.pin.frozenHash },
      pins: [PIN],
      models: MODELS,
      out: env.out,
    })
    // Gate 9's reservation is never made by this design.
    expect(existsSync(join(dirname(env.scratchParent), "reservation-root", API_KEY_EVALUATION_RUN.reservation))).toBe(false)
    const read = await captured(() => evalReadMain(["bun", "eval-read", "--bundle", env.out]))
    expect(read.text).toContain("MAD debate-variants report")
  })

  test("with --provider-id groups the relay gets a named route per provider under D9's policy, and the reservation and sealed schedule record each provider", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(2)
    const { overrides, host, meter } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      env: NAMED_ENV,
      enumerate: namedCandidates,
    })
    const result = await captured(() => main(namedArgv(env.directory, env.out, namedProviderFlags(), ["--design", "debate-variants"]), overrides))
    expect(result.code, result.text).toBe(0)
    expect(meter.started).toEqual([
      {
        upstreams: [
          { id: "router", url: ROUTER_URL, credential: ROUTER_KEY },
          { id: "google", url: GOOGLE_URL, credential: GOOGLE_KEY },
        ],
        rateLimitRetry: PROTOCOL_V2_RATE_LIMIT_RETRY,
      },
    ])
    expect(host.started.map((asked) => apiKeyOptions(asked).blocks?.map((block) => block.baseURL))).toEqual([[`${RELAY_URL}/p/router`, `${RELAY_URL}/p/google`]])
    const records = [
      { id: "router", url: ROUTER_URL, keyEnv: ROUTER_KEY_ENV, models: ROUTER_MODELS },
      { id: "google", url: GOOGLE_URL, keyEnv: GOOGLE_KEY_ENV, models: GOOGLE_MODELS },
    ]
    const reservation = await readFile(reservationFile(env), "utf8")
    expect(JSON.parse(reservation)).toMatchObject({ run: VARIANT_EVALUATION_RUN.run, pins: [NAMED_PIN], models: [...ROUTER_MODELS, ...GOOGLE_MODELS], providers: records })
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as VariantSchedule
    expect(schedule.config.providers).toEqual(records)
    for (const text of [result.text, reservation, JSON.stringify(schedule)]) {
      expect(text).not.toContain(ROUTER_KEY)
      expect(text).not.toContain(GOOGLE_KEY)
    }
  })

  test("with a pinned version 2 protocol the relay re-sends pre-body 429s under D9's policy, the runner's journal accepts them, and eval-read counts them", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(2)
    const { overrides, meter } = overridesFor(env, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: protocol.pin })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(meter.started).toEqual([{ upstream: PROVIDER_URL, credential: KEY, rateLimitRetry: PROTOCOL_V2_RATE_LIMIT_RETRY }])
    expect(result.text).toContain(`rate limits: a pre-body HTTP 429 is a known zero, re-sent to the same model at most three times; a 429 to the third re-send settles unknown and halts (${VARIANT_PROTOCOL_ID} v2, D9)`)
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as VariantSchedule
    expect(schedule.protocol).toEqual({ id: VARIANT_PROTOCOL_ID, version: 2, hash: protocol.pin.frozenHash! })
    const read = await captured(() => evalReadMain(["bun", "eval-read", "--bundle", env.out]))
    expect(read.text).toContain("  rate limits: rate-limited requests and their re-sends counted from the replayed journal (protocol D9)")
    expect(read.text).toContain("    rate limits rate-limited 0, re-sent 0, re-sends not issued 0")
  })

  test("with a pinned version 3 protocol the relay gets v3's re-sends and additive usage reading, and every phase backend the 2,100 s turn deadline", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(3)
    const fake = scripted()
    const deadlines: (number | undefined)[] = []
    const { overrides, meter } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      backendFor: undefined,
      createBackend: (options) => {
        deadlines.push(options.timeoutMs)
        return fake.backendFor({} as PairedPhaseContext, options.lateUsage!)
      },
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(meter.started).toEqual([{ upstream: PROVIDER_URL, credential: KEY, rateLimitRetry: PROTOCOL_V3_RESEND, usageReading: "additive" }])
    expect(result.text).toContain(`provider errors: a pre-body HTTP 408/409/425/429/500/502/503/504/520/521/522/523/524/529 is a known zero`)
    expect(result.text).toContain(`turn deadline 2100 s (${VARIANT_PROTOCOL_ID} v3, D9)`)
    expect(deadlines.length).toBeGreaterThan(0)
    expect(new Set(deadlines)).toEqual(new Set([2_100_000]))
  })

  test("when the relay stops, the report names each zero-settled request's own status and each chain's end", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(3)
    const relayed = scriptedMeter([
      { at: 0, session: "s1", path: "/chat/completions", outcome: "forwarded", step: 1, status: 503, waitPlannedMs: 10_000, waitedMs: 10_000, waitOutcome: "completed" },
      { at: 1, session: "s1", path: "/chat/completions", outcome: "forwarded", step: 2, retryOf: 1, status: 529, chainEnd: "named wait over the cap" },
    ])
    const { overrides } = overridesFor(env, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: protocol.pin, startMeter: relayed.startMeter })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("rate-limited step 1 (session s1): HTTP 503 settled zero; wait planned 10000 ms, completed after 10000 ms")
    expect(result.text).toContain("re-sent step 1 as step 2 (session s1): HTTP 529")
    expect(result.text).toContain("chain ended at step 2 (session s1): HTTP 529 settled zero, not re-sent (named wait over the cap)")
    // The relay's events are written to the bundle root, exactly as the relay holds them.
    const written = (await readFile(join(env.out, RELAY_EVENTS_FILE), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as RelayEvent)
    expect(written).toEqual(relayed.startMeter({} as RequestMeterOptions).events())
    expect(result.text).toContain(`Relay events written: ${join(env.out, RELAY_EVENTS_FILE)} (2)`)
  })

  test("SIGTERM during a stage-4 backend turn aborts the debate-variants run through the runner's signal, stops the managed host and the relay once each, keeps the relay's events and the start marker, and removes the handlers", async () => {
    // Test doubles only, as the routing case above: no OS signal, real host or provider is involved.
    const env = await setup()
    const protocol = await frozenVariantProtocol(3)
    const signals = fakeSignals()
    const exits: number[] = []
    let fired = false
    const backend = scripted(() => {
      if (!fired) {
        fired = true
        signals.fire("SIGTERM")
      }
    })
    const host = scriptedHost()
    const relayed = scriptedMeter(INTERRUPTED_RELAY_EVENTS)
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      signals: signals.source,
      startHost: host.startHost,
      startMeter: relayed.startMeter,
      exit: (code) => {
        exits.push(code)
      },
      backendFor: (context, lateUsage) => backend.backendFor(context, lateUsage),
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(1)
    expect(exits).toEqual([])
    expect(result.text).toContain("stage 4 of 4: createVariantSchedule, then runVariantBlocks")
    expect(result.text).toContain("INTERRUPTED — aborting the run through its signal")
    // The runner returned its normal incomplete result: the cancellation completed, not a stage-4 exception.
    expect(result.text).toContain("The run is INCOMPLETE (`complete: false`)")
    expect(result.text).not.toContain("INCOMPLETE — stage 4 threw")
    expect(backend.calls.some((call) => call.block > 1)).toBe(false)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(true)
    expect(host.stops()).toBe(1)
    expect(result.text).toContain("Managed host stopped: process 777")
    expect(relayed.stops()).toBe(1)
    expect(await relayEventsWritten(env.out)).toEqual(INTERRUPTED_RELAY_EVENTS)
    expect(result.text).toContain(`Relay events written: ${join(env.out, RELAY_EVENTS_FILE)} (${INTERRUPTED_RELAY_EVENTS.length})`)
    expect(signals.count()).toBe(0)
  })

  test("under version 2 every phase backend keeps the adapter's own turn deadline", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(2)
    const fake = scripted()
    const deadlines: (number | undefined)[] = []
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      backendFor: undefined,
      createBackend: (options) => {
        deadlines.push(options.timeoutMs)
        return fake.backendFor({} as PairedPhaseContext, options.lateUsage!)
      },
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(deadlines.length).toBeGreaterThan(0)
    expect(new Set(deadlines)).toEqual(new Set([undefined]))
  })

  test("under version 2, through the production phase factory and the real relay (scripted upstream), one pre-body 429 is re-sent and eval-read counts it", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol(2)
    // The real relay, started with the launcher's own options; only the upstream and the wait are scripted.
    const answers: number[] = []
    const relays: { options: RequestMeterOptions; meter: RequestMeter }[] = []
    const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107 }
    const startMeter = (options: RequestMeterOptions): RequestMeter => {
      const meter = startRequestMeter({
        ...options,
        fetch: async () => {
          answers.push(answers.length === 0 ? 429 : 200)
          if (answers.length === 1) return Response.json({ error: { message: "rate-limited upstream" } }, { status: 429 })
          return new Response(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } })
        },
        ...(options.rateLimitRetry === undefined ? {} : { rateLimitRetry: { ...options.rateLimitRetry, sleep: async () => undefined } }),
      })
      relays.push({ options, meter })
      return meter
    }
    const built: OpencodeBackendOptions[] = []
    const fake = scripted()
    let claimed = false
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      startMeter,
      createBackend: (options) => {
        built.push(options)
        const inner = fake.backendFor({} as PairedPhaseContext, options.lateUsage!)
        return {
          ...inner,
          async runTurn<T>(slot: string, instructions: string, input: string, schema: ZodType<T>, signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
            // As the real backend does, the first prefix turn's request goes through the relay on its own session.
            if (!claimed && options.executionIdPrefix === "block-1-prefix/" && admitted !== undefined && options.meter !== undefined) {
              claimed = true
              const session = options.meter.open("ses-v2", admitted)
              const relay = relays[0]!.meter
              const response = await fetch(`${relay.baseURL}/chat/completions`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${relay.hostKey}`, "x-session-affinity": "ses-v2", "X-Session-Id": "ses-v2" },
                body: JSON.stringify({ model: "m", stream: true, stream_options: { include_usage: true }, messages: [] }),
              })
              await response.text()
              const metered = await session.close()
              const envelope = await inner.runTurn(slot, instructions, input, schema, signal)
              if (!envelope.ok || metered.kind !== "usage") throw new Error("the metered turn did not read")
              return { ...envelope, tokens: metered.tokens }
            }
            return inner.runTurn(slot, instructions, input, schema, signal)
          },
        }
      },
    })
    delete overrides.backendFor
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(relays.map((relay) => relay.options.rateLimitRetry)).toEqual([PROTOCOL_V2_RATE_LIMIT_RETRY])
    // Every phase's backend was handed the one relay the launcher started.
    expect(built.length).toBeGreaterThan(0)
    for (const options of built) expect(options.meter).toBe(relays[0]!.meter)
    expect(claimed).toBe(true)
    expect(answers).toEqual([429, 200])
    expect(result.text).toContain("re-sent step 1 as step 2")
    const read = await captured(() => evalReadMain(["bun", "eval-read", "--bundle", env.out]))
    const block1 = read.text.slice(read.text.indexOf("Block 1"), read.text.indexOf("Block 2"))
    expect(block1).toMatch(/shared prefix [^\n]*\n    attempts [^\n]*\n    rate limits rate-limited 1, re-sent 1, re-sends not issued 0\n/)
  })

  test("with the shipped table and the committed protocol (fakes only, a temporary reservation root), the pinned v3 and run 4's two-provider roster pass and gate 14 refuses at stage 1: runs 1 to 4 used their authorizations", async () => {
    const env = await setup()
    const real = join(REPO_ROOT, VARIANT_EVALUATION_RUN.reservation)
    const before = existsSync(real) ? await readFile(real, "utf8") : null
    // The roster run 4 ran on, as --provider-id groups whose ids are not the host's built-in providers'
    // (`google` is one, which the measured host refuses at stage 2); the credentials are markers, not keys.
    const routerModels = ["nvidia/nemotron-3.5-super-vl:free", "baidu/ernie-5.5-flash-preview:free"]
    const googleModels = ["gemini-3.5-flash-lite"]
    const flags = [
      "--provider-id", "router", "--provider-url", ROUTER_URL, "--provider-key-env", "OPENROUTER_API_KEY",
      ...routerModels.flatMap((model) => ["--provider-model", model]),
      "--provider-id", "gemini-api", "--provider-url", GOOGLE_URL, "--provider-key-env", "GEMINI_API_KEY",
      ...googleModels.flatMap((model) => ["--provider-model", model]),
    ]
    const argv = namedArgv(env.directory, env.out, flags, ["--design", "debate-variants"]).map((arg) => (arg === NAMED_PIN ? "router/nvidia/nemotron-3.5-super-vl:free" : arg))
    const { overrides, host, meter } = overridesFor(env, {
      env: { OPENROUTER_API_KEY: ROUTER_KEY, GEMINI_API_KEY: GOOGLE_KEY },
      enumerate: async () => [...routerModels.map((model) => candidate("router", model)), ...googleModels.map((model) => candidate("gemini-api", model))],
    })
    const result = await captured(() => main(argv, overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`PASS  frozen protocol`)
    expect(result.text).toContain(`${VARIANT_PROTOCOL.id} v${VARIANT_PROTOCOL.version} ${VARIANT_PROTOCOL.frozenHash}, the protocol \`VARIANT_PROTOCOL\` pins`)
    expect(result.text).toContain("PASS  managed host provider block")
    expect(result.text).toContain("REFUSED: gate 14 (debate-variants evaluation spend authorization) is OPEN")
    expect(existsSync(reservationFile(env))).toBe(false)
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
    // The repository's own reservation is left as it was.
    expect(existsSync(real) ? await readFile(real, "utf8") : null).toBe(before)
  })

  test("gate 9 closed does not stand in for gate 14, and an OPEN shared engineering gate blocks it", async () => {
    const protocol = await frozenVariantProtocol()
    for (const [table, reason] of [
      [closedGates.map((gate) => (gate.number === 14 ? { ...gate, status: "OPEN" as const, evidence: undefined } : gate)), "gate 14 (debate-variants evaluation spend authorization) is OPEN"],
      [closedGates.map((gate) => (gate.number === 5 ? { ...gate, status: "OPEN" as const, evidence: undefined } : gate)), "gate 5 (worktree identity) is OPEN"],
    ] as const) {
      const env = await setup()
      const { overrides, host } = overridesFor(env, { gates: table, variantProtocolFile: protocol.file, variantProtocol: protocol.pin })
      const result = await captured(() => main(variantArgv(env), overrides))
      expect(result.code, reason).toBe(1)
      expect(result.text).toContain(`REFUSED: ${reason}`)
      expect(host.started).toEqual([])
      expect(existsSync(reservationFile(env))).toBe(false)
    }
  })

  test("run 4 refuses at stage 1, before any reservation, host or relay, unless runs 1 to 3's reservations and evidence are all committed at HEAD", async () => {
    const protocol = await frozenVariantProtocol()
    expect(VARIANT_EVALUATION_RUN).toMatchObject({ run: 4, prior: [{ run: 1 }, { run: 2 }, { run: 3 }] })
    // The identity rules accept run 4 as shipped; only the reservation state refuses it here.
    expect(variantEvaluationIdentityProblems()).toEqual([])
    const files = VARIANT_EVALUATION_RUN.prior.flatMap((prior) => [
      { run: prior.run, what: "reservation" as const, path: prior.reservation },
      { run: prior.run, what: "evidence" as const, path: prior.evidence },
    ])
    for (const missing of files) {
      const env = await setup()
      const committed = async (relative: string) => files.some((file) => file !== missing && file.path === relative)
      const { overrides, host, meter } = overridesFor(env, {
        gates: closedGates,
        variantProtocolFile: protocol.file,
        variantProtocol: protocol.pin,
        evaluationReservation: { root: join(dirname(env.scratchParent), "reservation-root"), committed },
      })
      const result = await captured(() => main(variantArgv(env), overrides))
      expect(result.code, missing.path).toBe(1)
      expect(result.text).toContain(`run ${missing.run}'s ${missing.what} \`${missing.path}\` is not committed at HEAD: an earlier run must stay on record before run 4 is reserved`)
      expect(existsSync(reservationFile(env))).toBe(false)
      expect(host.started).toEqual([])
      expect(meter.started).toEqual([])
    }
  })

  test("its own used reservation refuses at stage 1; gate 9's used reservation does not", async () => {
    const protocol = await frozenVariantProtocol()
    const env = await setup()
    await mkdir(dirname(reservationFile(env)), { recursive: true })
    await writeFile(reservationFile(env), "{}")
    const { overrides, host } = overridesFor(env, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: protocol.pin })
    const used = await captured(() => main(variantArgv(env), overrides))
    expect(used.code).toBe(1)
    expect(used.text).toContain(`the reservation \`${VARIANT_EVALUATION_RUN.reservation}\` already exists: gate 14's one authorized evaluation (run 4) was already used`)
    expect(host.started).toEqual([])

    const other = await setup()
    const routingReservation = join(dirname(other.scratchParent), "reservation-root", API_KEY_EVALUATION_RUN.reservation)
    await mkdir(dirname(routingReservation), { recursive: true })
    await writeFile(routingReservation, "{}")
    const fine = overridesFor(other, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: protocol.pin })
    const result = await captured(() => main(variantArgv(other), fine.overrides))
    expect(result.code, result.text).toBe(0)
  })

  test("a protocol file changed after stage 1 is refused when the schedule would be sealed: nothing is published or run", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol()
    const { overrides, backend } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      beforeRecheck: async () => {
        const pending = `---\nid: ${VARIANT_PROTOCOL_ID}\nstatus: frozen\nversion: 1\nfrozen_hash: PENDING\n---\n\n# changed\n`
        await writeFile(protocol.file, pending.replace("frozen_hash: PENDING", `frozen_hash: ${sha256(pending)}`))
      },
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED by createVariantSchedule")
    expect(result.text).toContain("not the expected")
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(false)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(false)
    // No schedule claimed `--out`, so the relay's events are not written there, and no write is attempted.
    expect(existsSync(join(env.out, RELAY_EVENTS_FILE))).toBe(false)
    expect(result.text).not.toContain("Relay events written")
    expect(result.text).not.toContain("RELAY EVENTS NOT WRITTEN")
    expect(backend.calls).toEqual([])
  })

  test("a gate table changed or unreadable at the stage-3 recheck refuses; the sealed gate identity is stage 1's", async () => {
    const protocol = await frozenVariantProtocol()
    for (const later of [{ ok: true as const, blob: "f".repeat(40) }, { ok: false as const, why: "git broke" }]) {
      const env = await setup()
      let reads = 0
      const { overrides, host } = overridesFor(env, {
        gates: closedGates,
        variantProtocolFile: protocol.file,
        variantProtocol: protocol.pin,
        gateTable: async () => ((reads += 1), reads === 1 ? { ok: true, blob: GATES_BLOB } : later),
      })
      const result = await captured(() => main(variantArgv(env), overrides))
      expect(result.code).toBe(1)
      expect(result.text).toContain("stage 3")
      expect(result.text).toContain(later.ok ? `not stage 1's ${GATES_BLOB}` : "could not be confirmed at the recheck: git broke")
      expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(false)
      expect(host.stops()).toBe(1)
    }
    // A gate status changed in memory after stage 1 is not what gets sealed.
    const env = await setup()
    const gates = closedGates.map((gate) => ({ ...gate }))
    const { overrides } = overridesFor(env, {
      gates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      beforeRecheck: async () => {
        ;(gates[13] as { status: string }).status = "OPEN"
      },
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as VariantSchedule
    expect(schedule.config.gates).toBe(variantGatesIdentity(GATES_BLOB, closedGates))
    expect(String(schedule.config.gates)).toContain("gate 14 CLOSED")
  })

  test("a binary that is not the measured build refuses at stage 1: gate 14's reservation is not made and no relay or host starts", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol()
    const { overrides, host, meter } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      hostBinary: measuredBinary("/stand-in/other/opencode", "e".repeat(64)),
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("FAIL  measured host binary")
    expect(result.text).toContain("the host is not the measured build")
    expect(existsSync(reservationFile(env))).toBe(false)
    expect(host.started).toEqual([])
    expect(meter.started).toEqual([])
    await nothingScheduled(env.out, env.scratchParent)
  })

  test("a protocol file that is not the pinned one refuses at stage 1", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol()
    const other = { ...protocol.pin, frozenHash: `sha256:${"b".repeat(64)}` }
    const { overrides, host } = overridesFor(env, { gates: closedGates, variantProtocolFile: protocol.file, variantProtocol: other })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain(`the frozen protocol read has hash ${protocol.pin.frozenHash}, and the pin names ${other.frozenHash}`)
    expect(host.started).toEqual([])
    expect(existsSync(reservationFile(env))).toBe(false)
  })

  test("--design debate-variants with --provider-mode oauth, or an unknown design, is a flag refusal", () => {
    expect(parseFlags(["bun", "paired", "--live", "--design", "debate-variants", "--provider-mode", "oauth"]).problems).toContain(
      "--design debate-variants runs on the api-key route only; drop --provider-mode oauth.",
    )
    expect(parseFlags(["bun", "paired", "--live", "--design", "three"]).problems).toContain("--design is routing or debate-variants. It received `three`.")
    expect(parseFlags(argvFor("/a", "/b")).design).toBe("routing")
  })

  test("a schedule sealed under another protocol than stage 1 verified is refused before the runner", async () => {
    const env = await setup()
    const protocol = await frozenVariantProtocol()
    let ran = false
    const { overrides } = overridesFor(env, {
      gates: closedGates,
      variantProtocolFile: protocol.file,
      variantProtocol: protocol.pin,
      runner: {
        createVariantSchedule: async (input) => {
          const { createVariantSchedule } = await import("../ablation/variant-schedule.ts")
          const created = await createVariantSchedule(input)
          if (!created.ok) return created
          return { ...created, schedule: { ...created.schedule, protocol: { ...created.schedule.protocol, hash: `sha256:${"c".repeat(64)}` } } }
        },
        runVariantBlocks: async () => {
          ran = true
          throw new Error("must not run")
        },
      },
    })
    const result = await captured(() => main(variantArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("not the protocol stage 1 verified")
    expect(ran).toBe(false)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(false)
  })
})

describe("several providers on the api-key route: --provider-id groups", () => {
  const apiKeyReservationAt = (env: { scratchParent: string }) => join(dirname(env.scratchParent), "reservation-root", API_KEY_EVALUATION_RUN.reservation)

  test("each group is a provider: the relay routes to each with its own credential, the host gets one block per provider at its route, and the run completes", async () => {
    const env = await setup()
    const { overrides, host, meter } = overridesFor(env, { gates: closedGates, env: NAMED_ENV, enumerate: namedCandidates })
    const result = await captured(() => main(namedArgv(env.directory, env.out), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain(`provider \`router\` (${OPENAI_COMPATIBLE_NPM}) at ${ROUTER_URL}; credential from \`${ROUTER_KEY_ENV}\`; models ${ROUTER_MODELS.join(", ")}`)
    expect(result.text).toContain(`provider \`google\` (${OPENAI_COMPATIBLE_NPM}) at ${GOOGLE_URL}; credential from \`${GOOGLE_KEY_ENV}\`; models ${GOOGLE_MODELS.join(", ")}`)
    expect(result.text).toContain(`relay ${RELAY_URL}/p/router -> ${ROUTER_URL}`)
    expect(result.text).toContain(`relay ${RELAY_URL}/p/google -> ${GOOGLE_URL}`)
    expect(meter.started).toEqual([
      {
        upstreams: [
          { id: "router", url: ROUTER_URL, credential: ROUTER_KEY },
          { id: "google", url: GOOGLE_URL, credential: GOOGLE_KEY },
        ],
      },
    ])
    const asked = apiKeyOptions(host.started[0]!)
    expect(asked.block).toBeUndefined()
    expect(asked.credential).toBe(RELAY_HOST_KEY)
    expect(asked.blocks).toEqual([
      { id: "router", npm: OPENAI_COMPATIBLE_NPM, baseURL: `${RELAY_URL}/p/router`, apiKeyEnv: ROUTER_KEY_ENV, models: ROUTER_MODELS },
      { id: "google", npm: OPENAI_COMPATIBLE_NPM, baseURL: `${RELAY_URL}/p/google`, apiKeyEnv: GOOGLE_KEY_ENV, models: GOOGLE_MODELS },
    ])
    const records = [
      { id: "router", url: ROUTER_URL, keyEnv: ROUTER_KEY_ENV, models: ROUTER_MODELS },
      { id: "google", url: GOOGLE_URL, keyEnv: GOOGLE_KEY_ENV, models: GOOGLE_MODELS },
    ]
    const reservation = await readFile(apiKeyReservationAt(env), "utf8")
    expect(JSON.parse(reservation)).toMatchObject({ pins: [NAMED_PIN], models: [...ROUTER_MODELS, ...GOOGLE_MODELS], providers: records })
    const schedule = JSON.parse(await readFile(join(env.out, SCHEDULE_FILE), "utf8")) as { config: { providers?: unknown } }
    expect(schedule.config.providers).toEqual(records)
    for (const text of [result.text, reservation, JSON.stringify(schedule)]) {
      expect(text).not.toContain(ROUTER_KEY)
      expect(text).not.toContain(GOOGLE_KEY)
    }
  })

  test("the flags are refused when a group is incomplete, a --provider-* flag precedes the first group, a flag repeats in a group, or two groups share a key variable", () => {
    const problems = (flags: string[]) => parseFlags(namedArgv("/w", "/o", flags)).problems
    expect(problems(["--provider-url", ROUTER_URL, ...namedProviderFlags()])).toContain(
      "--provider-url comes before the first --provider-id. With --provider-id, each --provider-url, --provider-key-env and --provider-model belongs to the --provider-id before it.",
    )
    expect(problems(["--provider-id", "router", "--provider-key-env", ROUTER_KEY_ENV, "--provider-model", "m"])).toContain(
      "provider group 1 (`router`): --provider-url is required: the OpenAI-compatible endpoint this provider reaches.",
    )
    expect(problems(["--provider-id", "router", "--provider-url", ROUTER_URL, "--provider-model", "m"])).toContain(
      "provider group 1 (`router`): --provider-key-env is required: the NAME of the environment variable holding this provider's credential.",
    )
    expect(problems(["--provider-id", "router", "--provider-url", ROUTER_URL, "--provider-key-env", ROUTER_KEY_ENV])).toContain(
      "provider group 1 (`router`): --provider-model is required, once per model this provider offers.",
    )
    expect(problems([...namedProviderFlags(), "--provider-url", GOOGLE_URL])).toContain(
      "provider group 2 (`google`): --provider-url was given 2 times. Pass it once; MAD will not guess which value is in force.",
    )
    expect(problems(["--provider-id", "--provider-url", ROUTER_URL])).toContain("provider group 1: --provider-id needs a value. Nothing readable followed it.")
    const shared = namedProviderFlags().map((arg) => (arg === GOOGLE_KEY_ENV ? ROUTER_KEY_ENV : arg))
    expect(problems(shared)).toContain(
      `--provider-key-env \`${ROUTER_KEY_ENV}\` is given for providers \`router\` and \`google\`; each provider reads its own credential variable, so one key is never sent to two upstreams.`,
    )
    // Readable groups give one block per provider, in order; the one-provider form gives one block named after the pin.
    const parsed = parseFlags(namedArgv("/w", "/o"))
    expect(parsed.problems).toEqual([])
    expect(parsed.namedProviders).toBe(true)
    expect(parsed.providers?.map((block) => [block.id, block.baseURL, block.apiKeyEnv, block.models])).toEqual([
      ["router", ROUTER_URL, ROUTER_KEY_ENV, ROUTER_MODELS],
      ["google", GOOGLE_URL, GOOGLE_KEY_ENV, GOOGLE_MODELS],
    ])
    const single = parseFlags(argvFor("/w", "/o"))
    expect(single.namedProviders).toBe(false)
    expect(single.providers?.map((block) => block.id)).toEqual([PROVIDER_ID])
    // --provider-id belongs to the api-key route.
    expect(parseFlags(oauthArgv("/w", "/o", "/d", "/p", ["--provider-id", "router"])).problems).toContain(
      "--provider-id belongs to the api-key mode; --provider-mode oauth runs on opencode's own sign-ins and takes no credential. Drop it.",
    )
  })

  test("stage 1 refuses before any reservation, relay or host, naming variables and never a credential", async () => {
    const swapped = { [ROUTER_KEY_ENV]: GOOGLE_KEY, [GOOGLE_KEY_ENV]: ROUTER_KEY }
    const cases: [string, string[], Record<string, string>, string[]][] = [
      ["the pin's provider is no group", namedArgv("", "", namedProviderFlags()).map((arg) => (arg === NAMED_PIN ? "openai/gpt-x" : arg)), NAMED_ENV, [
        "the pin `openai/gpt-x` names provider `openai`, which no --provider-id names (`router`, `google`)",
      ]],
      ["the pin's model is not its group's", namedArgv("", "", namedProviderFlags(["baidu/ernie-test:free"], [...GOOGLE_MODELS, "nvidia/nemotron-test:free"])), NAMED_ENV, [
        "the pin `router/nvidia/nemotron-test:free` names a model no --provider-model configures (`baidu/ernie-test:free`)",
        "is also configured by provider `google`",
      ]],
      ["another provider configures the pin's model", namedArgv("", "", namedProviderFlags(ROUTER_MODELS, ["nemotron-test:free"])), NAMED_ENV, [
        "the pin `router/nvidia/nemotron-test:free` is also configured by provider `google` (`nemotron-test:free`)",
      ]],
      ["an id given twice", namedArgv("", "", namedProviderFlags().map((arg) => (arg === "google" ? "Router" : arg))), NAMED_ENV, ["the provider id `Router` is given twice"]],
      ["the variables swapped", namedArgv("", "", namedProviderFlags()), swapped, [
        `provider \`router\` reaches openrouter.ai, and its credential variable \`${ROUTER_KEY_ENV}\` does not hold an OpenRouter key (\`sk-or-\`)`,
        `the credential variable \`${GOOGLE_KEY_ENV}\` holds an OpenRouter key (\`sk-or-\`), and provider \`google\` would send it to generativelanguage.googleapis.com, not openrouter.ai`,
      ]],
      ["one credential under two variables", namedArgv("", "", namedProviderFlags()), { [ROUTER_KEY_ENV]: ROUTER_KEY, [GOOGLE_KEY_ENV]: `  ${ROUTER_KEY}`.trim() }, [
        `providers \`router\` and \`google\` read the same credential (from \`${ROUTER_KEY_ENV}\` and \`${GOOGLE_KEY_ENV}\`)`,
      ]],
      ["the second provider's variable unset", namedArgv("", "", namedProviderFlags()), { [ROUTER_KEY_ENV]: ROUTER_KEY }, [
        `the credential variable \`${GOOGLE_KEY_ENV}\` is not set in this environment, or is empty or blank`,
      ]],
    ]
    for (const [name, argv, variables, reasons] of cases) {
      const env = await setup()
      const { overrides, host, meter } = overridesFor(env, { gates: closedGates, env: variables, enumerate: namedCandidates })
      const withPaths = argv.map((arg, index) => (argv[index - 1] === "--directory" ? env.directory : argv[index - 1] === "--out" ? env.out : arg))
      const result = await captured(() => main(withPaths, overrides))
      expect(result.code, name).toBe(1)
      expect(result.text, name).toContain("FAIL  managed host provider block")
      for (const reason of reasons) expect(result.text, `${name}: ${reason}`).toContain(reason)
      expect(result.text, name).not.toContain(ROUTER_KEY)
      expect(result.text, name).not.toContain(GOOGLE_KEY)
      expect(existsSync(apiKeyReservationAt(env)), name).toBe(false)
      expect(host.started, name).toEqual([])
      expect(meter.started, name).toEqual([])
    }
  })

  test("credentialRouteProblems ties an OpenRouter key to openrouter.ai both ways and says nothing about other hosts", () => {
    const block = (baseURL: string): ProviderBlock => ({ id: "p", npm: OPENAI_COMPATIBLE_NPM, baseURL, apiKeyEnv: "K", models: ["m"] })
    expect(credentialRouteProblems(block(ROUTER_URL), ROUTER_KEY)).toEqual([])
    expect(credentialRouteProblems(block("https://eu.openrouter.ai/api/v1"), ROUTER_KEY)).toEqual([])
    expect(credentialRouteProblems(block(GOOGLE_URL), GOOGLE_KEY)).toEqual([])
    expect(credentialRouteProblems(block(PROVIDER_URL), KEY)).toEqual([])
    expect(credentialRouteProblems(block("https://openrouter.ai.example.com/v1"), ROUTER_KEY)).toEqual([
      "the credential variable `K` holds an OpenRouter key (`sk-or-`), and provider `p` would send it to openrouter.ai.example.com, not openrouter.ai",
    ])
    expect(credentialRouteProblems(block(PROVIDER_URL), ROUTER_KEY)).toEqual([
      "the credential variable `K` holds an OpenRouter key (`sk-or-`), and provider `p` would send it to 127.0.0.1, not openrouter.ai",
    ])
    expect(credentialRouteProblems(block(ROUTER_URL), GOOGLE_KEY)).toEqual([
      "provider `p` reaches openrouter.ai, and its credential variable `K` does not hold an OpenRouter key (`sk-or-`)",
    ])
  })
})

describe("--check: stages 1 to 3 against the real host and providers, nothing reserved, scheduled or billed", () => {
  const checkArgv = (env: { directory: string; out: string }, design: string[] = ["--design", "debate-variants"]) =>
    namedArgv(env.directory, env.out, namedProviderFlags(), design).map((arg) => (arg === "--live" ? "--check" : arg))
  /** A provider that lists every model it is configured with, for the key it is given, and records what it was asked. */
  const listing = (lists: Record<string, string[]>, keys: Record<string, string>) => {
    const asked: { url: string; authorization: string }[] = []
    const providerFetch = async (url: string, init: { headers: Record<string, string> }) => {
      asked.push({ url, authorization: init.headers.authorization! })
      const base = Object.keys(lists).find((prefix) => url.startsWith(prefix))!
      if (init.headers.authorization !== `Bearer ${keys[base]}`) return new Response("{}", { status: 401 })
      return Response.json({ data: lists[base]!.map((id) => ({ id })) })
    }
    return { asked, providerFetch }
  }
  const healthy = () =>
    listing(
      { [ROUTER_URL]: [...ROUTER_MODELS, "other/model:free"], [GOOGLE_URL]: GOOGLE_MODELS.map((model) => `models/${model}`) },
      { [ROUTER_URL]: ROUTER_KEY, [GOOGLE_URL]: GOOGLE_KEY },
    )

  test("the flag: alone it checks; with --live, with a value or twice it is refused; --live alone is unchanged", () => {
    expect(parseFlags(checkArgv({ directory: "/w", out: "/o" })).check).toBe(true)
    expect(parseFlags(namedArgv("/w", "/o")).check).toBe(false)
    expect(parseFlags([...checkArgv({ directory: "/w", out: "/o" }), "--live"]).problems).toContain(
      "--live and --check exclude each other: --check reserves nothing and runs no model session. Pass one.",
    )
    expect(parseFlags(checkArgv({ directory: "/w", out: "/o" }).map((arg) => (arg === "--check" ? "--check=yes" : arg))).problems).toContain(
      "--check takes no value; it received `--check=yes`.",
    )
    expect(parseFlags([...checkArgv({ directory: "/w", out: "/o" }), "--check"]).problems).toContain("--check was given 2 times. Pass it once.")
  })

  test("with gate 14 CLOSED (a table holding a new authorization), every stage passes, nothing is consulted as if closed, and nothing is reserved", async () => {
    const env = await setup()
    const provider = healthy()
    const reclosed = PAIRED_GATES.map((gate) => (gate.number === 14 ? { ...gate, status: "CLOSED" as const, evidence: "injected" } : gate))
    const { overrides, host } = overridesFor(env, { env: NAMED_ENV, enumerate: namedCandidates, providerFetch: provider.providerFetch, gates: reclosed })
    const result = await captured(() => main(checkArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).not.toContain("--check consults it as if closed")
    expect(result.text).toContain("check: no reservation is made; the run's authorization stays unused")
    expect(result.text).toContain("CHECK PASSED")
    expect(existsSync(join(dirname(env.scratchParent), "reservation-root", VARIANT_EVALUATION_RUN.reservation))).toBe(false)
    expect(host.stops()).toBe(1)
  })

  test("with the shipped table (gate 14 OPEN) and a reservation root holding no reservation, every stage passes, the relay routes each named provider under v3's rules, each provider is reached for its model list only, and nothing is reserved, scheduled or run", async () => {
    const env = await setup()
    const provider = healthy()
    // --check consults an OPEN authorization gate as if closed. The temporary reservation root models a run whose
    // reservation is unused; in the repository run 4's reservation is committed, and stage 1 refuses --check on it.
    expect(PAIRED_GATES.find((gate) => gate.number === 14)!.status).toBe("OPEN")
    const { overrides, host, meter, backend } = overridesFor(env, { env: NAMED_ENV, enumerate: namedCandidates, providerFetch: provider.providerFetch })
    const result = await captured(() => main(checkArgv(env), overrides))
    expect(result.code, result.text).toBe(0)
    expect(result.text).toContain("check: gate 14 (debate-variants evaluation spend authorization) is OPEN; --check consults it as if closed")
    expect(result.text).toContain("check: no reservation is made; the run's authorization stays unused")
    expect(result.text).toContain(`PASS  provider \`router\` at ${ROUTER_URL}/models accepts \`${ROUTER_KEY_ENV}\` and lists ${ROUTER_MODELS.join(", ")}`)
    expect(result.text).toContain(`PASS  provider \`google\` at ${GOOGLE_URL}/models accepts \`${GOOGLE_KEY_ENV}\` and lists ${GOOGLE_MODELS.join(", ")}`)
    expect(result.text).toContain("stage 3 of 4")
    expect(result.text).toContain("CHECK PASSED: stages 1 to 3 passed against the real host and providers. Nothing was reserved, scheduled or billed")
    expect(result.text).not.toContain("stage 4 of 4")
    expect(provider.asked).toEqual([
      { url: `${ROUTER_URL}/models`, authorization: `Bearer ${ROUTER_KEY}` },
      { url: `${GOOGLE_URL}/models`, authorization: `Bearer ${GOOGLE_KEY}` },
    ])
    expect(existsSync(join(dirname(env.scratchParent), "reservation-root", VARIANT_EVALUATION_RUN.reservation))).toBe(false)
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(false)
    expect(existsSync(join(env.out, START_MARKER_FILE))).toBe(false)
    expect(existsSync(join(env.out, RELAY_EVENTS_FILE))).toBe(false)
    expect(result.text).not.toContain("Relay events written")
    expect(result.text).not.toContain("RELAY EVENTS NOT WRITTEN")
    expect(host.started).toHaveLength(1)
    expect(host.stops()).toBe(1)
    // Stage 2 starts the relay as a live launch does: one route per --provider-id group, under the pinned v3's re-sends
    // and additive usage reading.
    expect(meter.started).toEqual([
      {
        upstreams: [
          { id: "router", url: ROUTER_URL, credential: ROUTER_KEY },
          { id: "google", url: GOOGLE_URL, credential: GOOGLE_KEY },
        ],
        rateLimitRetry: PROTOCOL_V3_RESEND,
        usageReading: "additive",
      },
    ])
    expect(meter.stops()).toBe(1)
    expect(backend.calls).toEqual([])
    for (const key of [ROUTER_KEY, GOOGLE_KEY]) expect(result.text).not.toContain(key)
  })

  test("a provider that refuses the key, does not list a model, answers no list or cannot be reached fails the check at stage 2, naming no credential", async () => {
    const cases: [string, Parameters<typeof providerReachability>[2], string][] = [
      ["a refused key", async () => new Response("{}", { status: 401 }), `provider \`router\`: ${ROUTER_URL}/models answered HTTP 401 with the credential from \`${ROUTER_KEY_ENV}\``],
      ["a missing model", async () => Response.json({ data: [{ id: "nvidia/nemotron-test:free" }] }), `provider \`router\` does not list \`baidu/ernie-test:free\` at ${ROUTER_URL}/models`],
      ["no list", async () => Response.json({ models: [] }), `provider \`router\`: ${ROUTER_URL}/models answered without a model list, so its models could not be checked`],
      ["unreachable", async () => { throw new Error(`connect failed with Bearer ${ROUTER_KEY}`) }, `provider \`router\`: ${ROUTER_URL}/models could not be read: connect failed with Bearer [REDACTED]`],
    ]
    const block = { id: "router", npm: OPENAI_COMPATIBLE_NPM, baseURL: ROUTER_URL, apiKeyEnv: ROUTER_KEY_ENV, models: ROUTER_MODELS }
    for (const [name, send, problem] of cases) {
      const reach = await providerReachability([block], [ROUTER_KEY], send)
      expect(reach.problems, name).toEqual([problem])
      expect(reach.lines, name).toEqual([])
      expect(JSON.stringify(reach), name).not.toContain(ROUTER_KEY)
    }
    // Through the launcher: refused at stage 2, before any schedule.
    const env = await setup()
    const { overrides } = overridesFor(env, { env: NAMED_ENV, enumerate: namedCandidates, providerFetch: async () => new Response("{}", { status: 401 }) })
    const result = await captured(() => main(checkArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED at stage 2 (provider reachability)")
    expect(result.text).not.toContain("CHECK PASSED")
    expect(existsSync(join(env.out, SCHEDULE_FILE))).toBe(false)
  })

  test("an OPEN engineering gate still refuses at stage 1: --check excuses authorization gates only", async () => {
    const env = await setup()
    const gates = PAIRED_GATES.map((gate) => (gate.number === 1 ? { ...gate, status: "OPEN" as const, evidence: undefined } : gate))
    const { overrides, host } = overridesFor(env, { gates, env: NAMED_ENV, enumerate: namedCandidates, providerFetch: healthy().providerFetch })
    const result = await captured(() => main(checkArgv(env), overrides))
    expect(result.code).toBe(1)
    expect(result.text).toContain("REFUSED: gate 1 (host request accounting) is OPEN")
    expect(result.text).not.toContain("REFUSED: gate 14")
    expect(host.started).toEqual([])
  })
})
