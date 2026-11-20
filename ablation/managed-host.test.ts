/**
 * Story 2-8c — the managed host, driven through injected spawn, fetch and hash.
 * No test here starts an opencode process, and none holds a credential: the
 * "credential" is a marker string the tests look for in every output.
 */

import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  checkPrepared,
  configDrift,
  credentialLengthProblem,
  HOST_CONFIG_GITIGNORE,
  MIN_CREDENTIAL_LENGTH,
  identifyBinary,
  FIXED_HOST_SETTINGS,
  hostConfig,
  oauthConfigDrift,
  oauthHostConfig,
  oauthPluginSpec,
  oauthRegistryDrift,
  oauthRouteProblems,
  MEASURED_HOST,
  OPENAI_COMPATIBLE_NPM,
  providerBlockProblems,
  providerBlocksProblems,
  providerRegistryDrift,
  REDACTED,
  redactConfig,
  PROBE_PLACEHOLDER_DIR,
  PROBE_SCRATCH_PREFIX,
  startManagedHost,
  startProbePlaceholderHost,
  type HostChild,
  type ApiKeyHostOptions,
  type ManagedHostOptions,
  type OAuthHostOptions,
  type OAuthRoute,
  type ProbePlaceholderStore,
  type ProviderBlock,
  type SignalSource,
  type SpawnHost,
} from "./managed-host.ts"
import { AUTH_CONTENT_MARKER, fakeAuthLink, fakePrepared } from "./oauth-payload.fixture.ts"
import { storeDatabasePath } from "./oauth-store.ts"
import { fakeStore, ROW_CONTENT_MARKER } from "./oauth-store.fixture.ts"

const SECRET = "sk-test-marker-0123456789"
const BLOCK: ProviderBlock = { id: "stub", npm: OPENAI_COMPATIBLE_NPM, baseURL: "http://127.0.0.1:9/v1", apiKeyEnv: "MAD_TEST_KEY", models: ["m1", "m2"] }

const scratch: string[] = []
afterEach(async () => {
  while (scratch.length > 0) await rm(scratch.pop()!, { recursive: true, force: true })
})
async function parent(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mad-managed-host-test-"))
  scratch.push(dir)
  return dir
}

/** What a healthy host reports for `block`: the generated config, the credential resolved, and the host's own defaults. */
function reportedFor(block: ProviderBlock, patch: (config: Record<string, unknown>) => void = () => {}): Record<string, unknown> {
  const generated = hostConfig(block) as Record<string, unknown>
  const provider = structuredClone((generated.provider as Record<string, Record<string, unknown>>)[block.id]!)
  ;(provider.options as Record<string, unknown>).apiKey = SECRET
  const config: Record<string, unknown> = {
    ...structuredClone(generated),
    command: {},
    mode: {},
    agent: {},
    username: "unknown",
    provider: { [block.id]: provider },
  }
  patch(config)
  return config
}

interface FakeHost {
  spawn: SpawnHost
  requests: { cmd: string[]; cwd: string; env: Record<string, string> }[]
  kills: (number | string | undefined)[]
}

function fakeHost(options: { listening?: string | string[]; exitsOn?: "SIGTERM" | "SIGKILL" | "never"; exitedRejects?: boolean } = {}): FakeHost {
  const requests: FakeHost["requests"] = []
  const kills: FakeHost["kills"] = []
  const spawn: SpawnHost = (request) => {
    requests.push(request)
    let exit: (code: number) => void = () => {}
    const exited = options.exitedRejects
      ? Promise.reject(new Error("the exit status could not be read"))
      : new Promise<number>((resolve) => {
          exit = resolve
        })
    if (options.exitedRejects) exited.catch(() => undefined)
    const lines = options.listening ?? "opencode server listening on http://127.0.0.1:45678\n"
    const chunks = ["Warning: unsecured.\n", ...(Array.isArray(lines) ? lines : [lines])]
    const child: HostChild = {
      pid: 4242,
      stdout: new ReadableStream({
        async start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(new TextEncoder().encode(chunk))
            await new Promise((done) => setTimeout(done, 5))
          }
        },
      }),
      stderr: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`boot with key ${SECRET}\n`))
          controller.close()
        },
      }),
      exited,
      kill(signal) {
        kills.push(signal)
        const on = options.exitsOn ?? "SIGTERM"
        if (on !== "never" && (signal === on || signal === "SIGKILL")) exit(signal === "SIGKILL" ? 137 : 143)
      },
    }
    return child
  }
  return { spawn, requests, kills }
}

/** What a healthy host's provider registry reports for `block`. */
function registryFor(block: ProviderBlock, npm = OPENAI_COMPATIBLE_NPM): unknown {
  return {
    providers: [{ id: block.id, models: Object.fromEntries(block.models.map((model) => [model, { id: model, api: { id: model, npm } }])) }],
    default: { [block.id]: block.models[0] },
  }
}

function fetchFor(
  health: unknown,
  config: unknown | ((url: string) => unknown),
  registry: unknown = registryFor(BLOCK),
): ManagedHostOptions["fetch"] {
  return async (url: string) => {
    if (url.endsWith("/global/health")) return Response.json(health)
    if (url.includes("/config/providers?")) return Response.json(registry)
    if (url.includes("/config?")) return Response.json(typeof config === "function" ? (config as (url: string) => unknown)(url) : config)
    return new Response("not found", { status: 404 })
  }
}

async function start(host: FakeHost, overrides: Partial<ApiKeyHostOptions> = {}) {
  return startManagedHost({
    block: BLOCK,
    credential: SECRET,
    binary: "/opt/opencode",
    resolveBinary: async (path) => path,
    hashFile: async () => MEASURED_HOST.sha256,
    spawn: host.spawn,
    fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK)),
    scratchParent: await parent(),
    signals: null,
    stopMs: 50,
    ...overrides,
  })
}

describe("the generated config and the provider block", () => {
  test("story 2-8d — the permission block allows read-only exploration and denies every permission that could ask a human", () => {
    // A turn that hits an `ask` waits for a reply MAD never sends, until its deadline; in runs 2 and 4 of the OAuth
    // evaluation that latched the attempt-mode halt. `deny` refuses at once, and opencode stops offering a denied tool.
    expect(FIXED_HOST_SETTINGS.permission).toEqual({
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      edit: "deny",
      bash: "deny",
      task: "deny",
      external_directory: "deny",
      todowrite: "deny",
      question: "deny",
      webfetch: "deny",
      websearch: "deny",
      lsp: "deny",
      doom_loop: "deny",
      skill: "deny",
    })
    expect(Object.values(FIXED_HOST_SETTINGS.permission)).not.toContain("ask")
    expect(hostConfig(BLOCK).permission).toEqual(FIXED_HOST_SETTINGS.permission)
  })

  test("the config is the fixed settings plus one openai-compatible block whose credential is an env reference", () => {
    const config = hostConfig(BLOCK)
    expect(config).toEqual({
      $schema: "https://opencode.ai/config.json",
      autoupdate: false,
      share: "disabled",
      plugin: [],
      permission: FIXED_HOST_SETTINGS.permission,
      enabled_providers: ["stub"],
      model: "stub/m1",
      small_model: "stub/m1",
      provider: {
        stub: {
          npm: "@ai-sdk/openai-compatible",
          name: "stub",
          options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:MAD_TEST_KEY}" },
          models: { m1: { name: "m1" }, m2: { name: "m2" } },
        },
      },
    })
  })

  test("a provider that is not openai-compatible is refused, and nothing is spawned", async () => {
    const block = { ...BLOCK, npm: "@ai-sdk/anthropic" }
    expect(providerBlockProblems(block).join("\n")).toContain("accepts only `@ai-sdk/openai-compatible`")
    const host = fakeHost()
    const started = await start(host, { block })
    expect(started.ok).toBe(false)
    if (!started.ok) expect(started.reason).toContain("the provider block is refused")
    expect(host.requests).toEqual([])
  })

  test("a reserved variable name, a query or fragment, plain http off loopback and a model id with `/` are refused", () => {
    for (const name of ["PATH", "HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG", "OPENCODE_ANYTHING", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]) {
      expect(providerBlockProblems({ ...BLOCK, apiKeyEnv: name }).join("\n"), name).toContain("is one the managed host sets itself")
    }
    for (const name of ["NODE_OPTIONS", "node_extra_ca_certs", "BUN_OPTIONS", "NPM_CONFIG_REGISTRY", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "SSL_CERT_FILE", "ALL_PROXY"]) {
      expect(providerBlockProblems({ ...BLOCK, apiKeyEnv: name }).join("\n"), name).toContain("configures the host's runtime or its connections")
    }
    expect(providerBlockProblems({ ...BLOCK, apiKeyEnv: "ROUTER_KEY" })).toEqual([])
    expect(providerBlockProblems({ ...BLOCK, baseURL: "https://router.example/v1?key=x" }).join("\n")).toContain("query string or a fragment")
    expect(providerBlockProblems({ ...BLOCK, baseURL: "https://router.example/v1#x" }).join("\n")).toContain("query string or a fragment")
    expect(providerBlockProblems({ ...BLOCK, baseURL: "http://router.example/v1" }).join("\n")).toContain("plain http is allowed only to 127.0.0.1")
    for (const url of ["http://127.0.0.1:9/v1", "http://localhost:9/v1", "http://[::1]:9/v1", "https://router.example/v1"]) {
      expect(providerBlockProblems({ ...BLOCK, baseURL: url }), url).toEqual([])
    }
    // A router's `vendor/model` id is accepted; the host splits the pin at its first `/` only.
    expect(providerBlockProblems({ ...BLOCK, models: ["vendor/m1"] })).toEqual([])
    expect(providerBlockProblems({ ...BLOCK, models: ["nvidia/nemotron-3.5-super-vl:free"] })).toEqual([])
    for (const model of ["/m1", "m1/", "vendor//m1", "/"]) {
      expect(providerBlockProblems({ ...BLOCK, models: [model] }).join("\n"), model).toContain("has an empty `/`-separated segment")
    }
    expect(providerBlockProblems({ ...BLOCK, models: [" m1"] }).join("\n")).toContain("is blank or padded")
  })

  test("a bad URL, a bad variable name, no model and a repeated model are each named", () => {
    const problems = providerBlockProblems({ ...BLOCK, baseURL: "ftp://x", apiKeyEnv: "1 BAD", models: [] }).join("\n")
    expect(problems).toContain("is not an http(s) URL")
    expect(problems).toContain("is not an environment variable name")
    expect(problems).toContain("names no model")
    expect(providerBlockProblems({ ...BLOCK, models: ["m1", "m1"] }).join("\n")).toContain("`m1` is named twice")
    expect(providerBlockProblems({ ...BLOCK, baseURL: "https://user:pw@example.invalid/v1" }).join("\n")).toContain("user name or password")
  })
})

describe("starting and verifying", () => {
  test("a healthy host: isolated env, the credential only in its variable, the URL from the listening line", async () => {
    const host = fakeHost()
    const started = await start(host, { proxy: "http://127.0.0.1:3128" })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(started.host.url).toBe("http://127.0.0.1:45678")
    const [request] = host.requests
    expect(request!.cmd).toEqual(["/opt/opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"])
    expect(request!.cmd.join(" ")).not.toContain(SECRET)
    expect(Object.keys(request!.env).sort()).toEqual(
      [
        "HOME",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "MAD_TEST_KEY",
        "NO_PROXY",
        "OPENCODE_CONFIG",
        "OPENCODE_DISABLE_MODELS_FETCH",
        "OPENCODE_DISABLE_PROJECT_CONFIG",
        "PATH",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "http_proxy",
        "https_proxy",
        "no_proxy",
      ].sort(),
    )
    expect(request!.env.MAD_TEST_KEY).toBe(SECRET)
    expect(request!.env.NO_PROXY).toBe("127.0.0.1")
    expect(request!.env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1")
    expect(request!.env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1")
    for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
      expect(request!.env[key]!.includes("mad-managed-host-")).toBe(true)
    }
    const configText = await Bun.file(request!.env.OPENCODE_CONFIG!).text()
    expect(configText).not.toContain(SECRET)
    expect(JSON.stringify(started.host)).not.toContain(SECRET)
    expect(JSON.stringify(started.host.reportedConfig)).toContain(REDACTED)
    const stopped = await started.host.stop()
    expect(stopped).toMatchObject({ confirmed: true, pid: 4242 })
    expect(host.kills).toEqual(["SIGTERM"])
    // The private directories are gone once the host is stopped.
    await expect(Bun.file(request!.env.OPENCODE_CONFIG!).exists()).resolves.toBe(false)
    // A second stop returns the first outcome and sends nothing.
    expect(await started.host.stop()).toEqual(stopped)
    expect(host.kills).toEqual(["SIGTERM"])
  })

  test("the resolved real path is what is hashed and what is spawned", async () => {
    const host = fakeHost()
    const hashed: string[] = []
    const started = await start(host, {
      binary: "/usr/local/bin/opencode",
      resolveBinary: async () => "/usr/local/lib/opencode.exe",
      hashFile: async (path) => {
        hashed.push(path)
        return MEASURED_HOST.sha256
      },
    })
    expect(started.ok).toBe(true)
    expect(hashed).toEqual(["/usr/local/lib/opencode.exe"])
    expect(host.requests[0]!.cmd[0]).toBe("/usr/local/lib/opencode.exe")
    if (started.ok) await started.host.stop()
  })

  test("onSpawn is handed the host's stop before any check, so a host still starting can be stopped", async () => {
    const host = fakeHost()
    const seen: number[] = []
    const started = await start(host, {
      onSpawn: ({ pid, stop }) => {
        seen.push(pid)
        void stop()
      },
    })
    expect(seen).toEqual([4242])
    expect(started.ok).toBe(false)
    if (!started.ok) {
      expect(started.reason).toBe("the host was stopped while it was starting")
      expect(started.stopped).toMatchObject({ confirmed: true, pid: 4242 })
    }
    expect(host.kills).toEqual(["SIGTERM"])
  })

  test("a setup step that throws is ok:false with a redacted reason, never a rejection", async () => {
    const host = fakeHost()
    const started = await start(host, { scratchParent: `/nonexistent-${SECRET}/dir` })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.reason).toContain("could not be started")
    expect(started.reason).not.toContain(SECRET)
    expect(host.requests).toEqual([])
  })

  test("a host that prints its listening line and then stalls is refused within the request bound, and stopped", async () => {
    const host = fakeHost()
    const t0 = Date.now()
    const started = await start(host, { requestMs: 30, fetch: () => new Promise<Response>(() => {}) })
    expect(Date.now() - t0).toBeLessThan(2_000)
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.reason).toContain("no answer within 30 ms")
    expect(started.stopped).toMatchObject({ confirmed: true })
    expect(host.kills).toEqual(["SIGTERM"])
  })

  test("the provider registry must list only the block, with its models, each openai-compatible", async () => {
    const builtin = { providers: [{ id: "stub", models: { m1: { api: { npm: "@ai-sdk/anthropic" } }, m2: { api: { npm: OPENAI_COMPATIBLE_NPM } } } }] }
    const first = await start(fakeHost(), { fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK), builtin) })
    expect(first.ok).toBe(false)
    if (!first.ok) expect(first.reason).toContain("the registry's model `m1` is implemented by \"@ai-sdk/anthropic\"")
    const two = { providers: [...(registryFor(BLOCK) as { providers: unknown[] }).providers, { id: "opencode", models: {} }] }
    const second = await start(fakeHost(), { fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK), two) })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.reason).toContain('the provider registry lists ["stub","opencode"]')
    const fewer = await start(fakeHost(), { fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK), registryFor({ ...BLOCK, models: ["m1"] })) })
    expect(fewer.ok).toBe(false)
    if (!fewer.ok) expect(fewer.reason).toContain("offers")
  })

  test("the config is verified for every named directory too, and drift there is refused", async () => {
    const asked: string[] = []
    const started = await start(fakeHost(), {
      verifyDirectories: ["/work/tree"],
      fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, (url: string) => {
        asked.push(decodeURIComponent(url.split("directory=")[1]!))
        return url.includes(encodeURIComponent("/work/tree")) ? reportedFor(BLOCK, (config) => (config.plugin = ["project-plugin"])) : reportedFor(BLOCK)
      }),
    })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(asked.at(-1)).toBe("/work/tree")
    expect(started.reason).toContain("effective config for `/work/tree` is not the generated one")
  })

  test("the provider registry is verified for every named directory too", async () => {
    const asked: string[] = []
    const started = await start(fakeHost(), {
      verifyDirectories: ["/work/tree"],
      fetch: async (url: string) => {
        if (url.endsWith("/global/health")) return Response.json({ healthy: true, version: MEASURED_HOST.version })
        if (url.includes("/config/providers?")) {
          asked.push(decodeURIComponent(url.split("directory=")[1]!))
          const two = { providers: [...(registryFor(BLOCK) as { providers: unknown[] }).providers, { id: "opencode", models: {} }] }
          return Response.json(url.includes(encodeURIComponent("/work/tree")) ? two : registryFor(BLOCK))
        }
        return Response.json(reportedFor(BLOCK))
      },
    })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(asked.at(-1)).toBe("/work/tree")
    expect(started.reason).toContain("provider registry for `/work/tree` is not the one block")
  })

  test("a listening line split inside its port is read whole", async () => {
    const started = await start(fakeHost({ listening: ["opencode server listening on http://127.0.0.1:45", "678\n"] }))
    expect(started.ok).toBe(true)
    if (started.ok) expect(started.host.url).toBe("http://127.0.0.1:45678")
  })

  test("a provider reported with null models is named as drift, not a failed start", () => {
    const drift = configDrift(
      reportedFor(BLOCK, (config) => {
        ;((config.provider as Record<string, Record<string, unknown>>)[BLOCK.id]!).models = null
      }),
      hostConfig(BLOCK),
      BLOCK,
    )
    expect(drift.join("\n")).toContain("models are null")
  })

  test("pluginInstall reads the version the host's install left, or says none is there", async () => {
    const host = fakeHost()
    const started = await start(host)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    expect(await started.host.pluginInstall()).toEqual({ installed: false, why: "no `@opencode-ai/plugin` is installed in the host's config directory" })
    const configHome = host.requests[0]!.env.XDG_CONFIG_HOME!
    await Bun.write(join(configHome, "opencode", "node_modules", "@opencode-ai", "plugin", "package.json"), JSON.stringify({ version: "1.18.32" }))
    expect(await started.host.pluginInstall()).toEqual({ installed: true, version: "1.18.32" })
    await started.host.stop()
  })

  test("no proxy variable is set when no proxy is named", async () => {
    const host = fakeHost()
    const started = await start(host)
    expect(started.ok).toBe(true)
    expect(Object.keys(host.requests[0]!.env).filter((key) => /proxy/i.test(key))).toEqual([])
    if (started.ok) await started.host.stop()
  })

  test("build drift: a different version is refused naming both identities, and the host is stopped", async () => {
    const host = fakeHost()
    const started = await start(host, { fetch: fetchFor({ healthy: true, version: "1.19.0" }, reportedFor(BLOCK)) })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.reason).toContain("version 1.19.0")
    expect(started.reason).toContain(`measured sha256 ${MEASURED_HOST.sha256}, version ${MEASURED_HOST.version}`)
    expect(started.stopped).toMatchObject({ confirmed: true })
    expect(host.kills).toEqual(["SIGTERM"])
  })

  test("build drift: a different binary hash is refused before the spawn, naming both identities", async () => {
    const host = fakeHost()
    const started = await start(host, { hashFile: async () => "0".repeat(64) })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.reason).toContain(`has sha256 ${"0".repeat(64)}; the measured build's is ${MEASURED_HOST.sha256}`)
    expect(started.reason).toContain(`version not read: the binary was not started; measured sha256 ${MEASURED_HOST.sha256}, version ${MEASURED_HOST.version}`)
    expect(started.stopped).toBeNull()
    expect(host.requests).toEqual([])
  })

  const refusedFor = async (patch: (config: Record<string, unknown>) => void) => {
    const host = fakeHost()
    const started = await start(host, { fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK, patch)) })
    expect(started.ok).toBe(false)
    if (started.ok) throw new Error("expected a refusal")
    expect(started.stopped).toMatchObject({ confirmed: true })
    expect(started.reason).not.toContain(SECRET)
    return started.reason
  }

  test("config drift: an extra plugin is refused and named", async () => {
    expect(await refusedFor((config) => (config.plugin = ["some-plugin@1.0.0"]))).toContain('`plugin` is ["some-plugin@1.0.0"]')
  })

  test("config drift: a second provider is refused and named", async () => {
    const reason = await refusedFor((config) => {
      ;(config.provider as Record<string, unknown>).anthropic = { npm: "@ai-sdk/anthropic", options: { apiKey: SECRET } }
    })
    expect(reason).toContain("`provider` holds `stub`, `anthropic`; exactly one, `stub`, is allowed")
  })

  test("config drift: a changed non-provider key and an unknown key are refused and named", async () => {
    const reason = await refusedFor((config) => {
      config.model = "stub/m2"
      config.instructions = [`use ${SECRET}`]
    })
    expect(reason).toContain('`model` is "stub/m2"; the generated config sets "stub/m1"')
    expect(reason).toContain("`instructions` is set to")
    expect(reason).toContain(REDACTED)
  })

  test("config drift: a provider option beyond baseURL and apiKey is refused", async () => {
    const reason = await refusedFor((config) => {
      ;((config.provider as Record<string, Record<string, Record<string, unknown>>>).stub!.options!).headerTimeout = 3000
    })
    expect(reason).toContain("only `apiKey` and `baseURL` are allowed")
  })

  test("a host that prints no listening line is refused within the bound, stopped, and its stderr redacted", async () => {
    const host = fakeHost({ listening: "" })
    const started = await start(host, { startupMs: 30 })
    expect(started.ok).toBe(false)
    if (started.ok) return
    expect(started.reason).toContain("no listening line within 30 ms")
    expect(started.reason).not.toContain(SECRET)
    expect(started.reason).toContain(REDACTED)
  })

  test("a stop that is never confirmed is reported within the bound, naming the pid", async () => {
    const host = fakeHost({ exitsOn: "never" })
    const started = await start(host, { stopMs: 20 })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const t0 = Date.now()
    const stopped = await started.host.stop()
    expect(Date.now() - t0).toBeLessThan(2_000)
    expect(stopped).toEqual({
      confirmed: false,
      pid: 4242,
      why: "no exit within 20 ms of SIGTERM; no exit within 20 ms of SIGKILL",
    })
    expect(host.kills).toEqual(["SIGTERM", "SIGKILL"])
  })

  test("an exit that cannot be observed is not a confirmed stop", async () => {
    const started = await start(fakeHost({ exitedRejects: true }), { stopMs: 20 })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const stopped = await started.host.stop()
    expect(stopped).toEqual({ confirmed: false, pid: 4242, why: "the process's exit could not be observed after SIGTERM" })
  })

  test("SIGTERM stops the host, confirms it, then exits 130", async () => {
    const host = fakeHost()
    const handlers = new Map<string, () => void>()
    const signals: SignalSource = {
      on: (signal, handler) => handlers.set(signal, handler),
      off: (signal) => handlers.delete(signal),
    }
    let exitCode: number | undefined
    const exited = new Promise<void>((resolve) => {
      void start(host, {
        signals,
        exit: (code) => {
          exitCode = code
          resolve()
        },
      }).then((started) => {
        expect(started.ok).toBe(true)
        handlers.get("SIGTERM")!()
      })
    })
    const original = console.error
    console.error = () => {}
    try {
      await exited
    } finally {
      console.error = original
    }
    expect(exitCode).toBe(130)
    expect(host.kills).toEqual(["SIGTERM"])
    expect(handlers.size).toBe(0)
  })

  test("the private directories are removed after a refusal", async () => {
    const dir = await parent()
    const host = fakeHost()
    const started = await start(host, { scratchParent: dir, hashFile: async () => "f".repeat(64) })
    expect(started.ok).toBe(false)
    expect(await readdir(dir)).toEqual([])
  })
})

describe("redaction", () => {
  test("a credential with a quote, a backslash and a control character never leaks, escaped or not", async () => {
    const nasty = 'sk-"quoted"\\back\u0001slash-9876'
    const host = fakeHost()
    const started = await start(host, {
      credential: nasty,
      fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK, (config) => {
        config.instructions = [`use ${nasty}`]
        config.extra = { nested: nasty }
      })),
    })
    expect(started.ok).toBe(false)
    if (started.ok) return
    const escaped = JSON.stringify(nasty).slice(1, -1)
    expect(started.reason).not.toContain(nasty)
    expect(started.reason).not.toContain(escaped)
    expect(started.reason).toContain(REDACTED)
  })

  test("every apiKey is replaced, and a secret anywhere else is redacted", () => {
    const redacted = redactConfig({ provider: { a: { options: { apiKey: "anything" } } }, note: `x ${SECRET} y` }, [SECRET])
    expect(redacted).toEqual({ provider: { a: { options: { apiKey: REDACTED } } }, note: `x ${REDACTED} y` })
  })

  test("configDrift never prints the credential it compares", () => {
    const problems = configDrift(reportedFor(BLOCK, (config) => ((config.provider as Record<string, Record<string, unknown>>).stub!.options = { apiKey: SECRET })), hostConfig(BLOCK), BLOCK)
    expect(problems.join("\n")).toContain("only `apiKey` and `baseURL` are allowed")
    expect(problems.join("\n")).not.toContain(SECRET)
  })

  test("a healthy config shows no drift", () => {
    expect(configDrift(reportedFor(BLOCK), hostConfig(BLOCK), BLOCK)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Story 2-8c3b — OAuth mode. Temporary prepared trees, a temporary data directory
// and a temporary home only; nothing here reads the user's opencode directories.
// ---------------------------------------------------------------------------

const ROSTER = [
  { providerId: "openai", modelId: "gpt-6-luna" },
  { providerId: "anthropic", modelId: "claude-opus-5-5" },
  { providerId: "github-copilot", modelId: "gpt-5-mini" },
]
const PROVIDERS = ROSTER.map((entry) => entry.providerId)

async function oauthFixture(): Promise<{ root: string; route: OAuthRoute; link: string; target: string }> {
  const root = await parent()
  const { prepared, pins } = await fakePrepared(root)
  const { dataDir, home, link, target } = await fakeAuthLink(root)
  return { root, route: { providers: PROVIDERS, models: ROSTER, dataDir, prepared, home, pins }, link, target }
}

/** The host's own defaults, added to what it reports on `GET /config`. */
const DEFAULTS = { command: {}, mode: {}, agent: {}, username: "unknown" }

/** What a healthy OAuth host's registry reports: every provider, with its roster model among others, and options the checks never read. */
function oauthRegistry(route: OAuthRoute): unknown {
  return {
    providers: route.providers.map((id) => ({
      id,
      options: { apiKey: `${AUTH_CONTENT_MARKER}-${id}` },
      models: Object.fromEntries([...route.models.filter((model) => model.providerId === id).map((model) => model.modelId), "other"].map((model) => [model, { id: model }])),
    })),
    default: {},
  }
}

/**
 * Start an OAuth host on a fake process whose `GET /config` reports the config file
 * it was started with, plus the host's defaults, through `patch`.
 */
async function startOAuth(
  host: FakeHost,
  route: OAuthRoute,
  overrides: Partial<OAuthHostOptions> = {},
  patch: (config: Record<string, unknown>) => Record<string, unknown> = (config) => config,
  registry: unknown = oauthRegistry(route),
) {
  return startManagedHost(await oauthOptions(host, route, overrides, patch, registry))
}

/** The options `startOAuth` starts with. */
async function oauthOptions(
  host: FakeHost,
  route: OAuthRoute,
  overrides: Partial<OAuthHostOptions> = {},
  patch: (config: Record<string, unknown>) => Record<string, unknown> = (config) => config,
  registry: unknown = oauthRegistry(route),
): Promise<OAuthHostOptions> {
  let configFile: string | undefined
  const spawn: SpawnHost = (request) => {
    configFile = request.env.OPENCODE_CONFIG
    return (overrides.spawn ?? host.spawn)(request)
  }
  const reported = () => patch({ ...(JSON.parse(readFileSync(configFile!, "utf8")) as Record<string, unknown>), ...DEFAULTS })
  return {
    mode: "oauth",
    oauth: route,
    binary: "/opt/opencode",
    resolveBinary: async (path) => path,
    hashFile: async () => MEASURED_HOST.sha256,
    fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, () => reported(), registry),
    scratchParent: await parent(),
    signals: null,
    stopMs: 50,
    ...overrides,
    spawn,
  }
}

/** A probe scratch directory in the system temp directory, and a fresh placeholder route under it, as the probe's `writePlaceholders` lays it out. */
async function probeFixture(): Promise<{ route: OAuthRoute; placeholder: ProbePlaceholderStore; link: string; target: string }> {
  const scratchDir = await mkdtemp(join(tmpdir(), PROBE_SCRATCH_PREFIX))
  scratch.push(scratchDir)
  const { prepared, pins } = await fakePrepared(await parent())
  const { dataDir, home, link, target } = await fakeAuthLink(join(scratchDir, PROBE_PLACEHOLDER_DIR, "anthropic-attempt"))
  return { route: { providers: PROVIDERS, models: ROSTER, dataDir, prepared, home, pins }, placeholder: { kind: "probe-placeholder", scratch: scratchDir }, link, target }
}

async function startProbe(host: FakeHost, route: OAuthRoute, placeholder: ProbePlaceholderStore) {
  return startProbePlaceholderHost(await oauthOptions(host, route), placeholder)
}

describe("OAuth mode: the config and the route", () => {
  test("the config loads exactly the plugin copy by file://, enables exactly the OAuth providers, and holds no credential", async () => {
    const { route } = await oauthFixture()
    expect(oauthHostConfig(route, "/private/payload")).toEqual({
      $schema: "https://opencode.ai/config.json",
      autoupdate: false,
      share: "disabled",
      plugin: ["file:///private/payload/anthropic-auth/node_modules/@ex-machina/opencode-anthropic-auth"],
      permission: FIXED_HOST_SETTINGS.permission,
      enabled_providers: ["openai", "anthropic", "github-copilot"],
      model: "openai/gpt-6-luna",
      small_model: "openai/gpt-6-luna",
    })
    expect(oauthPluginSpec("/p")).toBe("file:///p/anthropic-auth/node_modules/@ex-machina/opencode-anthropic-auth")
    expect(oauthHostConfig({ ...route, baseURLs: { anthropic: "http://127.0.0.1:9/v1" } }, "/p").provider).toEqual({ anthropic: { options: { baseURL: "http://127.0.0.1:9/v1" } } })
  })

  test("route problems: duplicates, a model off the providers, relative paths and a non-loopback override are each named", () => {
    const problems = oauthRouteProblems({
      providers: ["openai", "openai", "bad id"],
      models: [{ providerId: "google", modelId: "g" }, { providerId: "openai", modelId: "a/b" }],
      dataDir: "rel",
      prepared: "/ok",
      baseURLs: { openai: "https://api.openai.com/v1", nobody: "http://127.0.0.1:1" },
    })
    const text = problems.join("\n")
    for (const expected of [
      "`openai` is named twice",
      "`bad id` is not a plain identifier",
      "`google/g` names a provider that is not an OAuth provider",
      "contains `/`",
      "the data directory `rel` is not an absolute path",
      "may only point at a local stub",
      "names `nobody`, which is not an OAuth provider",
    ]) {
      expect(text).toContain(expected)
    }
  })

  test("config drift: a healthy report shows none; another plugin, a provider block and an unknown key are named", async () => {
    const { route } = await oauthFixture()
    const generated = oauthHostConfig(route, "/p")
    expect(oauthConfigDrift({ ...generated, ...DEFAULTS }, generated)).toEqual([])
    const drifted = { ...generated, ...DEFAULTS, plugin: ["@ex-machina/opencode-anthropic-auth@latest"], provider: { openai: { options: {} } }, experimental: {} }
    const text = oauthConfigDrift(drifted, generated).join("\n")
    expect(text).toContain("`plugin` is a list of 1 entry, not the generated list; the OAuth host loads exactly")
    expect(text).toContain('`provider` is a provider block naming `openai` (option names []); the OAuth host\'s config sets no provider block')
    expect(text).toContain("`experimental` is set to an object with keys [], and the generated config does not set it")
  })

  test("config drift never describes a reported value: a secret-looking option or unknown key names keys only", async () => {
    const { route } = await oauthFixture()
    const generated = oauthHostConfig(route, "/p")
    const secret = `sk-${AUTH_CONTENT_MARKER}`
    const drifted = {
      ...generated,
      ...DEFAULTS,
      plugin: [secret],
      model: secret,
      provider: { anthropic: { options: { apiKey: secret, baseURL: "http://x" } } },
      token: secret,
      agent: { leak: secret },
    }
    const problems = oauthConfigDrift(drifted, generated)
    const text = problems.join("\n")
    expect(text).not.toContain(AUTH_CONTENT_MARKER)
    expect(text).toContain('`anthropic` (option names ["apiKey","baseURL"])')
    expect(text).toContain("`model` is a string value; the generated config sets")
    expect(text).toContain("`token` is set to a string value")
    expect(text).toContain('`agent` is an object with keys ["leak"], not the host\'s own default')
  })

  test("registry drift: a missing provider, an extra provider and an unlisted roster model are named; options are never described", async () => {
    const { route } = await oauthFixture()
    expect(oauthRegistryDrift(oauthRegistry(route), route)).toEqual([])
    const body = oauthRegistry(route) as { providers: { id: string; models: Record<string, unknown> }[] }
    body.providers = body.providers.filter((provider) => provider.id !== "openai")
    body.providers.push({ id: "google", models: {} })
    delete body.providers.find((provider) => provider.id === "anthropic")!.models["claude-opus-5-5"]
    const problems = oauthRegistryDrift(body, route)
    expect(problems.join("\n")).toContain('exactly the OAuth providers ["anthropic","github-copilot","openai"] are allowed')
    expect(problems.join("\n")).toContain("the registry's `anthropic` does not list the roster model `claude-opus-5-5`")
    expect(problems.join("\n")).not.toContain(AUTH_CONTENT_MARKER)
  })
})

describe("OAuth mode: starting and stopping", () => {
  test("a healthy host: the data directory as XDG_DATA_HOME, no credential variable, every payload copied privately, and the data directory untouched by stop", async () => {
    const { route, link, target } = await oauthFixture()
    const host = fakeHost()
    const dataBefore = (await readdir(route.dataDir, { recursive: true })).sort()
    const result = await startOAuth(host, route, { proxy: "http://127.0.0.1:1" })
    expect(result.ok, result.ok ? "" : result.reason).toBe(true)
    if (!result.ok) return
    const env = host.requests[0]!.env
    expect(env.XDG_DATA_HOME).toBe(route.dataDir)
    expect(Object.keys(env).sort()).toEqual([
      "HOME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "OPENCODE_CONFIG", "OPENCODE_DISABLE_MODELS_FETCH", "OPENCODE_DISABLE_PROJECT_CONFIG",
      "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "http_proxy", "https_proxy", "no_proxy",
    ])
    expect(env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1")
    expect(await readFile(join(env.XDG_CONFIG_HOME!, "opencode", "package-lock.json"), "utf8")).toContain("config-seed")
    expect(await readFile(join(env.XDG_CACHE_HOME!, "opencode", "models.json"), "utf8")).toContain("github-copilot")
    // The plugin is loaded from the private copy, never from --oauth-prepared.
    const config = JSON.parse(await readFile(env.OPENCODE_CONFIG!, "utf8")) as { plugin: string[] }
    const privateRoot = join(env.OPENCODE_CONFIG!, "..")
    expect(config as Record<string, unknown>).toEqual(oauthHostConfig(route, join(privateRoot, "payload")))
    expect(config.plugin[0]!.startsWith(`file://${privateRoot}/payload/`)).toBe(true)
    expect(config.plugin[0]).not.toContain(route.prepared)
    expect(await readFile(join(privateRoot, "payload", "anthropic-auth", "node_modules", "@ex-machina", "opencode-anthropic-auth", "dist", "index.js"), "utf8")).toContain("AnthropicAuthPlugin")
    expect(result.host.oauth?.measured.configSeed.treeDigest).toBe(route.pins!.configSeed.treeDigest)
    expect(JSON.stringify(result.host)).not.toContain(AUTH_CONTENT_MARKER)

    const stopped = await result.host.stop()
    expect(stopped.confirmed).toBe(true)
    expect(stopped.postStop).toEqual({
      held: [
        `\`${link}\` is still a symlink to \`${target}\``,
        `the seeded config lock is unchanged (sha256 ${route.pins!.configSeed.lockSha256})`,
        `the seeded config tree is unchanged but for the host's own \`.gitignore\` (digest ${route.pins!.configSeed.treeDigest})`,
        `the OAuth store is empty: \`${storeDatabasePath(route.dataDir)}\`: no database yet, so the store is empty`,
      ],
      problems: [],
    })
    // Only the private root went; the data directory, the link and its target are as they were.
    expect((await readdir(route.dataDir, { recursive: true })).sort()).toEqual(dataBefore)
    expect(await readlink(link)).toBe(target)
    expect(await readFile(target, "utf8")).toContain(AUTH_CONTENT_MARKER)
    await expect(lstat(privateRoot)).rejects.toThrow()
  })

  test("a payload byte changed under a matching lock is refused before the spawn, naming the digest", async () => {
    const { route } = await oauthFixture()
    await writeFile(join(route.prepared, "anthropic-auth", "node_modules", "@ex-machina", "opencode-anthropic-auth", "dist", "index.js"), "changed\n")
    const host = fakeHost()
    const result = await startOAuth(host, route)
    expect(result.ok).toBe(false)
    expect(result.ok ? "" : result.reason).toContain("the Anthropic sign-in plugin: the tree digest of")
    expect(host.requests).toEqual([])
  })

  test("auth.json replaced by a regular file: not spawned; the refusal names the path, never the contents", async () => {
    const { route, link } = await oauthFixture()
    await unlink(link)
    await writeFile(link, `{"access":"${AUTH_CONTENT_MARKER}"}`)
    const host = fakeHost()
    const result = await startOAuth(host, route)
    expect(result.ok).toBe(false)
    expect(result.ok ? "" : result.reason).toContain(`\`${link}\` is a regular file`)
    expect(result.ok ? "" : result.reason).not.toContain(AUTH_CONTENT_MARKER)
    expect(host.requests).toEqual([])
  })

  test("<data-dir>/opencode that is a symlink, or that holds another symlink, is refused before the spawn", async () => {
    const { route, root } = await oauthFixture()
    await symlink(join(root, "elsewhere"), join(route.dataDir, "opencode", "storage"))
    const host = fakeHost()
    const extra = await startOAuth(host, route)
    expect(extra.ok ? "" : extra.reason).toContain("`auth.json` is the only symlink allowed")
    const linkedDir = join(root, "linked-data")
    await mkdir(linkedDir)
    await symlink(join(route.dataDir, "opencode"), join(linkedDir, "opencode"))
    const linked = await startOAuth(host, { ...route, dataDir: linkedDir })
    expect(linked.ok ? "" : linked.reason).toContain(`\`${join(linkedDir, "opencode")}\` is a symlink`)
    expect(host.requests).toEqual([])
  })

  test("a data directory overlapping the user's own opencode store or the prepared directory is refused before the spawn", async () => {
    const { route } = await oauthFixture()
    const host = fakeHost()
    // The data directory is the home's `.local/share`, which contains the user's store.
    const store = join(route.home!, ".local", "share")
    await mkdir(join(store, "opencode-link"), { recursive: true })
    const inStore = await startOAuth(host, { ...route, dataDir: store })
    expect(inStore.ok ? "" : inStore.reason).toMatch(/OAuth data directory|auth/)
    const inPrepared = join(route.prepared, "data")
    await mkdir(join(inPrepared, "opencode"), { recursive: true })
    await symlink(join(route.home!, ".local", "share", "opencode", "auth.json"), join(inPrepared, "opencode", "auth.json"))
    const prepared = await startOAuth(host, { ...route, dataDir: inPrepared })
    expect(prepared.ok ? "" : prepared.reason).toContain("inside the prepared directory")
    expect(host.requests).toEqual([])
  })

  test("a data directory that resolves to the scratch parent, through `..` or a symlink, is refused before the spawn; nothing is deleted", async () => {
    const { route, root } = await oauthFixture()
    const scratchParent = join(root, "scratch")
    await mkdir(join(scratchParent, "sub"), { recursive: true })
    await writeFile(join(scratchParent, "keep.txt"), "keep")
    await symlink(scratchParent, join(root, "alias"))
    await mkdir(join(scratchParent, "opencode"), { recursive: true })
    await symlink(join(route.home!, ".local", "share", "opencode", "auth.json"), join(scratchParent, "opencode", "auth.json"))
    for (const dataDir of [join(scratchParent, "sub", ".."), join(root, "alias")]) {
      const host = fakeHost()
      const result = await startOAuth(host, { ...route, dataDir }, { scratchParent })
      expect(result.ok).toBe(false)
      expect(result.ok ? "" : result.reason).toContain("which contains the managed host's private root")
      expect(host.requests).toEqual([])
      expect(await readFile(join(scratchParent, "keep.txt"), "utf8")).toBe("keep")
      expect((await readdir(scratchParent)).sort()).toEqual(["keep.txt", "opencode", "sub"])
    }
  })

  test("a symlink retargeted while the host ran fails the post-stop check, and the data directory is kept", async () => {
    const { route, link, target } = await oauthFixture()
    const result = await startOAuth(fakeHost(), route)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    await unlink(link)
    await symlink(`${target}.elsewhere`, link)
    const stopped = await result.host.stop()
    expect(stopped.confirmed).toBe(true)
    expect(stopped.postStop?.problems).toEqual([`after the host exited, \`${link}\` points to \`${target}.elsewhere\`; it must point to \`${target}\` exactly`])
    expect(await lstat(route.dataDir).then((info) => info.isDirectory())).toBe(true)
  })

  test("the seeded lock, or any other seeded file, rewritten while the host ran fails the post-stop check", async () => {
    for (const file of [["package-lock.json"], ["node_modules", "@opencode-ai", "plugin", "package.json"]]) {
      const { route } = await oauthFixture()
      const host = fakeHost()
      const result = await startOAuth(host, route)
      expect(result.ok).toBe(true)
      if (!result.ok) return
      await writeFile(join(host.requests[0]!.env.XDG_CONFIG_HOME!, "opencode", ...file), "{}\n")
      const stopped = await result.host.stop()
      const problems = stopped.postStop?.problems.join("\n") ?? ""
      expect(problems, file.join("/")).toContain("after the host exited, the seeded config tree's digest (less the host's own `.gitignore`) is")
      if (file.length === 1) expect(problems).toContain("after the host exited, the seeded config lock's sha256 is")
    }
  })

  test("the host's own .gitignore, byte for byte, is the one file allowed beyond the seed", async () => {
    for (const [content, allowed] of [
      ["node_modules\npackage.json\npackage-lock.json\nbun.lock\n.gitignore", true],
      ["node_modules\n", false],
    ] as const) {
      const { route } = await oauthFixture()
      const host = fakeHost()
      const result = await startOAuth(host, route)
      if (!result.ok) throw new Error(result.reason)
      await writeFile(join(host.requests[0]!.env.XDG_CONFIG_HOME!, "opencode", HOST_CONFIG_GITIGNORE.path), content)
      const stopped = await result.host.stop()
      expect(stopped.postStop?.problems.length === 0, content).toBe(allowed)
    }
  })

  test("an unconfirmed exit establishes no post-stop check", async () => {
    const { route } = await oauthFixture()
    const result = await startOAuth(fakeHost({ exitsOn: "never" }), route, { stopMs: 10 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const stopped = await result.host.stop()
    expect(stopped.confirmed).toBe(false)
    expect(stopped.postStop).toEqual({ held: [], problems: ["the host's exit was not confirmed; post-stop checks not established"] })
  })

  test("config and registry drift refuse the OAuth host and stop it", async () => {
    const { route } = await oauthFixture()
    const drifted = await startOAuth(fakeHost(), route, {}, (config) => ({ ...config, plugin: [] }))
    expect(drifted.ok ? "" : drifted.reason).toContain("the host's effective config for")
    expect(drifted.ok ? null : drifted.stopped?.postStop?.problems).toEqual([])
    const registry = oauthRegistry(route) as { providers: { id: string }[] }
    registry.providers.pop()
    const unlisted = await startOAuth(fakeHost(), route, {}, undefined, registry)
    expect(unlisted.ok ? "" : unlisted.reason).toContain("is not the OAuth route's")
  })

  test("story 2-8c4 — a leftover session, a stored permission or a missing table in the store refuses before the spawn, by names and counts only", async () => {
    for (const [rows, omit, expected] of [
      [{ session: 3, message: 6 }, [], "holds session=3, message=6"],
      [{ permission: 1 }, [], "holds permission=1"],
      [{}, ["credential"], "has no table `credential`"],
    ] as const) {
      const { route } = await oauthFixture()
      await fakeStore(route.dataDir, rows, omit)
      const host = fakeHost()
      const result = await startOAuth(host, route)
      expect(result.ok).toBe(false)
      const reason = result.ok ? "" : result.reason
      expect(reason).toContain(`the OAuth data directory is refused: the OAuth store`)
      expect(reason).toContain(expected)
      expect(reason).not.toContain(ROW_CONTENT_MARKER)
      expect(host.requests).toEqual([])
    }
  })

  test("story 2-8c4 — a session left in the store after the run fails the post-stop check, and the store is kept", async () => {
    const { route } = await oauthFixture()
    await fakeStore(route.dataDir)
    const result = await startOAuth(fakeHost(), route)
    expect(result.ok, result.ok ? "" : result.reason).toBe(true)
    if (!result.ok) return
    await fakeStore(route.dataDir, { session: 1, message: 2 })
    const stopped = await result.host.stop()
    expect(stopped.postStop?.problems.join("\n")).toContain("after the host exited, the OAuth store")
    expect(stopped.postStop?.problems.join("\n")).toContain("holds session=1, message=2; every named table must be empty")
    expect(await lstat(storeDatabasePath(route.dataDir)).then((info) => info.isFile())).toBe(true)
  })

  test("story 2-8c4 — the store is counted only once the data directory is proven disjoint from the user's own store and the prepared directory", async () => {
    const { route, root } = await oauthFixture()
    const userStore = join(route.home!, ".local", "share", "opencode")
    const inPrepared = join(route.prepared, "data")
    for (const [dataDir, expected] of [
      [join(userStore, "nested"), "inside the user's own opencode data directory"],
      [inPrepared, "inside the prepared directory"],
    ] as const) {
      await mkdir(join(dataDir, "opencode"), { recursive: true })
      await symlink(join(userStore, "auth.json"), join(dataDir, "opencode", "auth.json"))
      await fakeStore(dataDir, { session: 3 })
      const host = fakeHost()
      const result = await startOAuth(host, { ...route, dataDir }, { scratchParent: root })
      const reason = result.ok ? "" : result.reason
      expect(reason).toContain(expected)
      expect(reason).not.toContain("OAuth store")
      expect(host.requests).toEqual([])
    }
  })

  test("story 2-8c4 — a probe placeholder route: an attempt's nonempty store is recorded as expected probe state, never as an empty store", async () => {
    const { route, placeholder, link, target } = await probeFixture()
    const result = await startProbe(fakeHost(), route, placeholder)
    expect(result.ok, result.ok ? "" : result.reason).toBe(true)
    if (!result.ok) return
    await fakeStore(route.dataDir, { session: 1, message: 2, part: 4 })
    const stopped = await result.host.stop()
    expect(stopped.postStop?.problems).toEqual([])
    const held = stopped.postStop?.held ?? []
    expect(held[0]).toBe(`\`${link}\` is still a symlink to \`${target}\``)
    expect(held.at(-1)).toBe(
      "placeholder store after the run: session=1, message=2, part=4, permission=0, credential=0, account=0, account_state=0, control_account=0, " +
        `expected probe state (\`${storeDatabasePath(route.dataDir)}\`, a fresh probe-owned placeholder data directory; not an empty-store check)`,
    )
    expect(held.join("\n")).not.toContain("the OAuth store is empty")
    expect(held.join("\n")).not.toContain(ROW_CONTENT_MARKER)
  })

  test("story 2-8c4 — the probe expectation on a route that is not a fresh probe placeholder is refused before the spawn", async () => {
    const cases: [string, () => Promise<{ route: OAuthRoute; placeholder: ProbePlaceholderStore }>, string][] = [
      ["an ordinary data directory", async () => ({ route: (await oauthFixture()).route, placeholder: (await probeFixture()).placeholder }), "is not a probe placeholder"],
      [
        "a scratch that is not the probe's",
        async () => {
          const { route } = await probeFixture()
          return { route, placeholder: { kind: "probe-placeholder", scratch: await parent() } }
        },
        "directly in the system temp directory",
      ],
      [
        "a placeholder store that already has a database, even an empty one",
        async () => {
          const fixture = await probeFixture()
          await fakeStore(fixture.route.dataDir)
          return fixture
        },
        "is not fresh (it already has a database)",
      ],
      [
        "a home that is not the placeholder's own",
        async () => {
          const fixture = await probeFixture()
          const other = await oauthFixture()
          await unlink(fixture.link)
          await symlink(other.target, fixture.link)
          return { ...fixture, route: { ...fixture.route, home: other.route.home! } }
        },
        "is not the placeholder's own",
      ],
    ]
    for (const [name, make, expected] of cases) {
      const { route, placeholder } = await make()
      const host = fakeHost()
      const result = await startProbe(host, route, placeholder)
      expect(result.ok, name).toBe(false)
      expect(result.ok ? "" : result.reason, name).toContain(expected)
      expect(host.requests, name).toEqual([])
    }
  })

  test("story 2-8c4 — with the probe expectation, a retargeted symlink or a rewritten seeded config still fails the post-stop check", async () => {
    const retargeted = await probeFixture()
    const first = await startProbe(fakeHost(), retargeted.route, retargeted.placeholder)
    if (!first.ok) throw new Error(first.reason)
    await fakeStore(retargeted.route.dataDir, { session: 1 })
    await unlink(retargeted.link)
    await symlink(`${retargeted.target}.elsewhere`, retargeted.link)
    const linkProblems = (await first.host.stop()).postStop?.problems ?? []
    expect(linkProblems).toEqual([`after the host exited, \`${retargeted.link}\` points to \`${retargeted.target}.elsewhere\`; it must point to \`${retargeted.target}\` exactly`])

    const seeded = await probeFixture()
    const host = fakeHost()
    const second = await startProbe(host, seeded.route, seeded.placeholder)
    if (!second.ok) throw new Error(second.reason)
    await writeFile(join(host.requests[0]!.env.XDG_CONFIG_HOME!, "opencode", "package-lock.json"), "{}\n")
    const seedProblems = (await second.host.stop()).postStop?.problems.join("\n") ?? ""
    expect(seedProblems).toContain("after the host exited, the seeded config lock's sha256 is")
    expect(seedProblems).toContain("after the host exited, the seeded config tree's digest")
  })

  test("story 2-8c4 — `ManagedHostOptions`, which the launcher starts with, has no field for the probe expectation", async () => {
    const { route, placeholder } = await probeFixture()
    // @ts-expect-error the probe expectation reaches the host only through `startProbePlaceholderHost`.
    const options: ManagedHostOptions = { mode: "oauth", oauth: route, placeholder }
    // Passed anyway, it is ignored: the post-stop guard is the ordinary one, and a session left behind fails it.
    const result = await startManagedHost({ ...(await oauthOptions(fakeHost(), route)), ...options })
    if (!result.ok) throw new Error(result.reason)
    await fakeStore(route.dataDir, { session: 1 })
    expect((await result.host.stop()).postStop?.problems.join("\n")).toContain("holds session=1; every named table must be empty")
  })

  test("story 2-8c8 — `identifyBinary` and `checkPrepared` give the refusal text `startManagedHost` gives, reading only the binary and the prepared directory", async () => {
    const { route } = await oauthFixture()
    const hashed: string[] = []
    const wrongHash = { binary: "/opt/opencode", resolveBinary: async (path: string) => path, hashFile: async (path: string) => (hashed.push(path), "0".repeat(64)) }
    const identified = await identifyBinary(wrongHash)
    const host = fakeHost()
    const started = await startOAuth(host, route, wrongHash)
    expect(identified).toEqual({ ok: false, reason: started.ok ? "" : started.reason })
    expect(hashed).toEqual(["/opt/opencode", "/opt/opencode"])
    expect(host.requests).toEqual([])

    const unreadable = await identifyBinary({ binary: "/opt/opencode", resolveBinary: async () => { throw new Error("ENOENT") } })
    expect(unreadable).toEqual({ ok: false, reason: "the opencode binary could not be identified: ENOENT" })
    expect(await identifyBinary({ ...wrongHash, hashFile: async () => MEASURED_HOST.sha256 })).toEqual({ ok: true, binary: "/opt/opencode", sha256: MEASURED_HOST.sha256 })
    const custom = { version: "0.0.1", sha256: "1".repeat(64) }
    expect((await identifyBinary({ ...wrongHash, hashFile: async () => custom.sha256, measured: custom })).ok).toBe(true)

    expect((await checkPrepared(route.prepared, route.pins!)).ok).toBe(true)
    await writeFile(join(route.prepared, route.pins!.catalogue.file), "{}\n")
    const prepared = await checkPrepared(route.prepared, route.pins!)
    const refused = await startOAuth(fakeHost(), route)
    expect(prepared.ok).toBe(false)
    expect(prepared.ok ? "" : prepared.reason).toBe(refused.ok ? "" : refused.reason)
    expect(prepared.ok ? "" : prepared.reason).toContain(`the prepared directory \`${route.prepared}\` is refused: the model catalogue`)
  })

  test("an unmeasured binary is refused before the payloads are even read", async () => {
    const { route } = await oauthFixture()
    await rm(route.prepared, { recursive: true })
    const host = fakeHost()
    const result = await startOAuth(host, route, { hashFile: async () => "0".repeat(64) })
    expect(result.ok ? "" : result.reason).toContain("the host is not the measured build")
    expect(host.requests).toEqual([])
  })
})

test("options without `mode` start the api-key host: the credential variable, the openai-compatible block, no OAuth fields", async () => {
  const host = fakeHost()
  const options: ManagedHostOptions = {
    block: BLOCK,
    credential: SECRET,
    binary: "/opt/opencode",
    resolveBinary: async (path) => path,
    hashFile: async () => MEASURED_HOST.sha256,
    spawn: host.spawn,
    fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, reportedFor(BLOCK)),
    scratchParent: await parent(),
    signals: null,
    stopMs: 50,
  }
  const result = await startManagedHost(options)
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(host.requests[0]!.env[BLOCK.apiKeyEnv]).toBe(SECRET)
  expect(result.host.config).toEqual(hostConfig(BLOCK))
  expect(result.host.oauth).toBeUndefined()
  const stopped = await result.host.stop()
  expect(stopped.postStop).toBeUndefined()
})

/**
 * Deferred-work 2149: a credential shorter than MIN_CREDENTIAL_LENGTH after
 * trimming would make redaction blank ordinary text, so it is refused; a
 * credential that passes is used exactly as given.
 */
describe("the credential length rule", () => {
  test("16 characters after trimming is the minimum, padding cannot make a short value pass, and no value is echoed", () => {
    expect(MIN_CREDENTIAL_LENGTH).toBe(16)
    const short = "shortMarkQ7zx15"
    expect(short).toHaveLength(15)
    const exact = "exactMarkQ7zx16c"
    expect(exact).toHaveLength(16)
    expect(credentialLengthProblem(short)).toContain("shorter than 16 characters once leading and trailing whitespace is ignored")
    expect(credentialLengthProblem(`   ${short}   `)).not.toBeNull()
    expect(credentialLengthProblem(exact)).toBeNull()
    expect(credentialLengthProblem(`  ${exact}  `)).toBeNull()
    for (const value of [undefined, 7, null]) expect(credentialLengthProblem(value)).not.toBeNull()
    expect(credentialLengthProblem(short)).not.toContain(short)
  })

  test("startManagedHost refuses a short api-key credential before reading the binary, creating a directory or spawning", async () => {
    const host = fakeHost()
    const calls: string[] = []
    const scratchParent = await parent()
    const result = await start(host, {
      credential: "hostShortMk9",
      resolveBinary: async (path) => (calls.push(`resolve ${path}`), path),
      hashFile: async () => (calls.push("hash"), MEASURED_HOST.sha256),
      fetch: async (url) => (calls.push(`fetch ${url}`), new Response("no", { status: 500 })),
      scratchParent,
    })
    expect(result).toEqual({
      ok: false,
      reason: `the managed host is refused: ${credentialLengthProblem("hostShortMk9")}`,
      stopped: null,
    })
    if (!result.ok) expect(result.reason).not.toContain("hostShortMk9")
    expect(calls).toEqual([])
    expect(host.requests).toEqual([])
    expect(await readdir(scratchParent)).toEqual([])
  })
})

describe("several provider blocks: one host, one provider per block", () => {
  const ROUTER: ProviderBlock = { id: "router", npm: OPENAI_COMPATIBLE_NPM, baseURL: "http://127.0.0.1:9/relay/p/router", apiKeyEnv: "MAD_ROUTER_KEY", models: ["nvidia/m1:free", "m2"] }
  const GOOGLE: ProviderBlock = { id: "google", npm: OPENAI_COMPATIBLE_NPM, baseURL: "http://127.0.0.1:9/relay/p/google", apiKeyEnv: "MAD_GOOGLE_KEY", models: ["g1"] }
  const BOTH = [ROUTER, GOOGLE] as const

  /** What a healthy host reports for `blocks`: the generated config, each credential resolved, and the host's own defaults. */
  function reportedForBlocks(blocks: readonly ProviderBlock[], patch: (config: Record<string, unknown>) => void = () => {}): Record<string, unknown> {
    const generated = structuredClone(hostConfig(blocks)) as Record<string, unknown>
    for (const entry of Object.values(generated.provider as Record<string, Record<string, Record<string, unknown>>>)) entry.options!.apiKey = SECRET
    const config: Record<string, unknown> = { ...generated, command: {}, mode: {}, agent: {}, username: "unknown" }
    patch(config)
    return config
  }

  function registryForBlocks(blocks: readonly ProviderBlock[]): { providers: unknown[] } {
    return { providers: blocks.map((block) => (registryFor(block) as { providers: unknown[] }).providers[0]) }
  }

  async function startBoth(host: FakeHost, config: unknown = reportedForBlocks(BOTH), registry: unknown = registryForBlocks(BOTH), overrides: Partial<ApiKeyHostOptions> = {}) {
    return start(host, {
      block: undefined,
      blocks: BOTH,
      fetch: fetchFor({ healthy: true, version: MEASURED_HOST.version }, config, registry),
      ...overrides,
    })
  }

  test("the config enables every block's provider, each openai-compatible with its own URL and variable; the first block's first model is the default", () => {
    const config = hostConfig(BOTH)
    expect(config.enabled_providers).toEqual(["router", "google"])
    expect(config.model).toBe("router/nvidia/m1:free")
    expect(config.small_model).toBe("router/nvidia/m1:free")
    expect(config.provider).toEqual({
      router: { npm: OPENAI_COMPATIBLE_NPM, name: "router", options: { baseURL: ROUTER.baseURL, apiKey: "{env:MAD_ROUTER_KEY}" }, models: { "nvidia/m1:free": { name: "nvidia/m1:free" }, m2: { name: "m2" } } },
      google: { npm: OPENAI_COMPATIBLE_NPM, name: "google", options: { baseURL: GOOGLE.baseURL, apiKey: "{env:MAD_GOOGLE_KEY}" }, models: { g1: { name: "g1" } } },
    })
    // One block given alone or as a list of one is the same config.
    expect(hostConfig([BLOCK])).toEqual(hostConfig(BLOCK))
  })

  test("a healthy host: each block's variable carries the one credential, nothing else is added, and the written config holds none", async () => {
    const host = fakeHost()
    const started = await startBoth(host)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const env = host.requests[0]!.env
    expect(env.MAD_ROUTER_KEY).toBe(SECRET)
    expect(env.MAD_GOOGLE_KEY).toBe(SECRET)
    expect(Object.keys(env).sort()).toEqual(
      ["HOME", "MAD_GOOGLE_KEY", "MAD_ROUTER_KEY", "OPENCODE_CONFIG", "OPENCODE_DISABLE_MODELS_FETCH", "OPENCODE_DISABLE_PROJECT_CONFIG", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"].sort(),
    )
    const configText = await Bun.file(env.OPENCODE_CONFIG!).text()
    expect(JSON.parse(configText)).toEqual(hostConfig(BOTH))
    expect(configText).not.toContain(SECRET)
    expect(JSON.stringify(started.host)).not.toContain(SECRET)
    await started.host.stop()
  })

  test("blocks are checked together: none, an id twice in any case, and each block's own problem naming its provider; one block keeps its own reasons", () => {
    expect(providerBlocksProblems([])).toEqual(["no provider block is given"])
    expect(providerBlocksProblems([ROUTER, { ...GOOGLE, id: "Router" }])).toEqual(["the provider id `Router` is given twice"])
    const bad = { ...GOOGLE, npm: "@ai-sdk/anthropic", models: [] }
    expect(providerBlocksProblems([ROUTER, bad])).toEqual(providerBlockProblems(bad).map((problem) => `provider \`google\`: ${problem}`))
    expect(providerBlocksProblems([bad])).toEqual(providerBlockProblems(bad))
    expect(providerBlocksProblems(BOTH)).toEqual([])
  })

  test("refused before anything is spawned: both `block` and `blocks`, no block, or a repeated id", async () => {
    for (const [name, overrides, why] of [
      ["both forms", { block: BLOCK, blocks: BOTH }, "both `block` and `blocks` are given"],
      ["no block", { block: undefined, blocks: [] }, "no provider block is given"],
      ["a repeated id", { block: undefined, blocks: [ROUTER, { ...GOOGLE, id: "router" }] }, "the provider id `router` is given twice"],
    ] as const) {
      const host = fakeHost()
      const started = await start(host, overrides as Partial<ApiKeyHostOptions>)
      expect(started.ok, name).toBe(false)
      if (!started.ok) expect(started.reason, name).toContain(why)
      expect(host.requests, name).toEqual([])
    }
  })

  test("config drift: a block's provider missing, one more provider, or one block's models changed is refused and named", async () => {
    const missing = await startBoth(fakeHost(), reportedForBlocks([ROUTER]))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.reason).toContain("`provider` holds `router`; exactly `router`, `google` are allowed")
    const extra = await startBoth(
      fakeHost(),
      reportedForBlocks(BOTH, (config) => {
        ;(config.provider as Record<string, unknown>).anthropic = { npm: "@ai-sdk/anthropic", options: { apiKey: SECRET } }
      }),
    )
    expect(extra.ok).toBe(false)
    if (!extra.ok) {
      expect(extra.reason).toContain("`provider` holds `router`, `google`, `anthropic`; exactly `router`, `google` are allowed")
      expect(extra.reason).not.toContain(SECRET)
    }
    const changed = await startBoth(
      fakeHost(),
      reportedForBlocks(BOTH, (config) => {
        ;(config.provider as Record<string, Record<string, unknown>>).google!.models = { g2: { name: "g2" } }
      }),
    )
    expect(changed.ok).toBe(false)
    if (!changed.ok) expect(changed.reason).toContain("provider `google`'s models are")
    // The drift check alone: a healthy report of both blocks shows none.
    expect(configDrift(reportedForBlocks(BOTH), hostConfig(BOTH), BOTH, [SECRET])).toEqual([])
  })

  test("registry drift: a block's provider missing, one more provider, or one block's models changed is refused and named", async () => {
    const missing = await startBoth(fakeHost(), reportedForBlocks(BOTH), registryForBlocks([GOOGLE]))
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.reason).toContain("is not the blocks'")
      expect(missing.reason).toContain('the provider registry lists ["google"]; exactly the providers `router`, `google` are allowed')
    }
    const extra = registryForBlocks(BOTH)
    extra.providers.push({ id: "opencode", models: {} })
    expect(providerRegistryDrift(extra, BOTH)).toEqual(['the provider registry lists ["router","google","opencode"]; exactly the providers `router`, `google` are allowed'])
    // As many providers as blocks, but one of them another provider's: refused by id, not by count.
    const swapped = registryForBlocks([ROUTER, { ...GOOGLE, id: "opencode" }])
    expect(providerRegistryDrift(swapped, BOTH)).toEqual(['the provider registry lists ["router","opencode"]; exactly the providers `router`, `google` are allowed'])
    expect(providerRegistryDrift(registryForBlocks([{ ...BLOCK, id: "opencode" }]), BLOCK)).toEqual(['the provider registry lists ["opencode"]; exactly one provider, `stub`, is allowed'])
    const changed = registryForBlocks([ROUTER, { ...GOOGLE, models: ["g2"] }])
    expect(providerRegistryDrift(changed, BOTH)).toEqual(['the registry\'s `google` offers ["g2"]; the block names ["g1"]'])
    expect(providerRegistryDrift(registryForBlocks(BOTH), BOTH)).toEqual([])
  })
})
