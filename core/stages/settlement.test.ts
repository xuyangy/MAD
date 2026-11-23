import { describe, expect, test } from "bun:test"

import type { AdmittedTurn, StepDecision } from "../ports/admission.ts"
import { cancelledTurn } from "../ports/model-backend.ts"
import { settlementOf, stageGatedTurn } from "./settlement.ts"

describe("settlementOf — story 2-8c3a's `abandoned`", () => {
  test("an abandoned unknown keeps the flag on its settlement", () => {
    expect(
      settlementOf({ ok: false, slot: "s", failure: "cancelled", message: "m", usageUnknown: { executionId: "e", why: "w", abandoned: true } }, false),
    ).toEqual({ kind: "unknown", why: "w", executionId: "e", abandoned: true })
  })

  test("an unknown without it carries no `abandoned` key", () => {
    const settlement = settlementOf({ ok: true, slot: "s", value: 1, usageUnknown: { executionId: "e", why: "w" } }, false)
    expect(settlement).toEqual({ kind: "unknown", why: "w", executionId: "e" })
    expect("abandoned" in settlement).toBe(false)
  })
})

describe("settlementOf — a thrown runTurn is abandoned (story 2-8c3a)", () => {
  const thrown = { ok: false as const, slot: "s", failure: "transport-error" as const, message: "socket closed" }

  test("a throw settles unknown and abandoned: its request may still be held open", () => {
    expect(settlementOf(thrown, true)).toEqual({ kind: "unknown", why: "the backend threw after the request was issued", abandoned: true })
  })

  test("a returned transport-error envelope stays non-abandoned", () => {
    const settlement = settlementOf(thrown, false)
    expect(settlement).toEqual({ kind: "unknown", why: "the backend reported no usage for an issued request" })
    expect("abandoned" in settlement).toBe(false)
    const marked = settlementOf({ ...thrown, usageUnknown: { executionId: "e", why: "the transport failed" } }, false)
    expect("abandoned" in marked).toBe(false)
  })
})

describe("settlementOf — a turn the backend ended before its prompt", () => {
  test("`cancelledTurn` settles as not issued", () => {
    expect(settlementOf(cancelledTurn("s"), false)).toEqual({ kind: "not-issued" })
  })

  test("a cancelled envelope without the marker stays an issued request with no usage", () => {
    expect(settlementOf({ ok: false, slot: "s", failure: "cancelled", message: "m" }, false)).toEqual({
      kind: "unknown",
      why: "the backend reported no usage for an issued request",
    })
  })

  test("usage on the envelope wins over the marker, so a reported bill is never dropped", () => {
    const usageUnknown = { executionId: "e", why: "w" }
    expect(settlementOf({ ...cancelledTurn("s"), usageUnknown }, false)).toEqual({ kind: "unknown", why: "w", executionId: "e" })
  })
})

describe("stageGatedTurn — a step the run's own ledger refuses is recorded by the caller", () => {
  const turn = () => {
    const asked: unknown[] = []
    return {
      asked,
      turn: {
        admitStep: async (retry?: unknown) => {
          asked.push(retry ?? null)
          return { ok: true as const, step: 2, settle: async () => {} }
        },
        settleFirst: async () => {},
      },
    }
  }

  test("refused: onRefused hears the reason once, the experiment is never asked, and the decision carries the same reason", async () => {
    const inner = turn()
    const heard: string[] = []
    const gated = stageGatedTurn(inner.turn, () => false, "judge", (reason) => heard.push(reason))!
    const decision = await gated.admitStep()
    expect(decision).toEqual({ ok: false, cause: "budget", reason: "the run's own ledger refused a further judge request inside this attempt" })
    expect(heard).toEqual(["the run's own ledger refused a further judge request inside this attempt"])
    expect(inner.asked).toEqual([])
  })

  test("allowed: the experiment is asked and onRefused hears nothing; without onRefused a refusal still refuses", async () => {
    const inner = turn()
    const heard: string[] = []
    const allowed = stageGatedTurn(inner.turn, () => true, "debate", (reason) => heard.push(reason))!
    expect((await allowed.admitStep()).ok).toBe(true)
    expect(inner.asked).toHaveLength(1)
    expect(heard).toEqual([])
    const silent = stageGatedTurn(turn().turn, () => false, "discover")!
    expect((await silent.admitStep()).ok).toBe(false)
  })
})

describe("stageGatedTurn keeps the attempt's journal id", () => {
  test("a turn's physicalId passes through the gate, and a turn without one gains none", () => {
    const base: AdmittedTurn = { admitStep: async () => ({ ok: false, cause: "budget", reason: "x" }), settleFirst: async () => undefined }
    expect(stageGatedTurn({ ...base, physicalId: "request-7" }, () => true, "judge")!.physicalId).toBe("request-7")
    expect("physicalId" in stageGatedTurn(base, () => true, "judge")!).toBe(false)
  })
})

describe("stageGatedTurn reports the experiment's step-cap stops (protocol v3, D5b)", () => {
  test("onStepCap fires for a step-cap refusal and for no other outcome", async () => {
    const answers: StepDecision[] = [
      { ok: false, cause: "step-cap", reason: "stopped by the step cap" },
      { ok: false, cause: "budget", reason: "allowance" },
      { ok: true, step: 2, settle: async () => undefined },
    ]
    const turn: AdmittedTurn = { admitStep: async () => answers.shift()!, settleFirst: async () => undefined }
    let stops = 0
    const gated = stageGatedTurn(turn, () => true, "judge", undefined, () => void (stops += 1))!
    expect((await gated.admitStep()).ok).toBe(false)
    expect(stops).toBe(1)
    await gated.admitStep()
    await gated.admitStep()
    expect(stops).toBe(1)
  })
})
