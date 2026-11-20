/**
 * The provider-routing probe: its routing verdict (pure), its scenarios, and
 * the whole body against a stand-in host whose backend posts to the relay's
 * routes, once routing as the host would and once sending everything to one
 * provider. No real host, no real provider.
 */

import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ZodType } from "zod"

import type { StubRequest } from "../ablation/accounting-stub.ts"
import { MEASURED_HOST, type StopOutcome } from "../ablation/managed-host.ts"
import { existsSync } from "node:fs"
import type { RequestMeterPort } from "../adapters/opencode/model-backend.ts"
import type { AdmittedTurn } from "../core/ports/admission.ts"
import type { Envelope, ModelBackend } from "../core/ports/model-backend.ts"
import { SCENARIOS, type ProbeContext, type ProbeHooks } from "./accounting-probe.ts"
import {
  main,
  PROBE_PROVIDERS,
  ROUTING_EVIDENCE_FILE,
  ROUTING_EVIDENCE_KIND,
  ROUTING_SCENARIO_NAMES,
  routingScenarios,
  routingVerdict,
  type RoutingEvidence,
} from "./provider-routing-probe.ts"

const [ROUTER, GOOGLE] = PROBE_PROVIDERS as [(typeof PROBE_PROVIDERS)[number], (typeof PROBE_PROVIDERS)[number]]

const modelRequest = (index: number, extra: Partial<StubRequest> = {}): StubRequest => ({
  index,
  modelIndex: index,
  at: index,
  method: "POST",
  path: "/v1/chat/completions",
  model: true,
  behaviour: "ok",
  toolsOffered: [],
  placeholderKey: false,
  ownKey: true,
  requestedModel: ROUTER.model,
  ...extra,
})

describe("the routing verdict", () => {
  test("own key, own model, nothing at the other provider and every request routed to its provider HOLDS", () => {
    const verdict = routingVerdict(ROUTER, [modelRequest(1), modelRequest(2)], [{ provider: "google", requests: [] }], ["router", "router"])
    expect(verdict).toMatchObject({ verdict: "HOLDS", ownModelRequests: 2, otherRequests: [{ provider: "google", model: 0, other: 0 }] })
  })

  test("another key, another model, a request at the other provider, a stray route, no recorded routes or no request at all each FAIL, named", () => {
    const fails = (why: string, ...args: Parameters<typeof routingVerdict>) => {
      const verdict = routingVerdict(...args)
      expect(verdict.verdict, why).toBe("FAILS")
      expect(verdict.why, why).toContain(why)
    }
    fails("model request 1 reached `router` without `router`'s own key", ROUTER, [modelRequest(1, { ownKey: false })], [], ["router"])
    fails("model request 1 reached `router` without `router`'s own key", ROUTER, [modelRequest(1, { ownKey: undefined })], [], ["router"])
    fails("model request 1 asked `router` for `g1`, not `nvidia/m1:free`", ROUTER, [modelRequest(1, { requestedModel: "g1" })], [], ["router"])
    fails("provider `google` received 1 model request(s) meant for `router`", ROUTER, [modelRequest(1)], [{ provider: "google", requests: [modelRequest(1)] }], ["router"])
    fails("the relay routed 2 request(s) to `google`, no provider, not `router`", ROUTER, [modelRequest(1)], [], ["router", "google", null])
    fails("the relay's routes were not recorded", ROUTER, [modelRequest(1)], [], undefined)
    fails("provider `router` received no model request, so its routing was not shown", ROUTER, [], [], [])
    // A non-model request at the other provider is counted, and is not a routing failure.
    const counted = routingVerdict(ROUTER, [modelRequest(1)], [{ provider: "google", requests: [modelRequest(1, { model: false })] }], ["router"])
    expect(counted).toMatchObject({ verdict: "HOLDS", otherRequests: [{ provider: "google", model: 0, other: 1 }] })
  })
})

describe("the scenarios", () => {
  test("each named accounting scenario runs once per provider, in provider order, on that provider's slot", () => {
    const planned = routingScenarios()
    expect(planned.map((entry) => entry.scenario.name)).toEqual(PROBE_PROVIDERS.flatMap((provider) => ROUTING_SCENARIO_NAMES.map((name) => `${provider.id}: ${name}`)))
    for (const { provider, scenario } of planned) {
      expect(scenario.slot).toEqual({ providerId: provider.id, modelId: provider.model })
      const original = SCENARIOS.find((candidate) => scenario.name.endsWith(`: ${candidate.name}`))!
      expect({ ...scenario, name: original.name, slot: undefined }).toEqual({ ...original, slot: undefined })
    }
    // Two providers with distinct ids, variables, keys, models and usage bases; the router's model carries a vendor path.
    expect(new Set(PROBE_PROVIDERS.map((provider) => provider.id)).size).toBe(2)
    expect(new Set(PROBE_PROVIDERS.map((provider) => provider.keyEnv)).size).toBe(2)
    expect(new Set(PROBE_PROVIDERS.map((provider) => provider.key)).size).toBe(2)
    expect(new Set(PROBE_PROVIDERS.map((provider) => provider.usageBase)).size).toBe(2)
    expect(ROUTER.model).toContain("/")
  })
})

describe("the probe body, against a stand-in host", () => {
  /** A stand-in host at the relay; it records an identity, as the managed host does. */
  const standInHost = (stops: { count: number }): NonNullable<ProbeHooks["startHost"]> => async (context: ProbeContext) => {
    context.identity ??= {
      binary: "/opt/opencode",
      sha256: MEASURED_HOST.sha256,
      version: MEASURED_HOST.version,
      measuredHost: { version: MEASURED_HOST.version, sha256: MEASURED_HOST.sha256 },
      matchesMeasuredHost: true,
      environmentKeys: [],
      generatedConfig: {},
      reportedConfig: {},
    }
    const relay = context.relay!
    standIn.relay = { baseURLFor: (id) => relay.baseURLFor(id), hostKey: relay.hostKey }
    return {
      url: relay.baseURL,
      stop: async (): Promise<StopOutcome> => {
        stops.count += 1
        return { confirmed: true, pid: 1, how: "exited (status 143) after SIGTERM" }
      },
    }
  }
  const standIn: { relay?: { baseURLFor(id: string): string; hostKey: string } } = {}

  /** A backend that posts each turn to the route `routeOf` names for its slot's provider, as the host does to its block's URL. */
  const routedBackend =
    (routeOf: (providerId: string) => string): NonNullable<ProbeHooks["backendFor"]> =>
    (_host, options) =>
      postingBackend(standIn.relay!, options.slots[0]!.providerId, options.slots[0]!.modelId, routeOf, options.meter)

  const run = async (routeOf: (providerId: string) => string) => {
    const parent = await mkdtemp(join(tmpdir(), "mad-routing-probe-test-"))
    const out = join(parent, "out")
    const stops = { count: 0 }
    try {
      const code = await main(["bun", "provider-routing-probe", "--out", out], {
        startHost: standInHost(stops),
        backendFor: routedBackend(routeOf),
        scenarios: SCENARIOS.map((scenario) => ({ ...scenario, turnTimeoutMs: 5_000 })),
        scratchRoot: join(parent, "scratch-root"),
      })
      const text = await readFile(join(out, ROUTING_EVIDENCE_FILE), "utf8").catch(() => null)
      return { code, text, evidence: text === null ? null : (JSON.parse(text) as RoutingEvidence), stops: stops.count }
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }

  test("routed as the host routes, every scenario's accounting and routing HOLD on both providers, and the evidence names no key", async () => {
    const result = await run((providerId) => providerId)
    expect(result.code).toBe(0)
    expect(result.stops).toBe(PROBE_PROVIDERS.length * ROUTING_SCENARIO_NAMES.length)
    const evidence = result.evidence!
    expect(evidence.kind).toBe(ROUTING_EVIDENCE_KIND)
    expect(evidence.holds).toBe(true)
    expect(evidence.providers).toEqual(PROBE_PROVIDERS.map(({ id, keyEnv, model, usageBase }) => ({ id, keyEnv, model, usageBase })))
    expect(evidence.scenarios.map((record) => [record.accounting.name, record.accounting.verdict, record.routing.verdict])).toEqual(
      routingScenarios().map(({ scenario }) => [scenario.name, "HOLDS", "HOLDS"]),
    )
    // Each provider's figures come from its own base: every request was served from it, and recorded as served.
    for (const record of evidence.scenarios) {
      const base = PROBE_PROVIDERS.find((provider) => provider.id === record.provider)!.usageBase
      expect(record.accounting.totals.recordedInput, record.accounting.name).toBe(record.accounting.totals.servedInput)
      const served = record.accounting.attempts.flatMap((attempt) => attempt.physical).flatMap((physical) => (physical.served === null ? [] : [physical.served.input]))
      for (const input of served) {
        expect(input, record.accounting.name).toBeGreaterThan(base)
        expect(input, record.accounting.name).toBeLessThan(base + 1000)
      }
    }
    for (const provider of PROBE_PROVIDERS) expect(result.text).not.toContain(provider.key)
  })

  test("everything sent to the router: every other provider's scenario's routing FAILS, the evidence says so, and the exit is 1", async () => {
    const result = await run(() => "router")
    expect(result.code).toBe(1)
    const evidence = result.evidence!
    expect(evidence.holds).toBe(false)
    for (const record of evidence.scenarios) {
      if (record.provider === "router") {
        expect([record.accounting.verdict, record.routing.verdict], record.accounting.name).toEqual(["HOLDS", "HOLDS"])
      } else {
        expect(record.routing.verdict, record.accounting.name).toBe("FAILS")
        expect(record.routing.why, record.accounting.name).toContain("provider `router` received")
        expect(record.routing.why, record.accounting.name).toContain("the relay routed")
      }
    }
    for (const provider of PROBE_PROVIDERS) expect(result.text).not.toContain(provider.key)
  })
})

describe("the committed evidence (ablation/evidence/provider-routing-2026-11-20.json)", () => {
  const file = new URL("../ablation/evidence/provider-routing-2026-11-20.json", import.meta.url)

  test("it was taken on the measured build, with the shipped providers and scenarios, and every verdict HOLDS", async () => {
    const text = await Bun.file(file).text()
    const evidence = JSON.parse(text) as RoutingEvidence
    expect(evidence.kind).toBe(ROUTING_EVIDENCE_KIND)
    expect(evidence.host).toMatchObject({ version: MEASURED_HOST.version, sha256: MEASURED_HOST.sha256, matchesMeasuredHost: true })
    expect(evidence.providers).toEqual(PROBE_PROVIDERS.map(({ id, keyEnv, model, usageBase }) => ({ id, keyEnv, model, usageBase })))
    expect(evidence.holds).toBe(true)
    expect(evidence.scenarios.map((record) => [record.provider, record.accounting.name, record.accounting.complete, record.accounting.verdict, record.routing.verdict])).toEqual(
      routingScenarios().map(({ provider, scenario }) => [provider.id, scenario.name, true, "HOLDS", "HOLDS"]),
    )
    for (const record of evidence.scenarios) {
      expect(record.accounting.relayProviders?.every((routed) => routed === record.provider), record.accounting.name).toBe(true)
      expect(record.routing.otherRequests.every((other) => other.model === 0), record.accounting.name).toBe(true)
      expect(record.accounting.totals.recordedInput, record.accounting.name).toBe(record.accounting.totals.servedInput)
      expect(record.accounting.totals.recordedOutput, record.accounting.name).toBe(record.accounting.totals.servedOutput)
    }
    // No key, dummy or real, and no machine path beyond the binary's.
    for (const provider of PROBE_PROVIDERS) expect(text).not.toContain(provider.key)
    expect(text).not.toContain("/Users/")
    expect(text).not.toContain("/private/")
    expect(existsSync(new URL("../ablation/evidence/provider-routing-2026-11-20-console.txt", import.meta.url))).toBe(true)
  })
})

/** The accounting probe's stand-in backend, posting to `route`'s relay URL and naming `model`. */
function postingBackend(
  relay: { baseURLFor(id: string): string; hostKey: string },
  providerId: string,
  model: string,
  routeOf: (providerId: string) => string,
  meter: RequestMeterPort,
): ModelBackend {
  let sessions = 0
  return {
    capabilities: () => ({ tools: true }),
    async runTurn<T>(slot: string, _instructions: string, _input: string, schema: ZodType<T>, _signal?: AbortSignal, admitted?: AdmittedTurn): Promise<Envelope<T>> {
      sessions += 1
      const session = `ses_${providerId}_${sessions}_${Math.random().toString(36).slice(2)}`
      const metered = admitted === undefined ? undefined : meter.open(session, admitted)
      const call = async () => {
        const response = await fetch(`${relay.baseURLFor(routeOf(providerId))}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${relay.hostKey}`, "x-session-affinity": session, "X-Session-Id": session },
          body: JSON.stringify({ model, stream: false, tools: [{ type: "function", function: { name: "StructuredOutput" } }] }),
        })
        return { status: response.status, body: (await response.json().catch(() => ({}))) as { choices?: { message?: { tool_calls?: { function: { name: string; arguments: string } }[] } }[] } }
      }
      let answer = await call()
      if (answer.status === 500 || answer.status === 429) answer = await call()
      if (answer.body.choices?.[0]?.message?.tool_calls?.[0]?.function.name === "glob") answer = await call()
      const measured = metered === undefined ? undefined : await metered.close()
      const usage =
        measured === undefined || measured.kind === "unknown"
          ? { usageUnknown: { executionId: `exec-${sessions}`, why: measured?.why ?? "not metered" } }
          : { tokens: measured.tokens }
      if (answer.status !== 200) return { ok: false, slot, failure: "model-error", message: `HTTP ${answer.status}`, ...usage }
      const args = JSON.parse(answer.body.choices![0]!.message!.tool_calls![0]!.function.arguments) as unknown
      return { ok: true, slot, value: schema.parse(args), ...usage }
    },
  }
}
