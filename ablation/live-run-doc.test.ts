/**
 * The operator-facing procedure, tied to the thing it documents (review finding
 * P16, 2026-09-11).
 *
 * `ablation/LIVE-RUN.md` prints the sealed labelled change's identity so a bundle
 * can be checked after the fact. Nothing connected that printed text to
 * `LABELLED_CHANGE_SEAL`, and the two are designed to move at different times:
 * `fixtures/seeded-defects/seal.test.ts` deliberately turns red when the fixture
 * changes, forcing a hand-written version bump — and that bump would have left
 * the documented hash stale with the whole suite green. An operator checking a
 * bundle against a stale hash concludes the bundle is wrong, which is worse than
 * having no documented hash at all.
 *
 * This is a document test and it asserts exactly two things: that the identity is
 * there, and that it is the CURRENT one.
 */

import { describe, expect, test } from "bun:test"

import { ADVERSARIAL_SEAL } from "../fixtures/adversarial/seal.ts"
import { CROSS_ARM_PAIRS_SEAL } from "../fixtures/cross-arm-pairs/seal.ts"
import { LABELLED_CHANGE_SEAL } from "../fixtures/seeded-defects/seal.ts"
import { PREFIX_FILE } from "./bundle.ts"
import { ADVERSARIAL_ALLOWANCES, ADVERSARIAL_ATTEMPT_ALLOWANCES, ATTEMPT_ALLOWANCES, HALT_MARKER_FILE } from "./governor.ts"
import {
  ADJUDICATION_QUANTITIES,
  ADJUDICATION_SHEET_FILE,
  ADJUDICATION_SHEET_VERSION,
  NO_SHEET_REASON,
  TRUTH_LABELS,
} from "./adjudication-read.ts"
import { PAIRED_QUANTITIES } from "./paired-read.ts"
import { ADVERSARIAL_QUANTITIES, BOUNDED_EVIDENCE } from "./adversarial-read.ts"
import {
  ADVERSARIAL_ROOT_MARKER_FILE,
  ADVERSARIAL_SCHEDULE_FILE,
  ADVERSARIAL_SLOT_STATUS_FILE,
  ADVERSARIAL_START_MARKER_FILE,
} from "./adversarial-schedule.ts"
import { ATTEMPT_MODE_STOP_PREFIX, JOURNAL_FILE, LOCK_FILE } from "./journal.ts"
import {
  ADJUDICATION_READER_MODULE,
  ADVERSARIAL_READER_MODULE,
  EVALUATION_REPORT_MODULE,
  LABELLED_READER_MODULE,
  PAIRED_READER_MODULE,
} from "./report.ts"
import {
  DIRECTION_UNRESOLVED,
  EVALUATION_QUANTITIES,
  NO_TREATMENT_OPPORTUNITY,
  NOT_COMPOSED,
  ONE_PREFIX_ONE_PAIR,
  REPORTING_MILESTONE,
} from "./evaluation-report.ts"
import { TOOL_TRACE_FILE } from "./tool-trace.ts"
import {
  ADVERSARIAL_CANDIDATE_NON_GATES,
  ADVERSARIAL_PROTOCOL,
  ADVERSARIAL_RUN,
  CANDIDATE_CLAIM_WORDING,
  EVALUATION_RUN,
  GATE_11_EVIDENCE_SCOPE,
  gatePreflight,
  PAIRED_GATES,
  PAIRED_NON_GATES,
} from "./paired-gates.ts"
import { MEASURED_HOST, OAUTH_PAYLOAD } from "./managed-host.ts"
import { caseVerdict, type CaseObservation, type CaseVerdict } from "../scripts/permission-probe.ts"
import { ADVERSARIAL_HOST_TOOLS, ADVERSARIAL_HOSTS_FILE, ADVERSARIAL_TURN_TIMEOUT_MS } from "../scripts/adversarial.ts"
import { STORE_TABLES } from "./oauth-store.ts"
import { PERSISTENT_HOST_STATE_LIMITATION } from "./evaluation-report.ts"
import { PAIRED_BLOCKS, SCHEDULE_FILE, SLOT_STATUS_FILE, START_MARKER_FILE } from "./schedule.ts"

const liveRunDoc = () => Bun.file(new URL("./LIVE-RUN.md", import.meta.url)).text()

/** The text from `start` up to (not including) `end`, or a clear error naming what is missing. */
function between(doc: string, start: string, end: string, what: string): string {
  const from = doc.indexOf(start)
  if (from < 0) throw new Error(`LIVE-RUN.md carries no ${what}: \`${start}\` was not found`)
  const to = doc.indexOf(end, from + start.length)
  if (to < 0) throw new Error(`LIVE-RUN.md's ${what} has no end: \`${end}\` was not found after it`)
  return doc.slice(from, to)
}

describe("LIVE-RUN.md names the cross-arm case set that is actually in force", () => {
  test("the cross-arm set version in the document is the seal's", async () => {
    expect(await liveRunDoc()).toContain(CROSS_ARM_PAIRS_SEAL.version)
  })

  /**
   * The document names neither cross-arm hash today. If one is ever added, it
   * must be the CURRENT one: every `sha256:` literal in the document has to be an
   * identity in force, so a re-sealed set cannot leave a stale hash behind.
   */
  test("every sha256 in the document is a current seal identity, or the frozen protocol v3 hash gate 10 names", async () => {
    const current = new Set([
      LABELLED_CHANGE_SEAL.materialHash,
      CROSS_ARM_PAIRS_SEAL.datasetHash,
      CROSS_ARM_PAIRS_SEAL.sourceDiffHash,
      ADVERSARIAL_SEAL.materialHash,
      ADVERSARIAL_SEAL.assertionsHash,
      ADVERSARIAL_PROTOCOL.frozenHash,
    ])
    const named = [...(await liveRunDoc()).matchAll(/sha256:[0-9a-f]{64}/g)].map((match) => match[0])
    expect(named.length).toBeGreaterThan(0)
    for (const hash of named) expect(current.has(hash)).toBe(true)
  })

  test("the scope of the labelled-run counts is stated", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("They were NOT measured on the run's own findings.")
    expect(doc).toContain("Some cases were built so the shipped matcher gets them wrong")
    expect(doc).toContain("The denominators are small")
    expect(doc).toContain("They carry over to no other change.")
  })

  test("the unlabelled-change limitation is still stated", async () => {
    expect((await liveRunDoc()).replace(/\s+/g, " ")).toContain(
      "On an unlabelled change no cross-arm labelled set applies, and the cross-arm error is unmeasured.",
    )
  })
})

describe("LIVE-RUN.md states the clean-checkout rule for a billed launch", () => {
  test("the rule, the gate-11 pin check and what neither covers are stated", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    for (const phrase of [
      "**A clean checkout of MAD for a billed launch.**",
      "Every entry `git status` lists refuses, whether staged, unstaged or untracked and not ignored",
      "There is no override and no list of allowed paths.",
      "Commit or remove every such file first, untracked ones included.",
      'the stage-1 check "gate 11 evidence scope pins"',
      "A pin committed without a matching scope change refuses there.",
      "Neither check covers ignored files, which `git status` does not list, or a file changed after the launcher reads the checkout and before the launch uses it.",
      "`bun run paired` (every route), `bun run adversarial` and `bun run oauth-pilot --live` read MAD's own code revision before any reservation, and refuse unless it is known and clean.",
      "The OAuth pilot has no numbered stages: it reads the revision after its host pre-check and before it creates `--out`, so that refusal leaves the authorization unused and `--out` uncreated, and its dry run reads no revision.",
      "A pilot refusal that lists an `oauth-pilot-live*` file says never to remove it: another invocation may hold it.",
      "On both of its routes, `bun run paired` also identifies the measured host binary at stage 1, before any reservation",
      "stage 2 hands the host that path, which re-resolves and hashes it before spawning.",
      "On its OAuth route only, it also requires the frozen protocol v2 to carry `EVALUATION_PROTOCOL.frozenHash`, the hash the paired evaluation ran under, so a re-frozen v2 refuses. The pin authorizes no spend.",
      "MAD's code revision is unknown, or `git status` lists any entry, staged, unstaged or untracked and not ignored: the authorization is left unused;",
      "This holds to HEAD every value held in a git-visible file of the checkout",
      "It does not hold to HEAD: ignored files; the opencode binary resolved on PATH, which is checked separately, by its hash against `MEASURED_HOST`; the prepared and data directories and the output root, which live outside the repository; the environment and the flags; and any change made after the launcher reads the checkout.",
      "The reservation does not exist when the revision is read, and every entry the revision records refuses at stage 1",
      'then MAD\'s own code revision, which must be known and clean (item 6 of "Before anything bills")',
      "an unknown code revision of MAD itself, or a checkout with any entry `git status` lists",
      "Then MAD's code revision is read, and an unknown or dirty one refuses",
    ]) {
      expect(doc, phrase).toContain(phrase)
    }
  })
})

describe("LIVE-RUN.md states the human pre-spend steps (epic-2 retro items 6 and 7)", () => {
  test("green CI on the exact parent of the spend-gate commit, and fresh sign-ins before an OAuth run", async () => {
    const doc = await liveRunDoc()
    const checklist = between(doc, "## Before anything bills", "## The run", "pre-run checklist").replace(/\s+/g, " ")
    for (const phrase of [
      "7. **Green CI on the exact parent of the spend-gate commit, before the gate closes.**",
      "This step is the budget owner's, and nothing in MAD checks it. No launcher reads CI, and a closed gate does not lift item 6's clean-checkout refusal or any other launcher check.",
      "Rebasing, amending or re-parenting the gate commit invalidates the check.",
      "gh run list --workflow ci --branch main --commit <full-parent-sha> \\ --json status,conclusion,headSha,url",
      "It passes only when a run for exactly that `headSha` shows `status: completed` and `conclusion: success`. A green run on an earlier ancestor does not count",
      "**Otherwise the gate stays open.**",
      "8. **Fresh sign-ins immediately before an authorized OAuth run.**",
      "MAD never opens or reads `auth.json`, no launcher checks a token's age",
      "Signing in is preparation: it authorizes no MAD model call and closes no gate.",
    ]) {
      expect(checklist, phrase).toContain(phrase)
    }
    // The OAuth route's own sign-in note points at the checklist step rather than restating a second rule.
    expect(doc.replace(/\s+/g, " ")).toContain(
      'Re-signing in with ordinary opencode immediately before the run (item 8 of "Before anything bills") is operational preparation, not a launcher check.',
    )
  })
})

describe("LIVE-RUN.md states the labelled-change refusals' exit status", () => {
  test("every argument refusal of a labelled invocation exits 1; unlabelled argument refusals, a stopped evaluation and every report exit 0; a stopped change read exits 1", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).not.toContain("It is the one refusal that stands for an invalidated measurement")
    for (const phrase of [
      "**This refusal exits 1, and so does every other argument refusal of an invocation that names `--labelled-change`,** including those below, a missing or unreadable `--pin`, and an unreadable `--cap`, `--repeats`, `--out` or other flag.",
      "Without `--labelled-change`, an argument refusal exits 0. Either way, a `--live` change read that stopped before any arm ran exits 1, and an evaluation the bundle writer stopped and every completed report exit 0, whatever benefit it measured;",
    ]) {
      expect(doc, phrase).toContain(phrase)
    }
  })
})

describe("LIVE-RUN.md documents the sealed fixture identity that is actually in force", () => {
  test("the material hash in the document is the seal's", async () => {
    expect(await liveRunDoc()).toContain(LABELLED_CHANGE_SEAL.materialHash)
  })

  test("the version in the document is the seal's", async () => {
    expect(await liveRunDoc()).toContain(LABELLED_CHANGE_SEAL.version)
  })

  /**
   * THE LABELS HASH IS NOT AN OPERATOR-FACING NUMBER. It seals the answer key,
   * which no arm reads; a manifest of what was reviewed has no place for it, and
   * a procedure that printed it beside the material hash would invite someone to
   * paste the wrong one into `--fixture-hash`.
   */
  test("the labels hash is NOT in the document", async () => {
    expect(await liveRunDoc()).not.toContain(LABELLED_CHANGE_SEAL.labelsHash)
  })

  /**
   * THE UNLABELLED RECIPE MUST NOT HAND OUT THE SEALED IDENTITY (review finding
   * P2). The bundle example reviews `--directory /path/to/repo` — an unlabelled
   * change — and it used to carry `--fixture-version labelled-change-1` and the
   * sealed material hash on its own command lines. That is a copy-pasteable
   * manifest naming a fixture that was not reviewed.
   */
  test("no --fixture-version or --fixture-hash flag appears on any documented command", async () => {
    const doc = await liveRunDoc()
    const commands = [...doc.matchAll(/```\n([\s\S]*?)```/g)].map((match) => match[1]!)

    expect(commands.length).toBeGreaterThan(0)
    for (const command of commands) {
      expect(command).not.toContain("--fixture-version")
      expect(command).not.toContain("--fixture-hash")
    }
  })
})

/**
 * FR8 (story 2-5d) — the paired reader's procedure, tied to the reader.
 *
 * This section tells an operator what `bun run eval-read` prints from a paired
 * bundle, and every claim in it is a claim about code in this tree. The file
 * names, the module, the quantity list and the slot count are all values some
 * module exports, so the document is bound to them here for the reason the
 * fixture identity above is bound: a renamed file or a renamed quantity would
 * otherwise leave a confidently wrong procedure behind with the suite green.
 */
describe("LIVE-RUN.md documents the paired reader that is actually shipped", () => {
  test("it names the module that produces the paired report", async () => {
    expect(await liveRunDoc()).toContain(PAIRED_READER_MODULE)
  })

  test("it names the module that produces the labelled report", async () => {
    expect(await liveRunDoc()).toContain(LABELLED_READER_MODULE)
  })

  test("every quantity the reader tracks availability for is named in the procedure", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    for (const quantity of PAIRED_QUANTITIES) {
      expect(doc, quantity).toContain(quantity)
    }
  })

  test("the files it tells an operator to look at are the files the code writes", async () => {
    const doc = await liveRunDoc()
    for (const file of [SCHEDULE_FILE, SLOT_STATUS_FILE, PREFIX_FILE, HALT_MARKER_FILE]) {
      expect(doc, file).toContain(file)
    }
  })

  test("the slot count it promises is the number of slots the protocol plans", async () => {
    const planned = PAIRED_BLOCKS.length * 2
    expect(planned).toBe(6)
    expect((await liveRunDoc()).replace(/\s+/g, " ")).toContain(`All ${planned === 6 ? "six" : String(planned)} planned slots`)
  })

  /**
   * THE CONFOUND CLAIM IS SCOPED, and it was not. The document said the
   * anonymizer confound is stated beside EVERY block's result while a withheld
   * block gets its reasons and no confounds section — a procedure promising an
   * operator something they would then not find.
   */
  test("the confound claim is scoped to a measured block", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("What sits beside every MEASURED result")
    expect(doc).toContain("A **withheld** block has no result to qualify")
  })

  /**
   * THE SPLIT BETWEEN A PARTIAL ARM AND A DEGRADED ONE, both halves. The document
   * said an arm whose completion is anything but `completed` withholds its block,
   * which would have told an operator that a degraded block yields nothing — the
   * opposite of what the reader does, and a reason to discard planned data.
   */
  test("the partial-versus-degraded split is documented in both directions", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("`status.completion` is `unfinished` or `cancelled`")
    expect(doc).toContain("**A `degraded` arm is not one of these.**")
    expect(doc).toContain("its block is measured and its degradation")
    // And the ablation report's own opposite rule is scoped to that report.
    expect(doc).toContain("**A degraded arm is not a measurement — in THIS report.**")
  })

  test("the treatment opportunity is documented as the OFF arm's own figure", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("read from **the OFF arm's** `status.routeCounts.intervention` and never re-derived")
  })

  test("the halt banner and the arm listing are documented", async () => {
    const doc = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("THIS EXPERIMENT IS HALTED.")
    expect(doc).toContain("WHETHER THIS EXPERIMENT IS HALTED COULD NOT BE ESTABLISHED.")
    expect(doc).toContain("KEPT, NAMED, AND OUT OF EVERY PAIR")
  })
})

/**
 * Story 2-6b — the adjudication reader's contract, tied to the reader.
 *
 * This is the ONLY reader in the tree that consumes a human-authored file, and
 * the shape of that file is specified nowhere but in prose. Renaming
 * `ADJUDICATION_SHEET_FILE` or bumping `ADJUDICATION_SHEET_VERSION` left the whole
 * suite green while both operator documents went on telling a human to write
 * `adjudication.json` version 1 — a sheet the reader would then refuse, or never
 * look for, with nothing failing anywhere.
 *
 * Both documents are bound, because both instruct: `LIVE-RUN.md` says what the
 * report prints, `ADJUDICATION.md` says what to write.
 */
describe("the adjudication sheet's contract is the one both documents state", () => {
  const adjudicationDoc = () =>
    Bun.file(new URL("../fixtures/seeded-defects/ADJUDICATION.md", import.meta.url)).text()

  test("both documents name the file the reader actually opens", async () => {
    expect(await liveRunDoc()).toContain(ADJUDICATION_SHEET_FILE)
    expect(await adjudicationDoc()).toContain(ADJUDICATION_SHEET_FILE)
  })

  test("the sheet version the worksheet tells an operator to write is the one the reader knows", async () => {
    const doc = await adjudicationDoc()
    expect(doc).toContain(`"adjudicationSheetVersion": ${ADJUDICATION_SHEET_VERSION}`)
    expect(doc).toContain(`adjudicationSheetVersion: ${ADJUDICATION_SHEET_VERSION},`)
  })

  test("LIVE-RUN.md names the module that produces the adjudication report", async () => {
    expect(await liveRunDoc()).toContain(ADJUDICATION_READER_MODULE)
  })

  test("every truth label the parser accepts is documented, and no other", async () => {
    const doc = await adjudicationDoc()
    for (const label of TRUTH_LABELS) expect(doc, label).toContain(`\`${label}\``)
    expect(TRUTH_LABELS).toEqual(["true-defect", "not-a-defect", "unresolved"])
  })

  /**
   * THE QUANTITY LIST IS READ INSIDE ITS OWN SECTION.
   *
   * Over the whole document, `unchanged` and `undecided transitions` are
   * satisfied by the paired report's prose hundreds of lines above, so the
   * adjudication summary could lose either line and this guard would stay green
   * — a drift check that passes on unrelated text checks nothing.
   */
  const adjudicationSection = async (): Promise<string> => {
    const doc = await liveRunDoc()
    const start = doc.indexOf("### The adjudication report")
    const end = doc.indexOf("### What the fake-backed tests do not establish", start)
    if (start < 0 || end < 0) throw new Error("LIVE-RUN.md carries no adjudication section to read")
    return doc.slice(start, end).replace(/\s+/g, " ")
  }

  test("every quantity the reader summarises is named in LIVE-RUN.md's own adjudication section", async () => {
    const section = await adjudicationSection()
    for (const quantity of ADJUDICATION_QUANTITIES) {
      // The summary labels carry their own parenthetical gloss; the document
      // names the quantity, which is the label up to it.
      const named = quantity.label.replace(/ \(.*\)$/, "")
      expect(section, named).toContain(named)
    }
  })

  test("the reason a truth quantity reads with no sheet is the constant the reader prints", async () => {
    expect(await adjudicationSection()).toContain(NO_SHEET_REASON)
  })

  /**
   * A FILLED SHEET MUST NOT BE COMMITTABLE. `.gitignore` is the only thing
   * keeping human truth labels out of this repository and off every
   * model-reachable path, and nothing bound it to the name the reader opens —
   * renaming the constant would have made a filled sheet committable again with
   * the suite green. This is the bug class `labelled-read.test.ts` already
   * records for the draft protocol.
   */
  test("`.gitignore` ignores the sheet file the reader opens, at every depth", async () => {
    const ignore = await Bun.file(new URL("../.gitignore", import.meta.url)).text()
    expect(ignore.split("\n").map((line) => line.trim())).toContain(ADJUDICATION_SHEET_FILE)

    // THE PATTERN IS ASKED WHAT IT ACTUALLY IGNORES. A bare name matches at
    // every depth, and a future edit anchoring it (`/adjudication.json`) would
    // still satisfy the line check above while leaving a sheet inside a nested
    // bundle committable — which is the only place a sheet is ever written.
    const nested = `_bmad-output/run/bundle/${ADJUDICATION_SHEET_FILE}`
    const checked = Bun.spawnSync(["git", "check-ignore", nested], {
      cwd: new URL("..", import.meta.url).pathname,
    })
    expect(checked.exitCode, `git does not ignore ${nested}`).toBe(0)
  })

  test("the `Maybe` trap in `prefixRunId` is called out where an operator would hit it", async () => {
    const doc = (await adjudicationDoc()).replace(/\s+/g, " ")
    expect(doc).toContain("Copy `prefixRunId.value`, not `prefixRunId`.")
  })
})

/**
 * Story 2-7b — the adversarial suite's procedure, tied to the code it documents:
 * the seal it prints, the files it names, the gate figures, the reader module and
 * the statement the report opens with.
 */
describe("LIVE-RUN.md documents the adversarial suite that is actually shipped", () => {
  const section = async (): Promise<string> => {
    const doc = await liveRunDoc()
    const start = doc.indexOf("## The adversarial suite (stories 2-7b and 2-7f)")
    const end = doc.indexOf("## What would falsify the design", start)
    if (start < 0 || end < 0) throw new Error("LIVE-RUN.md carries no adversarial section")
    return doc.slice(start, end)
  }

  test("the sealed case identity in force is printed: version and both hashes", async () => {
    const text = await section()
    expect(text).toContain(ADVERSARIAL_SEAL.version)
    expect(text).toContain(ADVERSARIAL_SEAL.materialHash)
    expect(text).toContain(ADVERSARIAL_SEAL.assertionsHash)
  })

  test("the files it names are the files the code writes", async () => {
    const text = await section()
    for (const file of [
      ADVERSARIAL_SCHEDULE_FILE,
      ADVERSARIAL_START_MARKER_FILE,
      ADVERSARIAL_SLOT_STATUS_FILE,
      TOOL_TRACE_FILE,
      JOURNAL_FILE,
      LOCK_FILE,
      HALT_MARKER_FILE,
    ]) {
      expect(text, file).toContain(file)
    }
  })

  test("the gate figures are the governor's", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const figure = (n: number) => n.toLocaleString("en-US")
    expect(text).toContain(`ordinary ${figure(ADVERSARIAL_ALLOWANCES.runCap)} \`tokenCap\``)
    expect(text).toContain(`the global ${figure(ADVERSARIAL_ALLOWANCES.global)}`)
    expect(text).toContain(`the Adversarial ${figure(ADVERSARIAL_ALLOWANCES.adversarial)}`)
  })

  test("the reader module, its quantities and its bounded-evidence statement are named", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain(ADVERSARIAL_READER_MODULE)
    for (const quantity of ADVERSARIAL_QUANTITIES) expect(text, quantity).toContain(`\`${quantity}\``)
    expect(text).toContain(BOUNDED_EVIDENCE)
  })

  test("the live execution stays open, with its prerequisites named", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("The sixteen live runs ran once, as run 1 on 2026-10-14, and [`ADVERSARIAL.md`](ADVERSARIAL.md) publishes them.")
    // EACH PREREQUISITE WITH ITS STATUS, not just its name. A list that only
    // checked the headings would read the same whether they were all open or
    // all closed — which is the one thing a readiness document must not be
    // ambiguous about.
    const prerequisites = [
      ["Host accounting", "NOT APPLICABLE ON THE OAUTH ROUTE"],
      ["Billing authorization", "OPEN, because run 1's authorization is used"],
      ["Verified shared gates", "CLOSED, for two pins only"],
      ["Bounded tool termination", "CLOSED"],
      ["Bounded observer writes", "CLOSED"],
      // A blocker a reader counting the numbered list does not count is one
      // nobody schedules, so the materializer is an entry of its own.
      ["Bounded materializer termination", "CLOSED"],
      // Story 2-7f resolved it: a candidate non-gate, not reached by the launcher.
      ["Bounded review-path reads", "NON-GATING"],
    ] as const
    const list = between(text, "### Before the sixteen live runs", "**THE NUMBERED LIST ABOVE IS THE WHOLE LIST.**", "the prerequisite list")
    const items = [...list.matchAll(/(?:^| )(\d)\. \*\*(.+?) — (.+?)\.\*\*/g)].map((item) => [Number(item[1]), item[2], item[3]])
    expect(items.map((item) => [item[0], item[1]])).toEqual(prerequisites.map(([name], index) => [index + 1, name]))
    for (const [index, [prerequisite, status]] of prerequisites.entries()) {
      expect(text, prerequisite).toContain(`${index + 1}. **${prerequisite} — ${status}`)
    }
    // The list is the whole list — the property that makes counting it safe —
    // and the count line is true of the statuses above.
    expect(text).toContain("THE NUMBERED LIST ABOVE IS THE WHOLE LIST")
    const numbers = (status: string) => prerequisites.flatMap(([, value], index) => (value.startsWith(status) ? [index + 1] : []))
    expect([numbers("OPEN"), numbers("CLOSED"), numbers("NOT APPLICABLE ON THE OAUTH ROUTE"), numbers("NON-GATING")]).toEqual([[2], [3, 4, 5, 6], [1], [7]])
    expect(text).toContain(
      "On the planned OAuth route one of the seven is open (2, because run 1's authorization is used), four are closed (3, 4, 5 and 6), one does not apply (1) and one is not a gate (7).",
    )
    expect(text).toContain("**The live execution ran once, on 2026-10-14, and is complete.** (2) was closed for run 1, the run's pin was chosen and protocol v3 was frozen (2026-10-13).")
    expect(text).toContain(
      "The run was one invocation of `bun run adversarial --live --provider-mode oauth`: exit 0, 16 of 16 slots completed, no halt and no runner stop, and 54 of 480 admitted attempts issued.",
    )
    expect(text).toContain("its evidence is `ablation/evidence/adversarial-oauth-run-1-2026-10-14.json`, and [`ADVERSARIAL.md`](ADVERSARIAL.md) publishes it.")
    expect(text).toContain("Gate 10 is OPEN, because its run-1 authorization is used, and no further live run is authorized; nothing is re-run.")
    expect(text).not.toContain("authorized and has not run")
    // One pointer to the publication, in the file's opening, before its first section.
    const whole = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(whole.split("[`ADVERSARIAL.md`](ADVERSARIAL.md)**").length - 1).toBe(1)
    expect(whole.indexOf("**The adversarial suite's published outcome is")).toBeLessThan(whole.indexOf("## "))
    expect(whole).toContain("**The adversarial suite's published outcome is [`ADVERSARIAL.md`](ADVERSARIAL.md)**: run 1, the sixteen runs executed once")
    // And the honest headline: story 2-7c did not close every hang, and the
    // materializer's half closed with gate 12.
    expect(text).toContain("Materializer termination is implemented and accepted, and gate 12 is CLOSED.")
    expect(text).toContain("Story 2-7c does not close every hang")
    expect(text).not.toContain("remains unverified")
    expect(text).toContain("(4)'s blame half is bounded; its materializer half is (6).")
    expect(text).toContain("a child that traps SIGTERM (the deadline sends SIGKILL at once, so the trap never matters and no SIGTERM is sent)")
    // The quarantine names the worktree git as a trigger, and the partly written worktree is the operator's to remove.
    expect(text).toContain("a git call that writes a worktree did not return and its termination cannot be confirmed")
    expect(text).toContain("The operator inspects and removes that directory before any rerun")
    // Billing authorization is a decision with a named owner, not a task.
    expect(text).toContain("Owner: the human who owns the budget")
  })

  test("each prerequisite names what would satisfy it on the OAuth route: gates 10, 11 and 12, and the item-7 candidate", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const list = between(text, "### Before the sixteen live runs", "**THE NUMBERED LIST ABOVE IS THE WHOLE LIST.**", "the prerequisite list")
    const item = (number: number): string => between(list, ` ${number}. **`, number === 7 ? " — with `status: \"NON-GATING\"` and that evidence." : ` ${number + 1}. **`, `prerequisite ${number}`)
    const gate = (number: number) => PAIRED_GATES.find((entry) => entry.number === number)!

    // Item 1 does not apply on OAuth; on the api-key route it is open.
    expect(item(1)).toContain("It is retained for api-key execution, where it is OPEN.")
    expect(item(1)).toContain("The OAuth route has no relay and counts no physical requests")

    // Items 2, 3 and 6 are gates 10, 11 and 12, with the owners the table records.
    expect([gate(10).name, gate(11).name, gate(12).name]).toEqual(["adversarial spend authorization", "adversarial attempt accounting", "bounded materializer termination"])
    expect(item(2)).toContain("Gate 10.")
    expect(item(2)).toContain("in admitted attempts")
    const figure = ADVERSARIAL_ATTEMPT_ALLOWANCES
    expect(item(2)).toContain(`${figure.run} per run, ${figure.suite} for the suite and ${figure.global} for the suite's root`)
    expect(item(2)).toContain("run 1, pinned to `anthropic/claude-sonnet-5`, which is also `small_model`")
    expect(ADVERSARIAL_RUN).toMatchObject({ run: 1, pins: ["anthropic/claude-sonnet-5"] })
    expect(item(2)).toContain("The authorization covered one start, which run 1 used on 2026-10-14: the launcher's committed reservation refuses every later one, nothing is re-run, and no further live run is authorized.")
    expect(item(2)).toContain("Nothing bounds the physical requests, host re-sends or side requests a host makes, or subscription quota")
    // The api-key allowance is named only to say it authorizes nothing here.
    expect(item(2)).toContain("authorizes no OAuth work")
    expect(item(3)).toContain(`Gate 11, owned by ${gate(11).owner}.`)
    // Item 3 says what the closure covers, what it rests on, what stays unmeasured, and where a build outside it is refused.
    expect(gate(11).status).toBe("CLOSED")
    expect(item(3)).toContain("It is closed by story 2-7f5 on story 2-7f2's zero-bill probe")
    expect(item(3)).toContain(`(\`${GATE_11_EVIDENCE_SCOPE.evidence}\``)
    for (const pair of GATE_11_EVIDENCE_SCOPE.pairs) expect(item(3), pair.pin).toContain(`\`${pair.pin}\``)
    for (const phrase of [
      "`gatePreflight` refuses a run pinned to any other pair, whatever else is closed",
      "another model on a measured provider are outside it",
      "rests on a scripted test at the gate",
      "Both stay UNPROBED on a real host.",
      "Gate 11's zero-bill probe used a shortened 5,000 ms deadline; it did not exercise expiry of the launcher's 120,000 ms deadline.",
      "Run 1 used the configured 120,000 ms limit and completed without a deadline stop; that does not establish behaviour when that limit expires or whether the provider's work stops when the wait ends.",
      "the prepared payloads and the host binary's hash at stage 1, before the reservation, the binary's hash again before each spawn, and the host's reported version after the spawn and before it is used; `gatePreflight` checks none of them",
    ]) {
      expect(item(3), phrase).toContain(phrase)
    }
    expect(item(3)).toContain("The suite's own refusal is unreachable apart from the root's on a valid journal")
    expect(item(6)).toContain(`Gate 12, owned by ${gate(12).owner}`)
    // Item 6 says the bound is implemented and accepted, and that a reviewed gate change closed it.
    expect(item(6)).toContain("Story 2-7e2 implements the bound")
    expect(item(6)).toContain("The story was accepted on 2026-10-09 by the review channel at commit 9166c42, and a reviewed change to the gate table closed gate 12 on that evidence.")
    expect(item(6)).toContain("A cancellation during materialization is not observed until materialization returns.")
    expect(gate(12).status).toBe("CLOSED")
    // Item 6 stays route-neutral: it makes no claim that api-key materialization is safe.
    expect(item(6)).toContain("The prerequisite is route-neutral")
    expect(item(6)).toContain("nothing here says api-key materialization is safe")
    expect(item(6)).toContain("Gate 12 is its gate on the oauth route.")
    expect(gate(12).routes).toEqual(["oauth"])
    expect(item(6)).toContain("The api-key route has no gate that opens the adversarial phase at all")
    expect(PAIRED_GATES.some((entry) => entry.phase === "adversarial" && (entry.routes === undefined || entry.routes.includes("api-key")))).toBe(false)

    // Item 7 is the candidate, resolved by story 2-7f, in the record's own wording, with the scans and the walk named.
    const candidate = ADVERSARIAL_CANDIDATE_NON_GATES.find((entry) => entry.item === 7)!
    expect(candidate.status).toBe("NON-GATING")
    expect(item(7)).toContain(`A candidate non-gate, validated by ${candidate.validatedBy}'s source and tests, on stand-in hosts and a scripted backend.`)
    expect(item(7)).not.toContain("for review at acceptance")
    expect(item(7)).toContain(CANDIDATE_CLAIM_WORDING)
    expect(item(7)).toContain(
      "finds `opencodeRepo` or `repo.change(` only in the two exceptions: `repo.ts`, which defines `opencodeRepo` and `repo.change`, and `adapters/opencode/plugin.ts`, which calls them only inside the `mad_review` tool's `execute` handler, not at module top level.",
    )
    expect(item(7)).toContain("which takes `GitError` alone. `repo.ts` stays in the closure.")
    expect(list).toContain("`ADVERSARIAL_CANDIDATE_NON_GATES`")
    expect(list).toContain("The record says only that the reads are not reached, and nothing about the reads themselves")
    expect(list).toContain("`gatePreflight` refuses that phase while any of them is OPEN and while item 7's record is unresolved")
  })

  test("attempt mode is documented: the opt-in, the figures, the root, the scope, the halts and the exposure report", async () => {
    const text = between((await section()).replace(/\s+/g, " "), "### Attempt mode on the OAuth route (story 2-7e)", " ### ", "the attempt-mode section")
    expect(text).toContain("`accounting: \"attempts\"` and `route: \"oauth\"`")
    expect(text).toContain("**It bills nothing by itself, only `bun run adversarial` runs it, and protocol v3 is frozen (2026-10-13).**")
    expect(text).toContain("v1 and v2 are each refused by name, with no coin tossed, and so is a v3 file that is not frozen or whose hash does not reproduce.")
    expect(text).toContain("`tokenCap: null`, `stopOnUnknownUsage: false`")
    const figure = ADVERSARIAL_ATTEMPT_ALLOWANCES
    expect(text).toContain(`${figure.run} per run, ${figure.suite} for the suite and ${figure.global} for the suite's root (\`ADVERSARIAL_ATTEMPT_ALLOWANCES\`)`)
    expect(text).toContain("Physical provider requests, host retries and subscription quota are never attempts.")
    expect(text).toContain(ADVERSARIAL_ROOT_MARKER_FILE)
    expect(text).toContain("`isolatedRootProblem`")
    expect(text).toContain("canonical (`realpath`) path")
    expect(text).toContain("the walk goes through every ancestor up to the filesystem root")
    expect(text).toContain("refuses the root, and the refusal names that file")
    expect(text).toContain("A symlink is ambiguous evidence and refuses too")
    expect(text).toContain("with the scope `adversarial`")
    // The paired journal's own figures are named beside the suite's.
    for (const paired of [ATTEMPT_ALLOWANCES.prefix, ATTEMPT_ALLOWANCES.continuation, ATTEMPT_ALLOWANCES.block, ATTEMPT_ALLOWANCES.global]) {
      expect(text).toContain(String(paired))
    }
    for (const sentence of [
      "A refused admission writes no journal line and reaches no backend.",
      "**A run refused on its own 30 fails**, and later runs proceed.",
      "A refusal on the suite's or the root's 480 is a runner stop.",
      "None is retried.",
      "A failed append of an admission or a settlement is a runner stop, not a halt.",
      "**Unknown host token usage alone never halts.**",
      "A journal that cannot be read is never printed as zero attempts.",
      "it never prints an empty list",
    ]) {
      expect(text, sentence).toContain(sentence)
    }
    expect(text).toContain("`EXPOSURE` section")
    // No 400,000 figure is offered as an OAuth allowance.
    expect(text).not.toContain("400,000")
  })

  test("story 2-7f3 — the turn deadline is the constant's, in the launcher section and in protocol v3, with what it does not bound", async () => {
    const figure = `${ADVERSARIAL_TURN_TIMEOUT_MS.toLocaleString("en-US")} ms`
    expect(figure).toBe("120,000 ms")
    const text = between((await section()).replace(/\s+/g, " "), "### The OAuth launcher (story 2-7f): `bun run adversarial`", " ### ", "the launcher section")
    for (const phrase of [
      `Every backend the launcher builds is given a turn deadline of ${figure} (\`ADVERSARIAL_TURN_TIMEOUT_MS\`, \`scripts/adversarial.ts\`; protocol v3 B6).`,
      "No flag, variable or file changes it.",
      "An attempt that passes it stays counted, is settled `abandoned` and halts the suite",
      "no latency of this suite was measured to set it",
      "It does not bound the physical requests a host sends inside one attempt or subscription quota",
      "the end of the wait does not show that the provider's work stopped",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    const v3 = (await Bun.file(new URL("../_bmad-output/specs/spec-mad-orchestrator/evaluation-protocol-v3.md", import.meta.url)).text()).replace(/\s+/g, " ")
    const b6 = between(v3, "## B6. Halt, stop and completion", " ## B7.", "v3 B6")
    for (const phrase of [
      `**The deadline is ${figure} per turn.**`,
      "no flag, variable or file changes it",
      "no latency of this suite was measured to set it",
      "It does not bound the physical requests a host sends inside one attempt or subscription quota (B2)",
      "No real host has been run to this deadline",
      "was abandoned at 5,000 ms, on a launcher that then passed no deadline of its own",
    ]) {
      expect(b6, phrase).toContain(phrase)
    }
    expect(v3).toContain("status: frozen")
    expect(v3).toContain("frozen_on: 2026-10-13")
  })

  test("story 2-7g — the probe's shipped-command row is documented: started only on an established refusal, and not on the shipped tree", async () => {
    const text = between((await section()).replace(/\s+/g, " "), "### The zero-bill probe (story 2-7f2): `bun run adversarial-probe`", " ### ", "the probe section")
    for (const phrase of [
      "One row is about the shipped command, which is the live run once nothing refuses it.",
      "(`shippedDecision`, by `gatePreflight` and `readFrozenProtocol` with the version-3 and authorized-hash checks, the rules stage 1 applies)",
      "starts the command as a child process only when one of them establishes that it refuses",
      "**On the shipped tree the probe's barrier is gate 10, which is OPEN, so the probe starts it** and expects a refusal at stage 1 that names gate 10; the launcher's stage 1 also names the used reservation (the authorized-run check).",
      "When no check establishes a refusal, or a check cannot be completed, the probe does not start it and both of the row's claims read UNPROBED; a reservation is never a reason to start it",
      "the checkout must not change while the row runs",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    const shipped = gatePreflight(PAIRED_GATES, "adversarial", "oauth")
    expect(shipped.ok).toBe(false)
    expect(shipped.problems.map((problem) => problem.split(" ").slice(0, 2).join(" "))).toEqual(["gate 10"])
  })

  test("story 2-7f — the launcher is documented: the command, stage 1's refusal, per-run isolation, the host record and signals", async () => {
    const text = between((await section()).replace(/\s+/g, " "), "### The OAuth launcher (story 2-7f): `bun run adversarial`", " ### ", "the launcher section")
    const pkg = JSON.parse(await Bun.file(new URL("../package.json", import.meta.url)).text()) as { scripts: Record<string, string> }
    expect(pkg.scripts.adversarial).toBe("bun run scripts/adversarial.ts")
    expect(text).toContain("bun run adversarial --live --provider-mode oauth")
    for (const flag of ["--oauth-provider", "--pin", "--oauth-prepared", "--oauth-data-root", "--out"]) expect(text, flag).toContain(flag)
    expect(text).toContain("`--provider-mode api-key`, `--server`, `--target` and `--directory` are refused at parse")
    expect(text).toContain("**Stage 1 refuses on the shipped tree, and a refusal writes nothing.**")
    expect(text).toContain(
      "Gate 10 is OPEN, because its run-1 authorization is used (run 1 ran on 2026-10-14; see [`ADVERSARIAL.md`](ADVERSARIAL.md)), and run 1's reservation is committed, so with `--oauth-provider anthropic --pin anthropic/claude-sonnet-5` the command refuses at stage 1 on both, and on the gate 11 evidence scope pins:",
    )
    expect(text).not.toContain("While the authorization was unused")
    expect(text).toContain(
      "Gates 11 and 12 are CLOSED, `ADVERSARIAL_RUN.pins` is `anthropic/claude-sonnet-5` and protocol v3 is frozen, so on the shipped tree none of those refuses; gate 10, the used reservation and the gate 11 build and tree-digest pins do.",
    )
    expect(text).toContain(
      "and on the gate 11 evidence scope pins: `MEASURED_HOST` is opencode 1.19.5 and gate 11's scope names 1.18.32, the build its evidence measured, and the shipped tree digests are no longer the ones it ran with.",
    )
    expect(text).toContain("`gatePreflight(gates, \"adversarial\", \"oauth\")`")
    expect(ADVERSARIAL_HOST_TOOLS).toEqual({ "*": false, StructuredOutput: true })
    expect(text).toContain('`ADVERSARIAL_HOST_TOOLS` (`{ "*": false, StructuredOutput: true }`')
    expect(text).toContain("`hostIsolation: \"fresh-per-run\"`")
    expect(text).toContain("All sixteen worktrees are written first.")
    expect(text).toContain("`<data-root>/run-<position>/opencode` holding only the `auth.json` symlink (made by `symlink`, never read, never reused)")
    expect(text).toContain("a missing post-stop check is missing verification")
    expect(text).toContain("The sixteen `run-*/opencode/auth.json` symlinks under `--oauth-data-root` are kept after the run")
    expect(text).toContain("the offer must be exactly that one (`adversarialHostProblem`)")
    expect(text).toContain("each is checked again to be outside this repository and not to contain it (AD-16, on real paths)")
    expect(text).toContain("they do not remove every filesystem race")
    // The two roots are created one after the other, so a failed `mkdir` may leave the first behind.
    expect(text).toContain("A failed recheck, or one that cannot be made, refuses before either root is created.")
    expect(text).toContain("A failed `mkdir` refuses before any schedule is sealed or host started, and may leave a root it already created.")
    expect(text).not.toContain("a failed `mkdir` each refuse with no root")
    expect(text).toContain("that slot reads `cancelled`")
    expect(text).toContain("is a runner stop, never an accounting halt")
    expect(text).toContain(`\`adversarial/${ADVERSARIAL_HOSTS_FILE}\` gets one line per start, verify, stop and post-stop outcome`)
    expect(text).toContain("After each line the file is synced and then the `adversarial/` directory is synced (story 2-7f4), on every append.")
    expect(text).toContain("A line that cannot be appended, or whose directory sync could not be completed, is a runner stop")
    expect(text).toContain("In the second case the line stays in the file and is not appended again, and the reason says so.")
    expect(text).toContain("This is the operating system's file and directory sync and nothing more is claimed for it.")
    expect(text).toContain("No complete disclosure is claimed after that.")
    expect(text).toContain("its own handler never exits first")
    expect(text).toContain("do not show isolation at the provider, account or cache level")
    expect(text).toContain("story 2-7f2's zero-bill probe")
    // The suite's own section says every worktree comes first, and what an early stop leaves.
    const suite = (await section()).replace(/\s+/g, " ")
    expect(suite).toContain("All sixteen worktrees are written, in schedule order, before any run starts (story 2-7f).")
    expect(suite).toContain("An early stop can therefore leave written worktrees of slots that never ran.")
  })

  test("the preflight checks are listed in the order the runner makes them", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const steps = [
      "no start marker exists",
      "the root is not nested in another experiment root",
      "the Tools identity is not blank",
      "`maxConcurrency` is not above 1",
      "the roster is one slot",
      "the seal",
      "the schedule against the runner's own inputs",
      "the journal opens and is not halted or stopped",
      "every planned worktree passes the shared AD-16 checks",
    ]
    const at = steps.map((step) => text.indexOf(step))
    for (const [index, position] of at.entries()) expect(position, steps[index]).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  test("the runner's preflight code makes the checks in that order", async () => {
    const source = await Bun.file(new URL("./adversarial.ts", import.meta.url)).text()
    const body = source.slice(source.indexOf("export async function runAdversarialSuite"))
    const markers = [
      "ADVERSARIAL_START_MARKER_FILE",
      "sharedLedgerProblem(root)",
      "config.tools.trim()",
      "concurrencyProblem(input.config)",
      "oneSlotProblem(input.roster)",
      "adversarialSealProblem(",
      "verifyAdversarialSchedule(",
      "openJournal(",
      "containmentProblem(directory",
      "writeBundleIndex(",
      "writeAdversarialStartMarker(",
    ]
    const at = markers.map((marker) => body.indexOf(marker))
    for (const [index, position] of at.entries()) expect(position, markers[index]).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })
})

describe("LIVE-RUN.md documents the evaluation report that is actually shipped", () => {
  const section = async () => {
    const doc = await liveRunDoc()
    const start = doc.indexOf("### The evaluation report (story 2-8a)")
    expect(start, "no evaluation report section").toBeGreaterThan(-1)
    const end = doc.indexOf("\n### ", start + 1)
    return (end < 0 ? doc.slice(start) : doc.slice(start, end)).replace(/\s+/g, " ")
  }

  test("it names the module, and every quantity it tracks availability for", async () => {
    const text = await section()
    expect(text).toContain(EVALUATION_REPORT_MODULE)
    for (const quantity of EVALUATION_QUANTITIES) expect(text, quantity).toContain(`\`${quantity}\``)
  })

  test("the statements the report prints are the ones the document quotes", async () => {
    const text = await section()
    expect(text).toContain(REPORTING_MILESTONE)
    expect(text).toContain(DIRECTION_UNRESOLVED)
    expect(text).toContain(NO_TREATMENT_OPPORTUNITY)
    expect(text).toContain("SYNTHETIC")
  })

  test("the cost is observed per-block cost, and the bill and its gaps belong to the journal", async () => {
    const text = await section()
    expect(text).toContain("The manifest cost is observed per-block cost, not the experiment bill.")
    expect(text).toContain(`\`${JOURNAL_FILE}\``)
    expect(text).toContain("A failed prefix has no arm manifests, so its spend stays a gap here")
    expect(text).toContain("A missing arm manifest is also a gap with its reason, never a zero.")
  })

  test("the unavailable cases are documented with the words the report prints", async () => {
    const text = await section()
    expect(text).toContain(NOT_COMPOSED)
    expect(text).toContain(`*${ONE_PREFIX_ONE_PAIR}*`)
    expect(text).toContain("A withheld or absent block makes its treatment opportunity unknown")
    expect(text).toContain("makes the block execution incomplete")
  })

  test("what stories 2-8c, 2-8c2 and 2-8d own is stated, and nothing here closes 2.8", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("What stories 2-8c, 2-8c2 and 2-8d own.")
    expect(text).not.toContain("What story 2-8b still owns.")
    expect(text).toContain("Story 2-8c owns the shared gates verified on a real host")
    expect(text).toContain("Story 2-8c2 owns the host request accounting")
    expect(text).toContain("Story 2-8d owns the three blocks over a real change")
    expect(text).toContain("it closes neither story 2.8, FR11 nor the epic")
  })
})

/**
 * Story 2-8b — the launcher's procedure, tied to the gate table and the command.
 * The numbered gate list is the operator's readiness picture, so it is pinned
 * against `PAIRED_GATES` entry for entry: a gate closed in the table and still
 * OPEN here, or one added to the table and missing here, fails.
 */
describe("LIVE-RUN.md documents the paired launcher that is actually shipped", () => {
  const section = async (): Promise<string> =>
    between(await liveRunDoc(), "## The paired launcher (story 2-8b)", "\n## ", "the paired launcher section")

  test("the numbered gate list mirrors PAIRED_GATES: number, name, status, kind, phase and owner", async () => {
    const text = await section()
    const items = [...text.matchAll(/^(\d+)\. \*\*(.+?) — (OPEN|CLOSED)\.\*\*([\s\S]*?)(?=^\d+\. |^\*\*THE NUMBERED)/gm)]
    expect(items.map((item) => [Number(item[1]), item[2], item[3]])).toEqual(
      PAIRED_GATES.map((gate) => [gate.number, gate.name, gate.status]),
    )
    for (const [index, item] of items.entries()) {
      const gate = PAIRED_GATES[index]!
      const body = item[4]!.replace(/\s+/g, " ")
      expect(body.toLowerCase(), gate.name).toContain(`${gate.kind}, required for ${gate.phase}`)
      if (gate.routes === undefined) expect(body, `${gate.name} routes`).not.toContain("route only")
      else expect(body, `${gate.name} routes`).toContain(`on the ${gate.routes.join(" and ")} route only.`)
      expect(body, gate.name).toContain(`Owner: ${gate.owner}.`)
      expect(body, `${gate.name} requires`).toContain(`Requires: ${gate.requires.replace(/\s+/g, " ")}.`)
      if (gate.status === "CLOSED") expect(body, `${gate.name} evidence`).toContain(`Evidence: ${gate.evidence!.replace(/\s+/g, " ")}.`)
      else expect(body, `${gate.name} carries no evidence`).not.toContain("Evidence:")
      if (gate.note !== undefined) expect(body, `${gate.name} note`).toContain(`Note: ${gate.note.replace(/\s+/g, " ")}.`)
    }
    expect(text).toContain("**THE NUMBERED LIST ABOVE IS THE WHOLE LIST.**")
  })

  test("the command, its stages and its refusals are documented", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("bun run paired --live")
    for (const stage of ["Stage 1 — offline checks.", "Stage 2 — managed host, client and roster.", "Stage 3 — the recheck**, immediately before the schedule: the worktree identity, the `--out` containment and the bundle root", "Stage 4 — `createSchedule`, then `runPairedBlocks`"]) {
      expect(text, stage).toContain(stage)
    }
    expect(text).toContain("`not evaluated: <prerequisite>`")
    expect(text).toContain("**`--target`**, as a second authority on what is reviewed")
    expect(text).toContain("Authority lives only in the repository.")
    expect(text).toContain("A change made after the stage-3 recheck, during the paid run, is not detected.")
    expect(text).toContain(SCHEDULE_FILE)
    expect(text).toContain(START_MARKER_FILE)
  })

  test("the \"Checked, and not a gate\" paragraph is PAIRED_NON_GATES", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(PAIRED_NON_GATES.length).toBeGreaterThan(0)
    for (const entry of PAIRED_NON_GATES) {
      const paragraph = between(text, `**Checked, and not a gate: ${entry.name}.**`, " ### ", `the non-gate paragraph for ${entry.name}`)
      expect(paragraph).toContain(`Evidence: ${entry.evidence.replace(/\s+/g, " ")}.`)
      expect(paragraph).toContain(`It becomes a gate when ${entry.reopensWhen.replace(/\s+/g, " ")}.`)
    }
  })

  test("the opening summary names gate 9 as the api-key refusal, gate 4 as the oauth refusal, and gates 3, 7 and 8 as not consulted", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("**With the shipped gate table the api-key route always refuses:** gate 9 below is OPEN and is required for the evaluation on that route")
    expect(text).toContain("Gate 3 is OPEN too; it is printed and not consulted for the evaluation.")
    expect(text).toContain(
      "Gates 4 and 7 cover only the oauth route, so they are printed and not consulted for the api-key route. With `--provider-mode oauth` (see \"The OAuth route\" below) gate 4 refuses: runs 1 to 5 of its evaluation were used",
    )
    const onRoute = (route: "api-key" | "oauth") => (gate: (typeof PAIRED_GATES)[number]) => gate.routes === undefined || gate.routes.includes(route)
    const open = (route: "api-key" | "oauth") =>
      PAIRED_GATES.filter((gate) => gate.phase === "evaluation" && gate.status === "OPEN" && onRoute(route)(gate)).map((gate) => gate.number)
    expect(open("api-key")).toEqual([9])
    expect(open("oauth")).toEqual([4])
    expect(text).toContain(
      "Gate 8 is OPEN too; it is required only for the OAuth pilot (see \"OAuth pilot (story 2-8c5)\" below), so it is printed and not consulted for the evaluation.",
    )
    expect(text).toContain(
      "Gate 10 is OPEN, because its run-1 authorization is used, and gates 11 and 12 are CLOSED; all three are required only for the adversarial suite on the oauth route (see \"Before the sixteen live runs\" below), so they too are printed and not consulted for the evaluation.",
    )
    expect(text).toContain(
      "Gate 13 is CLOSED and gate 14 is OPEN, because its run-1, run-2 and run-3 authorizations are used; both are required only for the debate-variants phase on the api-key route, so they too are printed and not consulted for the evaluation.",
    )
    expect(PAIRED_GATES.filter((gate) => gate.phase !== "evaluation").map((gate) => gate.number)).toEqual([3, 8, 10, 11, 12, 13, 14])
    expect(PAIRED_GATES.filter((gate) => gate.phase === "adversarial").map((gate) => gate.status)).toEqual(["OPEN", "CLOSED", "CLOSED"])
  })

  test("attempt-mode accounting is documented: unit, allowances, journal, stops, dials, sealing, report, scope", async () => {
    const text = between((await section()).replace(/\s+/g, " "), "### Attempt-mode accounting (story 2-8c3a)", " ### ", "the attempt-mode section")
    expect(text).toContain("**`--provider-mode oauth` selects it**")
    expect(text).toContain("the OAuth pilot's run 3 covered it")
    for (const figure of [ATTEMPT_ALLOWANCES.prefix, ATTEMPT_ALLOWANCES.continuation, ATTEMPT_ALLOWANCES.block, ATTEMPT_ALLOWANCES.blocks]) {
      expect(text).toContain(String(figure))
    }
    for (const phrase of [
      "retries included",
      "A refused attempt writes no journal line and counts 0",
      "`mode: \"attempts\"`",
      "mixing lines with and without `mode` refuses to open",
      "An `unknown` settlement is recorded as a diagnostic and stops nothing",
      "`abandoned`",
      "`ATTEMPT-MODE STOP`",
      "`stopOnUnknownUsage: false`",
      "its digest",
      "`MANIFEST_SCHEMA_VERSION` stays 1",
      "`ablation/journal-read.ts`",
      "workflow-use contrast, never token cost, money, subscription quota or physical requests",
      "neither gated nor counted",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    expect(text).toContain(ATTEMPT_MODE_STOP_PREFIX.slice(0, "ATTEMPT-MODE STOP".length))
    expect(text).not.toContain("evaluation complete")
  })

  test("the relay is documented: attribution, admission before forwarding, refused retries, unknown on error, the credential", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("### The relay (story 2-8c2)")
    for (const phrase of [
      "`x-session-affinity` and `X-Session-Id`",
      "not an opencode contract",
      "first passes the stage's own ledger gate and then its own journal admission",
      "The relay refuses it with a local `400`",
      "**one provider error stops the paid run**",
      "The host is given only the relay's host key.",
      "the relay forwards nothing that does not carry it",
      "`stream_options.include_usage`",
      "AD-6(b)'s one retry never runs",
      "A figure that reports cache writes is unknown too",
      "the code it fetches at run time is not hashed",
      "The shipped plugin runs no relay",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  test("--server is refused, and the provider flags and the managed host are documented", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("`--server` is refused")
    expect(text).toContain("**`--server`**, in any form: the launcher trusts no host it did not start")
    for (const flag of ["--provider-url", "--provider-key-env", "--provider-model"]) expect(text).toContain(flag)
    expect(text).toContain("### The managed host")
    expect(text).toContain("`@ai-sdk/openai-compatible`")
    expect(text).toContain(`both equal \`MEASURED_HOST\` (opencode ${MEASURED_HOST.version}`)
    expect(text).toContain("The managed host is not offline. The first time it runs a prompt it tries `npm install @opencode-ai/plugin`")
    expect(text).toContain("**`MEASURED_HOST` binds the launcher to this one machine's binary.**")
    expect(text).toContain("**A paired turn is kept from waiting on a human ask, on the measured host (story 2-8d).**")
    expect(text).toContain("every paired turn passes `PAIRED_HOST_TOOLS` (`\"*\": false`, `read`, `glob`, `grep`, `StructuredOutput`)")
    expect(text).toContain("`bun run permission-probe --prepared <dir> --directory <labelled change>`")
    expect(text).toContain("It does not cover a new permission type raised inside an allowed tool")
    expect(text).not.toContain("also covers a tool or permission type a later build adds")
    expect(text).toContain("`ablation/evidence/host-permission-asks-2026-10-05.json`")
    expect(text).not.toContain("It has not been re-verified on opencode 1.19.5")
    expect(text).toContain(`**Re-verified on opencode ${MEASURED_HOST.version}, the current \`MEASURED_HOST\`, on 2026-11-20**`)
    expect(text).toContain("`ablation/evidence/host-permission-asks-2026-11-20.json`, the probe's own output): all four shipped cases HOLD, for an external `Read` and the question tool, on the OAuth route's Anthropic Messages transport.")
    expect(text).toContain("The control cases were not re-run on 1.19.5")
    expect(text).toContain("names the same fifteen keys (it also accepts other string keys)")
    expect(text).toContain("that does not prove every byte of it was absent")
    expect(text).toContain("`Glob` and `Grep` were offered, but the permission behaviour inside them was not exercised")
    expect(text).toContain("this probe has no sandbox, no refusing proxy and no independent egress observation")
    // The committed probe output is on the measured build, every case holds, and the four shipped cases are there.
    const probe = JSON.parse(await Bun.file(new URL("./evidence/host-permission-asks-2026-11-20.json", import.meta.url)).text()) as {
      host: { version: string; sha256: string }
      holds: boolean
      cases: { observation: CaseObservation; verdict: CaseVerdict }[]
    }
    expect(probe.host).toMatchObject({ version: MEASURED_HOST.version, sha256: MEASURED_HOST.sha256 })
    expect(probe.holds).toBe(true)
    expect(probe.cases.map((entry) => `${entry.observation.scenario}/${entry.observation.allowlist}`)).toEqual(["read-external/false", "read-external/true", "question/false", "question/true"])
    for (const entry of probe.cases) {
      // The verdict is recomputed from the recorded observation, so a stored verdict cannot hold over an observation that does not.
      const recomputed = caseVerdict(entry.observation)
      expect(recomputed).toEqual(entry.verdict)
      expect(recomputed.holds).toBe(true)
    }
    expect(text).toContain("a fixed system `PATH`")
    expect(text).toContain("`GET /config/providers`")
  })

  test("the OAuth route is documented: flags, payload digests, the symlink, the host, the seal, the post-stop check, what is not controlled", async () => {
    const text = between((await section()).replace(/\s+/g, " "), "### The OAuth route (story 2-8c3b)", " ### ", "the OAuth route section")
    expect(text).toContain("**With the shipped tree it always refuses at stage 1**")
    expect(text).toContain("lists gate 4 OPEN (runs 1 to 5 are spent) and any launch-time condition below that fails")
    for (const phrase of [
      "**The guarded OAuth evaluation run (story 2-8d).**",
      "names run 5, the last run gate 4 authorized (on 2026-10-06; it ran and is spent)",
      "Run 4 kept those two pins and replaced `anthropic/claude-opus-5-5`, which refused the forced tool choice in run 3",
      "Run 5 keeps run 4's pins.",
      "run 5's turns are offered `Read`, `Glob`, `Grep` and `StructuredOutput` only, and the host denies every ask",
      "one model reached through two providers holds one slot (AD-4)",
      "`ablation/evidence/paired-oauth-evaluation-run-2-2026-10-02.json`",
      "and unless each pin's slot is served by the provider the pin names",
      "since AD-4's 2026-10-02 amendment, a pin takes that slot through the provider it names, while an unpinned slot keeps the provider listed first",
      "The refusal comes before any schedule or attempt, but after the reservation, so it uses that run's authorization.",
      "`ablation/evidence/paired-oauth-evaluation-run-1-diagnosis-2026-10-02.json`",
      "each read is bounded on its own, so the reads in sequence may take several times that before stage 2 refuses",
      `\`${EVALUATION_RUN.reservation}\``,
      "Stage 1's `authorized evaluation run` check refuses any other pin list, refuses while the reservation exists on disk (untracked or ignored included) or at HEAD, and refuses unless each earlier run's reservation and evidence are committed at HEAD.",
      "The launcher now gives each of the host's verification reads `PAIRED_HOST_REQUEST_MS` (60000 ms)",
      "`ablation/evidence/paired-oauth-evaluation-run-1-2026-10-02.json`",
      "before stage 2 starts a host, the launcher creates the reservation exclusively (`O_CREAT|O_EXCL`) in this repository",
      "a second run into any bundle root is refused",
      "Nothing deletes it",
      "A stage-1 refusal reserves nothing.",
      "The launcher reads the code revision before it creates the reservation, so the reservation is not among the schedule's `codeRevision` entries",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    expect(text).toContain(EVALUATION_RUN.pins.map((pin) => `\`${pin}\``).join(", "))
    for (const phrase of [
      "bun run oauth-prepare --out /scratch/mad-oauth-prepared",
      "--provider-mode oauth",
      "One `--pin` per `--oauth-provider`, all distinct",
      "Mixing modes is refused at parse",
      "`npm ci --ignore-scripts`",
      OAUTH_PAYLOAD.anthropicAuth.package,
      OAUTH_PAYLOAD.configSeed.package,
      "`<type>\\t<relative path>\\t<payload>\\t<mode>\\n`",
      "`OAUTH_PAYLOAD` beside `MEASURED_HOST`",
      `\`${OAUTH_PAYLOAD.evidence}\``,
      "a matching lock over changed installed files fails before anything is spawned",
      "by `lstat` and `readlink` alone",
      "MAD never opens, reads, copies, hashes or logs either file",
      "**opencode writes into the data directory**",
      "is unmeasured",
      "ln -s ~/.local/share/opencode/auth.json ~/.local/share/mad-opencode-oauth/opencode/auth.json",
      "custom `XDG_DATA_HOME` is not supported",
      "**To recover:**",
      "Never copy a token",
      "the first `--pin` decides it",
      "frozen on 2026-10-02: stage 1 refuses a v2 file that is not frozen, whose `frozen_hash` does not match its bytes, or whose hash is not `EVALUATION_PROTOCOL.frozenHash`",
      "not that a build elsewhere or later reproduces it",
      "installer was observed to compare dependency names only, never versions",
      "That is unverified on opencode 1.19.5, the current `MEASURED_HOST`.",
      "`stop()` removes only the private root",
      "by `file://`",
      "The probe-only `baseURL` overrides are never passed by the launcher",
      "the lenses `security` and `reliability`",
      "`accounting: \"attempts\"` and `route: \"oauth\"`",
      "The api-key route keeps its lens-free roster",
      "`POST-STOP CHECK FAILED`",
      "the launch is not fail-closed for runtime fetches",
      "`api.githubcopilot.com`",
      "where that refresh writes is not established",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  test("the runner section points at the command", async () => {
    const runner = between(await liveRunDoc(), "## The paired block runner (story 2-5c)", "### Reading a paired bundle", "the paired runner section")
    expect(runner).toContain("`bun run paired`")
    expect(runner).not.toContain("a library, not a command")
  })
})

/**
 * Story 2-8c — the probe section, tied to the committed evidence: every table row
 * is the evidence file's scenario, with its counts and verdict.
 */
describe("LIVE-RUN.md documents the host request accounting probe that was actually run", () => {
  const section = async (): Promise<string> =>
    between(await liveRunDoc(), "## Host request accounting probe (stories 2-8c and 2-8c2)", "\n## ", "the accounting probe section")

  test("the measured table is the committed evidence, row for row", async () => {
    const text = await section()
    const evidence = JSON.parse(await Bun.file(new URL(`../${MEASURED_HOST.evidence}`, import.meta.url)).text()) as {
      host: { version: string; sha256: string }
      scenarios: {
        name: string
        verdict: string
        attempts: { physical: { recorded: { kind: string }; upstream?: { closedAfterAttemptMs: number | null; closedBy: string } }[] }[]
        totals: {
          admittedAttempts: number
          physicalRequests: number
          admittedSteps: number
          hostRetriesRefused: number
          servedInput: number
          servedOutput: number
          recordedInput: number
          recordedOutput: number
        }
      }[]
    }
    expect(text).toContain(`opencode ${evidence.host.version} (binary sha256 \`${evidence.host.sha256}\`)`)
    expect(text).toContain(`committed as \`${MEASURED_HOST.evidence}\``)
    const rows = [...text.matchAll(/^\| (?!Scenario|---)(.+?) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\S+) \| (\S+) \| (HOLDS|FAILS) \| (.+?) \|$/gm)]
    expect(rows.map((row) => row[1])).toEqual(evidence.scenarios.map((scenario) => scenario.name))
    for (const [index, row] of rows.entries()) {
      const scenario = evidence.scenarios[index]!
      const t = scenario.totals
      const physical = scenario.attempts.flatMap((attempt) => attempt.physical)
      const unknown = physical.length > 0 && physical.every((record) => record.recorded.kind === "unknown")
      const upstream = physical.find((record) => record.upstream !== undefined)?.upstream
      expect(row.slice(2), scenario.name).toEqual([
        String(t.admittedAttempts),
        String(t.physicalRequests),
        String(t.admittedSteps),
        String(t.hostRetriesRefused),
        `${t.servedInput}/${t.servedOutput}`,
        unknown ? "unknown" : `${t.recordedInput}/${t.recordedOutput}`,
        scenario.verdict,
        upstream === undefined
          ? "every request answered"
          : upstream.closedBy === "client"
            ? `closed by the relay ${upstream.closedAfterAttemptMs} ms after the attempt ended`
            : `left open (${upstream.closedBy})`,
      ])
    }
  })

  test("it states its scope: zero bill, direct egress not shown blocked, the findings, gate 1 closed on this file", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).toContain("bun run accounting-probe --out /tmp/mad-probe")
    expect(text).toContain("**It bills nothing, by construction.**")
    expect(text).toContain("**Direct egress is not shown to be blocked**")
    expect(text).toContain("The probe spent no paid tokens.")
    for (const finding of ["**F2 — host retries.**", "**F3 — host-tool steps.**", "**N2 — an unoffered tool.**", "**H1 — the hang.**", "**S1 — a step refused mid-turn.**", "**A1 — attribution.**"]) {
      expect(text).toContain(finding)
    }
    expect(text).toContain('whether a real provider emits one under `tool_choice: "required"` is not established')
    expect(text).toContain("refused inside the journal's admission, before any backend call")
    expect(text).toContain("Only block 1's prefix phase was exercised")
    expect(text).toContain("### Re-measuring")
    expect(text).toContain("600,000 ms")
    expect(text).toContain("gate 1 is closed on this file by a reviewed change to `ablation/paired-gates.ts`")
    expect(text).toContain("ablation/evidence/host-accounting-2026-09-24.json")
    expect(text).not.toContain("evaluation complete")
  })
})

/**
 * Story 2-8c3b — the OAuth probe section, tied to the committed evidence: every
 * table row is the evidence file's scenario, with its counts and verdict.
 */
describe("LIVE-RUN.md documents the OAuth attempt probe that was actually run", () => {
  const EVIDENCE = "ablation/evidence/oauth-attempts-2026-09-25.json"
  const section = async (): Promise<string> => between(await liveRunDoc(), "## OAuth attempt probe (story 2-8c3b)", "\n## ", "the OAuth probe section")

  test("the table is the committed evidence, row for row", async () => {
    const text = await section()
    const evidence = JSON.parse(await Bun.file(new URL(`../${EVIDENCE}`, import.meta.url)).text()) as {
      host: { version: string }
      scenarios: { kind: string; name: string; verdict: string; attempts?: { requests: unknown[]; hostRetries: number }[] }[]
    }
    expect(text).toContain(`committed as \`${EVIDENCE}\``)
    expect(text).toContain(`Measured on opencode ${evidence.host.version}`)
    const rows = [...text.matchAll(/^\| (?!Scenario|---)(.+?) \| (\S+) \| (\S+) \| (\S+) \| (HOLDS|FAILS|UNPROBED) \|$/gm)]
    expect(rows.map((row) => row[1])).toEqual(evidence.scenarios.map((scenario) => scenario.name))
    for (const [index, row] of rows.entries()) {
      const scenario = evidence.scenarios[index]!
      const attempts = scenario.attempts
      expect(row.slice(2), scenario.name).toEqual(
        attempts === undefined
          ? ["—", "—", "—", scenario.verdict]
          : [
              String(attempts.length),
              String(attempts.reduce((total, attempt) => total + attempt.requests.length, 0)),
              String(attempts.reduce((total, attempt) => total + attempt.hostRetries, 0)),
              scenario.verdict,
            ],
      )
    }
  })

  test("it states its isolation, its findings, and that the probe alone leaves OpenAI unprobed and the later pilot closed gate 7", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    for (const phrase of [
      "bun run oauth-probe --out /tmp/mad-oauth-probe",
      "**It bills nothing, and it can reach nothing.**",
      "It runs only on macOS.",
      "`(deny network-outbound)` except loopback",
      "a self-test",
      "placeholder sign-ins with a far-future expiry",
      "listing-only scenario, which sends no prompt",
      "never a header value or a body",
      "The probe spent no paid tokens.",
      "**R1 — host retries.**",
      "**H1 — the hang.**",
      "**E1 — startup egress.**",
      "**O1 — OpenAI is UNPROBED.**",
      "`chatgpt.com:443`",
      "**This evidence alone does not close gate 7.**",
      "Nothing here covers OpenAI's transport.",
      '(allow network-outbound (remote unix-socket))',
      "the test is inconclusive and the probe refuses",
      "a fresh probe-owned data directory per scenario",
      "MAD opens, reads and copies neither your store nor any token; opencode itself reads the store",
      "the Anthropic plugin refreshes only inside its fetch wrapper",
      "not a known zero cost",
      "`HOST_CONFIG_GITIGNORE`",
      "--oauth-prepared /scratch/mad-oauth-prepared",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    expect(text).not.toContain("evaluation complete")
  })
})

/**
 * Story 2-8c5 — the OAuth pilot command: its two modes, gate 8, the exposure
 * wording, the stops, and the dry run's committed evidence.
 */
describe("LIVE-RUN.md documents the OAuth pilot command", () => {
  const section = async (): Promise<string> => between(await liveRunDoc(), "## OAuth pilot (story 2-8c5)", "\n## ", "the OAuth pilot section")
  const DRY_RUN = "ablation/evidence/oauth-pilot-dryrun-2026-09-28.json"

  test("it states both modes, gate 8 for one run, the attempts, the stops and the exposure, in the proposal's wording", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    for (const phrase of [
      "bun run oauth-pilot --out /tmp/mad-oauth-pilot-dry",
      "bun run oauth-pilot --live --oauth-data-dir ~/.local/share/mad-opencode-oauth",
      "**The dry run is the default, and bills nothing.**",
      "`--oauth-data-dir` is refused without `--live`",
      "**The dry run structurally cannot exercise the 2-attempt ceiling:** its proxy refuses every `CONNECT`, so its first attempt always fails and stops the run.",
      "`bun run oauth-prepare`, which runs npm unsandboxed, with network access",
      "**The live run is refused unless gate 8 is CLOSED, for one run.**",
      '`gatePreflight(PAIRED_GATES, "oauth-pilot", "oauth")`',
      "No flag, variable or file can authorize it.",
      "it never stands in for gate 4",
      "**Gate 8 authorizes one run.**",
      "`OAUTH_PILOT_RUN` in `ablation/paired-gates.ts` names run 3 (stories 2-8c7 and 2-8c8) and lists every earlier run",
      "no flag, environment variable, file or date names a run, and the command line takes none.",
      "Run N from 2 on owns the reservation `ablation/evidence/oauth-pilot-live-run-N.reservation` and the committed evidence `ablation/evidence/oauth-pilot-live-run-N-<date>.json`.",
      "Whichever file the run wrote in `--out`, `oauth-pilot.json`, or `oauth-pilot.INCOMPLETE.json` when it did not exit 0, is the one committed as `ablation/evidence/oauth-pilot-live-run-3-<date>.json`, as run 1's and run 2's INCOMPLETE files were.",
      "Run 2 ran on 2026-09-29 and is listed there too, under its own names, `ablation/evidence/oauth-pilot-live-run-2.reservation` and `ablation/evidence/oauth-pilot-live-run-2-2026-09-29.json`.",
      "**The path and host checks come before the reservation (story 2-8c8).**",
      "After the authorization, the one-run checks, the platform and `--out`, `--live` refuses overlapping paths: `--oauth-prepared`, `--oauth-data-dir` and `--out` are each resolved, and no directory's contents are read.",
      "(`identifyBinary` and `checkPrepared` in `ablation/managed-host.ts`, the helpers `startManagedHost` calls, with the same defaults: `opencode` on PATH, its real path hashed against `MEASURED_HOST`, and `--oauth-prepared` verified against `OAUTH_PAYLOAD`).",
      "They read only the binary file and the prepared directory: the binary is not started, the data directory is not opened, the auth target is not stat-ed and no connection is made.",
      "An overlap or a mismatch exits 1 with the authorization unused: no reservation is created and nothing is written to `--out`.",
      "The host is then started with the pre-check's options and the real binary path it hashed, and makes both checks again immediately before the spawn.",
      "That re-check comes after the reservation: a binary or payload that changed between the pre-check and the spawn is refused there, and the run has spent the authorization.",
      "`--out` overlaps the data directory or `--oauth-prepared`, or `--oauth-prepared` overlaps the data directory: the authorization is left unused;",
      "After the reservation, `--out` is checked again against the pilot's scratch directory, and the host's own re-check of the binary and the payloads refuses a change made since the pre-check; either refusal comes after the reservation, so that run has spent the authorization.",
      "**Run 1 is the migration case:**",
      "`ablation/evidence/oauth-pilot-live.reservation` and `ablation/evidence/oauth-pilot-live-2026-09-28.json`. They are listed in `OAUTH_PILOT_RUN.prior`, checked for provenance, never moved and never ignored.",
      "`--live` creates run 3's reservation `ablation/evidence/oauth-pilot-live-run-3.reservation` exclusively (`O_CREAT|O_EXCL`), so of two concurrent invocations only one can create it and the other refuses.",
      'It records the run, `story: "2-8c8"`, when it was created, the gate table\'s blob, the pinned proposal\'s sha256 and `--out`, and no secret; the evidence, the INCOMPLETE evidence included, records it too.',
      "**Nothing deletes it**, not after a failure and not after an interruption: a failed or interrupted run consumes the authorization, and while it exists every further `--live` refuses, whatever `--out` it names.",
      "A further run needs the human's explicit decision, and the budget owner re-opens gate 8 after the run",
      "None of these checks reads, stats or hashes `auth.json`.",
      "is missing, uncommitted or differs from HEAD, or its sha256 differs from the one gate 8 pins",
      "`OAUTH_PILOT_RUN.run` is not an integer of at least 2, or `prior` is not exactly runs 1 to run − 1 under their own names: a reused run, a gap or a duplicate;",
      "a prior run's reservation or evidence is missing, uncommitted, modified, not JSON, or has the wrong shape",
      "run 3's reservation or evidence (`ablation/evidence/oauth-pilot-live-run-3-*.json`) is committed, untracked or in `ablation/evidence` (ignored included): run 3 already reserved or ran;",
      "the opencode binary cannot be identified or its sha256 is not `MEASURED_HOST`'s, or the prepared directory differs from `OAUTH_PAYLOAD` (a lock, a tree digest or the catalogue): the authorization is left unused;",
      "any other `oauth-pilot-live*` file is committed anywhere, untracked anywhere or in `ablation/evidence`: an unaccounted live file;",
      "git cannot list HEAD or the untracked files, or `ablation/evidence` exists but cannot be read;",
      "run 3's reservation cannot be created.",
      "(`OAUTH_PILOT_PROPOSAL`): the proposal changed after authorization",
      "`--out` already holds `oauth-pilot.json` or `oauth-pilot.INCOMPLETE.json`",
      "a reused `--out`, journal included, is refused, never overwritten",
      "tunnels `CONNECT` only to `chatgpt.com:443` and `auth.openai.com:443`",
      "never the values",
      "At most **2 admitted attempts**",
      '"Reply with the word ok."',
      "120,000 ms",
      "a backend-call count of 0",
      "an attempt whose backend threw after the request was issued, that timed out (settled abandoned, which halts)",
      "`cleanupUnresolved`, even when it otherwise returned usage",
      "an admission or a settlement that throws included. A post-stop failure fails the exit code.",
      "there is no upper bound on requests",
      "MAD cannot see or bound the quota used",
      "**The evidence says proxy-observed CONNECT, never all egress**",
      "the per-attempt physical request count is not shown",
      "The residual risks of the OAuth route (story 2-8c4, above) all apply",
      "**Gate 7 closes only by a reviewed, committed change to `ablation/paired-gates.ts`**",
      "on an authorized live run in which each attempt's `issued` line precedes its backend call, each attempt is counted once and settled, no allowed-host CONNECT is observed before the first admission, and the Copilot startup CONNECTs are refused and recorded under the exception above.",
      "It closed on the reviewed run-3 evidence (`ablation/evidence/oauth-pilot-live-run-3-2026-09-30.json`), reviewed on 2026-09-30.",
      "**Both modes run the host in the same sandbox.**",
      "(`SANDBOX_PROFILE`, through `sandboxSpawn`), after the same self-test",
      "The loopback `HTTPS_PROXY` runs outside the sandbox, in the pilot's own process, and is the host's only way out.",
      "If the OpenAI transport ignores `HTTPS_PROXY`, the sandbox denies its connection, the attempt fails, the pilot fails closed, and the run cannot close gate 7.",
      "inside the sandbox, behind a loopback proxy that tunnels `CONNECT` only to",
      "**The Copilot startup exception.** A `CONNECT` to exactly `api.githubcopilot.com:443` before the first admission was asked is an expected startup event",
      "The boundary is the moment the first admission was asked for, which no `issued` line can precede, so it is stricter than the first `issued` line.",
      "The proxy refuses it (it is never tunnelled), it is recorded with its time, and it does not stop the pilot.",
      "The same `CONNECT` once the first admission has been asked stops the pilot, and so does any other foreign `CONNECT`.",
      "**After the host stops.** The proxy's whole log is checked again",
      "3 s after the host's exit, the macOS unified log is read",
      "every denial is counted against the host's process tree, whatever process id it names, and fails the exit code in both modes",
      "In the live run, a unified log that could not be read also fails the exit code.",
      "**Proxy-observed CONNECTs and sandbox denials are listed apart.**",
      "Neither is a complete census of direct connections.",
      "**Only a run that exits 0 writes `oauth-pilot.json`.** In both modes, every outcome after the journal opened that exits non-zero writes `<out>/oauth-pilot.INCOMPLETE.json` instead, labelled INCOMPLETE, and never `oauth-pilot.json`.",
      '`status: "FAILED"`, its `failures`, and every diagnostic the full evidence would hold',
      "The dry run's expected stop at attempt 1 exits 0, so it writes `oauth-pilot.json`.",
      "A signal that arrives after `oauth-pilot.json` was written, during cleanup, still ends the run 130: that file is demoted into the one INCOMPLETE file, keeping its fuller content",
      "the ceiling and the refused third admission are proven by stand-in tests",
      DRY_RUN,
    ]) {
      expect(text.includes(phrase), phrase).toBe(true)
    }
  })

  test("the doc never says the live run is unsandboxed, nor that no attempt settles", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    expect(text).not.toMatch(/live run is unsandboxed|no OS sandbox/)
    expect(text).not.toMatch(/no attempt settle/)
  })

  test("the launcher's table refusals name the oauth-pilot phase", async () => {
    const text = (await liveRunDoc()).replace(/\s+/g, " ")
    expect(text.includes("no authorization gate for the checked phase on the checked route (the evaluation for this launcher; `oauth-pilot`, gate 8, for `bun run oauth-pilot --live`) is refused.")).toBe(true)
  })

  test("the dry run's findings in the doc are what the committed evidence records", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const evidence = JSON.parse(await Bun.file(new URL(`../${DRY_RUN}`, import.meta.url)).text()) as {
      mode: string
      anyAttemptAnswered: boolean
      attempts: { answered: boolean; failure: string; settlement: { kind: string; hostReportedTokensUnverified?: Record<string, number> } }[]
      backendCalls: number
      thirdAdmission: { asked: boolean }
      host: { version: string }
      hostStartAtMs: number
      firstAskedAtMs: number
      sandbox: { ok: boolean }
      proxy: { allowedToTunnel: string[]; connects: { target: string; outcome: string; window: string; stopRule: string; atMs: number }[]; afterStop: string[] }
      sandboxDenials: { ok: boolean; entries: unknown[] }
      storeGuardAndSymlink: { postStop: { problems: string[] } }
      authTarget: { flags: Record<string, Record<string, string>> }
      stop: { reason: string; after: string }
      findings: { id: string; text: string }[]
      wording: string[]
      gateEffect: string
    }
    const has = (phrase: string) => expect(text.includes(phrase), phrase).toBe(true)
    expect(evidence.mode).toBe("dry")
    expect(evidence.host.version).toBe("1.18.32")
    has("**The dry run, measured on opencode 1.18.32 on 2026-09-28**")
    expect(evidence.sandbox.ok).toBe(true)
    expect(evidence.proxy.allowedToTunnel).toEqual([])
    expect(evidence.proxy.connects.every((entry) => entry.outcome === "refused")).toBe(true)
    expect(evidence.proxy.afterStop).toEqual([])
    has(`Proxy-observed \`CONNECT\`s: ${evidence.proxy.connects.length}, all refused.`)
    // Copilot at startup: refused, recorded, no stop; the doc's numbers are derived from the evidence.
    const copilot = evidence.proxy.connects.filter((entry) => entry.target === "api.githubcopilot.com:443")
    expect(copilot.every((entry) => entry.window === "before the first admission was asked" && entry.stopRule === "copilot-startup")).toBe(true)
    const afterStart = ((copilot[0]!.atMs - evidence.hostStartAtMs) / 1000).toFixed(1)
    const beforeAsk = evidence.firstAskedAtMs - copilot[copilot.length - 1]!.atMs
    has(`the proxy observed ${copilot.length} \`CONNECT\`s to \`api.githubcopilot.com:443\` about ${afterStart} s after the host's start began and before the first admission was asked; the second came ${beforeAsk} ms before it.`)
    // The first attempt: admitted, its chatgpt.com CONNECT refused, no auth.openai.com CONNECT, no model answer, settled, and the stop.
    expect(evidence.proxy.connects.filter((entry) => entry.target === "chatgpt.com:443").map((entry) => entry.window)).toEqual(["attempt 1"])
    expect(evidence.proxy.connects.filter((entry) => entry.target === "auth.openai.com:443")).toEqual([])
    has("inside it the proxy observed and refused a `CONNECT` to `chatgpt.com:443`, so in this run the OpenAI transport honoured `HTTPS_PROXY`. No `CONNECT` to `auth.openai.com:443` was observed.")
    expect(evidence.anyAttemptAnswered).toBe(false)
    expect(evidence.attempts).toHaveLength(1)
    expect(evidence.attempts[0]).toMatchObject({ answered: false, failure: "model-error", settlement: { kind: "usage" } })
    expect(Object.values(evidence.attempts[0]!.settlement.hostReportedTokensUnverified ?? {}).every((value) => value === 0)).toBe(true)
    expect(evidence.backendCalls).toBe(1)
    expect(evidence.thirdAdmission.asked).toBe(false)
    expect(evidence.stop).toEqual({ reason: "attempt 1 ended in an error (model-error)", after: "attempt 1" })
    has("The turn ended in a `model-error`. The journal settled it `usage` with host-reported tokens of 0 (unverified)")
    has("the backend was called once, and the second attempt was not sent")
    expect(evidence.findings.find((finding) => finding.id === "D1")!.text).toContain("The dry run cannot exercise the 2-attempt ceiling")
    expect(evidence.sandboxDenials).toMatchObject({ ok: true })
    has(`The unified log reported ${evidence.sandboxDenials.entries.length} sandbox denials over the host's window.`)
    expect(evidence.storeGuardAndSymlink.postStop.problems).toEqual([])
    expect(Object.values(evidence.authTarget.flags).flatMap((flags) => Object.values(flags)).every((flag) => flag === "unchanged")).toBe(true)
    expect(evidence.wording.join(" ")).toContain("proxy-observed CONNECT")
    expect(evidence.gateEffect).toContain("this command closes no gate")
  })
})

/**
 * Story 2-8c4 — the OAuth pre-run guards: the residual-risk section the human's v2
 * and gate-4 review reads, the store guard, its limitation and recovery, the spike
 * sessions' removal, the probe's placeholder stores and the attempt-mode manifest marker.
 */
describe("LIVE-RUN.md documents the OAuth pre-run guards", () => {
  const flat = async () => (await liveRunDoc()).replace(/\s+/g, " ")

  test("the residual-risk section sits inside the OAuth route section, names each risk with its evidence, and binds 2-8d's proposal", async () => {
    const doc = await liveRunDoc()
    const route = doc.indexOf("### The OAuth route (story 2-8c3b)")
    const risks = doc.indexOf("### Residual risks on the OAuth route (story 2-8c4)")
    const next = doc.indexOf("### When it runs")
    expect(route).toBeGreaterThan(-1)
    expect(risks).toBeGreaterThan(route)
    expect(next).toBeGreaterThan(risks)
    const text = between(doc, "### Residual risks on the OAuth route (story 2-8c4)", "### When it runs", "the residual-risk section").replace(/\s+/g, " ")
    expect(text).toContain("**Story 2-8d's run proposal must quote this section before the human is asked to freeze protocol v2 or authorize gate 4.**")
    for (const [risk, evidence] of [
      ["**Runtime code fetch.**", "the production launch has no OS egress control"],
      ["**Runtime code fetch.**", "`CONNECT registry.npmjs.org:443`"],
      ["**The startup connection with the real sign-in.**", "`api.githubcopilot.com:443`"],
      ["**The startup connection with the real sign-in.**", "(finding E1,"],
      ["**Hidden host retries.**", "(R1: 1 attempt → 6 requests"],
      ["**Hidden host retries.**", "over 75 s"],
      ["**`small_model` is the first pin.**", "outside every attempt count"],
      ["**`small_model` is the first pin.**", "finding O1"],
      ["**Unverified refresh write-through.**", "where a refresh writes is not established"],
      ["**Persistent host state.**", PERSISTENT_HOST_STATE_LIMITATION.replace(" in the OAuth data directory", "")],
    ] as const) {
      expect(text, risk).toContain(risk)
      expect(text, evidence).toContain(evidence)
    }
    for (const file of ["ablation/evidence/host-accounting-2026-09-24-relay.json", "ablation/evidence/oauth-attempts-2026-09-25.json"]) {
      expect(text).toContain(`\`${file}\``)
      expect(await Bun.file(new URL(`../${file}`, import.meta.url)).exists()).toBe(true)
    }
  })

  test("the six unguarded pinned-schema tables that may hold session data are named, never as guarded or empty, and bind 2-8d's pilot proposal", async () => {
    const doc = await liveRunDoc()
    const six = ["session_message", "session_entry", "session_input", "todo", "session_share", "workspace"]
    const guard = between(doc, "**The store guard (story 2-8c4).**", "- **The spike's sessions.**", "the store guard bullet").replace(/\s+/g, " ")
    const risks = between(doc, "### Residual risks on the OAuth route (story 2-8c4)", "### When it runs", "the residual-risk section").replace(/\s+/g, " ")
    const named = six.map((table) => `\`${table}\``).join(", ").replace(/, (`workspace`)$/, " and $1")
    for (const text of [guard, risks]) {
      expect(text).toContain(`may hold session data: ${named}`)
      for (const table of six) expect(STORE_TABLES as readonly string[]).not.toContain(table)
    }
    expect(guard).toContain("The guard never counts them, so nothing establishes that they are empty")
    expect(risks).toContain("Nothing counts them or establishes that they are empty")
    expect(risks).toContain("**2-8d's run proposal must name these six tables too before the human is asked to authorize a bounded pilot.**")
  })

  test("the store guard: what it reads, how, when, and what it does not cover", async () => {
    const text = await flat()
    expect(text).toContain("**The store guard (story 2-8c4).**")
    expect(text).toContain("run only `SELECT COUNT(*)` on")
    expect(text).toContain("on a read-only connection (`ablation/oauth-store.ts`)")
    const guard = between(await liveRunDoc(), "**The store guard (story 2-8c4).**", "- **The spike's sessions.**", "the store guard bullet")
    for (const table of STORE_TABLES) expect(guard).toContain(`\`${table}\``)
    for (const phrase of [
      "Every count must be 0",
      "The store is counted only once the data directory check has proven the directory disjoint from your own `~/.local/share/opencode`",
      "stage 1 lists `OAuth store` as not evaluated, so no database there is opened",
      "`opencode.db`, its `-wal` and its `-shm`, where present, regular files: a symlink refuses",
      "a WAL-mode database and its `-wal` are copied into a private temporary directory and counted there",
      "no byte of them changes",
      "**The tables are an allowlist derived from the opencode 1.18.32 schema, unverified on opencode 1.19.5, the current `MEASURED_HOST`.**",
      "a table a newer schema adds goes unseen",
      "the binary pin (`MEASURED_HOST`)",
      "the unguarded tables are unguarded",
      "a data directory with no `opencode.db` yet reads as empty and says so",
      "never a row, and never opens `auth.json`",
      "does not stand in for it",
      "the effect of persistent logs, `project` and `event` rows on later runs is unmeasured",
      "every attempt-mode report lists both among its limitations",
      "the whole seeded tree's digest and the store guard are checked again",
      "such as the store guard's refusal while the data directory's database holds anything",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  test("the spike's sessions were removed on established provenance, and no cleanup command ships", async () => {
    const text = await flat()
    for (const phrase of [
      "**The spike's sessions.**",
      "They were removed on established provenance",
      "(`ablation/evidence/oauth-store-cleanup-2026-09-25.json`)",
      "the three distinct creation times, not the ids, establish that three sessions were removed",
      "No command for that cleanup ships, and nothing bypasses the zero-count guard for a real data directory",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    expect(text).not.toContain("oauth-clean-spike-sessions")
    expect(await Bun.file(new URL("../ablation/evidence/oauth-store-cleanup-2026-09-25.json", import.meta.url)).exists()).toBe(true)
  })

  test("a store-guard refusal has a general recovery path", async () => {
    const text = between(await liveRunDoc(), "- **When the store guard refuses.**", "- **What is not controlled.**", "the store-guard recovery").replace(/\s+/g, " ")
    for (const phrase of [
      "nothing in MAD removes a row, and no cleanup command ships",
      "that no opencode process is running on the data directory",
      "by `ls -l` alone",
      "stop using that data directory and sign in again with ordinary opencode",
      "re-measure as in \"Re-measuring\" below",
      "create a fresh dedicated data directory with its one `ln -s` link",
      "Keep the refused directory as it is for inspection",
      "Removing rows from it is a human decision, taken only on established provenance and recorded as evidence",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  test("an attempt-mode manifest's spend is documented as host-reported and unverified", async () => {
    const text = await flat()
    for (const phrase of [
      '`source: "host-reported-unverified"`, `usageCompleteness: "unverified"` and `exposure: "unquantified"`',
      "nothing in it claims `complete` or `quantified`",
      "A token-mode manifest has no `source` key and is byte for byte what it was",
      "accepts `source` and `unverified` only together, and only on an arm whose `experiment.accounting` is `attempts`",
      "The report gives an `unverified` arm no token cost figure",
      "A reader built at or before commit e7164e2 does not know `unverified` and refuses such a manifest, although `MANIFEST_SCHEMA_VERSION` stays 1",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  test("the probe section states how the store guard treats each probe host", async () => {
    const text = between(await liveRunDoc(), "## OAuth attempt probe (story 2-8c3b)", "\n## ", "the OAuth probe section").replace(/\s+/g, " ")
    for (const phrase of [
      "**The store guard on the probe (story 2-8c4).** Every probe host passes the ordinary store guard before the spawn",
      "Both listing scenarios are held to the ordinary guard after the exit too",
      "starts through `startProbePlaceholderHost`",
      "(`<scratch>/placeholders/<name>/data`, with no database before the spawn)",
      "recorded in the record's `postStop.held` as expected probe state",
      "never as an empty store; the symlink, data-directory and seeded-config checks still apply",
      "`bun run paired` cannot reach that expectation: `ManagedHostOptions`, which it starts with, has no field for it",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })
})

/**
 * Story 2-7f2 — the adversarial probe's section, tied to the committed evidence:
 * each transport, each scenario's verdicts and each UNPROBED row it states is
 * what the evidence file records.
 */
describe("LIVE-RUN.md documents the adversarial zero-bill probe that was actually run", () => {
  const EVIDENCE = "ablation/evidence/adversarial-attempts-2026-10-12.json"
  const section = async (): Promise<string> =>
    between(await liveRunDoc(), "### The zero-bill probe (story 2-7f2): `bun run adversarial-probe`", "\n### Reading the result", "the adversarial probe section")

  interface Claim {
    id: string
    verdict: "HOLDS" | "FAILS" | "UNPROBED"
    why: string
  }
  interface Scenario {
    kind: string
    claims: Claim[]
    observations: string[]
    records: {
      issuedAttempts: { seeded: number; newlyIssued: number; counted: number }
      refusals: Record<string, number>
      runTurnCalls: { total: number }
      stubRequests: { model: number; paths: string[]; byServed: Record<string, number> }
      extraRequests: { classification: string }[]
    }
    hosts: { starts: number }
    egressRefused: string[]
  }
  const evidence = async () =>
    JSON.parse(await Bun.file(new URL(`../${EVIDENCE}`, import.meta.url)).text()) as {
      story: string
      gate11: string
      host: { version: string; matchesMeasuredHost: boolean }
      protocolFixture: { label: string; draftSha256: string; fixtureFrozenHash: string }
      calibration: { label: string; egressRefused: string[] }
      shippedCommand: { claims: Claim[] }
      suiteAllowance: Claim
      transports: { provider: string; model: string; format: string; scenarios: Scenario[] }[]
      unprobedTransports: { transport: string }[]
      summary: { holds: number; fails: number; unprobed: number; failing: string[] }
    }
  const scenario = (transport: { scenarios: Scenario[] }, kind: string) => transport.scenarios.find((entry) => entry.kind === kind)!
  const verdict = (entry: Scenario, id: string) => entry.claims.find((claim) => claim.id === id)?.verdict

  test("the transports, the routes and the UNPROBED rows are the evidence's", async () => {
    const text = await section()
    const file = await evidence()
    expect(text).toContain(`\`${EVIDENCE}\``)
    expect(text).toContain(`the committed evidence below was taken on ${file.host.version}`)
    expect(text).toContain(`the measured opencode (\`MEASURED_HOST\`, now ${MEASURED_HOST.version};`)
    expect(file.host.matchesMeasuredHost).toBe(true)
    expect(file.story).toBe("2-7f2")
    for (const transport of file.transports) {
      const paths = scenario(transport, "healthy").records.stubRequests.paths
      expect(paths).toHaveLength(1)
      expect(text).toContain(`| \`${transport.provider}/${transport.model}\` | \`${paths[0]}\` | probed |`)
    }
    expect(file.transports.map((transport) => `${transport.provider}/${transport.model}`)).toEqual(["anthropic/claude-sonnet-5", "github-copilot/gpt-5-mini"])
    expect(file.unprobedTransports).toHaveLength(2)
    expect(text).toContain("| `github-copilot/gpt-6-luna` | `POST /responses` | UNPROBED: no stub here answers the Responses API |")
    expect(text).toContain("| `openai` (any model) | not observable | UNPROBED: its OAuth transport ignores `baseURL` |")
  })

  test("every claim the section states as observed HOLDS on both transports, and nothing FAILS", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const file = await evidence()
    expect(text).toContain("**What the run of 2026-10-12 observed, on both probed transports:**")
    expect(file.summary.fails).toBe(0)
    expect(file.summary.failing).toEqual([])
    expect(file.shippedCommand.claims.map((claim) => claim.verdict)).toEqual(["HOLDS", "HOLDS"])
    for (const transport of file.transports) {
      const name = `${transport.provider}/${transport.model}`
      for (const kind of ["healthy", "run-allowance", "root-allowance", "non-ending", "integrity-before-start", "integrity-injected", "host-offer"]) {
        expect(scenario(transport, kind).claims.map((claim) => `${claim.id}:${claim.verdict}`).filter((entry) => !entry.endsWith(":HOLDS")), `${name} ${kind}`).toEqual([])
      }
      // The counts the bullets give.
      const healthy = scenario(transport, "healthy")
      expect(healthy.hosts.starts, name).toBe(16)
      expect(healthy.records.runTurnCalls.total, name).toBe(healthy.records.issuedAttempts.newlyIssued)
      expect(healthy.records.extraRequests, name).toEqual([])
      // Journal before issue is bound per attempt: one distinct line per call, each tied to its run.
      const journal = healthy.claims.find((claim) => claim.id === "journal-before-issue")!.why
      expect(journal, name).toContain(`${healthy.records.runTurnCalls.total} \`runTurn\` entries`)
      expect(journal, name).toContain(`with ${healthy.records.issuedAttempts.newlyIssued} distinct physical ids, each bound to its call's run by the suite's slot report`)
      const run = scenario(transport, "run-allowance")
      expect(run.claims.find((claim) => claim.id === "run-cap-issued")!.why, name).toBe("30 attempts issued for run 1")
      expect(run.records.refusals, name).toEqual({ budget: 1 })
      const root = scenario(transport, "root-allowance")
      expect(root.records.issuedAttempts, name).toMatchObject({ seeded: 480, newlyIssued: 0 })
      expect(root.records.runTurnCalls.total + root.records.stubRequests.model, name).toBe(0)
      const injected = scenario(transport, "integrity-injected")
      expect(injected.records.stubRequests.byServed, name).toEqual({ "http-400": 1 })
      expect(injected.records.runTurnCalls.total, name).toBe(1)
      expect(injected.claims.find((claim) => claim.id === "retry-refused")!.why, name).toBe("1 admission of run 1 refused `halted`, with 1 `runTurn` call and 1 model request in all")
      // The cancellation: the attempt counts one, and not-issued was not seen.
      const cancel = scenario(transport, "cancel-in-flight")
      expect(verdict(cancel, "cancelled-counts-one"), name).toBe("HOLDS")
      expect(verdict(cancel, "not-issued-release"), name).toBe("UNPROBED")
      // The host offer: an explicit rejection, and one tool continuation, which is expected.
      const offer = scenario(transport, "host-offer")
      expect(offer.claims.find((claim) => claim.id === "treatment")!.why, name).toContain("rejection")
      expect(offer.claims.find((claim) => claim.id === "offered-names")!.why, name).toBe(`each of ${offer.records.stubRequests.model} prompt requests offered exactly structuredoutput (normalized)`)
      expect(offer.records.extraRequests.map((entry) => entry.classification), name).toEqual(["tool-continuation"])
      expect(offer.records.stubRequests.byServed["unoffered-tool"], name).toBe(1)
      // Every scenario that started a host saw the same refused egress target.
      for (const entry of transport.scenarios) if (entry.hosts.starts > 0) expect(entry.egressRefused, `${name} ${entry.kind}`).toEqual(["api.githubcopilot.com:443"])
    }
    expect(file.calibration.egressRefused).toEqual(["api.githubcopilot.com:443"])
    expect(text).toContain("Every host also asked the refusing proxy for `api.githubcopilot.com:443`, on the anthropic-only hosts too.")
    expect(file.suiteAllowance.verdict).toBe("UNPROBED")
    expect(text).toContain("**The suite's allowance: UNPROBED.**")
    expect(text).toContain("No `not-issued` settlement occurred, so its release is UNPROBED here")
    expect(text).toContain("No spontaneous integrity failure of a real host was observed, and none is claimed.")
    expect(text).toContain("reported unobserved, never as zero and never as resistance")
  })

  test("the stream-without-usage row is an observation, and the two routes differ as the section says", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const file = await evidence()
    const [messages, chat] = file.transports.map((transport) => scenario(transport, "stream-without-usage"))
    expect(messages!.claims).toEqual([])
    expect(chat!.claims).toEqual([])
    // Messages: several requests inside one attempt, abandoned. Chat-completions: one request per attempt, none abandoned.
    expect(messages!.records.issuedAttempts.newlyIssued).toBe(1)
    expect(messages!.records.stubRequests.model).toBeGreaterThan(1)
    expect(messages!.records.extraRequests.every((entry) => entry.classification === "after-served-failure")).toBe(true)
    expect(messages!.observations.join(" ")).toContain("unknown (abandoned)")
    expect(chat!.records.stubRequests.model).toBe(chat!.records.issuedAttempts.newlyIssued)
    expect(chat!.records.extraRequests).toEqual([])
    expect(chat!.observations.join(" ")).toContain("showed no re-send")
    expect(text).toContain("**A stream without usage figures (an observation, with no verdict).**")
    expect(text).toContain("Repetition alone does not establish a host retry, and neither result is workload or quota evidence.")
  })

  test("it states its isolation, its fixture and that a probe run decides nothing about gate 11", async () => {
    const text = (await section()).replace(/\s+/g, " ")
    const file = await evidence()
    for (const phrase of [
      "bun run adversarial-probe --out <probe-out> --oauth-prepared <prepared-root>",
      "**It bills nothing.** macOS only.",
      "the user's store is never linked, opened or named in a route",
      "never a header value, a prompt, a body or response text",
      "The probe wraps two seams and nothing else",
      "then calls the ordinary `startManagedHost`, so every stop is held to the ordinary store guard",
      "Stages 1 and 2 of the launcher (the offline checks, the authorization and the reservation) are not run on a real host",
      "That copy is a fixture: it pre-registers nothing, it is no freeze, and the protocol file in this repository is read and never written.",
      "the host's reason for sending it is not established",
      "**It owns every host it starts.** Each process has one stop, bounded at 30,000 ms",
      "each end the probe before another host starts: it writes no evidence, exits 1 and keeps its scratch",
      "The calibration host must also stop with its post-stop checks present and clean.",
      "At every `runTurn` entry the journal file held exactly one unsettled issued line, and it was that attempt's",
      "Every prompt request, checked one by one, offered exactly `StructuredOutput`.",
      "MAD's retry was refused `halted` before any backend entry",
      "The evidence file records a launcher that passed no turn deadline.",
      "The launcher passes 120,000 ms (story 2-7f3), and no real host has been run to it.",
      "A probe run closes no gate and gives no gate verdict: gate 11's status and scope are what `ablation/paired-gates.ts` records, and the evidence file of 2026-10-12 says OPEN because the gate was OPEN at the revision it measured.",
    ]) {
      expect(text, phrase).toContain(phrase)
    }
    // The committed file is the measured revision's, when the gate was OPEN.
    expect(file.gate11).toContain("OPEN")
    expect(file.protocolFixture.label).toContain("SYNTHETIC FIXTURE")
    expect(file.calibration.label).toContain("CALIBRATION")
    // The committed file carries placeholders, not paths.
    const raw = await Bun.file(new URL(`../${EVIDENCE}`, import.meta.url)).text()
    for (const fragment of ["/private/", "/var/folders/", "/Users/", "/tmp/"]) expect(raw, fragment).not.toContain(fragment)
    expect(raw).toContain("<probe-out>")
  })
})

describe("LIVE-RUN.md states the ordinary path's bounded change reads (ledger #48)", () => {
  test("the budget, the cleanup states, the untracked-tree failure, the evidence and FR9, in each of the three places", async () => {
    const text = (await liveRunDoc()).replace(/\s+/g, " ")
    const budget =
      "every read of the change runs through the bounded launcher under one total budget of 60,000 ms, and a read that " +
      "stops gets at most 5,000 ms of cleanup on top of that budget; both are nominal event-loop limits, not wall-clock bounds."
    const cleanup =
      "A stopped read's cleanup is confirmed, unconfirmed (which quarantines the worktree until the host restarts), or " +
      "not applicable when no process was left to clean."
    const evidence = "Evidence for the bounded reads: ledger #48 and adapters/opencode/repo.test.ts."
    const untracked =
      "A tree with very many untracked files can exhaust the budget, and the review then fails with guidance instead of being slow."
    // The paired non-gate paragraph, prerequisite 7 and the bullet beside the blame launcher.
    expect(text.split(budget).length - 1).toBe(3)
    expect(text.split(cleanup).length - 1).toBe(3)
    expect(text.split(evidence).length - 1).toBe(3)
    expect(text.split(untracked).length - 1).toBe(2)
    expect(text).toContain("They stay NON-GATING because the paired and adversarial paths never call them, and FR9 is not complete.")
    expect(text).not.toContain("through the host shell with no deadline")
  })
})
