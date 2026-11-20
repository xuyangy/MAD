#!/usr/bin/env bun
/**
 * The zero-bill real-host probe of the relay's per-provider routing.
 *
 *   bun run provider-routing-probe --out /tmp/mad-routing-probe
 *
 * ## What it measures
 *
 * Whether, with two providers given as named relay upstreams (the
 * `--provider-id` groups of `bun run paired`), every physical request an
 * attempt makes reaches only the provider its slot names, with only that
 * provider's credential, and whether the usage MAD settles for it is the usage
 * that provider served. Each scenario runs the accounting probe's scenario
 * (`scripts/accounting-probe.ts`) against one of the two providers on a host
 * that is given both, and gets two verdicts, `HOLDS` or `FAILS`:
 *
 * - **accounting:** the accounting probe's own verdict on the scenario (one
 *   physical request per admitted call or admitted step, each settled with the
 *   figure its provider served);
 * - **routing:** every model request of the scenario reached its own provider's
 *   stub, carried that stub's own key and asked for that provider's model; the
 *   other provider's stub received no model request; and the relay routed every
 *   request it received to the scenario's provider.
 *
 * The two stubs serve figures from different bases (`usageBase`), so a request
 * settled with the other provider's figure FAILS the accounting verdict too.
 *
 * ## It bills nothing, by construction
 *
 * As the accounting probe: the host is `ablation/managed-host.ts`'s, isolated,
 * with HTTP(S)_PROXY at a local proxy that refuses and lists every attempt, and
 * its two providers are blocks at the relay's two routes, whose upstreams are
 * two local stubs on 127.0.0.1 with fixed dummy keys. No real provider, no real
 * credential. **Direct egress is not blocked**, and the evidence says so.
 *
 * ## Scope
 *
 * The relay runs without protocol v2's rate-limit re-sends (as the accounting
 * probe's does), so a 429 is the host's to retry and the relay's to refuse.
 * One discovery slot per scenario, one host per scenario, the measured build.
 *
 * ## Exit status
 *
 * 0 when every scenario ran and completed, every host stop was confirmed, and
 * every accounting and routing verdict HOLDS. A scenario that FAILS still
 * writes the evidence and exits 1; a deadline, a thrown error, an unconfirmed
 * host stop or an incomplete scenario exits 1 and writes none. `--out` must be
 * empty or absent.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startAccountingStub, startRefusingProxy, type AccountingStub, type StubRequest } from "../ablation/accounting-stub.ts"
import { OPENAI_COMPATIBLE_NPM, redactText, secretForms, type ProviderBlock } from "../ablation/managed-host.ts"
import { startRequestMeter } from "../ablation/request-meter.ts"
import {
  main as probeMain,
  runScenario,
  SCENARIOS,
  type HostIdentity,
  type ProbeBody,
  type ProbeContext,
  type ProbeHooks,
  type Scenario,
  type ScenarioRecord,
  type Verdict,
} from "./accounting-probe.ts"

export const ROUTING_EVIDENCE_KIND =
  "MEASURED RUNTIME CASES — the zero-bill real-host provider-routing probe: a real `opencode serve` given two providers, " +
  "each a block at its own relay route, whose upstreams are two local stubs"

export const ROUTING_EVIDENCE_FILE = "provider-routing.json"

/** One stand-in provider: its id, the variable its dummy key reaches the host's block by, the key, its model and its usage base. */
export interface ProbeProvider {
  id: string
  keyEnv: string
  key: string
  model: string
  usageBase: number
}

/**
 * The two providers, shaped as run 3's: a router whose model id carries a vendor path, and a second provider. Neither
 * id is one of the host's built-in providers: the measured host merges its own catalog into a block whose id is
 * built in (`google` is), and the registry check then refuses the host. The keys are fixed dummy strings, no
 * provider's credential; they are redacted anyway.
 */
export const PROBE_PROVIDERS: readonly ProbeProvider[] = [
  { id: "router", keyEnv: "MAD_PROBE_ROUTER_KEY", key: "mad-probe-router-key-not-a-credential", model: "nvidia/m1:free", usageBase: 1000 },
  { id: "gemini-api", keyEnv: "MAD_PROBE_GEMINI_KEY", key: "mad-probe-gemini-key-not-a-credential", model: "g1", usageBase: 5000 },
]

/** The accounting probe's scenarios run against each provider. */
export const ROUTING_SCENARIO_NAMES = ["success", "429 then success", "400", "host-tool step"] as const

/** Each named scenario, once per provider, in provider order, with that provider's slot. */
export function routingScenarios(providers: readonly ProbeProvider[] = PROBE_PROVIDERS, base: readonly Scenario[] = SCENARIOS): { provider: ProbeProvider; scenario: Scenario }[] {
  const picked = ROUTING_SCENARIO_NAMES.map((name) => {
    const scenario = base.find((candidate) => candidate.name === name)
    if (scenario === undefined) throw new Error(`the accounting probe has no scenario \`${name}\``)
    return scenario
  })
  return providers.flatMap((provider) =>
    picked.map((scenario) => ({
      provider,
      scenario: { ...scenario, name: `${provider.id}: ${scenario.name}`, slot: { providerId: provider.id, modelId: provider.model } },
    })),
  )
}

export interface RoutingVerdict {
  verdict: Verdict
  why: string
  /** Model requests the scenario's own stub received. */
  ownModelRequests: number
  /** Requests of any kind the other providers' stubs received while the scenario ran. */
  otherRequests: { provider: string; model: number; other: number }[]
}

/**
 * The routing verdict of one scenario run against `provider`: its own stub's
 * model requests each carried that stub's key and asked for that provider's
 * model, no other stub received a model request, and the relay routed every
 * request it received to `provider`. Pure.
 */
export function routingVerdict(
  provider: ProbeProvider,
  own: readonly StubRequest[],
  others: readonly { provider: string; requests: readonly StubRequest[] }[],
  relayProviders: readonly (string | null)[] | undefined,
): RoutingVerdict {
  const problems: string[] = []
  const ownModel = own.filter((request) => request.model)
  for (const request of ownModel) {
    if (request.ownKey !== true) problems.push(`model request ${request.index} reached \`${provider.id}\` without \`${provider.id}\`'s own key`)
    if (request.requestedModel !== provider.model) {
      problems.push(`model request ${request.index} asked \`${provider.id}\` for ${request.requestedModel === undefined ? "no model" : `\`${request.requestedModel}\``}, not \`${provider.model}\``)
    }
  }
  const otherRequests = others.map((entry) => ({
    provider: entry.provider,
    model: entry.requests.filter((request) => request.model).length,
    other: entry.requests.filter((request) => !request.model).length,
  }))
  for (const entry of otherRequests) {
    if (entry.model > 0) problems.push(`provider \`${entry.provider}\` received ${entry.model} model request(s) meant for \`${provider.id}\``)
  }
  if (relayProviders === undefined) problems.push("the relay's routes were not recorded")
  else {
    const astray = relayProviders.filter((routed) => routed !== provider.id)
    if (astray.length > 0) {
      problems.push(`the relay routed ${astray.length} request(s) to ${[...new Set(astray.map((routed) => (routed === null ? "no provider" : `\`${routed}\``)))].join(", ")}, not \`${provider.id}\``)
    }
  }
  if (ownModel.length === 0) problems.push(`provider \`${provider.id}\` received no model request, so its routing was not shown`)
  return {
    verdict: problems.length === 0 ? "HOLDS" : "FAILS",
    why: problems.length === 0 ? `every model request reached \`${provider.id}\` alone, with its own key and model` : problems.join("; "),
    ownModelRequests: ownModel.length,
    otherRequests,
  }
}

export interface RoutingScenarioRecord {
  provider: string
  accounting: ScenarioRecord
  routing: RoutingVerdict
}

export interface RoutingEvidence {
  kind: string
  measuredAt: string
  host: HostIdentity
  /** Each stand-in provider without its key: the key's variable name, the model and the usage base. */
  providers: { id: string; keyEnv: string; model: string; usageBase: number }[]
  scope: string
  scenarios: RoutingScenarioRecord[]
  proxyAttempts: unknown[]
  holds: boolean
}

export const ROUTING_SCOPE =
  "Two providers on one measured host, each a block at its own relay route (`/relay/p/<id>`), whose upstreams are two " +
  "local stubs on 127.0.0.1 with fixed dummy keys; one discovery slot per scenario; the relay without protocol v2's " +
  "rate-limit re-sends. No real provider was reached and no paid token was spent. Direct egress was not shown to be " +
  "blocked; only proxy-honouring attempts are listed."

/** The probe's body: the stubs, the proxy, the named relay and the host's two blocks, then every routing scenario. */
export const routingProbeWith = (hooks: ProbeHooks & { providers?: readonly ProbeProvider[] } = {}): ProbeBody => async (out, scratch, live, servers, signal) => {
  const providers = hooks.providers ?? PROBE_PROVIDERS
  const scratchParent = await mkdtemp(join(tmpdir(), "mad-routing-probe-"))
  scratch.push(scratchParent)
  const workDir = join(scratchParent, "work")
  await mkdir(workDir)
  await writeFile(join(workDir, "pay.ts"), "const fee = total * rate\n", "utf8")
  const stubs = new Map<string, AccountingStub>()
  for (const provider of providers) {
    const stub = startAccountingStub({ key: provider.key, usageBase: provider.usageBase })
    stubs.set(provider.id, stub)
    servers.push({ stop: () => stub.stop() })
  }
  const proxy = startRefusingProxy()
  servers.push(proxy)
  const context: ProbeContext = {
    out,
    stub: stubs.get(providers[0]!.id)!,
    proxy,
    workDir,
    scratchParent,
    live,
    signal,
    startRelay: () => startRequestMeter({ upstreams: providers.map((provider) => ({ id: provider.id, url: stubs.get(provider.id)!.baseURL, credential: provider.key })) }),
    hostBlocks: (relay) =>
      providers.map((provider): ProviderBlock => ({ id: provider.id, npm: OPENAI_COMPATIBLE_NPM, baseURL: relay.baseURLFor(provider.id), apiKeyEnv: provider.keyEnv, models: [provider.model] })),
    ...(hooks.startHost === undefined ? {} : { startHost: hooks.startHost }),
    ...(hooks.backendFor === undefined ? {} : { backendFor: hooks.backendFor }),
  }
  console.log(
    `MAD provider-routing probe\n${providers.map((provider) => `${provider.id} stub ${stubs.get(provider.id)!.baseURL}`).join("; ")}; refusing proxy ${proxy.url}; out ${out}`,
  )

  const records: RoutingScenarioRecord[] = []
  for (const { provider, scenario } of routingScenarios(providers, hooks.scenarios ?? SCENARIOS)) {
    console.log(`  running: ${scenario.name}`)
    const others = providers.filter((other) => other.id !== provider.id)
    // The scenario's own stub is the one `runScenario` scripts and reads; every other stub starts the scenario empty.
    context.stub = stubs.get(provider.id)!
    for (const other of others) stubs.get(other.id)!.reset({ queue: [], otherwise: "ok" })
    const accounting = await runScenario(context, scenario)
    const routing = routingVerdict(
      provider,
      context.stub.requests(),
      others.map((other) => ({ provider: other.id, requests: stubs.get(other.id)!.requests() })),
      accounting.relayProviders,
    )
    records.push({ provider: provider.id, accounting, routing })
  }

  console.log("\n  scenario                          accounting  routing  requests  served -> recorded")
  for (const record of records) {
    const totals = record.accounting.totals
    console.log(
      `  ${record.accounting.name.padEnd(32)}  ${record.accounting.verdict.padEnd(10)}  ${record.routing.verdict.padEnd(7)}  ${String(totals.physicalRequests).padEnd(8)}  ` +
        `${totals.servedInput}/${totals.servedOutput} -> ${totals.recordedInput}/${totals.recordedOutput}`,
    )
    if (record.accounting.verdict === "FAILS") console.log(`      accounting: ${record.accounting.why}`)
    if (record.routing.verdict === "FAILS") console.log(`      routing: ${record.routing.why}`)
  }

  const incomplete = [
    ...records.filter((record) => !record.accounting.complete).map((record) => record.accounting.name),
    ...(context.identity === undefined ? ["no host identity was recorded"] : []),
    ...(signal.aborted ? ["the probe deadline passed"] : []),
  ]
  if (context.identity === undefined || incomplete.length > 0) {
    console.error(`\nINCOMPLETE — ${incomplete.join("; ")}. No ${ROUTING_EVIDENCE_FILE} was written, and nothing above may be quoted as a complete measurement.`)
    return 1
  }
  const holds = records.every((record) => record.accounting.verdict === "HOLDS" && record.routing.verdict === "HOLDS")
  const evidence: RoutingEvidence = {
    kind: ROUTING_EVIDENCE_KIND,
    measuredAt: new Date().toISOString(),
    host: context.identity,
    providers: providers.map((provider) => ({ id: provider.id, keyEnv: provider.keyEnv, model: provider.model, usageBase: provider.usageBase })),
    scope: ROUTING_SCOPE,
    scenarios: records,
    proxyAttempts: proxy.attempts(),
    holds,
  }
  const secrets = providers.flatMap((provider) => secretForms(provider.key))
  const text = redactText(JSON.stringify(evidence, null, 2), secrets).split(scratchParent).join("<scratch>").split(out).join("<out>")
  await writeFile(join(out, ROUTING_EVIDENCE_FILE), `${text}\n`, "utf8")
  console.log(
    `\nProxy attempts refused: ${proxy.attempts().length}.` +
      "\nDirect egress was not shown to be blocked; only proxy-honouring attempts are listed." +
      "\nNo paid token was spent: the host's two providers were relay routes whose upstreams were local stubs with dummy keys." +
      `\nEvidence: ${join(out, ROUTING_EVIDENCE_FILE)}` +
      (holds ? "\nEvery scenario's accounting and routing HOLD." : "\nNOT EVERY VERDICT HOLDS: see the FAILS lines above."),
  )
  return holds ? 0 : 1
}

export async function main(argv: readonly string[] = Bun.argv, hooks: ProbeHooks & { providers?: readonly ProbeProvider[]; deadlineMs?: number; scratchRoot?: string } = {}): Promise<number> {
  const providers = hooks.providers ?? PROBE_PROVIDERS
  return probeMain(argv, {
    body: routingProbeWith(hooks),
    evidenceFile: ROUTING_EVIDENCE_FILE,
    secrets: providers.map((provider) => provider.key),
    ...(hooks.deadlineMs === undefined ? {} : { deadlineMs: hooks.deadlineMs }),
    ...(hooks.scratchRoot === undefined ? {} : { scratchRoot: hooks.scratchRoot }),
  })
}

if (import.meta.main) process.exit(await main())
