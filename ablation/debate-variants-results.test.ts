/**
 * `ablation/DEBATE-VARIANTS-RESULTS.md` reports debate-variants run 4: every
 * figure in its tables, and every gate verdict, is the one the reader gives for
 * run 4's committed bundle or the one its journal and relay events record.
 */

import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { evaluatePromotion, readVariantPrecision } from "./variant-promotion.ts"
import { readVariantBundle, type Measure, type VariantReadOutcome } from "./variant-read.ts"

const RESULTS = join(import.meta.dir, "DEBATE-VARIANTS-RESULTS.md")
const BUNDLE = join(import.meta.dir, "evidence", "debate-variants-evaluation-run-4-bundle")

type VariantRead = Extract<VariantReadOutcome, { kind: "read" }>

/** The body rows of the Markdown table whose header row starts with `header`. */
function table(text: string, header: string): string[][] {
  const lines = text.split("\n")
  const start = lines.findIndex((line) => line.startsWith(header))
  if (start < 0) throw new Error(`no table headed ${header}`)
  const rows: string[][] = []
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break
    rows.push(line.split("|").slice(1, -1).map((cell) => cell.trim()))
  }
  return rows
}

function value<T>(measure: Measure<T>): T {
  if (measure.kind !== "measured") throw new Error(JSON.stringify(measure))
  return measure.value
}

async function read(): Promise<VariantRead> {
  const outcome = await readVariantBundle(BUNDLE)
  if (outcome.kind !== "read") throw new Error(outcome.reason)
  return outcome
}

/** Physical requests per block and phase, from the journal: all, tool steps and re-sends. */
async function physical(): Promise<Map<string, { requests: number; toolSteps: number; resends: number }>> {
  const counts = new Map<string, { requests: number; toolSteps: number; resends: number }>()
  for (const line of (await readFile(join(BUNDLE, "paired-journal.jsonl"), "utf8")).trim().split("\n")) {
    const entry = JSON.parse(line)
    if (entry.type !== "issued") continue
    const key = `${entry.block} ${entry.phase}`
    const count = counts.get(key) ?? { requests: 0, toolSteps: 0, resends: 0 }
    count.requests += 1
    if (entry.retryOf !== undefined) count.resends += 1
    else if (entry.step !== undefined) count.toolSteps += 1
    counts.set(key, count)
  }
  return counts
}

const recallText = (recall: { found: number; of: number }) => `${recall.found}/${recall.of}`

describe("DEBATE-VARIANTS-RESULTS.md, run 4", () => {
  test("the prefix table is the reader's and the journal's", async () => {
    const [text, variants, counts] = [await readFile(RESULTS, "utf8"), await read(), await physical()]
    const expected = variants.blocks.map((block) => {
      const own = counts.get(`${block.block} prefix`)!
      const recall = value(block.prefix.carriedRecall)
      return [
        String(block.block),
        String(value(block.prefix.attempts)),
        String(own.requests),
        String(own.toolSteps),
        String(own.resends),
        String(value(block.prefix.tokens).executedHere),
        recallText(recall.pool),
        recallText(recall.carried),
        String(value(block.prefix.toolSteps).most),
      ]
    })
    expect(table(text, "| Block | MAD attempts | Physical requests |")).toEqual(expected)
    // The zero counts the text states for every prefix, and the labels each pool and its carried findings matched.
    const flat = text.replace(/\s+/g, " ")
    expect(flat).toContain("Every prefix had 0 unknown-usage turns, 0 step-cap stops and every re-send answered.")
    const names = (ids: string[]) => ids.map((id) => `\`${id}\``).join(", ")
    for (const block of variants.blocks) {
      expect(value(block.prefix.unknownTurns), `block ${block.block}`).toBe(0)
      expect(value(block.prefix.stepCapStops)).toEqual({ stopped: 0, unanswered: 0 })
      const rates = value(block.prefix.rateLimits)
      expect(rates.resent).toBe(rates.rateLimited)
      expect(rates.resendsNotIssued).toBe(0)
      const recall = value(block.prefix.carriedRecall)
      expect(flat).toContain(`**Block ${block.block}**: pool ${names(recall.pool.defectIds)}; carried ${names(recall.carried.defectIds)}.`)
    }
  })

  test("the continuation tables are the reader's and the journal's, in scheduled order", async () => {
    const [text, variants, counts] = [await readFile(RESULTS, "utf8"), await read(), await physical()]
    const rows: string[][] = []
    const recorded: string[][] = []
    for (const block of variants.blocks) {
      for (const slot of block.continuations) {
        const m = slot.measures!
        const own = counts.get(`${block.block} ${slot.slot.arm}`)!
        rows.push([
          String(block.block),
          slot.slot.arm,
          recallText(value(m.recall)),
          String(value(m.unresolved)),
          String(value(m.verdicts).upheld),
          String(value(m.tokens).executedHere),
          String(value(m.attempts)),
          String(own.requests),
          String(own.toolSteps),
          String(own.resends),
          String(value(m.notCarried)),
          String(value(m.toolSteps).most),
        ])
        expect(value(m.tokens).floor, `${block.block} ${slot.slot.arm}`).toBe(false)
        // Every verdict but upheld is 0, as the text says, and the arms recall exactly the carried findings' labels.
        expect(value(m.verdicts)).toEqual({ upheld: 5, "withdrawn-by-author": 0, "judge-ruled-invalid": 0, "not-adjudicated": 0, unresolved: 0, unjudged: 0 })
        expect(value(m.recall).defectIds).toEqual(value(block.prefix.carriedRecall).carried.defectIds)
        expect(value(m.unknownTurns)).toBe(0)
        expect(value(m.toolSteps).overCap).toEqual([])
        expect(value(m.stepCapStops)).toEqual({ stopped: 0, unanswered: 0 })
      }
      // The variant-specific records, one row per block.
      const arm = (name: string) => block.continuations.find((slot) => slot.slot.arm === name)!.measures!
      const questions = arm("open-questions")
      const references = value(arm("references").references)
      expect(questions.questionsDelivered.kind).toBe("missing")
      expect(references.citedShare.kind).toBe("not-applicable")
      expect([references.withValidCitation, references.flagged]).toEqual([0, 0])
      recorded.push([String(block.block), String(value(questions.openQuestions)), "missing", String(references.changes), "not applicable"])
    }
    expect(table(text, "| Block | Arm | Recall |")).toEqual(rows)
    expect(table(text, "| Block | open-questions: questions recorded |")).toEqual(recorded)
  })

  test("the served-by table is the reader's, and its totals are the run record's", async () => {
    const [text, variants] = [await readFile(RESULTS, "utf8"), await read()]
    const row = (block: number, phase: string, served: Record<string, number>) => [
      String(block),
      phase,
      String(served.Baidu ?? 0),
      String(served.Nvidia ?? 0),
      String(served["(unnamed)"] ?? 0),
    ]
    const expected = variants.blocks.flatMap((block) => [
      row(block.block, "prefix", value(block.prefix.servedBy)),
      ...block.continuations.map((slot) => row(block.block, slot.slot.arm, value(slot.measures!.servedBy))),
    ])
    const rows = table(text, "| Block | Phase | Baidu |")
    expect(rows).toEqual(expected)
    const total = (column: number) => rows.reduce((sum, cells) => sum + Number(cells[column]), 0)
    expect([total(2), total(3), total(4)]).toEqual([230, 132, 77])
    expect(text.replace(/\s+/g, " ")).toContain("named Baidu 230 times and Nvidia 132 times, and 77 requests named no backend")
  })

  test("the gate table is the promotion the reader evaluates, with its reasons, and the cost ratios are the tables' own", async () => {
    const [text, variants] = [await readFile(RESULTS, "utf8"), await read()]
    const precision = await readVariantPrecision(variants)
    const promotions = evaluatePromotion(variants, precision)
    const of = (name: string) => promotions.find((promotion) => promotion.variant === name)!
    const verdict = (name: string, gate: string) => (of(name).gates.find((result) => result.gate === gate)!.pass ? "pass" : "FAIL")
    const gates = of("references").gates.map((result) => result.gate)
    expect(table(text, "| Gate | references | open-questions |")).toEqual(gates.map((gate) => [gate, verdict("references", gate), verdict("open-questions", gate)]))
    for (const promotion of promotions) expect(promotion.promote, promotion.variant).toBe(false)
    const flat = text.replace(/\s+/g, " ")
    for (const promotion of promotions) {
      const recall = promotion.gates.find((result) => result.gate === "recall")!
      expect(recall.reasons).toEqual(["recall is equal in every block, and the variant leaves fewer findings unresolved in 0 block(s), not at least 2"])
      expect(flat).toContain(recall.reasons[0]!)
      expect(promotion.gates.find((result) => result.gate === "precision")!.reasons.join(" ")).toContain("no readable adjudication sheet")
    }
    // The ratios: each variant's executed-here tokens over its block's baseline's, minus one, to one decimal.
    const tokens = (block: VariantRead["blocks"][number], arm: string) => value(block.continuations.find((slot) => slot.slot.arm === arm)!.measures!.tokens).executedHere
    const ratio = (variant: number, baseline: number) => {
      const percent = ((variant / baseline - 1) * 100).toFixed(1)
      return percent.startsWith("-") ? `${percent}%` : `+${percent}%`
    }
    expect(table(text, "| Block | references | open-questions |")).toEqual(
      variants.blocks.map((block) => [String(block.block), ratio(tokens(block, "references"), tokens(block, "baseline")), ratio(tokens(block, "open-questions"), tokens(block, "baseline"))]),
    )
  })

  test("it says what it is: run 4 only, accepted by the budget owner as the outcome with no run 5 and no adjudication, no default changed, and DEBATE-VARIANTS.md links it", async () => {
    const text = (await readFile(RESULTS, "utf8")).replace(/\s+/g, " ")
    // The budget owner's disposition, quoted: run 4 accepted, no run 5, no adjudication.
    expect(text).toContain('On 2026-11-27 the human budget owner chose "Accept run 4, stop" and "No adjudication": "accept run 4, no run 5, no adjudication".')
    expect(text).toContain("Run 4 is the debate-variants evaluation's outcome: both variants stay opt-in, no run 5 is defined, and precision stays unavailable.")
    expect(text).toContain("Nothing here changes a default.")
    expect(text).toContain("none of their figures is pooled with run 4's")
    expect(text).toContain("`bun run eval-read` at `3d2d350` on the committed bundle")
    // The physical columns are counted from the journal, by the rule the sources section states.
    expect(text).toContain('"Physical requests" counts them all, "Re-sends" those with a `retryOf`, and "Tool steps" those with a `step` and no `retryOf`')
    expect(text).toContain("the archive holds no readable adjudication sheet")
    for (const phrase of [
      "Every continuation's other verdicts were 0: withdrawn by the author, ruled invalid by the judge, not adjudicated, unresolved and unjudged.",
      "Every continuation had 0 unknown-usage turns, so its tokens are complete, not a floor",
      "the position changes citing a valid entry and those flagged without one are 0",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    // DEBATE-VARIANTS.md names the implemented three-way runner and keeps the authorization rule.
    const prerequisite = (await readFile(join(import.meta.dir, "DEBATE-VARIANTS.md"), "utf8")).replace(/\s+/g, " ")
    expect(prerequisite).toContain("`runVariantBlocks` (`ablation/variant-runner.ts`) is that runner")
    expect(prerequisite).toContain("The runner existing authorizes nothing")
    expect(prerequisite).not.toContain("Until then")
    const comparison = await readFile(join(import.meta.dir, "DEBATE-VARIANTS.md"), "utf8")
    expect(comparison).toContain("[`DEBATE-VARIANTS-RESULTS.md`](DEBATE-VARIANTS-RESULTS.md)")
  })
})
