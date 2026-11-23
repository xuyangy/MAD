/**
 * Story 2-8c2 — the relay between the managed host and the provider, which
 * admits, forwards and measures every physical request.
 *
 * The measured host (opencode 1.18.32) sends more physical requests than MAD's
 * port calls: it retries a failed request itself (F2), and a host tool step is a
 * further request whose usage the settled message does not carry (F3, N2). It
 * also keeps a request open after MAD has settled its attempt (H1). All four are
 * in `ablation/evidence/host-accounting-2026-09-24.json`. The relay puts every
 * physical request back under admission:
 *
 * - **Attribution.** The measured host stamps `x-session-affinity` and
 *   `X-Session-Id` with its session id on every provider request, and the
 *   backend opens one session per attempt. A request is forwarded only when both
 *   headers are present, equal, and name a session the backend opened with the
 *   attempt's admission handle. This header is a fact about the measured host,
 *   re-verified by the accounting probe, not an opencode contract.
 * - **Only the host.** A request must carry this relay's host key, a random
 *   string made when the relay starts and given only to the host it fronts. Only
 *   a completion request is forwarded, and a streamed one only when it asks for
 *   the usage chunk (`stream_options.include_usage`), which the measured host
 *   does for every `@ai-sdk/openai-compatible` provider.
 * - **Admission before forwarding.** A session's first request is the attempt the
 *   stage already admitted. Each later one (a tool step) is admitted through the
 *   handle first, which asks the stage's ledger gate and then the journal's, and
 *   is forwarded only once that admission is durable.
 * - **Retries refused.** After a forwarded request failed (an error status, or a
 *   response that broke off), the session's next request is the host retrying
 *   it, and MAD's retry policy is the only one: it is refused, not admitted, not
 *   forwarded. So is a second request while one is still open.
 * - **Usage measured here.** A request's figure is the `usage` the provider
 *   returned for it: the SSE usage chunk, or the JSON body's field. A forwarded
 *   request without one, including an error status before any body, is
 *   `unknown`. An error status does not prove that nothing was billed.
 * - **Nothing stays open.** Closing a session aborts its open upstream request,
 *   waits for an admission still being decided, and refuses anything the host
 *   sends afterwards. A request that has not settled when the wait ends is
 *   settled `unknown` then, so no journal line is left in flight.
 * - **The credential.** The relay alone holds the provider credential and sets
 *   it upstream. The host holds only the host key, so the host process never
 *   holds the real one.
 * - **Providers.** The relay fronts one upstream (`upstream`, `credential`),
 *   whose base URL is `<origin>/relay`, or several named ones (`upstreams`), each
 *   at `<origin>/relay/p/<id>` (`baseURLFor`). A named route forwards to its own
 *   upstream with its own credential, and a request naming no configured provider
 *   is refused. An attempt's requests all go to the provider its first request
 *   named, and a rate-limited request is re-sent to the same one. Admission,
 *   sessions, retries and usage are shared by every route, and every credential
 *   is redacted from everything the relay returns or records.
 *
 * - **Rate limits, under protocol v2 only.** With `rateLimitRetry` (PROTOCOL-mad-debate-variants
 *   v2, D9), a forwarded request the provider answers HTTP 429 before any body is
 *   settled zero and marked `rateLimited`, and the relay itself re-sends the same
 *   body to the same model after a wait: the `Retry-After` or `X-RateLimit-Reset`
 *   the 429 named, else 10, 30 then 60 seconds, each capped at 120 seconds. Each
 *   re-send is a step admitted with `retryOf` against the same allowances, and is
 *   forwarded only once admitted. A fourth 429 settles `unknown` and is passed to
 *   the host, as every 429 is without the option. A 429 inside a stream that had
 *   begun is not a pre-body 429 and is not retried. A stream is read for its
 *   usage and for one event by event, as the SSE format frames it
 *   (`StreamEventReader`), at most `RATE_LIMIT_EVENT_LIMIT` characters per
 *   event; an event past that makes the figure unknown too, since nothing then
 *   shows it carried no rate limit. Each of these unknowns is settled, and the journal's halt latched, as
 *   soon as the status or the stream's event establishes it, before the rest of
 *   the body is read. The host sees only the last answer, so its own retry rule
 *   is unchanged.
 *
 * - **Pre-body errors and usage, under protocol v3 (draft).** With `PROTOCOL_V3_RESEND`, every status of
 *   `PROTOCOL_V3_RESEND_STATUSES` answered before any body is a known zero marked with its status and re-sent as
 *   above, at most five times (10, 30, 60, 120 then 240 seconds when none is named, each wait at most 300 seconds); a
 *   named wait over 300 seconds ends the chain, and the chain's last request stays a known zero: the host gets that
 *   error and the session is failed, so the attempt fails as a model error. Any other error status is unknown, as
 *   before. With `usageReading: "additive"`, a figure whose cached or reasoning count is outside its total, or that
 *   reports a cache write, is read without dropping any count (`usageFrom`), and a stream's last readable figure is
 *   the request's.
 *
 * Every refusal is a local `400`, which the measured host does not retry (the
 * probe's `400` scenario).
 */

import { randomUUID } from "node:crypto"

import type { AdmissionSettlement, AdmittedTurn, StepDecision, StepRetry } from "../core/ports/admission.ts"
import { addTokens, emptyTokenUsage, type TokenUsage } from "../core/domain/run-record.ts"
import type { MeteredUsage, RequestMeterPort, MeteredSession } from "../adapters/opencode/model-backend.ts"
import { credentialLengthProblem, redactText, secretForms } from "./managed-host.ts"

/** Every host key starts with this, so a record of a request can tell one from a provider credential. */
export const RELAY_KEY_PREFIX = "mad-relay-host-key-"

/** The path prefix the host's `baseURL` carries; the rest of the path is the provider's. */
const RELAY_PREFIX = "/relay"

/** The segment before a named provider's id: `/relay/p/<id>/…`. */
const PROVIDER_SEGMENT = "/p/"

/** A named provider's id: one plain path segment, as a provider block's id is. */
const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]*$/i

/** The provider paths the relay forwards: completion requests, and nothing else. */
const COMPLETION_PATHS = ["/chat/completions", "/completions"]

/** How long closing a session waits for an aborted request, or an admission, to settle. */
const DEFAULT_CLOSE_WAIT_MS = 5_000

/** How much of an upstream error body the relay reads before passing it on. */
const ERROR_BODY_LIMIT = 64 * 1024

/** Request headers never forwarded: the relay sets its own, and none may carry a key upstream. */
const DROPPED_REQUEST_HEADERS = ["host", "authorization", "x-api-key", "api-key", "content-length", "accept-encoding", "connection"]

/** Response headers never passed back to the host. */
const DROPPED_RESPONSE_HEADERS = ["content-length", "content-encoding", "transfer-encoding", "connection", "set-cookie"]

/** Protocol v2 (D9): the settlement reason for a rate limit the provider reported after its response began. */
export const IN_BODY_RATE_LIMIT = "the provider reported a rate limit after its response began, so what it billed is unknown"

/** Protocol v3 (D9): why a response that reported any error after it began has an unknown figure. */
export const IN_BODY_ERROR = "the provider reported an error after its response began, so what it billed is unknown"

/** Whether a parsed response object reports any error: an `error` that is an object or a non-empty string. */
export function reportsError(parsed: unknown): boolean {
  const error = (parsed as { error?: unknown } | null)?.error
  return (error !== null && typeof error === "object") || (typeof error === "string" && error.length > 0)
}

/** PROTOCOL-mad-debate-variants v2, D9: how the relay re-sends a request the provider answered HTTP 429 before any body. */
export interface RateLimitRetryPolicy {
  /** The waits used when a 429 names none, in order; their count is the most re-sends of one request. */
  delaysMs: readonly number[]
  /** No wait, named or default, is longer. */
  capMs: number
  /** The pre-body statuses that are known zeros and re-sent. Absent, 429 only (protocol v2). */
  statuses?: readonly number[]
  /** Protocol v3: a named wait longer than `capMs` is not shortened; it ends the chain. Absent, it is capped (v2). */
  namedOverCapEndsChain?: boolean
  /**
   * Protocol v3: when the chain ends, its last pre-body error stays a known zero and fails its attempt, rather than
   * settling unknown (v2's terminal 429).
   */
  terminalKnownZero?: boolean
  /**
   * Protocol v3: any error a response reports after it began (an `error` object in a stream event or in a body with
   * a success status), not only a rate limit, makes its figure unknown, whatever readable usage came before it.
   */
  anyErrorInBodyIsUnknown?: boolean
  /** Injected in tests; resolves after `ms`, or early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** Protocol v2's rule: three re-sends, waiting 10, 30 then 60 seconds when the 429 names no wait, each capped at 120 seconds. */
export const PROTOCOL_V2_RATE_LIMIT_RETRY: RateLimitRetryPolicy = Object.freeze({ delaysMs: Object.freeze([10_000, 30_000, 60_000]), capMs: 120_000 })

/** Protocol v3's pre-body error statuses (D9): each is a known zero and re-sent. */
export const PROTOCOL_V3_RESEND_STATUSES: readonly number[] = Object.freeze([408, 409, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529])

/**
 * Protocol v3's rule (D9): five re-sends of a pre-body error listed in `PROTOCOL_V3_RESEND_STATUSES`, waiting 10, 30,
 * 60, 120 then 240 seconds when the response names no wait, each wait at most 300 seconds; a named wait over that
 * ends the chain, and the chain's last request stays a known zero.
 */
export const PROTOCOL_V3_RESEND: RateLimitRetryPolicy = Object.freeze({
  delaysMs: Object.freeze([10_000, 30_000, 60_000, 120_000, 240_000]),
  capMs: 300_000,
  statuses: PROTOCOL_V3_RESEND_STATUSES,
  namedOverCapEndsChain: true,
  terminalKnownZero: true,
  anyErrorInBodyIsUnknown: true,
})

/**
 * How a usage figure is read: `strict` (protocols v1 and v2) refuses a cached or reasoning count outside its total
 * and any cache write; `additive` (protocol v3, D9) reads such a count in addition to the total, counts a cache
 * write as `cacheWrite`, and keeps a stream's last readable figure. Neither reads fewer tokens than reported.
 */
export type UsageReading = "strict" | "additive"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const IMF_FIXDATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/
const RFC850_DATE = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/
const ASCTIME_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) ([ \d]\d) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/

/**
 * An HTTP-date (RFC 9110 section 5.6.7) in milliseconds since the epoch, or
 * `null`: an IMF-fixdate, or one of the two obsolete forms, all in UTC. A
 * two-digit rfc850 year more than 50 years ahead of `now` is read as the most
 * recent past year with those digits.
 */
export function httpDate(text: string, now: number): number | null {
  const at = (year: number, month: string, day: number, hours: number, minutes: number, seconds: number): number | null => {
    const index = MONTHS.indexOf(month)
    if (index < 0 || day < 1 || day > 31 || hours > 23 || minutes > 59 || seconds > 60) return null
    const ms = Date.UTC(year, index, day, hours, minutes, seconds)
    return new Date(ms).getUTCDate() === day ? ms : null
  }
  let match = IMF_FIXDATE.exec(text)
  if (match !== null) return at(Number(match[3]), match[2]!, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6]))
  match = RFC850_DATE.exec(text)
  if (match !== null) {
    const current = new Date(now).getUTCFullYear()
    let year = current - (current % 100) + Number(match[3])
    if (year > current + 50) year -= 100
    return at(year, match[2]!, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6]))
  }
  match = ASCTIME_DATE.exec(text)
  if (match !== null) return at(Number(match[6]), match[1]!, Number(match[2]!.trim()), Number(match[3]), Number(match[4]), Number(match[5]))
  return null
}

/**
 * The wait a 429's headers name, in milliseconds, or `null` when they name none.
 * `Retry-After` is whole seconds or an HTTP-date (`httpDate`), and anything else
 * there is ignored; then `X-RateLimit-Reset`, an epoch in milliseconds
 * (OpenRouter's form) or seconds, or a number of seconds to wait.
 */
export function namedWaitMs(headers: Headers, now: number): number | null {
  const retryAfter = headers.get("retry-after")?.trim()
  if (retryAfter !== undefined && retryAfter !== "") {
    // RFC 9110: delay-seconds, or an HTTP-date in any of its three formats. Anything else names no wait.
    if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000
    const date = httpDate(retryAfter, now)
    if (date !== null) return Math.max(0, date - now)
  }
  const reset = headers.get("x-ratelimit-reset")?.trim()
  if (reset !== undefined && /^\d+(\.\d+)?$/.test(reset)) {
    const value = Number(reset)
    if (value >= 1e12) return Math.max(0, Math.round(value - now))
    if (value >= 1e9) return Math.max(0, Math.round(value * 1000 - now))
    return Math.max(0, Math.round(value * 1000))
  }
  return null
}

const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    signal.addEventListener("abort", done)
  })

/** One named provider the relay forwards to. */
export interface RelayUpstream {
  /** A plain id (letters, digits, `-` and `_`), the provider block's; its route is `/relay/p/<id>`. */
  id: string
  /** The provider's base URL, as `--provider-url` gave it. */
  url: string
  /** The provider's credential. Sent to this upstream as a bearer token and nowhere else. */
  credential: string
}

/** The relay's upstreams: exactly one of `upstream` with `credential`, or `upstreams`. */
export interface RequestMeterOptions {
  /** The one provider's base URL, as `--provider-url` gave it. */
  upstream?: string
  /** The one provider's credential. Sent upstream as a bearer token and nowhere else. */
  credential?: string
  /** Several named providers, each routed by its id; at least one, with distinct ids. */
  upstreams?: readonly RelayUpstream[]
  /** Injected in tests. */
  fetch?: (request: Request) => Promise<Response>
  /** How long `close` waits for an aborted request or a pending admission; defaults to five seconds. */
  closeWaitMs?: number
  now?: () => number
  /** PROTOCOL-mad-debate-variants v2, D9; absent, a 429 settles unknown as under v1. Its journal must be opened to accept it. */
  rateLimitRetry?: RateLimitRetryPolicy
  /** How usage figures are read (`UsageReading`). Absent, `strict`. */
  usageReading?: UsageReading
}

/** One request the relay received, whether or not it went upstream. */
export interface RelayEvent {
  at: number
  /** The session the request named, when it named one. */
  session: string | null
  /** The provider path, after the relay prefix and any provider route. */
  path: string
  /** The named provider the request was routed to, when the relay has named upstreams and the request named one of them. */
  provider?: string
  /** `forwarded`, or why it was refused. */
  outcome: "forwarded" | "refused"
  /** The physical request's place in its session (1 for the first), when forwarded. */
  step?: number
  /** The refusal's reason. */
  reason?: string
  /** The upstream status, when forwarded and answered. */
  status?: number
  /** What the forwarded request settled as. */
  settlement?: AdmissionSettlement
  /** Milliseconds from the session's close to the upstream request's end, when close ended it. */
  closedAfterClose?: number
  /** Protocol v2 (D9): the step this request re-sends after a 429. */
  retryOf?: number
  /** Protocol v2 (D9): the wait the relay planned after this request's 429, before re-sending it. */
  waitPlannedMs?: number
  /** Protocol v2 (D9): how long that wait actually lasted, and whether it ran to its end or was cut short by the attempt ending. */
  waitedMs?: number
  waitOutcome?: "completed" | "cancelled"
  /** Protocol v3 (D9): this request's pre-body error ended its chain as a known zero, and why it was not re-sent. */
  chainEnd?: "re-sends exhausted" | "named wait over the cap" | "attempt ended"
  /**
   * The admitting journal's id for the attempt's first physical request (`AdmittedTurn.physicalId`), when it
   * gave one: with `step`, it names this request's journal row.
   */
  attempt?: string
  /** The backend the response named as having served it (`servedByOf`), when it named one. */
  servedBy?: string
  /** This request's own id in the admitting journal (the attempt's `physicalId` for its first, the step's for a step), when it gave one. */
  request?: string
  /** When the upstream's response headers arrived (`at` is when the request was sent), when it answered. */
  respondedAt?: number
  /** When the request was settled, whatever it settled as. */
  settledAt?: number
}

/** The file in a run's bundle root that holds the relay's events (`RelayEvent`), one JSON object a line, written when the relay stops. */
export const RELAY_EVENTS_FILE = "relay-events.jsonl"

export interface RequestMeter extends RequestMeterPort {
  /** The `baseURL` the host's provider block points at, with one upstream; with named ones, the root of their routes. */
  readonly baseURL: string
  /** A named provider's `baseURL`, `<origin>/relay/p/<id>`; throws for an id the relay was not given, and with one unnamed upstream. */
  baseURLFor(id: string): string
  /** The key the host is given in place of the credential; the relay forwards nothing without it. */
  readonly hostKey: string
  /** Every request the relay received, in order. */
  events(): RelayEvent[]
  /** Closes every open session and stops listening. */
  stop(): Promise<void>
}

interface PhysicalRecord {
  step: number
  settled: Promise<AdmissionSettlement>
  /** Settles the request `unknown` now, if it has not settled. */
  expire(why: string): Promise<void>
}

interface SessionState {
  id: string
  admitted: AdmittedTurn
  records: PhysicalRecord[]
  busy: boolean
  failed: boolean
  closed: boolean
  closedAt?: number
  /** Aborts the request that is open, if one is. */
  abort?: AbortController
  /** A step admission being decided, which `close` waits for. */
  admitting?: Promise<unknown>
  /** The session's close, once asked for: closing twice returns the first result. */
  closing?: Promise<MeteredUsage>
  /** With named upstreams, the provider the session's first request was routed to; every later request must name it. */
  provider?: string
}

/** Where a request is forwarded: its upstream, the credential set there, and the provider id when named. */
interface Route {
  id: string | null
  upstream: string
  credential: string
}

/** The relay's routes from its options, or why they cannot be used. */
function relayRoutes(options: RequestMeterOptions): Route[] | string {
  const single = options.upstream !== undefined || options.credential !== undefined
  if (single && options.upstreams !== undefined) return "it was given both one upstream and named upstreams; give one form"
  if (!single) {
    const upstreams = options.upstreams ?? []
    if (upstreams.length === 0) return "it was given no upstream"
    const seen = new Set<string>()
    for (const upstream of upstreams) {
      if (!PROVIDER_ID.test(upstream.id)) return `the provider id \`${upstream.id}\` is not a plain identifier (letters, digits, \`-\` and \`_\`)`
      if (seen.has(upstream.id.toLowerCase())) return `the provider id \`${upstream.id}\` is given twice`
      seen.add(upstream.id.toLowerCase())
      const problem = credentialLengthProblem(upstream.credential)
      if (problem !== null) return `provider \`${upstream.id}\`: ${problem}`
    }
    return upstreams.map((upstream) => ({ id: upstream.id, upstream: upstream.url.replace(/\/+$/, ""), credential: upstream.credential }))
  }
  if (options.upstream === undefined || options.credential === undefined) return "one upstream needs both its URL and its credential"
  const problem = credentialLengthProblem(options.credential)
  if (problem !== null) return problem
  return [{ id: null, upstream: options.upstream.replace(/\/+$/, ""), credential: options.credential }]
}

/** Usage fields that report cache writes; MAD cannot tell how a provider counts them, so their presence makes a figure unusable. */
const CACHE_WRITE_FIELDS = ["cache_creation_input_tokens", "cache_write_tokens", "cache_creation_tokens"]

/**
 * A usage object as an OpenAI-compatible provider returns it, mapped to MAD's
 * five integers, or why it cannot be.
 */
export function usageFrom(value: unknown, reading: UsageReading = "strict"): TokenUsage | string {
  if (value === null || typeof value !== "object") return "the usage figure was not an object"
  const usage = value as Record<string, unknown>
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0
  const prompt = usage.prompt_tokens
  const completion = usage.completion_tokens
  if (!whole(prompt) || !whole(completion)) return "the usage figure had no whole prompt_tokens and completion_tokens"
  const promptDetails = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>
  const completionDetails = (usage.completion_tokens_details ?? {}) as Record<string, unknown>
  if (reading === "additive") return additiveUsage(usage, promptDetails, completionDetails, prompt, completion, whole)
  const writes = CACHE_WRITE_FIELDS.filter((field) => (usage[field] ?? promptDetails[field] ?? 0) !== 0)
  if (writes.length > 0) return `the usage figure reports cache writes (${writes.join(", ")}), which the relay cannot place`
  const cached = promptDetails.cached_tokens ?? 0
  const reasoning = completionDetails.reasoning_tokens ?? 0
  if (!whole(cached) || !whole(reasoning) || cached > prompt || reasoning > completion) {
    return "the usage figure's cached or reasoning count is not a part of its prompt or completion count"
  }
  // `completion_tokens` includes reasoning and `prompt_tokens` includes cached
  // input, and the ledger sums all five fields, so each is counted once.
  return { input: prompt - cached, output: completion - reasoning, reasoning, cacheRead: cached, cacheWrite: 0 }
}

/**
 * Protocol v3 (D9): a figure read so that it never counts fewer tokens than reported. A cached count larger than
 * the prompt count is cache read in addition to it, a reasoning count larger than the completion count is reasoning
 * in addition to it, and the largest cache-write count of `CACHE_WRITE_FIELDS`, top level or in
 * `prompt_tokens_details`, is `cacheWrite`. A count that is not a whole number, any of them, leaves the figure
 * unreadable.
 */
function additiveUsage(
  usage: Record<string, unknown>,
  promptDetails: Record<string, unknown>,
  completionDetails: Record<string, unknown>,
  prompt: number,
  completion: number,
  whole: (n: unknown) => n is number,
): TokenUsage | string {
  const cached = promptDetails.cached_tokens ?? 0
  const reasoning = completionDetails.reasoning_tokens ?? 0
  // Every cache-write count the figure gives, top level then `prompt_tokens_details`, must be whole; the largest is
  // counted, so no reading counts fewer than any field reported.
  const writes = [...CACHE_WRITE_FIELDS.map((field) => usage[field]), ...CACHE_WRITE_FIELDS.map((field) => promptDetails[field])].filter(
    (count) => count !== undefined && count !== null,
  )
  if (!whole(cached) || !whole(reasoning) || !writes.every(whole)) return "the usage figure's cached, reasoning or cache-write count is not a whole number"
  const write = Math.max(0, ...(writes as number[]))
  return {
    input: cached > prompt ? prompt : prompt - cached,
    output: reasoning > completion ? completion : completion - reasoning,
    reasoning,
    cacheRead: cached,
    cacheWrite: write,
  }
}

/**
 * Whether a parsed response object reports a rate limit as an error: an `error`
 * whose `code` is 429 or `rate_limit_exceeded`, or whose
 * `metadata.error_type` is `rate_limit_exceeded` (OpenRouter's mid-stream form).
 */
export function reportsRateLimit(parsed: unknown): boolean {
  const error = (parsed as { error?: unknown } | null)?.error
  if (error === null || typeof error !== "object") return false
  const { code, type, metadata } = error as { code?: unknown; type?: unknown; metadata?: { error_type?: unknown } }
  return code === 429 || code === "429" || code === "rate_limit_exceeded" || type === "rate_limit_exceeded" || metadata?.error_type === "rate_limit_exceeded"
}

/** Protocol v1: reads SSE text as it arrives and keeps the last `usage` a data line carried. */
/** The most characters of a backend name the relay records. */
const SERVED_BY_LIMIT = 200

/** The name a reader gives requests whose response named no backend; never recorded as a backend's own name. */
export const UNNAMED_BACKEND = "(unnamed)"

/**
 * The backend a response names as having served it: the top-level `provider`
 * an aggregator such as OpenRouter puts in each response or stream event, when
 * it is a non-empty string of at most `SERVED_BY_LIMIT` characters, trimmed, and
 * not `UNNAMED_BACKEND`; otherwise `null`. It is a label the response gives,
 * recorded as given.
 */
export function servedByOf(parsed: unknown): string | null {
  const provider = (parsed as { provider?: unknown } | null)?.provider
  if (typeof provider !== "string") return null
  const name = provider.trim()
  return name.length > 0 && name.length <= SERVED_BY_LIMIT && name !== UNNAMED_BACKEND ? name : null
}

class UsageScanner {
  constructor(private readonly reading: UsageReading = "strict") {}
  private buffer = ""
  usage: TokenUsage | null = null
  /** The first backend an event of the stream named (`servedByOf`). */
  servedBy: string | null = null
  /** Why a line that carried usage could not be read, if one could not. */
  unusable: string | null = null

  push(text: string): void {
    this.buffer += text
    let newline = this.buffer.indexOf("\n")
    while (newline >= 0) {
      this.line(this.buffer.slice(0, newline).replace(/\r$/, ""))
      this.buffer = this.buffer.slice(newline + 1)
      newline = this.buffer.indexOf("\n")
    }
  }

  end(): void {
    if (this.buffer.length > 0) this.line(this.buffer)
    this.buffer = ""
  }

  private line(line: string): void {
    if (!line.startsWith("data:")) return
    const data = line.slice(5).trim()
    if (data === "" || data === "[DONE]") return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      // A line that is not JSON carries no figure; only one that names usage can hide one.
      if (data.includes("usage")) this.unreadable("a stream line that names usage was not JSON")
      return
    }
    this.servedBy ??= servedByOf(parsed)
    const usage = (parsed as { usage?: unknown } | null)?.usage
    if (usage === undefined || usage === null) return
    const mapped = usageFrom(usage, this.reading)
    if (typeof mapped === "string") this.unreadable(mapped)
    else this.readable(mapped)
  }

  /** Strict: the first unreadable figure stands. Additive (v3): it stands only while no readable one has come. */
  private unreadable(why: string): void {
    if (this.reading === "additive" && this.usage !== null) return
    this.unusable ??= why
  }

  /** Additive (v3): the last readable figure is the request's, whatever unreadable one came before it. */
  private readable(usage: TokenUsage): void {
    this.usage = usage
    if (this.reading === "additive") this.unusable = null
  }
}

/** Protocol v2 (D9): the most characters of one stream event, its unfinished line included, read for a rate limit. */
export const RATE_LIMIT_EVENT_LIMIT = 1_048_576

/** Protocol v2 (D9): why a stream whose event was too large to read for a rate limit has an unknown figure. */
export const OVERSIZED_STREAM_EVENT = `a stream event exceeded the ${RATE_LIMIT_EVENT_LIMIT} characters read for a rate limit, so what the provider billed is unknown`

/**
 * Protocol v2 (D9): reads a stream as the SSE format frames it, for its usage
 * and for a rate limit, in one forward pass. Lines end at CR, LF or CRLF, a CRLF
 * split across chunks included; a blank line ends an event; a field's value
 * loses one leading space; a comment line is skipped. Each complete event's
 * data lines, joined with newlines, are read once: a rate limit
 * (`reportsRateLimit`) is recorded, and a `usage` figure is kept as
 * `UsageScanner` keeps one. An event the stream did not end is read at `end()`
 * too. It holds at most `limit` characters of one event; past that it records
 * `oversized`, because an earlier usage figure cannot show that the rest
 * carries no rate limit. Once it has found a rate limit or an oversized event
 * the figure is unknown whatever follows, so it reads nothing more.
 */
export class StreamEventReader {
  rateLimited = false
  /** The first backend an event of the stream named (`servedByOf`). */
  servedBy: string | null = null
  oversized = false
  usage: TokenUsage | null = null
  /** Why an event that carried usage could not be read, if one could not. */
  unusable: string | null = null
  private line = ""
  private data: string[] = []
  private size = 0
  private skipLineFeed = false

  /** Protocol v3: an event that reported any error (not only a rate limit), when the reader is told to look for one. */
  errored = false

  constructor(
    private readonly limit = RATE_LIMIT_EVENT_LIMIT,
    private readonly reading: UsageReading = "strict",
    private readonly anyError = false,
  ) {}

  /** Whether the stream's figure is already unknown, so nothing more is read. */
  get decided(): boolean {
    return this.rateLimited || this.errored || this.oversized
  }

  push(text: string): void {
    let start = 0
    for (let at = 0; at < text.length && !this.decided; at += 1) {
      const code = text.charCodeAt(at)
      if (this.skipLineFeed) {
        this.skipLineFeed = false
        if (code === 10) {
          start = at + 1
          continue
        }
      }
      if (code !== 10 && code !== 13) continue
      this.grow(text.slice(start, at))
      if (this.oversized) return
      const line = this.line
      this.line = ""
      this.field(line)
      this.skipLineFeed = code === 13
      start = at + 1
    }
    if (!this.decided && start < text.length) this.grow(text.slice(start))
  }

  end(): void {
    if (this.decided) return
    if (this.line.length > 0) this.field(this.line)
    this.line = ""
    this.dispatch()
  }

  private grow(part: string): void {
    this.size += part.length
    if (this.size > this.limit) {
      this.oversized = true
      this.line = ""
      this.data = []
      return
    }
    this.line += part
  }

  private field(line: string): void {
    if (line === "") {
      this.dispatch()
      return
    }
    if (line.startsWith(":")) return
    const colon = line.indexOf(":")
    if ((colon < 0 ? line : line.slice(0, colon)) !== "data") return
    const value = colon < 0 ? "" : line.slice(colon + 1)
    this.data.push(value.startsWith(" ") ? value.slice(1) : value)
  }

  private dispatch(): void {
    const lines = this.data
    this.data = []
    this.size = 0
    if (lines.length === 0) return
    const data = lines.join("\n").trim()
    if (data === "" || data === "[DONE]") return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      // An event that is not JSON carries no figure; only one that names usage can hide one.
      if (data.includes("usage")) this.unreadable("a stream event that names usage was not JSON")
      return
    }
    this.servedBy ??= servedByOf(parsed)
    if (reportsRateLimit(parsed)) this.rateLimited = true
    else if (this.anyError && reportsError(parsed)) this.errored = true
    const usage = (parsed as { usage?: unknown } | null)?.usage
    if (usage === undefined || usage === null) return
    const mapped = usageFrom(usage, this.reading)
    if (typeof mapped === "string") this.unreadable(mapped)
    else this.readable(mapped)
  }

  /** Strict: the first unreadable figure stands. Additive (v3): it stands only while no readable one has come. */
  private unreadable(why: string): void {
    if (this.reading === "additive" && this.usage !== null) return
    this.unusable ??= why
  }

  /** Additive (v3): the last readable figure is the request's, whatever unreadable one came before it. */
  private readable(usage: TokenUsage): void {
    this.usage = usage
    if (this.reading === "additive") this.unusable = null
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** At most `limit` bytes of a body, read without buffering the rest. */
async function boundedText(response: Response, limit: number): Promise<string> {
  if (response.body === null) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < limit) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, limit))
}

export function startRequestMeter(options: RequestMeterOptions): RequestMeter {
  // A credential too short to redact safely, or upstreams that cannot be routed apart, are refused before the relay exists.
  const routes = relayRoutes(options)
  if (typeof routes === "string") throw new Error(`the relay is refused: ${routes}`)
  const named = routes[0]!.id !== null
  const send = options.fetch ?? ((request: Request) => fetch(request))
  const now = options.now ?? Date.now
  const closeWaitMs = options.closeWaitMs ?? DEFAULT_CLOSE_WAIT_MS
  const retryPolicy = options.rateLimitRetry
  const reading = options.usageReading ?? "strict"
  const hostKey = `${RELAY_KEY_PREFIX}${randomUUID()}`
  const secrets = routes.flatMap((route) => secretForms(route.credential))
  const sessions = new Map<string, SessionState>()
  const log: RelayEvent[] = []
  const redact = (text: string): string => redactText(text, secrets)

  const refusal = (reason: string): Response =>
    new Response(JSON.stringify({ error: { message: `MAD relay refused this request: ${redact(reason)}`, type: "mad_relay_refused" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    })

  const refuse = (event: Omit<RelayEvent, "outcome" | "at">, reason: string): Response => {
    log.push({ at: now(), ...event, outcome: "refused", reason: redact(reason) })
    return refusal(reason)
  }

  const passHeaders = (response: Response): Headers => {
    const headers = new Headers(response.headers)
    for (const name of DROPPED_RESPONSE_HEADERS) headers.delete(name)
    return headers
  }

  /** Forwards one admitted request and settles it; resolves with the host's response. */
  const forward = async (
    request: Request,
    body: ArrayBuffer,
    rest: string,
    route: Route,
    session: SessionState,
    step: number,
    settle: (settlement: AdmissionSettlement) => Promise<void>,
    resent = 0,
    retryOf?: number,
    physicalId?: string,
  ): Promise<Response> => {
    const event: RelayEvent = {
      at: now(),
      session: session.id,
      path: rest,
      ...(route.id === null ? {} : { provider: route.id }),
      outcome: "forwarded",
      step,
      ...(retryOf === undefined ? {} : { retryOf }),
      ...(session.admitted.physicalId === undefined ? {} : { attempt: session.admitted.physicalId }),
      ...(physicalId === undefined ? {} : { request: physicalId }),
    }
    log.push(event)
    let resolveSettled!: (settlement: AdmissionSettlement) => void
    const settled = new Promise<AdmissionSettlement>((resolve) => (resolveSettled = resolve))
    const unknown = (why: string): AdmissionSettlement => ({ kind: "unknown", why: redact(why) })
    /**
     * Protocol v2 (D9): set when a rate limit was settled unknown while its body was still arriving. The session
     * stays busy, and the upstream request abortable by its attempt's close, until the body ends, errors or is
     * cancelled; that later `finish` releases it.
     */
    let settledEarly = false
    /** Settles once, whichever of the response, the stream or the close wait comes first. `failed` refuses the session's next request as a retry. */
    /** `hold` keeps the session busy: a rate-limited request's re-send owns it until that re-send forwards or stops. */
    const finish = async (settlement: AdmissionSettlement, failed: boolean, hold = false): Promise<void> => {
      if (event.settlement !== undefined) {
        if (settledEarly && !hold) {
          settledEarly = false
          session.busy = false
          session.abort = undefined
        }
        return
      }
      event.settlement = settlement
      event.settledAt = now()
      if (session.closedAt !== undefined) event.closedAfterClose = now() - session.closedAt
      if (!hold) {
        session.busy = false
        session.abort = undefined
      }
      if (failed) session.failed = true
      try {
        await settle(settlement)
      } catch {
        // A settlement never rejects by contract; if one does, the record still resolves.
      } finally {
        resolveSettled(settlement)
      }
    }
    session.records.push({ step, settled, expire: (why) => finish(unknown(why), true) })

    const controller = new AbortController()
    session.abort = controller
    const headers = new Headers(request.headers)
    for (const name of DROPPED_REQUEST_HEADERS) headers.delete(name)
    headers.set("authorization", `Bearer ${route.credential}`)
    // Identity encoding, so the relay can read the usage in the body it passes on.
    headers.set("accept-encoding", "identity")
    const target = `${route.upstream}${rest}${new URL(request.url).search}`
    let response: Response
    try {
      response = await send(
        new Request(target, { method: request.method, headers, body: body.byteLength > 0 ? body : undefined, signal: controller.signal }),
      )
    } catch (error) {
      await finish(unknown(`the request was forwarded and failed before a response: ${messageOf(error)}`), true)
      return new Response(JSON.stringify({ error: { message: redact(messageOf(error)), type: "mad_relay_upstream" } }), {
        status: 502,
        headers: { "content-type": "application/json" },
      })
    }
    event.status = response.status
    event.respondedAt = now()

    // A pre-body status the policy re-sends (429 under v2, v3's list under v3), and the wait it names, if any.
    const resendable = retryPolicy !== undefined && (retryPolicy.statuses ?? [429]).includes(response.status)
    const named = resendable ? namedWaitMs(response.headers, now()) : null
    // Protocol v3: a named wait longer than the cap is not shortened; the chain ends at this request.
    const namedTooLong = resendable && retryPolicy!.namedOverCapEndsChain === true && named !== null && named > retryPolicy!.capMs
    if (resendable && !namedTooLong && resent < retryPolicy!.delaysMs.length && !session.closed) {
      const policy = retryPolicy!
      // Protocol v2 (D9): a 429 before any body produced nothing, so it is a known
      // zero, and the relay re-sends the same body itself once the wait is over.
      // The session stays busy from here until the re-send is forwarded or the
      // chain stops, so no other request of the attempt can slip in between.
      const waitMs = Math.min(named ?? policy.delaysMs[resent]!, policy.capMs)
      event.waitPlannedMs = waitMs
      const waiting = new AbortController()
      session.abort = waiting
      const hostGone = (): void => waiting.abort()
      request.signal.addEventListener("abort", hostGone)
      const ended = (): string | null =>
        session.closed ? "its attempt ended" : request.signal.aborted ? "the host abandoned the request" : null
      /** Ends the chain: the session is released as failed, so the host's next request is refused as a retry. */
      const stop = (why: string): Response => {
        request.signal.removeEventListener("abort", hostGone)
        session.failed = true
        session.busy = false
        session.abort = undefined
        return refuse({ session: session.id, path: rest, ...(route.id === null ? {} : { provider: route.id }) }, why)
      }
      // The status has arrived, so the 429 is recorded as zero now, before its body is disposed
      // of; the disposal is not awaited, so a provider that holds the body open delays nothing.
      const recorded = finish({ kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status: response.status } }, false, true)
      void response.body?.cancel().catch(() => undefined)
      await recorded
      const before = ended()
      if (before !== null) return stop(`${before} before a rate-limited request was re-sent`)
      const began = now()
      await (retryPolicy.sleep ?? abortableSleep)(waitMs, waiting.signal)
      event.waitedMs = now() - began
      event.waitOutcome = waiting.signal.aborted ? "cancelled" : "completed"
      const during = ended()
      if (during !== null) return stop(`${during} while a rate-limited request waited to be re-sent`)
      // The admission, the last check that the attempt and the host request are still
      // there, and the start of the re-send happen in one continuation, which `close`
      // awaits: nothing can end the attempt between the check and the send, and a
      // re-send that is not sent is settled not-issued before `close` returns.
      const admitting = (async (): Promise<{ forwarded: Promise<Response> } | { stopped: string }> => {
        let decision: StepDecision
        try {
          decision = await session.admitted.admitStep({ retryOf: step } satisfies StepRetry)
        } catch (error) {
          decision = { ok: false, cause: "runner-stop", reason: `the re-send's admission failed: ${messageOf(error)}` }
        }
        if (!decision.ok) return { stopped: `the re-send of a rate-limited request was refused: ${decision.reason}` }
        const gone = ended()
        if (gone !== null) {
          await decision.settle({ kind: "not-issued" }).catch(() => undefined)
          return { stopped: `${gone} while its re-send was being admitted` }
        }
        request.signal.removeEventListener("abort", hostGone)
        return { forwarded: forward(request, body, rest, route, session, decision.step, decision.settle, resent + 1, step, decision.physicalId) }
      })()
      session.admitting = admitting
      const outcome = await admitting
      session.admitting = undefined
      if ("stopped" in outcome) return stop(outcome.stopped)
      return outcome.forwarded
    }

    if (!response.ok && resendable && retryPolicy!.terminalKnownZero === true) {
      // Protocol v3 (D9): the chain's last pre-body error produced no output either, so it stays a known zero; the
      // host is given the error, and the session is failed, so the attempt fails as a model error. It is settled
      // as its status arrives, before the body is read; the session stays busy until the body is read.
      const zero: AdmissionSettlement = { kind: "usage", tokens: emptyTokenUsage(), rateLimited: { status: response.status } }
      event.chainEnd = namedTooLong ? "named wait over the cap" : session.closed ? "attempt ended" : "re-sends exhausted"
      settledEarly = true
      await finish(zero, true, true)
      let text = ""
      try {
        text = await boundedText(response, ERROR_BODY_LIMIT)
      } catch {
        // The body is the provider's; its loss changes nothing about the settlement.
      }
      await finish(zero, true)
      return new Response(redact(text), { status: response.status, headers: passHeaders(response) })
    }

    if (!response.ok) {
      const failure = unknown(`the provider answered HTTP ${response.status}, which carries no usage figure`)
      // Protocol v2 (D9): a 429 here (the third re-send's, or one the chain cannot re-send) is unknown by its
      // status alone, so it is settled, and the halt latches, before the body is read; the session stays
      // busy and the upstream request abortable until the body is read.
      if (retryPolicy !== undefined && response.status === 429) {
        settledEarly = true
        await finish(failure, true, true)
      }
      let text = ""
      try {
        text = await boundedText(response, ERROR_BODY_LIMIT)
      } catch {
        // The body is the provider's; its loss changes nothing about the settlement.
      }
      await finish(failure, true)
      return new Response(redact(text), { status: response.status, headers: passHeaders(response) })
    }

    const contentType = response.headers.get("content-type") ?? ""
    // Protocol v2 (D9) matches the media type as RFC 9110 defines it: before any parameter, case-insensitive.
    const streamed =
      retryPolicy === undefined ? contentType.includes("text/event-stream") : contentType.split(";")[0]!.trim().toLowerCase() === "text/event-stream"
    if (!streamed || response.body === null) {
      let text: string
      try {
        text = await response.text()
      } catch (error) {
        await finish(unknown(`the response body could not be read: ${messageOf(error)}`), true)
        return new Response(JSON.stringify({ error: { message: "the provider's response could not be read", type: "mad_relay_upstream" } }), {
          status: 502,
          headers: { "content-type": "application/json" },
        })
      }
      let usage: TokenUsage | string
      try {
        const parsed = JSON.parse(text) as { usage?: unknown }
        const served = servedByOf(parsed)
        if (served !== null) event.servedBy = redact(served)
        // Protocol v2 (D9): a rate limit reported in a body that had begun is not a pre-body 429, so it is unknown.
        usage =
          retryPolicy !== undefined && reportsRateLimit(parsed)
            ? IN_BODY_RATE_LIMIT
            : retryPolicy?.anyErrorInBodyIsUnknown === true && reportsError(parsed)
              ? IN_BODY_ERROR
              : usageFrom(parsed.usage, reading)
      } catch {
        usage = "the provider's response was not JSON"
      }
      // A complete answer with no figure is unknown, and not a failure: the host's next request is a step, not a retry.
      await finish(typeof usage === "string" ? unknown(usage) : { kind: "usage", tokens: usage }, usage === IN_BODY_RATE_LIMIT)
      return new Response(text, { status: response.status, headers: passHeaders(response) })
    }

    // Protocol v1 reads usage line by line, as it always has; protocol v2 (D9) reads usage and rate limits from
    // whole events, bounded, and stops reading once the figure is settled.
    const scanner = retryPolicy === undefined ? new UsageScanner(reading) : null
    const events = retryPolicy === undefined ? null : new StreamEventReader(RATE_LIMIT_EVENT_LIMIT, reading, retryPolicy.anyErrorInBodyIsUnknown === true)
    /** Protocol v2 (D9): why the stream's figure is unknown whatever usage it carried, once its events establish it. */
    const eventProblem = (): string | null =>
      events === null ? null : events.rateLimited ? IN_BODY_RATE_LIMIT : events.errored ? IN_BODY_ERROR : events.oversized ? OVERSIZED_STREAM_EVENT : null
    const decoder = new TextDecoder()
    const reader = response.body.getReader()
    const out = new ReadableStream<Uint8Array>({
      async pull(stream) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            scanner?.end()
            if (event.settlement === undefined) events?.end()
            const served = (scanner ?? events!).servedBy
            if (served !== null && event.servedBy === undefined) event.servedBy = redact(served)
            // Protocol v2 (D9): a rate limit reported inside a stream that had begun is unknown, whatever usage came with it, and is never re-sent.
            const problem = eventProblem()
            if (problem !== null) {
              await finish(unknown(problem), true)
              stream.close()
              return
            }
            const read = scanner ?? events!
            const why = read.unusable ?? (read.usage === null ? "the provider's stream ended with no usage figure" : null)
            await finish(why === null ? { kind: "usage", tokens: read.usage! } : unknown(why), false)
            stream.close()
            return
          }
          if (scanner !== null) scanner.push(decoder.decode(value, { stream: true }))
          else if (event.settlement === undefined) {
            events!.push(decoder.decode(value, { stream: true }))
            // Protocol v2 (D9): once a complete event reports a rate limit, or an event is too large to read, the
            // usage is unknown, so it is settled, and the halt latches, at once; the rest of the stream still
            // reaches the host unread, and the session stays busy and the upstream request abortable until the
            // stream ends.
            const problem = eventProblem()
            if (problem !== null) {
              settledEarly = true
              await finish(unknown(problem), true, true)
            }
          }
          const named = (scanner ?? events!).servedBy
          if (named !== null && event.servedBy === undefined) event.servedBy = redact(named)
          stream.enqueue(value)
        } catch (error) {
          await finish(unknown(`the provider's stream ended early: ${messageOf(error)}`), true)
          stream.error(error)
        }
      },
      async cancel() {
        controller.abort()
        await finish(unknown("the host stopped reading the provider's stream before it ended"), true)
      },
    })
    return new Response(out, { status: response.status, headers: passHeaders(response) })
  }

  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(`${RELAY_PREFIX}/`)) return refuse({ session: null, path: url.pathname }, "the path is not under the relay prefix")
    const affinity = request.headers.get("x-session-affinity")
    const sessionHeader = request.headers.get("x-session-id")
    const relayPath = url.pathname.slice(RELAY_PREFIX.length)
    if (request.headers.get("authorization") !== `Bearer ${hostKey}`) {
      return refuse({ session: affinity ?? sessionHeader, path: relayPath }, "it does not carry this relay's host key")
    }
    // With named upstreams the path names its provider, `/p/<id>/…`; the rest is that provider's path.
    let route = routes[0]!
    let rest = relayPath
    if (named) {
      const cut = relayPath.startsWith(PROVIDER_SEGMENT) ? relayPath.indexOf("/", PROVIDER_SEGMENT.length) : -1
      const id = cut < 0 ? null : relayPath.slice(PROVIDER_SEGMENT.length, cut)
      const found = id === null ? undefined : routes.find((candidate) => candidate.id === id)
      if (found === undefined) {
        return refuse(
          { session: affinity ?? sessionHeader, path: relayPath },
          `its path names no provider this relay routes to (${routes.map((candidate) => `\`${RELAY_PREFIX}${PROVIDER_SEGMENT}${candidate.id}\``).join(", ")})`,
        )
      }
      route = found
      rest = relayPath.slice(cut)
    }
    const at = { session: affinity ?? sessionHeader, path: rest, ...(route.id === null ? {} : { provider: route.id }) }
    if (request.method !== "POST" || !COMPLETION_PATHS.some((path) => rest.endsWith(path))) {
      return refuse(at, `only a completion request is forwarded, and this is ${request.method} ${rest}`)
    }
    if (affinity === null || sessionHeader === null) return refuse(at, "it names no session")
    if (affinity !== sessionHeader) return refuse(at, "its two session headers disagree")
    const session = sessions.get(affinity)
    if (session === undefined) return refuse(at, "its session was not opened with an admitted attempt")
    if (session.closed) return refuse(at, "its attempt has already ended")
    if (session.busy) return refuse(at, "another request of the same attempt is still open")
    if (session.failed) {
      return refuse(at, "it follows a failed request of the same attempt, and MAD's retry policy is the only retry")
    }
    if (session.provider !== undefined && session.provider !== route.id) {
      return refuse(at, `its attempt's requests go to provider \`${session.provider}\`, and this one names \`${route.id}\``)
    }
    session.busy = true
    let body: ArrayBuffer
    try {
      body = await request.arrayBuffer()
    } catch (error) {
      session.busy = false
      return refuse(at, `its body could not be read: ${messageOf(error)}`)
    }
    let parsed: { stream?: unknown; stream_options?: { include_usage?: unknown } } = {}
    try {
      parsed = JSON.parse(new TextDecoder().decode(body)) as typeof parsed
    } catch {
      session.busy = false
      return refuse(at, "its body is not JSON")
    }
    if (parsed.stream === true && parsed.stream_options?.include_usage !== true) {
      session.busy = false
      return refuse(at, "it streams without asking for the usage chunk (`stream_options.include_usage`), so its figure could not be measured")
    }
    if (session.closed) {
      session.busy = false
      return refuse(at, "its attempt ended while its body was being read")
    }
    const step = session.records.length + 1
    if (step === 1) {
      if (route.id !== null) session.provider = route.id
      return forward(request, body, rest, route, session, 1, (settlement) => session.admitted.settleFirst(settlement), 0, undefined, session.admitted.physicalId)
    }
    // The admission, and the not-issued settlement of a step whose attempt ended
    // meanwhile, are one promise, so `close` waits for both before it returns.
    const admitting = (async (): Promise<StepDecision | "ended"> => {
      let decision: StepDecision
      try {
        decision = await session.admitted.admitStep()
      } catch (error) {
        decision = { ok: false, cause: "runner-stop", reason: `the step's admission failed: ${messageOf(error)}` }
      }
      if (decision.ok && session.closed) {
        await decision.settle({ kind: "not-issued" }).catch(() => undefined)
        return "ended"
      }
      return decision
    })()
    session.admitting = admitting
    const decision = await admitting
    session.admitting = undefined
    if (decision === "ended") {
      session.busy = false
      return refuse(at, "its attempt ended while it was being admitted")
    }
    if (!decision.ok) {
      session.busy = false
      return refuse(at, `its admission was refused: ${decision.reason}`)
    }
    return forward(request, body, rest, route, session, decision.step, decision.settle, 0, undefined, decision.physicalId)
  }

  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: handle })

  /** Resolves when `promise` does, or after `ms`, whichever is first, and leaves no timer behind. */
  const within = async <T>(promise: Promise<T>, ms: number): Promise<T | "timed-out"> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([promise, new Promise<"timed-out">((resolve) => (timer = setTimeout(() => resolve("timed-out"), ms)))])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  const closeSession = (session: SessionState): Promise<MeteredUsage> => {
    session.closing ??= (async (): Promise<MeteredUsage> => {
      session.closed = true
      session.closedAt = now()
      session.abort?.abort()
      // An admission being decided settles its own step (not issued) once it returns.
      if (session.admitting !== undefined) await within(session.admitting, closeWaitMs)
      const settlements = await Promise.all(
        session.records.map(async (record) => {
          const settled = await within(record.settled, closeWaitMs)
          if (settled !== "timed-out") return settled
          await record.expire(`physical request ${record.step} did not settle within ${closeWaitMs}ms of the attempt ending`)
          return record.settled
        }),
      )
      if (session.records.length === 0) {
        // Nothing reached the provider: the host holds no credential, so no other
        // path to it exists. The attempt's first request is a known zero.
        await session.admitted.settleFirst({ kind: "usage", tokens: emptyTokenUsage() }).catch(() => undefined)
        return { kind: "usage", tokens: emptyTokenUsage(), physicalRequests: 0 }
      }
      const unknown = settlements.find((settlement) => settlement.kind !== "usage")
      if (unknown !== undefined) {
        return {
          kind: "unknown",
          why: unknown.kind === "unknown" ? unknown.why : "a physical request has no known figure",
          physicalRequests: session.records.length,
        }
      }
      const tokens = settlements.reduce(
        (total, settlement) => (settlement.kind === "usage" ? addTokens(total, settlement.tokens) : total),
        emptyTokenUsage(),
      )
      return { kind: "usage", tokens, physicalRequests: session.records.length }
    })()
    return session.closing
  }

  const baseURL = `http://127.0.0.1:${server.port}${RELAY_PREFIX}`
  return {
    baseURL,
    baseURLFor(id: string): string {
      if (!named) throw new Error("the relay has one unnamed upstream; its host uses `baseURL`")
      if (!routes.some((route) => route.id === id)) throw new Error(`the relay routes no provider \`${id}\``)
      return `${baseURL}${PROVIDER_SEGMENT}${id}`
    },
    hostKey,
    open(sessionID: string, admitted: AdmittedTurn): MeteredSession {
      const session: SessionState = { id: sessionID, admitted, records: [], busy: false, failed: false, closed: false }
      sessions.set(sessionID, session)
      return { close: () => closeSession(session) }
    },
    events: () => log.map((event) => ({ ...event })),
    async stop(): Promise<void> {
      await Promise.all([...sessions.values()].map((session) => closeSession(session)))
      server.stop(true)
    },
  }
}
