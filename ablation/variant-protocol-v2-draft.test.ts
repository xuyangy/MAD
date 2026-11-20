/**
 * The debate-variants protocol v2 draft against the code it describes: an
 * unfrozen draft of the same protocol id, whose D1–D8 are version 1's word for
 * word and whose rate-limit rule is the relay's `PROTOCOL_V2_RATE_LIMIT_RETRY`.
 * Version 1 stays what `VARIANT_PROTOCOL` pins.
 */

import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { VARIANT_PROTOCOL } from "./paired-gates.ts"
import { PROTOCOL_V2_RATE_LIMIT_RETRY } from "./request-meter.ts"
import { readFrozenProtocol } from "./schedule.ts"
import { VARIANT_PROTOCOL_ID } from "./variants.ts"

const REPO_ROOT = join(import.meta.dir, "..")
const V1 = join(REPO_ROOT, VARIANT_PROTOCOL.path)
const V2 = join(REPO_ROOT, "_bmad-output/specs/spec-mad-orchestrator/debate-variants-protocol-v2.md")
const field = (document: string, name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(document)?.[1]?.trim()
const section = (document: string, from: string, to: string) => document.slice(document.indexOf(from), document.indexOf(to))
const flat = (text: string) => text.replace(/\s+/g, " ")

describe("the debate-variants protocol v2 draft", () => {
  test("is an unfrozen draft of the same protocol, version 2; version 1 stays the pinned one", async () => {
    const document = await readFile(V2, "utf8")
    expect(field(document, "id")).toBe(VARIANT_PROTOCOL_ID)
    expect(field(document, "status")).toBe("draft")
    expect(field(document, "version")).toBe("2")
    expect(field(document, "frozen_hash")).toBe("PENDING")
    expect((await readFrozenProtocol(V2)).ok).toBe(false)
    expect(VARIANT_PROTOCOL).toMatchObject({ version: 1 })
    expect(await readFrozenProtocol(V1)).toEqual({ ok: true, id: VARIANT_PROTOCOL_ID, version: 1, hash: VARIANT_PROTOCOL.frozenHash! })
  })

  test("D1 to D8 are version 1's, word for word", async () => {
    const [v1, v2] = await Promise.all([readFile(V1, "utf8"), readFile(V2, "utf8")])
    expect(section(v2, "## D1.", "## D9.")).toBe(section(v1, "## D1.", "## D9."))
  })

  test("its rate-limit rule is the relay's: three re-sends at 10, 30 and 60 seconds when no wait is named, each capped at 120", async () => {
    const d9 = flat(section(await readFile(V2, "utf8"), "## D9.", "## D10."))
    const seconds = PROTOCOL_V2_RATE_LIMIT_RETRY.delaysMs.map((ms) => ms / 1000)
    expect(seconds).toEqual([10, 30, 60])
    expect(d9).toContain(`**${seconds[0]}, then ${seconds[1]}, then ${seconds[2]} seconds**`)
    expect(d9).toContain(`**capped at ${PROTOCOL_V2_RATE_LIMIT_RETRY.capMs / 1000} seconds**`)
    expect(d9).toContain(`**At most ${["zero", "one", "two", "three"][PROTOCOL_V2_RATE_LIMIT_RETRY.delaysMs.length]} re-sends** follow one request`)
    for (const phrase of [
      "**HTTP 429 before any response body**",
      "**known zero**",
      "**the same request body to the same model**",
      "**admitted before it is forwarded against the same allowances as any step**",
      "**The terminal exception:** a 429 to the third re-send is not a known zero; it is settled `unknown`",
      "it is an unknown amount whatever usage came with it, the halt latches, and it is never re-sent",
      "no other request of the attempt is forwarded",
      "on replay, a chain that breaks any of these is an integrity failure",
      "the requests settled rate-limited, the re-sends forwarded, and the re-sends settled not issued",
      "A re-send is a step, so it is never a newly issued attempt.",
      "an event larger than that is likewise an unknown amount",
    ]) {
      expect(d9, phrase).toContain(phrase)
    }
  })
})
