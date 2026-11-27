# Running the ablation against real providers

The scripted ablation (`bun run ablation --pin provider/model`) proves the
harness works. **It measures nothing about whether debate is worth its bill.**
`FakeBackend` bills a constant 10 in / 20 out per turn and its judge returns
`upheld` unconditionally, so the verdict-difference column can only be zero and
the token column is a turn count in token clothing. The report says so in a
banner with no suppression option.

This file is how a real number is produced. It is the procedure stories 1, 2 and
5A each deferred to story 9.

**The paired evaluation's published outcome is [`EVALUATION.md`](EVALUATION.md)**: run 5, an
accepted incomplete outcome, with its retained bundle and the reader's output over it.

**The adversarial suite's published outcome is [`ADVERSARIAL.md`](ADVERSARIAL.md)**: run 1, the
sixteen runs executed once, with its kept bundle and the reader's output over it.

## Before anything bills

1. **A running opencode server.** The default is `http://localhost:4096`; pass
   `--server` for anything else.
2. **At least one provider configured in the HOST.** MAD holds no credential and
   adds no provider (AD-3). Whatever `opencode` can reach is what the roster is
   drawn from — three distinct lineages is the roster AD-4 ranks toward, and
   fewer is a legitimate run that reports itself as degraded.
3. **A worktree with a real diff.** `--directory` selects it; `--target` takes
   host git syntax (`main...HEAD`, a commit, or omitted for the working tree).
4. **`MAD_ARTIFACTS` pointed OUTSIDE the repository under review**, or unset.
   AD-16: nothing is written into the repo being reviewed. Without `--out` the
   ablation itself writes nothing at all — it holds the `RunRecord`s in memory
   and reads them — but the artifact dump is a separate feature and it is on if
   that variable is set. **This rule is unchanged by `--out` below**, which is
   checked against the same containment test and refused just as loudly.
5. **State a token ceiling.** `--cap N` is passed to *every* arm from one value,
   so a shared ceiling stays shared. Three arms over one change is up to
   `1 + 3 + (3 + lenses)` discovery turns plus debate and judge turns for each,
   against your own credentials. Decide the number before you spend it.
6. **A clean checkout of MAD for a billed launch.** `bun run paired` (every
   route), `bun run adversarial` and `bun run oauth-pilot --live` read MAD's own
   code revision before any reservation, and refuse unless it is known and
   clean. Every entry `git status` lists refuses, whether staged, unstaged or
   untracked and not ignored, and the refusal names each one with its path
   JSON-quoted (the first 50, then a count of the rest). There is no override
   and no list of allowed paths. Commit or remove every such file first,
   untracked ones included. This holds to HEAD every value held in a git-visible
   file of the checkout, such as the gate table, the attempt allowances
   (`ablation/governor.ts`), the measured host and the payload pins
   (`ablation/managed-host.ts`). It does not hold to HEAD: ignored files; the
   opencode binary resolved on PATH, which is checked separately, by its hash
   against `MEASURED_HOST`; the prepared and data directories and the output
   root, which live outside the repository; the environment and the flags; and
   any change made after the launcher reads the checkout. `bun run adversarial`
   also has the stage-1 check "gate 11 evidence scope pins". It compares
   `MEASURED_HOST`'s version and sha256, and the anthropic-auth, config-seed and
   catalogue digests of the payload pins the run uses, with
   `GATE_11_EVIDENCE_SCOPE`, field by field. A pin committed without a matching
   scope change refuses there. Neither check covers ignored files, which
   `git status` does not list, or a file changed after the launcher reads the
   checkout and before the launch uses it. The OAuth pilot has no numbered
   stages: it reads the revision after its host pre-check and before it creates
   `--out`, so that refusal leaves the authorization unused and `--out`
   uncreated, and its dry run reads no revision. A pilot refusal that lists an
   `oauth-pilot-live*` file says never to remove it: another invocation may hold
   it. On both of its routes, `bun run paired` also identifies the measured host
   binary at stage 1, before any reservation (`identifyBinary`: read and hashed
   against `MEASURED_HOST`, never started), as `bun run adversarial` does; stage 2
   hands the host that path, which re-resolves and hashes it before spawning. On
   its OAuth route only, it also requires the frozen protocol v2 to carry
   `EVALUATION_PROTOCOL.frozenHash`, the hash the paired evaluation ran under, so
   a re-frozen v2 refuses. The pin authorizes no spend.
7. **Green CI on the exact parent of the spend-gate commit, before the gate
   closes.** A spend gate is closed by a commit that changes its status in
   `ablation/paired-gates.ts`. Before the budget owner makes or approves that
   commit, the commit it sits on must have a completed, successful `ci` run on
   `main`. This step is the budget owner's, and nothing in MAD checks it. No
   launcher reads CI, and a closed gate does not lift item 6's clean-checkout
   refusal or any other launcher check.
   - **Before the gate commit exists**, its intended parent is `main`'s HEAD.
     After `git fetch origin`, `git status` lists nothing and `git rev-parse HEAD`
     equals `git rev-parse origin/main`. That full SHA is the intended parent.
   - **Once the gate commit exists**, the parent is `git rev-parse <gate-commit>^`.
     If that is not the SHA checked before the commit, check again. Rebasing,
     amending or re-parenting the gate commit invalidates the check.
   - **Find the run** with the full 40-character SHA. A short SHA lists nothing:

     ```
     gh run list --workflow ci --branch main --commit <full-parent-sha> \
       --json status,conclusion,headSha,url
     ```

     It passes only when a run for exactly that `headSha` shows
     `status: completed` and `conclusion: success`. A green run on an earlier
     ancestor does not count, even if the later commits look unrelated.
   - **Otherwise the gate stays open.** That covers no run, a run that is
     queued or in progress, a failed or cancelled run, or a run for another
     SHA. Fix main, wait for its run, and check again. Main's CI was red for 19
     days through eight live authorizations once (epic-2 retrospective, P1),
     because the local suite runs on macOS and CI on Linux, so a green local
     suite is not this check.
8. **Fresh sign-ins immediately before an authorized OAuth run.** Re-sign in to
   each provider the run's roster uses (each `--oauth-provider`) with ordinary
   opencode, immediately before starting the separately authorized
   `bun run paired --provider-mode oauth`, `bun run adversarial` or
   `bun run oauth-pilot --live`. Two of nine authorizations in epic 2 were lost
   to expired sign-ins. This is a human step. MAD never opens or reads
   `auth.json`, no launcher checks a token's age, and the managed host may
   still refresh a token during the run (see "What is not controlled" under the
   OAuth route). Signing in is preparation: it authorizes no MAD model call and
   closes no gate. The api-key route uses no sign-in.

## The run

```
bun run ablation --live \
  --pin anthropic/claude-sonnet-4-5 \
  --server http://localhost:4096 \
  --directory /path/to/repo \
  --target main...HEAD \
  --cap 400000 \
  --repeats 3
```

`--pin` is required and has no default, on either path. MAD names no model, and
a pin committed in this repository would be the first model id checked into
MAD's own tree — "the ablation's caller names it" stops being true when the
caller is a file inside MAD. You name it.

## Writing an evaluation bundle (`--out`, story 2.2)

A live run is evidence only if someone can check it afterwards. `--out <dir>`
writes an **evaluation bundle**: one AD-16 artifact dump per arm and repeat, each
carrying a versioned `manifest.json` recording the code revision, the change by
both its ref range and a content hash, the protocol and fixture versions, every
resolved slot, every dial, per-stage spend against its ceiling, and how the run
ended.

```
bun run ablation --live \
  --pin anthropic/claude-sonnet-4-5 \
  --directory /path/to/repo \
  --cap 400000 \
  --out /scratch/mad-eval-2026-09-10 \
  --protocol-version 1 \
  --protocol-hash sha256:<the frozen_hash from evaluation-protocol.md>
```

**No `--fixture-version` or `--fixture-hash` here, and that is deliberate.** This command
reviews whatever is in `--directory`, which is an unlabelled change. Pasting the sealed
labelled change's identity onto it would produce a manifest naming a fixture that was not
reviewed — the exact failure `--labelled-change`'s own refusal exists to prevent, arriving
by copy-and-paste instead. The two fields are recorded as explicit unknowns with their
reasons, and `bun run eval-read` segregates them rather than treating an unknown as
agreement. The sealed identity belongs to the labelled procedure below, which fills it
from the seal itself.

The two flags themselves stay available and stay legitimate: if `--directory` holds a change
**you** have sealed elsewhere, pass its version and hash and the manifest records them. What
must never happen is an identity naming a set this run did not review — which is why
`--labelled-change` fills both itself and refuses a hand-typed one beside it.

Then read it back:

```
bun run eval-read --bundle /scratch/mad-eval-2026-09-10
```

Four things worth knowing before you use it:

- **`--out` must be absolute and outside the repository under review.** It goes
  through the same `refusalFor` check the artifact dump uses. A relative path is
  refused because it would resolve against the project directory.
- **`--out` only works with `--live`.** A scripted ablation compares records in
  memory and writes nothing, and that is story 9's A20 rather than an oversight.
- **The identity flags are optional and their absence is RECORDED.** A protocol
  hash you do not pass is written as an explicit unknown with the reason. It is
  not a default and not an empty string — and the reader treats an unknown as
  *not comparable*, so arms missing one are segregated rather than silently
  compared.
- **The code revision is established, not assumed.** It comes from
  `git rev-parse HEAD` plus `git status --porcelain=v1 -z --untracked-files=all`,
  and each dirty entry is recorded with its status, path and git blob id; an
  entry with no file at its path, such as a deletion, is recorded with
  `blob: null`. If any step fails, or an entry is a symlink, submodule or other
  non-regular file, the revision is an unknown carrying the reason. Gitignored
  files are not recorded, and untracked file names are. The paired and
  adversarial launchers refuse at stage 1, before any reservation, when the
  revision is unknown. The reader treats a `dirty: true` revision with no
  recorded entries as unknown.
- **Each arm is written as it finishes, and a failed write STOPS the run.** If a
  dump cannot be written — no space, a refused path — the evaluation raises and
  no report is printed, so nothing further bills and no untraceable number is
  published (FR1). Arms that already completed keep their dumps.

`bun run eval-read` prints segregated, missing and unreadable arms ABOVE the
comparison table, with the reason for each, and prints an explicit incompleteness
banner when there are any. It computes no fused score: the arms go side by side
and the reader values them.

## Reading the result

**`--repeats` is not decoration.** Model output is nondeterministic, so a single
live pair cannot tell a real arm difference from run-to-run noise. Run each arm
several times and compare the spread between repeats of the *same* arm against
the difference between *different* arms. A difference smaller than that spread
is not a result.

**The four numbers are four numbers.** Verdict difference is a count of
findings. Token cost is a count of tokens. Lens recall gain is a count of
defects. Lens token cost is a count of tokens. Nothing in this harness divides
one by another, because the exchange rate between a defect and a token is your
judgement and not the tool's (AD-9).

**Cross-arm matching is the instrument's weakest joint.** Two arms raise
different findings, so they are aligned by the shipped clustering matcher, whose
error is measured only on an 8-row, single-file, *within-run* labelled set. On an
unlabelled change no cross-arm labelled set applies, and the cross-arm error is
unmeasured. That error enters the difference count one for one: an over-merge
invents a matched pair whose two sides were never the same defect, and an
under-merge hides a real pair in `only in`. Read `only in` and `ambiguous` beside
the difference, never the difference alone. (A labelled run is the one exception;
see *What a labelled run gives you: cross-arm counts for that change only* below.)

**A degraded arm is not a measurement — in THIS report.** If any arm reports `DEGRADED`, the
ablation report draws no experimental line from it. Fix the roster and run again. The paired
reader takes the other route on the same rule: it measures the block and NAMES the
degradation beside the result, because withholding it would discard planned data. Both
satisfy AD-6, which asks that a degraded run never *look* like a good one, not that it be
thrown away. See *Reading a paired bundle* below.

**Recall is not available on an UNLABELLED live change.** Recall is measured against a
known defect set and a real change has none — nobody labelled its bugs. The report prints
"not applicable", never `0`. That limitation is true and it stays true: every run that
reads its change out of a real worktree is a run with no recall number, and the sentence
above is about those runs. What story 2.4 added is a second option beside it, not a
replacement for it.

## A labelled run (`--labelled-change`, story 2.4)

A labelled run reviews the sealed seeded-defect change instead of reading one from the
worktree. That is what makes recall computable AT ALL — there is now a fixed reference set
to measure against, never an asserted exhaustive set of every defect in the change
(`evaluation-protocol.md:73-79`).

**A single labelled run does not score itself.** `ablation/live.ts` passes `gain: undefined`
on both paths, so a labelled run's report prints `gain: not measured in this report` for lens
recall gain. It gives no reason beyond that, because the reason differs by path and only one
of them is knowable there: on an unlabelled change nobody wrote the bugs down, while on a
labelled one the set exists. Read the line as *not measured*, not as *zero* and not as
*impossible*.

What DOES score the thirteen labels is the labelled report below, over a **persisted paired
bundle**. A single run is not a paired bundle and writes no prefix `record.json`, so that
reader cannot serve it, and a dated scope decision (2026-09-17) leaves it unscored rather
than adding a second scoring pipeline. **No story owns single-run scoring.**

**It is still LIVE evidence.** The labels are scripted; the backend is not. "Scripted"
versus "live" is a property of the **backend and the evidence provenance**, not of the
change under review (FR7). A labelled run bills real providers, and `report.ts`'s scripted
banner is unchanged — it fires on a scripted BACKEND, which a labelled live run does not
have. A scripted ablation over the same change still prints the banner, and should.

### Step 1 — materialize the worktree

```
bun run materialize-change --out /scratch/mad-labelled-change
```

This writes a real git worktree: the base tree in one commit, then the change applied and
left **uncommitted**, so `git diff HEAD` plus the untracked files is exactly the change
under review. It prints the fixture version and hash on success.

`--out` must be **absolute and outside this repository**, through the same AD-16
containment check `MAD_ARTIFACTS` and `--out` go through. A non-empty destination is
refused rather than merged into.

**Keep the worktree and a run's `--out` somewhere durable, or materialize right before the
launch.** A worktree materialized under `/tmp` on 2026-11-20 held 4 files by 2026-11-27: its
`HEAD`, `config` and every source file were gone, consistent with the system's periodic cleanup
of `/tmp`, and stage 1's worktree identity refused it (`git config --local --list` exited 128).
Nothing was reserved; materializing again into the same path passed. The same cleanup can
remove a finished run's bundle before it is copied into `ablation/evidence/`, so copy it soon
after the run.

### Step 2 — point the run at it

```
bun run ablation --live --labelled-change \
  --pin anthropic/claude-sonnet-4-5 \
  --directory /scratch/mad-labelled-change \
  --cap 400000 \
  --out /scratch/mad-eval-labelled
```

`--labelled-change` hands the change to the run and fills `--fixture-version` and
`--fixture-hash` from the seal, so the manifest names what was reviewed and no one types
an identity from memory (FR1).

### Checking a bundle afterwards

Every manifest a labelled run writes carries this identity, and this is the only place in
this file where it appears — it is for CHECKING a bundle you already have, never for
pasting onto a command:

```
fixture version: labelled-change-1
fixture hash:    sha256:76523deb36aee41eb6ce9aaf1f9a51efbde5b404f839b1b20483016968fd848d
```

That is `LABELLED_CHANGE_SEAL.version` and `LABELLED_CHANGE_SEAL.materialHash` from
`fixtures/seeded-defects/seal.ts`, and `ablation/live-run-doc.test.ts` asserts these two
lines still equal it. `fixtures/seeded-defects/seal.test.ts` is designed to force a
deliberate version bump when the fixture changes; without that assertion the bump would
leave these lines stale with CI green, which is the same untraceable-identity failure from
the other end. The hash is the MATERIAL hash — what the models saw. The labels hash seals
the answer key, which no arm read, and it has no place in a manifest of what was reviewed.

### The containment refusal, and why it is not left to you

**`--labelled-change` refuses a `--directory` that is this repository, is inside it, or
CONTAINS it** — `/Users/you/src` and `/` are refused for the same reason `/Users/you/src/MAD`
is. This is not tidiness. A live model's session is created in `--directory` with the host's default
tool set, which MAD does not restrict, and the Fact-Checker is *told* to open files. Pointed
at this repository, a model can open `fixtures/seeded-defects/labels.ts` and read the ids,
loci, summaries and markers of all thirteen planted defects. A model that can read the answer
key measures nothing, and the run would look perfectly fine.

That channel is invisible to `core/` and is exercised by no CI test, which is why it is a
refusal in the CLI rather than a paragraph here. A relative `--directory` is refused too:
containment cannot be decided on a path that has not been resolved.

**This refusal exits 1, and so does every other argument refusal of an invocation that names
`--labelled-change`,** including those below, a missing or unreadable `--pin`, and an unreadable
`--cap`, `--repeats`, `--out` or other flag. Each happens before anything runs and writes no
bundle, so a script or CI wrapper that checks only the exit status, such as a
`materialize … && ablation --live --labelled-change …` chain, sees it as a failure. Without
`--labelled-change`, an argument refusal exits 0. Either way, a `--live` change read that
stopped before any arm ran exits 1, and an evaluation the bundle writer stopped and every
completed report exit 0, whatever benefit it measured; read the printed text of those, not
the status.

Three more refusals, all of them before anything bills:

- **`--labelled-change` needs `--live`.** The scripted ablation already reviews this exact
  change against a backend that bills a constant and upholds everything; the flag would
  claim a labelled evaluation and deliver the scripted one.
- **It refuses an explicit `--fixture-version` or `--fixture-hash` beside it.** Two
  authorities on the fixture identity is how a manifest comes to name a set that was not
  reviewed.
- **It refuses a `--target` beside it.** A labelled run never reads a worktree, so a ref
  range would be read by nothing while the manifest said the sealed set was reviewed.
- **It needs `--out`.** AC4 records the fixture's version and hash in the manifest of every
  run that reviews the set, and without `--out` no manifest is written at all — the run
  would bill a live roster and leave numbers that trace to nothing (FR1). This is a
  refusal, not a warning.

### What a labelled run gives you: cross-arm counts for that change only

A labelled run's report prints the aligner's cross-arm over-merge and under-merge as
`x of y`, with the case set's version (`cross-arm-pairs-1`), its hash, its label counts, and
the matcher's version and configuration. Read them for what they are:

- **They were counted offline on a small set of hand-built cases** in
  `fixtures/cross-arm-pairs/` that cite this change's files and lines. They were NOT
  measured on the run's own findings.
- **Some cases were built so the shipped matcher gets them wrong**, in both directions. The
  counts reflect that choice of cases, not a sample of real arm findings.
- **The denominators are small**, so one case moves a rate a long way.
- **They carry over to no other change.** The report prints them only when the reviewed
  diff hashes to the set's recorded source diff; every other run keeps the unmeasured
  disclosure above.

`bun run cross-arm-rates` lists every case, its label and what the aligner did with it.
Scoring calls no model and bills nothing.

### What a labelled run does NOT give you

- **No precision, no false-positive count, no rate.** A finding no planted label covers is
  recorded as **unlabelled** and adjudicated by a human in
  `fixtures/seeded-defects/ADJUDICATION.md` — never counted as a false positive by default,
  which would score the thirteen-defect label set rather than the model
  (`evaluation-protocol.md:130`). Story 2.8 owns precision, under the protocol's bound
  arithmetic.
- **No cross-arm rate that carries over, and none for this run's own findings.** The counts
  above are over the hand-built cases for this change. They say nothing about another
  change, and nothing exact about how the aligner treated the findings this run raised.

## The paired block runner (story 2-5c)

`ablation/paired.ts` runs the protocol's three paired blocks. `scripts/ablation.ts` does not
call it. Its one caller is `bun run paired` (see *The paired launcher (story 2-8b)* below),
which refuses while any paired gate the evaluation requires is OPEN. Nothing in this section
authorizes billing.

Two calls, kept apart on purpose:

1. `createSchedule` (`ablation/schedule.ts`) tosses one fair coin and publishes
   `paired-schedule.json` at the bundle root. Heads gives first arms ON, OFF, ON; tails
   gives OFF, ON, OFF. The file binds the frozen protocol's hash, the fixture seal, the code
   revision, the resolved roster and a digest of every non-intervention setting. An existing
   schedule refuses. A schedule is never re-tossed.
2. `runPairedBlocks` takes the bundle root's lock (`paired.lock`), checks the schedule
   against its own inputs, and writes `paired-start.json` before anything can bill. A present
   start marker refuses every later invocation, so a started schedule is never run again.
   A journal that is already halted or stopped refuses before the marker is written, so it
   does not spend the schedule. Each block is one prefix, one fork, and the two
   continuations in the scheduled order.

Every run that produced a record leaves its evidence in the bundle:

- **Each arm slot whose continuation returned or threw** gets one manifest carrying an
  `experiment` block. A continuation that threw keeps the record the branch held when it
  threw, with `experiment.failure` naming the exception; its completion reads `unfinished`
  and no report or finish time is invented for it.
- **Each block's shared prefix** gets `prefix/<block - 1>/prefix.json`: the schedule hash, the
  block, the prefix run id, whether it was forked and why not. When the prefix produced a
  record, its dump sits beside the file. A prefix is not an arm, so `bundle.json` does not
  declare it and it has no manifest.

A failed evidence write ends admission, and every remaining slot is `not-attempted`.

### Reading a paired bundle

```
bun run eval-read --bundle /scratch/mad-eval-2026-09-14
```

When the bundle root carries `paired-schedule.json`, this prints the ordinary arm table and
then a second report, the paired contrast, produced by `ablation/paired-read.ts`. It reads;
it bills nothing, runs nothing, and always exits 0.

**What prints above every number.**

- **The halt, in three states.** A latched `unknown-usage-halt.json` prints
  `THIS EXPERIMENT IS HALTED.` with the reason it recorded, above the results, which are
  still read from what was written. A marker that could not be read at all prints
  `WHETHER THIS EXPERIMENT IS HALTED COULD NOT BE ESTABLISHED.` instead — that is its own
  state, not a halt and not the absence of one. No marker prints no banner.
- **Slot coverage.** All six planned slots, each folded to one terminal status with its
  reason, `not-attempted` and never-recorded included. `paired-slots.jsonl` is appended
  without consulting the schedule, so these print **even when the schedule is refused**; with
  no readable schedule each slot's position reads `position unknown` rather than being
  guessed. A line in the file this reader cannot read as a slot status is counted and named,
  never dropped.
- **Prefix evidence**, one line per block, and **ARMS**: what `bundle.json` declared, how many
  arms the bundle reader admitted to its cohort, which block and slot each arm bound to with
  its run id and prefix, and then every arm that is `KEPT, NAMED, AND OUT OF EVERY PAIR` with
  the reason it is out.
- **Availability**, `n/3` **separately for each quantity**, each missing block naming its
  exact reason. A block supplies a quantity only when that quantity's own denominator is
  non-zero, so a block can supply four of the five.

**What it checks before it pairs anything.** It re-reads the sealed schedule without any
binding — the version, the schedule's own hash recomputed, and that the order follows from
the coin — and then cross-checks every arm against it: the schedule hash, the block (which
must be `repeatId + 1`), the arm, the position, and the schedule hash and block on that
block's `prefix/<block - 1>/prefix.json`. A manifest with no `experiment` block is not a
paired arm, and its absence never makes one. Anything that fails a check is kept, named, and
left out of its pair with the reason; a refused block never voids the other two.

**A block yields a paired quantity only when all of this holds.** Otherwise it is withheld
and every reason is printed:

- exactly two arms, one `on` and one `off`, both bound to this block;
- **neither arm is partial or crashed** — an arm carrying `experiment.failure`, or whose
  `status.completion` is `unfinished` or `cancelled`, has the findings it HELD when it
  stopped, and joining those against a whole arm would report the truncation as a difference
  between the arms. **A `degraded` arm is not one of these.** It ran to the end and something
  reduced it, so its block is measured and its degradation — with the warnings that caused it,
  or the fact that none is recorded — is named beside that block's result. AD-6 asks that a
  degraded run never *look* like a good one, which naming satisfies; discarding it would throw
  away planned data the protocol says is never dropped;
- **both arms name ONE `experiment.prefixRunId`** — two prefixes are two populations;
- **the prefix evidence records that the fork happened** — `forked: false`, a `failure`, or a
  prefix that minted no run id each withhold the block, because the fork is what makes the id
  join legitimate;
- **the prefix evidence and the arms name the same prefix run** — when the two files
  disagree, neither is preferred and both values are printed.

**How the arms are paired.** Within a block the two arms pair by `Finding.id`, with no
aligner: one prepared review was forked into both, so the ids are the same candidates.
**Ids are comparable only inside one block** — across blocks discovery is re-sampled, so an
equal id string names two different candidates and is never paired.

**What it prints per measured block**, in the words the availability table uses for the same
five quantities: **paired candidates** over the distinct candidate ids across the two arms;
**verdict-state differences** over the paired candidates where both arms decided;
**undecided transitions** over the paired candidates, counted on their own and in neither
half of the line above; **only-in counts**, one per arm; and the **treatment opportunity**,
read from **the OFF arm's** `status.routeCounts.intervention` and never re-derived — the ON
arm ran the shipped policy and writes no `intervention` block at all. Every rate names its
numerator and denominator; a zero denominator reads `not measurable (0 cases)`. A long list
of differing candidates is capped at five with the rest counted, so the confounds are not
pushed off the end of the block.

**What sits beside every MEASURED result**, per block and never in a footnote: the
run-id/anonymizer confound above, the within-block position order, the sentence saying what
the contrast identifies, and the dial disclosures. A **withheld** block has no result to
qualify, so it prints its reasons and its arms instead.

**What it still does not measure.** No truth label enters it. It states no precision, no
false positives, no final recall, none of the four labelled verdict transitions, and no
earned / did-not-earn reading. CAP-1 recall and CAP-11 lens gain are the labelled report's,
printed after this one. The four labelled verdict transitions and the per-arm false positives
are the adjudication report's, printed after that one, from a human truth sheet.
Precision, final recall and cost contrasts belong to story 2.8, and the evaluation report
prints them last (see *The evaluation report* below). An
arm that upheld nothing is reported as undefined, never as 100% and never as a clean list. A
candidate left unresolved by the budget is counted and shown, never treated as removed noise.
It does not re-derive the unique-execution bill: that is the journal's.

Every billable request is written to `paired-journal.jsonl` before it goes out and settled
there with what it cost. The journal's bill counts each physical execution once, so a shared
prefix is not counted again for each branch that inherited it. `paired-slots.jsonl` records a
started and a terminal status, with its reason, for each of the six planned arm slots.

Each arm keeps every warning its prefix recorded, because each one qualifies that arm's
result. A warning an arm inherited carries `origin: { runId, warning }` in its record and in
its manifest's `status.warnings`: the run that first recorded it and its zero-based position
in that run's `warnings`. The fork sets it on every warning that has none. When an arm is
itself forked, a warning it inherited keeps the origin it already has, so the reference still
names the run that first recorded it, and a warning the arm raised itself gets the arm's run
id and its position in the arm's `warnings`. Until then a warning the arm raised has no
origin. Two inherited warnings with the same text are distinct references, and an unmarked
warning with the same text is not either of them. The reader refuses a malformed origin, and
an origin on a run with no known `run.forkedFrom` or naming the run itself. The mark is
metadata only, and no reader uses it yet: per-arm warning listings, and any count taken over
arms, still include every inherited warning in each arm. A consumer that must count an
occurrence once uses the mark to do it. A manifest written before the field existed has no
origin on any warning, so an unmarked warning there makes no claim about where it was raised.

A continuation that returned is `completed` only when nothing was refused. When the run's own
ledger or an admission gate refused it planned work (discovery slots skipped, findings left
unresolved, or a refused admission in its phase or its block's prefix), the slot is `failed`
with what was denied, and the result's `complete` is false. Reaching a threshold with
nothing refused is not a denial.

Late usage is the caller's to reconcile. The result carries a reconciliation handle. A
report that arrives after the run returned is held in memory until the caller calls
`flush()`, and a process that exits first loses it. Call `flush()` after every invocation,
and again whenever a late report may have arrived: besides the reports `held()` lists, it
appends settlements that arrived after the run returned and lines held back by a failed
append, which `held()` does not list. With nothing to write it does nothing. `flush()` takes
the lock again, replays the journal, and appends what is held:

- `persisted` counts the lines it appended. A line the journal already carries with the same
  payload is not appended again.
- `conflicts` lists held payloads that disagree with the journal. Each is an integrity failure,
  and the halt stays.
- `unmatched` lists late reports no request in the journal carries. They are kept, and the
  next `flush()` offers them again.
- `failed` says why it stopped. Everything not persisted is kept. A journal it cannot replay,
  such as one with a torn last line, is refused and left exactly as it is.

### The labelled report (story 2-6): CAP-1 recall and CAP-11 lens gain

When the bundle carries a sealed paired schedule, `bun run eval-read` prints a third report
after the paired contrast, produced by `ablation/labelled-read.ts`. It reads what the paired
reader already read, plus each block's prefix `record.json`. It bills nothing, runs nothing,
and always exits 0. A bundle with no sealed schedule gets no labelled report at all: the run
and paired reports are the whole output.

**When it refuses.** The schedule's fixture must be `labelled-change-1` with the sealed
material and labels hashes. Every arm the paired reader bound must carry the sealed material
hash as `identity.fixtureHash`, and the schedule's protocol version and hash as
`identity.protocolVersion` and `identity.protocolHash`; with no arm bound at all, the report
refuses too. Otherwise it prints `REFUSED: THIS BUNDLE IS NOT THE SEALED LABELLED CHANGE.`
with each field that differs, and computes no number. An arm the paired reader did not bind is
listed with that reader's reason and refuses nothing. A schedule the paired reader refused
keeps that refusal.

**Where the pool comes from.** The prefix record is the only unmutated discovery pool. Each
arm's `manifest.findings.pool` was touched by debate and judge after the fork, so CAP-1 and
CAP-11 never read it. The reader finds the record from the bundle root, at
`prefix/<block - 1>/<prefixRunId>/record.json`, so a copied or moved bundle still reads. The
`dump` path in `prefix.json` was written where the bundle was made and is only a cross-check:
its last directory name must be the prefix run id. By real path, the block directory must be
inside the bundle root, and the dump directory and `record.json` inside the block directory.
The record's `runId` must be the block's prefix run id and its `roster` the schedule's. Any
other record is refused with both values named.

**What each block prints.**

- Every pool and lens slot, and whether it answered. A slot that did not answer is listed with
  its reason (`model-dropped-out` or `skippedForBudget`), never as a zero. A salvaged answer
  counts as answered and shows its `partial-envelope` disclosure.
- **CAP-1**: the pool union, each answered pool slot, and the best answered pool slot by name,
  each as `x of 13` with the defect ids. With no answered pool slot there is no best member
  and no comparison.
- **CAP-11**: the lens-only defects, over `n of m` lens slots answered, and each lens's own
  count. With no lens slot or no answered lens slot it is unavailable. A record cancelled at
  `discover` has unknown lens coverage, so CAP-11 is withheld.
- **Each arm's upheld findings**: planted-label matches with the defect ids, and `U`, the upheld
  findings no planted label claimed, unmatched duplicates included. `U` is not a truth label.
  False positives are the adjudication report's, below, and are counted from the human truth
  sheet rather than from `U`.

The answered slot ids are derived (pool slots minus discover-stage drop-outs minus budget
skips) and checked against `record.answered`, against every finding's `author`, and against
the slot evidence itself. A mismatch withholds the quantity it affects, with both sides named.
Contradictory evidence is a mismatch: a slot both dropped and skipped, a dropped or skipped slot
that is also a `partial-envelope` answer, two drop-out warnings for one slot, a slot named twice
in `skippedForBudget`, or a discover-stage `model-dropped-out` OR `partial-envelope` warning with
no slot or an unknown one. A lens finding whose author is a pool slot withholds
CAP-1 and CAP-11; a finding by a dropped or skipped lens slot withholds CAP-11. A roster with
no pool slot, or no answered pool slot, gives CAP-11 no baseline, so it is unavailable.

**The estimands.** CAP-1 is within-prefix attribution: the union of one discovery pass against
the best single answered pool slot of the same pass, not an independently executed
single-model run. CAP-11 is the defects answered lens slots raised that no answered pool slot
raised in that pass, not a causal run effect. Both are nonnegative by construction and say
nothing about precision.

**The summary.** Each quantity reads `observed n/3`, each missing block with its reason, and
mean, min and max over complete observations only, labelled descriptive and not the planned
three-block result. One observation reads `spread unavailable`; none reads unavailable. The
partial-diagnostic rule applies to the prefix quantities, CAP-1 and CAP-11: a block with a
dropped or skipped slot is reported, and kept outside their summary. The arm quantities count
every block the paired reader measured. The two arms of a block share one prefix, so that
prefix is one observation; two blocks naming one prefix run are also counted once, as a
defensive check.

**Identity in the header.** The labelled change's version, its planted-defect count, its
material hash and its **labels hash**. The material hash is what the schedule's fixture and every
bound arm's `identity.fixtureHash` are checked against; the labels hash is what every number
below is scored against, and the schedule's fixture is checked on it too.

**Protocol identity and status.** The report prints the protocol the schedule was sealed under
(id, version, hash) and each bound arm's `protocolVersion` and `protocolHash`. Every number is
descriptive. `evaluation-protocol-v2.md` registers both endpoints and is frozen (2026-10-02), but it
pre-registers them only for a schedule sealed under the frozen file (A5), and the report does not
establish that, so it claims no number as v2-preregistered.

The status block states four things separately, and the third and fourth are easy to confuse:

- `bundle observations` counts **quantities**, not blocks: each of the eight is counted once if
  ANY block gave it a complete observation, so **one complete block alone prints `8 of 8`**.
- `planned live evaluation` therefore says, unconditionally, that completion is **not**
  established by this report — bundle observation counts alone establish neither live provenance
  nor completion of the planned three blocks.
- `matcher` names which matcher produced the numbers. The shipped lexical matcher is the one
  frozen protocol v2 (A2) specifies; an injected one is labelled `INJECTED` and the report says the
  numbers are not the registered quantity.

**What it does not own.** The four labelled verdict transitions and the per-arm false positives
are the adjudication report's, below. Precision and cost contrasts are story 2.8's, printed by
the evaluation report.

### The adjudication report (story 2-6b): the four verdict directions and false positives

`bun run eval-read` prints a fourth report after the labelled one, produced by
`ablation/adjudication-read.ts`. It reads what the paired reader already read, each block's
prefix `record.json` through the labelled reader's own `loadPrefixRecord`, and one
human-authored file: `<bundle>/adjudication.json`. It bills nothing, runs nothing, prints and
gates nothing, and always exits 0. A bundle with no sealed schedule gets no adjudication
report at all.

**It is the only reader here that consumes a human-authored input**, so the sheet is bound like
evidence rather than trusted like config. Its `scheduleHash` says which PLAN, its `block` says
which block, and its `prefixRunId` says which EXECUTION — `PairedSchedule` carries no candidate
identity, so the schedule hash alone cannot tell a copied plan from the run that produced these
candidates. The file must also resolve, by real path, inside the bundle root, exactly as every
file the labelled reader opens must. `fixtures/seeded-defects/ADJUDICATION.md` holds the sheet's
fields, a command that prints a blank page for one block, and the rules for filling it. Copy
`prefixRunId.value` from `prefix.json`, not `prefixRunId`: the field there is a `Maybe`. The
reader never parses `adjudication.md` and never falls back to it.

A filled sheet is kept out of this repository by a `.gitignore` entry on `adjudication.json`.

**The truth pool is the shared prefix.** Every canonical candidate in the block's prefix
`record.json` gets one label slot — not the intersection of the surviving arms, not the upheld
ones, and not a per-arm list. A pool defined by what survived would let a candidate's
disappearance decide whether it is ever truth-labelled.

**A planted-label match is suggested evidence, never a truth label.** The report prints one line
per candidate — the human label, the matcher's association and the bucket the candidate landed in,
with the row's `evidence` beneath it when the sheet gave one — and the association enters no count; every number is identical under an injected matcher. A
human label that contradicts a suggestion is **kept**, and the contradictions are listed again on
their own. A label of `not-a-defect` or `unresolved` against a matched planted defect is a
contradiction; a candidate with no row at all is not, because nobody labelled it.

**The four directions, each counted separately, OFF → ON**, over the candidates both arms raised
and both arms decided as upheld or rejected:

- **false upheld → rejected** — OFF upheld a candidate the sheet calls not-a-defect, ON rejected it.
- **true rejected → upheld** — OFF rejected a real defect, ON upheld it.
- **true upheld → rejected** — OFF upheld a real defect, ON rejected it.
- **false rejected → upheld** — OFF rejected a candidate the sheet calls not-a-defect, ON upheld it.

`upheld` is `upheld`; `rejected` is `withdrawn-by-author` or `judge-ruled-invalid`.
**`not-adjudicated`, `unresolved` and `unjudged` are each named separately and are never
rejected** — `not-adjudicated` is the judge saying the evidence does not settle the claim, and the
aggregator also writes it on drop-out, so `upheld → not-adjudicated` is not noise removal.
**Truth-`unresolved` and verdict-`unresolved` are different facts** and print apart.

**Every candidate is accounted for once**, and the buckets sum to the prefix pool: a transition,
unchanged, undecided, label missing, truth unresolved, unclassified, or missing from an arm. A
candidate one arm never raised is **missing**, with the side named, and is never a transition.

**`unchanged` is a verdict-axis count.** Both arms deciding a candidate the same way needs no truth
label to establish, so it reads with no sheet, and it is tested before the label: the four
directions and the two label buckets divide the candidates that DIFFER between the arms, which is
the population they partition. A candidate with no row is `label missing`; one the sheet labels
`unresolved` is kept under its own name. Both are excluded from the four directions and neither is
a false positive. `unclassified label` is a candidate the sheet labelled that no direction row
covers; it is empty under the three labels that exist, and it is there so a fourth could not vanish.

**Known false positives are counted among ALL upheld findings**, per arm, as `k of n upheld
finding(s) are known false positives`. It is a **count, not a precision**: `evaluation-protocol.md`
defines the denominator over final upheld findings as `N = TP + FP + U` with the unknowns retained,
and permits a point precision only when `U = 0`. The line beneath it holds the identity that
denominator obeys — `upheld = known FP + known true-defect + truth unresolved + label missing +
outside the pool` — so a reader can see every part of `n`. Upheld ids the prefix pool does not hold
are printed on their own line and are never dropped from the denominator: dropping them would
silently select a different population. They are never derived from the labelled report's `U` and
are never a default for an unlabelled finding. Every list of ids on these lines is capped at five
with the rest counted.

**What the sheet's absence costs, in distinct states that never collapse.** No sheet: every
truth-dependent quantity is unavailable with the reason `no adjudication sheet`, and the
verdict-only counts — undecided transitions, candidates missing from an arm, and unchanged — still
read. A sheet this process could not open reads `THE TRUTH SHEET COULD NOT BE READ`, which is not
the same fact as nobody having written one — and a sheet that is a **symlink resolving to nothing**
reads there too, because somebody placed it. A sheet about another plan, or resolving outside the
bundle, is refused. A sheet present with no row for one candidate is that candidate's `label
missing`, not a sheet state.

**Malformed is whole-sheet; a bad page is not.** Only the sheet's own identity — text that is not
JSON, a version this reader does not know, a missing `scheduleHash`, a `blocks` that is not a list
— makes the whole sheet malformed, because such a document has no pages to isolate. Every check
below that is a check on ONE page, and a page failing it withdraws its own block and no others.

Three page-level outcomes, each on its own:

- **A page naming an unplanned block** is a stray. It is rejected and named with the value it
  carried, and nothing is inferred about which block it was meant for.
- **A page naming a planned block that cannot be read as one** — a bad `prefixRunId`, a bad `rows`,
  a bad row, or a label outside the three — is rejected with its reason.
- **Two pages for one block** rejects BOTH. Choosing between them would publish labels nobody
  agreed on, which is the rule already applied to two rows for one candidate.

In all three, the block left without a page reads `carries no valid page for block N` with the
reason beside it, and every other block still reads. **Every rejected page is also listed once in
the sheet section**, by index, by the block it named or as carrying no readable block number, and
with its reason. Two kinds of rejected page reach no block report at all: one naming a known block
whose block is unavailable for an earlier reason — a withheld paired block, a prefix record missing
or bound elsewhere, a canonical pool that will not parse — and one carrying no readable block
number, which leaves no block short of a page and so is mentioned nowhere when all three read.
Discarding part of a hand-filled sheet in silence is the collapse this reader exists to prevent.

**A cancelled prefix run is said out loud.** The truth pool is then whatever discovery had reached.
Nothing is withheld — the counts are true of the pool that exists — but the report names the stage
it was cancelled at, because a pool the operator believes is complete is the one way these
denominators mislead.

**The block itself has three states too.** A prefix record bound to another run id or another
roster, or one escaping the bundle root, is **refused**; a record that is not there, or that
nothing could parse, is **unavailable**. The report prints them under their own headings.

**The lost true candidates are named in full.** `true upheld → rejected` prints every id; the
other three lists are capped at five with the rest counted.

**The partition checks itself.** The line saying every candidate is accounted for once compares the
buckets against the pool size before printing — both their total and the number of DISTINCT ids
across them, because a total alone cannot see a candidate filed twice: the double-count and the
candidate it displaced cancel. Both numbers come from the one loop that assigns the buckets. When
they disagree the report says so loudly and tells the reader not to trust the counts above it.

**A rate with nothing to divide by says so.** Every `k of n` line reads `not measurable (0 cases)`
when `n` is zero, rather than `0 of 0`.

**One prefix run is one observation.** Two blocks naming one `prefixRunId` contribute one value
to each summary, and the second names that reason.

**The summary** reads `observed n/3` per quantity, each missing block with its reason, and mean, min
and max over complete observations only, labelled descriptive and not the planned three-block result.
One observation reads `spread unavailable`; none reads unavailable, never 0. The quantities are the
four directions — `false upheld → rejected`, `true rejected → upheld`, `true upheld → rejected`,
`false rejected → upheld` — plus `label missing`, `truth unresolved`, `unclassified label`,
`on false positives`, `off false positives`, `undecided transitions`,
`candidates missing from an arm` and `unchanged`. The last three need no sheet; the rest do.

**What it does not own.** No precision, no precision bound, no final recall, no cost contrast and no
earned / did-not-earn reading. Precision, its bounds, final recall and the cost contrast are story
2.8's, under the frozen protocol's bound arithmetic, and the evaluation report computes them from this
report's counts.

### The evaluation report (story 2-8a): precision, final recall, cost and treatment opportunity

`bun run eval-read` prints a fifth report after the adjudication one, produced by
`ablation/evaluation-report.ts`. It opens no file. It composes the paired, labelled and adjudication
results into the frozen protocol's reporting contract (`evaluation-protocol.md` v1 §3, §4 and §6).
Each of those readers runs once. If the labelled or adjudication reader throws, its error reaches this
report as an unavailable reason: its own quantities are unavailable, and coverage, cost and treatment
still print. It bills nothing and gates nothing; it only prints, and always exits 0. A bundle with
no sealed schedule gets no evaluation report.

**Provenance comes first.** A schedule sealed with `provenance: scripted` opens the report with a
**SYNTHETIC** banner, before any number. That evidence supports one milestone only:
*reporting implementation complete; live evidence pending*. A refused schedule prints provenance
**unestablished**. A `live` schedule prints no banner.

**The estimands.**

- **Execution coverage.** Three scheduled blocks, `n` completed, and every failed, cancelled,
  unfinished, not-attempted or unrecorded slot and every withheld block, each with its reason.
- **Precision per arm**, from the adjudication counts: TP is `trueDefects`, FP is `falsePositives`,
  U is `truthUnresolved + labelMissing + outsidePool`, and N is `upheld`. A point `TP/(TP+FP)` prints
  only when U = 0; otherwise precision lies in `[TP/N, (TP+U)/N]`. An arm that upheld nothing has
  **undefined** precision, never 100%.
- **The pair difference ON − OFF.** The primary bound is the **shared-label** bound
  `[K + Σmin(0,a_i), K + Σmax(0,a_i)]` over the distinct unlabelled ids upheld in either arm. The
  **outer** bound `[L_on − U_off, U_on − L_off]` prints too, labelled outer. Both are identification
  bounds, never confidence intervals. A primary bound spanning both signs reads
  *this bound does not resolve direction*. An outer bound crossing zero is named as that bound's own
  limitation.
- **Observed spread.** Every pair difference, then mean, min and max over all three pairs. With any
  pair bounded, the planned mean averages the endpoints and min and max print as bounds. With any
  pair undefined or unavailable, no three-pair summary prints, and no subset stands in for one.
- **Final recall.** Planted-defect **matcher** recall per arm (`x of 13`) and the ON − OFF change: a
  preservation diagnostic, never truth-sheet precision. The lost true candidates are the sheet-labelled
  true prefix candidates an arm did not uphold, each with its bucket.
- **Cost.** Per block: the shared prefix once, and each continuation's newly executed tokens and turns.
  The prefix cancels in ON − OFF only when both arms are established to have inherited one execution.
  An unknown in a continuation is never subtracted: one side unknown gives a one-sided bound, both
  sides give none. `unaudited` usage is an observed lower bound, never exact.
- **Treatment opportunity.** How many candidates the OFF arm's normal policy would have debated, and
  whether the debate stage ran in the ON arm. Zero reads *no treatment opportunity — demonstrates
  neither benefit nor failure*.

**When a block cannot supply a quantity, the report says which and why.**

- A withheld or absent block makes its treatment opportunity unknown, with the block's reasons.
- A block that continues a prefix an earlier block already supplied is one discovery pass counted
  twice. Its precision difference, matcher recall change, lost true candidates, cost contrast, block
  execution and treatment opportunity are unavailable, each with the reason
  *one shared prefix is one pair*. Coverage does not count it as a completed block.
- An arm that threw, was cancelled or did not finish makes the block execution incomplete: its spend
  still prints, marked `INCOMPLETE`, and no contrast is taken against it.
- One block whose composition fails is unavailable with the message, and the other blocks still
  read. When `readEvaluationReport` is handed a paired result it cannot compose from (the paired
  reader threw, or refused the bundle), it prints `MAD EVALUATION REPORT — NOT COMPOSED` and the
  reason. `eval-read` hands it only a paired result that read, so through `eval-read` this line
  does not print.

Availability prints as `n/3` separately for each quantity: `precision difference`,
`planted-defect matcher recall change`, `lost true candidates`, `cost contrast` and
`treatment opportunity`.

**The manifest cost is observed per-block cost, not the experiment bill.** The unique-execution bill
belongs to `paired-journal.jsonl`, and this report neither reads nor re-derives it. The report sums no
blocks into a total. A failed prefix has no arm manifests, so its spend stays a gap here and the report
points at `paired-journal.jsonl`. A missing arm manifest is also a gap with its reason, never a zero.

**What stories 2-8c, 2-8c2 and 2-8d own.** Story 2-8c owns the shared gates verified on a real host
(paired gate 2 below), closed by its zero-bill probe. Story 2-8c2 owns the host request accounting
(paired gate 1): the relay that admits and measures every physical request, closed by the same probe
run through the relay (see "Host request accounting probe (stories 2-8c and 2-8c2)" below). Story 2-8d
owns the three blocks over a real change, the retained outcomes, the manifest-linked report and its
confounds and limits; it is gated on the launcher, on 2-8c and 2-8c2, and on its own budget
authorization. Nothing in this report is live evidence, and it
closes neither story 2.8, FR11 nor the epic.

### What the fake-backed tests do not establish

- **The runner's semantics, and nothing about a host.** Every test drives port calls on
  fakes. They do not show how many physical requests a real host makes per port call.
  Story 2-8c's zero-bill probe measured that on opencode 1.18.32: the host retries a failed
  request itself, and a tool step costs a request whose usage the settled message does not carry.
  Story 2-8c2's relay puts each of those requests under admission and measures it (see "Host
  request accounting probe (stories 2-8c and 2-8c2)").
- **A residual confound between the two arms of a block.** Each branch is a new run with
  its own run id, and the judge's anonymizer seeds its order from the run id and the finding
  id (`core/run/review.ts`, the `runId` passed to `judge`). So the two arms can show the judge
  the same exchange in different anonymized orders. That difference is part of every paired
  contrast, and it is not removed. The paired reader states it beside every MEASURED block's
  result, with that block's two run ids, so it is never read as a footnote to one number of
  three. A withheld block has no result to qualify and prints its reasons instead.

### When a run stops and needs a human

Nothing in the runner resumes on its own. These states stop it and wait for a person:

- **A stale `paired.lock`.** A process that died while it held the lock leaves the file
  behind, and every later writer refuses. Confirm that no runner is still active on that
  bundle root before you remove it.
- **A latched halt.** Unknown usage, an integrity failure, or an uncertain request latches
  the halt and writes `unknown-usage-halt.json` at the bundle root. The journal and the arm
  governor both refuse while that file exists. An uncertain request is an `issued` line in
  `paired-journal.jsonl` with no `settled` line: an invocation that did not finish sent it,
  and its cost is unquantified.
- **A runner stop.** The runner stops admitting, and names why in the bill's `stop` or the
  slot reasons, when the journal could not be appended, a slot status or a manifest or prefix
  evidence could not be written, or the run was cancelled. A failed append leaves lines held
  for `flush()`.
- **A refusal before the start marker.** The invocation is refused, nothing is billed, and the
  lock is released when: the start marker or the lock is present; a Tools port and a Tools
  identity are not supplied together, or the identity is blank; the schedule does not match
  the runner's inputs; the bundle index may not be written; the journal cannot be opened, or
  is already halted or stopped; the clock fails; or the start marker cannot be created. A
  schedule refused before its marker exists can still be run once the cause is fixed.
- **A spent start marker.** If `paired-start.json` was created but could not be written or
  synced, the refusal says the schedule is spent. The file may be empty or partial. It still
  refuses every later invocation, so start a new evaluation from a new bundle root.
- **A journal `flush()` cannot replay.** A torn or malformed line makes `flush()` refuse and
  leave the file exactly as it is, with every held line kept in memory. Do not edit the
  journal to make it replay; keep it as evidence, record what the held lines were, and treat
  the requests after the damaged line as unquantified.
- **`conflicts` or `unmatched` from `flush()`.** A conflict is an integrity failure: two
  payloads disagree for one request, both are kept, and the halt stays. An unmatched report
  names an execution id no request in the journal carries; it is kept and offered again, and
  it means a backend reported an execution this journal never admitted.

In every case, keep `paired-journal.jsonl`, `paired-schedule.json`, `paired-start.json`
and `paired-slots.jsonl` as they are. They are the evidence of what was scheduled, admitted
and billed. A started schedule is never executed again, so a new evaluation starts from a
new bundle root.

## The paired launcher (story 2-8b)

```
bun run paired --live \
  --pin router/claude-sonnet-4-5 \
  --provider-url https://router.example/v1 \
  --provider-key-env ROUTER_API_KEY \
  --provider-model claude-sonnet-4-5 --provider-model gpt-5 --provider-model gemini-2.5-pro \
  --directory /scratch/mad-labelled-change \
  --out /scratch/mad-paired-2026-09-23
```

The launcher starts its own opencode host (see "The managed host" below) and never connects to one it
did not start: `--server` is refused. The host's one provider is an `@ai-sdk/openai-compatible` block
with one `--provider-model` per model, whose provider id is the one in `--pin`. The block points at
MAD's relay (see "The relay" below), not at the provider: the relay forwards to `--provider-url` and
holds the credential read from `--provider-key-env` (the NAME of the variable that holds it, never the
credential itself). The host is given only the relay's host key. The credential must be at least 16
characters once leading and trailing whitespace is ignored (`MIN_CREDENTIAL_LENGTH`), because MAD redacts
every occurrence of it from what it records; stage 1 refuses a shorter one without printing it, and the
relay and the managed host refuse one too. A credential that passes is used exactly as given. This is a
length rule only, not a check of the credential or of what the provider accepts.

**Several providers.** `--provider-id` names a provider and starts its group: the `--provider-url`,
`--provider-key-env` and `--provider-model` flags up to the next `--provider-id` belong to it, each by the
rules above, and no `--provider-*` flag may come before the first `--provider-id`. The pin's provider is one
of the groups, and its model one that group configures:

```
bun run paired --live \
  --pin router/nvidia/nemotron-3.5-super-vl:free \
  --provider-id router --provider-url https://openrouter.ai/api/v1 --provider-key-env OPENROUTER_API_KEY \
  --provider-model nvidia/nemotron-3.5-super-vl:free --provider-model baidu/ernie-5.5-flash-preview:free \
  --provider-id gemini-api --provider-url https://generativelanguage.googleapis.com/v1beta/openai \
  --provider-key-env GEMINI_API_KEY --provider-model gemini-3.5-flash-lite \
  --directory /scratch/mad-labelled-change --out /scratch/mad-paired-2026-11-20
```

The host gets one provider block per group, each pointing at its own relay route
(`<relay>/relay/p/<id>`), and the relay forwards each route to that provider's URL with that provider's
credential; an attempt's requests all go to the provider its first request named. Stage 1 refuses, before
the reservation, ids that repeat in any case, two groups reading the same credential variable or the same
credential, a pin whose provider is no group or whose model is not its group's, the pin's model configured
by another provider too (selection dedupes across providers), and a credential sent to the wrong service: an
OpenRouter key (`sk-or-`) only goes to openrouter.ai, and openrouter.ai only gets an OpenRouter key. No
credential is printed, only its variable's name. **A `--provider-id` must not be one of the host's built-in
provider ids** (`google` is one): the measured host merges its own catalog into such a block, and stage 2's registry
check refuses the host, after the run's reservation is made, so the authorization is used. `bun run
provider-routing-probe --out <dir>` runs the relay and the measured host with two providers, `router` and `gemini-api`,
whose upstreams are local stubs with dummy keys, and reports per provider whether each request reached only its own
provider with its own key and model and was settled with the figure that provider served; it bills nothing. Without
`--provider-id` the flags describe the one provider
whose id is the pin's, as above, and the relay and host are started exactly as for one provider.
**The several-provider path is verified on fakes, by that probe, and by debate-variants runs on real
providers:** the probe's run on the measured host on 2026-11-20 (`ablation/evidence/provider-routing-2026-11-20.json`)
holds both verdicts in all eight scenarios (success, 429 then success, 400 and a host-tool step, once per provider):
no request reached the other provider's stub, and every figure recorded is the one its own provider served. Debate-variants
runs 3 and 4 then ran live through the relay's two routes, `router` (OpenRouter) and `gemini-api` (Google); run 4's
relay events (`ablation/evidence/debate-variants-evaluation-run-4-bundle/relay-events.jsonl`) record each of its 439
requests forwarded to its slot's provider and settled with usage. The routing evaluation (gate 9) is a distinct phase
and has not run on this path. Gates 1 and 2 were closed on evidence
from a one-upstream relay on the real host, and nothing in the gate table changes with this.

**Check before authorizing: `--check`.** The same command with `--check` in place of `--live` runs stages 1
to 3 for real and stops: the managed host and the relay start, the host's config, provider registry and roster
are verified, the worktree is rechecked, and then both are stopped. Nothing is reserved, no schedule is sealed,
no model session is opened, and nothing is billed. An OPEN authorization gate that the run would be refused on
is printed and consulted as if closed (`check: gate 14 (…) is OPEN; --check consults it as if closed`); every
engineering gate is held exactly as for a run. On the api-key route, `--check` also asks each provider for its
model list (`GET <url>/models`, with that provider's credential; not a completion, so nothing is billed) and
refuses unless the URL answers, the credential is accepted and every `--provider-model` is listed (an id may
carry Google's `models/` prefix). It ends `CHECK PASSED` with exit 0. It reaches the host and the providers only
when stage 1 passes: stage 1's reservation check is the same in both modes, so a run whose reservation already
exists on disk or at HEAD refuses `--check` as it refuses `--live`. With the shipped table, run 4's committed
reservation refuses both for `--design debate-variants`. A stage-2 or stage-3 refusal that `--check` shows would
have spent the run's authorization under `--live`, since the reservation is made at the end of stage 1; a pass
does not show that any model call will succeed.

Once gate 9 is closed, it authorizes one named run, `API_KEY_EVALUATION_RUN` (run 1) in `ablation/paired-gates.ts`. Stage 1's
"authorized evaluation run" check holds it to the shared run-identity rules (`ablation/launch-contract.ts`)
and refuses while its reservation `ablation/evidence/paired-api-key-evaluation-run-1.reservation` exists on
disk (ignored or untracked included) or at HEAD, or while an earlier run's reservation or evidence is not
committed. After the code-revision check and before stage 2, the launcher creates that reservation
exclusively, so the api-key route reserves run 1 before any relay or host starts and a second start refuses.
The reservation records the run, `route: "api-key"`, `createdAt`, the gate table's blob, the pins, every
provider's `--provider-model` list, each provider's id, URL, credential variable name and models
(`providers`), and `--out`, and no credential. The sealed schedule's `config.providers` records the same
providers. Nothing removes it: a start that fails or is
interrupted after the reservation, for example when the relay or the host fails to start, has used the
one authorization.

`scripts/paired.ts` runs the three paired blocks over the sealed labelled change, behind a
preflight. **With the shipped gate table the api-key route always refuses:** gate 9 below is OPEN and
is required for the evaluation on that route, so the command prints every check and exits 1 before any
host, client, schedule or start marker exists. Gate 3 is OPEN too; it is printed and not consulted for the
evaluation. Gates 4 and 7 cover only the oauth route, so they are printed and not consulted for the api-key route. With `--provider-mode oauth` (see "The OAuth route" below) gate 4 refuses: runs 1 to 5 of its evaluation were used (runs 1 to 3 on 2026-10-02, run 4 on 2026-10-05, run 5 on 2026-10-07), and its note records all five. Gate 8 is OPEN too; it is required only for the OAuth pilot (see "OAuth pilot (story 2-8c5)"
below), so it is printed and not consulted for the evaluation. Gate 10 is OPEN, because its run-1 authorization is used, and
gates 11 and 12 are CLOSED; all three are required only for the adversarial suite on the oauth route (see "Before the sixteen live runs" below), so
they too are printed and not consulted for the evaluation. Gate 13 is CLOSED and gate 14 is OPEN, because its
run-1 to run-4 authorizations are used; both are required only for the debate-variants phase on the api-key route, so they too are printed and not consulted for the
evaluation. Nothing in this section authorizes
billing, and the command's existence is not authorization.

### The debate-variants design (`--design debate-variants`)

`bun run paired --live --design debate-variants` takes the api-key flags above and runs the three-arm comparison
of `ablation/DEBATE-VARIANTS.md` instead of the ON/OFF blocks; with `--provider-mode oauth` it is refused as a flag.
Stage 1 checks the frozen protocol `VARIANT_PROTOCOL` pins in `ablation/paired-gates.ts` (file, id, version and
hash), the gates of phase `debate-variants` (gates 13 and 14 below, and the shared engineering gates 1, 2, 5 and 6;
gate 9 never stands in for gate 14) and `VARIANT_EVALUATION_RUN`, and reserves that run's own reservation, which
records the protocol it verified. Stages 2 and 3 are the evaluation's, except that stage 2 starts the relay under the
pinned protocol's rate-limit rule (below). Stage 4 seals the three-arm schedule under that
protocol, with `config.gates` naming the phase, refuses before the runner if the sealed protocol is another, and runs
the nine slots. **With the shipped table it refuses at stage 1 on gate 14:** protocol version 3, frozen on
2026-11-23, is pinned, but runs 1 to 4 used their authorizations. `VARIANT_EVALUATION_RUN` still names run 4,
whose reservation (`ablation/evidence/debate-variants-evaluation-run-4.reservation`) is committed, so stage 1
refuses every start of it whatever gate 14 says; a further run needs a new run in a reviewed change and the
budget owner's authorization of it. Run 4, authorized on 2026-11-23, ran on 2026-11-27 under version 3 on the
roster router/nvidia/nemotron-3.5-super-vl:free (pinned) and baidu/ernie-5.5-flash-preview:free on OpenRouter
and gemini-3.5-flash-lite on Google, given as `--provider-id` groups (see "Several providers" above), and
COMPLETED: all nine continuations completed with no halt and no stop, every one of its 439 requests settled with
usage, 20 pre-body HTTP 429s from OpenRouter were re-sent and answered, and no turn forwarded more than nine of
its twelve allowed tool steps; within each block the three arms recalled the same planted defects, precision was
not adjudicated, and neither variant was promoted
(`ablation/evidence/debate-variants-evaluation-run-4-2026-11-27.json`). Run 1, authorized on 2026-11-19, ran on
2026-11-20 (`ablation/evidence/debate-variants-evaluation-run-1-2026-11-20.json`): it HALTED in block 1's shared
prefix when request 7 was answered HTTP 429 and settled unknown, so no continuation started. Run 2, authorized
on 2026-11-20, ran that day under version 2: it HALTED in block 1's shared prefix when request 3, on
dots-studio/dots-3-note-preview:free, returned a usage figure whose cached or reasoning count is not a part of
its prompt or completion count, and settled unknown; no request was rate-limited
(`ablation/evidence/debate-variants-evaluation-run-2-2026-11-20.json`). Run 3, authorized on 2026-11-20, ran that
day under version 2 with two providers (`router` and `gemini-api`): every continuation of blocks 1 and 2
returned with 13 or 14 findings unresolved because its 195,000-token continuation allowance refused further
work, then it HALTED in block 2 when request 145, on gemini-3.5-flash-lite, was answered HTTP 503 and settled
unknown; one 429 was re-sent and answered, and block 3 was not attempted
(`ablation/evidence/debate-variants-evaluation-run-3-2026-11-20.json`). Run 1 ran under version 1
(`_bmad-output/specs/spec-mad-orchestrator/debate-variants-protocol.md`, frozen 2026-11-19). Version 2
(`_bmad-output/specs/spec-mad-orchestrator/debate-variants-protocol-v2.md`, frozen 2026-11-20), which runs 2 and
3 ran under, changes one rule: a pre-body HTTP 429 is a known zero and the relay re-sends it, at most three times,
before the halt (`RateLimitRetryPolicy` in `ablation/request-meter.ts`, `JournalPolicy` in
`ablation/journal.ts`). The launcher starts the relay with that policy, and the runner opens the journal with it,
exactly when the protocol is version 2 (`variantProtocolRetriesRateLimits`): the launcher reads the version
`VARIANT_PROTOCOL` pins, and the runner the version the schedule sealed. Stage 2 prints which rule the run is under.
Under that policy a 429 to the third re-send, or a rate limit reported inside a stream, is settled unknown, and the
halt latched, as soon as its status or its stream event arrives, without waiting for the rest of the body.
Under version 1 every 429 settled unknown and halted, as in run 1. The pinned version 3
(`_bmad-output/specs/spec-mad-orchestrator/debate-variants-protocol-v3.md`, frozen 2026-11-23) is applied by
version (`variantProtocolRules`): its raised allowances (D5), its work caps of five carried findings and twelve
tool steps (D5b), its re-sends of every listed pre-body status with containment of unknown amounts and additive
usage readings (D9), its 2,100-second turn deadline, and the work it records in each bundle
(`relay-events.jsonl`, read back per phase; D6). Stage 2 prints the rule a launch is under.
Read the bundle with `bun run eval-read --bundle <out>`, which prints the debate-variants report.

### The paired gates

`ablation/paired-gates.ts` holds `PAIRED_GATES`: each gate's number, name, kind (`engineering` or
`authorization`), the phase it is required for (`accounting-probe`, `oauth-pilot`, `evaluation`, `adversarial` or
`debate-variants`), and for an engineering gate any other phases it is also required for, the routes it
covers (`api-key`, `oauth`, or every route when it names none), its owner, its status and, when
CLOSED, its evidence. **Authority lives only in the repository.** No flag,
environment variable or file read at run time can close a gate; a gate closes by a reviewed change to
that file, committed: the launcher refuses while `ablation/paired-gates.ts` differs from MAD's HEAD
(staged, unstaged or untracked), and the sealed schedule's `config.gates` records the committed blob,
the route and every gate's status. The launcher checks the `evaluation` phase on the route
`--provider-mode` selects, `api-key` unless `--provider-mode oauth` is passed, so a gate required for
story 2-8c's probe or story 2-8c5's pilot alone, or one covering only the other route, never lets the
three blocks run and never blocks them. A table with an unknown kind, phase, route or status, a
CLOSED gate with no evidence, an OPEN gate carrying evidence, a repeated number, an authorization gate
the human budget owner does not own, or no authorization gate for the checked phase on the checked
route (the evaluation for this launcher; `oauth-pilot`, gate 8, for `bun run oauth-pilot --live`) is
refused.

1. **host request accounting — CLOSED.** Engineering, required for evaluation on the api-key route only. Owner: story 2-8c2. Requires: every physical provider request individually admitted and accounted, with host retries refused, on the measured host: each request passes the stage's ledger gate and the journal's gates before it is forwarded, is settled with the usage the provider returned for it or as unknown, and a request after a failed one in the same attempt is refused, never forwarded. Evidence: `bun run accounting-probe` drove the measured opencode 1.19.5 host through the relay (ablation/request-meter.ts) to the local stub, zero-bill. All eight scenarios HOLD: success, persistent 500, 429 then success, 400, hang past the adapter timeout, host-tool step, unoffered tool, and a step refused mid-turn. Every request the stub received had a durable `issued` line before it was forwarded and a `settled` line equal to what the stub served, or `unknown` when it served nothing. The host's retries were refused by the relay and never reached the stub (F2). Tool steps were admitted as step 2 and recorded in full (F3, N2). The relay closed the hung request when its attempt ended (H1). The step refused by the journal reached nothing (S1). Attribution uses the session id the measured host sends in `x-session-affinity` and `X-Session-Id` (A1), a fact about this build, not an opencode contract. Any provider error status is settled unknown, which latches the journal's halt. Only one-slot discover on block 1's prefix was driven. Evidence file: ablation/evidence/host-accounting-2026-11-20-relay.json (the same eight scenarios also HOLD on opencode 1.18.32: ablation/evidence/host-accounting-2026-09-24-relay.json). Tests: ablation/request-meter.test.ts, ablation/journal.test.ts, scripts/accounting-probe.test.ts.
2. **shared gates verified on a real host — CLOSED.** Engineering, required for evaluation. Owner: story 2-8c. Requires: the journal's global, Blocks and phase gates verified against a real host before the first paid request. Evidence: `bun run accounting-probe` (scripts/accounting-probe.ts) on the managed host (ablation/managed-host.ts, the measured opencode 1.19.5 build) seeded one journal per gate and drove the real discover stage, a real OpencodeModelBackend and the journal's admission: the global, Blocks and phase gates each refused inside the journal's admission, before any backend call, with 0 backend calls and 0 stub requests. Only block 1's prefix phase was exercised, with one slot; no concurrent or multi-slot admission was tested. Story 2-8c2's run of the probe, with the relay between the host and the stub, showed the same three refusals. Evidence file: ablation/evidence/host-accounting-2026-11-20-relay.json (on opencode 1.18.32: ablation/evidence/host-accounting-2026-09-24-relay.json, and story 2-8c's run without the relay, ablation/evidence/host-accounting-2026-09-24.json). Tests: scripts/accounting-probe.test.ts.
3. **accounting-probe spend authorization — OPEN.** Authorization, required for accounting-probe. Owner: the human budget owner. Requires: the budget owner authorizes story 2-8c's bounded accounting probe. Printed, and not consulted by this launcher. No story closes it. Note: story 2-8c's probe spent no paid tokens and did not use this gate: its host's only provider was a local stub.
4. **evaluation spend authorization — OPEN.** Authorization, required for evaluation on the oauth route only. Owner: the human budget owner. Requires: the budget owner authorizes the three paired blocks' spend on the oauth route in admitted attempts, 100 per block and 300 in total, each an admission threshold. An admitted attempt bounds neither the physical requests the host sends nor subscription quota: in story 2-8c3b's probe one attempt became 6 provider requests over 75 s (finding R1). The api-key route's spend is gate 9's. Consulted only with `--provider-mode oauth`; printed and not consulted for the api-key route. No story closes it. Note: Run 5 was authorized on 2026-10-06 against _bmad-output/specs/spec-mad-orchestrator/stories/2-8d-run-5-proposal.md (sha256 613bc2fb489b37ae36258687b6de46f9b9615b6dd77876ad6905059cdd119589) on the roster openai/gpt-6-sol, anthropic/claude-sonnet-5 and github-copilot/gpt-6-luna, each served by the provider it named, each paired turn offered Read, Glob, Grep and StructuredOutput only, and is recorded in ablation/evidence/paired-oauth-evaluation-run-5-2026-10-07.json (INCOMPLETE: no halt; block 2's ON continuation reached its 45-attempt allowance and failed with 2 findings unresolved, the other five slots completed; 153 attempts admitted, all settled with usage; 2 of 3 paired blocks completed), with its committed reservation at ablation/evidence/paired-oauth-evaluation-run-5.reservation. Run 4 was authorized on 2026-10-05 against _bmad-output/specs/spec-mad-orchestrator/stories/2-8d-run-4-proposal.md (sha256 19b58092c03761eaa5e1b757862f248fc0a5d8b855f78e8d660a0292ecf24bea) on the roster openai/gpt-6-sol, anthropic/claude-sonnet-5 and github-copilot/gpt-6-luna, each served by the provider it named, and is recorded in ablation/evidence/paired-oauth-evaluation-run-4-2026-10-05.json (HALTED in block 1's ON continuation: a debate attempt on anthropic/claude-sonnet-5 timed out at its 600000 ms deadline; 23 attempts admitted, block 1 partially observed, 0 of 3 paired blocks completed, incomplete), with its committed reservation at ablation/evidence/paired-oauth-evaluation-run-4.reservation. Runs 1 to 3 used earlier authorizations of the same evaluation, all given on 2026-10-02. Runs 1 and 2 were authorized against _bmad-output/specs/spec-mad-orchestrator/stories/2-8d-run-proposal.md (sha256 eab2783a386574f8f8f85d3646efddbdaf35e3c8d244d23580df913f3f6a2c1e) on the roster openai/gpt-6-luna, anthropic/claude-opus-5-5 and github-copilot/gpt-5-mini. Run 1 is recorded in ablation/evidence/paired-oauth-evaluation-run-1-2026-10-02.json (FAILED at stage 2: `GET /config` for --directory had no answer within 10000 ms, so no model session started and no attempt was admitted), with its committed reservation at ablation/evidence/paired-oauth-evaluation-run-1.reservation and a later diagnosis in ablation/evidence/paired-oauth-evaluation-run-1-diagnosis-2026-10-02.json. Run 2 is recorded in ablation/evidence/paired-oauth-evaluation-run-2-2026-10-02.json (HALTED in block 1's ON continuation: a judge attempt on github-copilot/gpt-5-mini timed out at its 600000 ms deadline, after anthropic/claude-opus-5-5 had dropped out on an expired sign-in; 26 attempts admitted, block 1 partially observed, 0 of 3 paired blocks completed, incomplete), with its committed reservation at ablation/evidence/paired-oauth-evaluation-run-2.reservation. Run 3 was authorized against _bmad-output/specs/spec-mad-orchestrator/stories/2-8d-run-3-proposal.md (sha256 150dfff1df365d2115115aee57c3d3ccede50af13114f52973931cb057f43a40) on the roster openai/gpt-6-sol, anthropic/claude-opus-5-5 and github-copilot/gpt-6-luna, and is recorded in ablation/evidence/paired-oauth-evaluation-run-3-2026-10-02.json (CANCELLED by the human in block 1's shared prefix: the pin github-copilot/gpt-6-luna had filled its slot through openai; anthropic/claude-opus-5-5 refused the forced tool choice; 6 attempts admitted, no continuation started, incomplete), with its committed reservation at ablation/evidence/paired-oauth-evaluation-run-3.reservation. All five authorizations are spent; no further live run is authorized.
5. **worktree identity — CLOSED.** Engineering, required for evaluation. Owner: story 2-8b. Requires: the handed --directory is proved to be exactly the sealed labelled change before the coin toss. Evidence: scripts/paired.ts `worktreeIdentity` compares --directory with a reference copy written by `writeLabelledTree` (scripts/materialize-labelled-change.ts): paths, entry types, hard links, sizes, bytes, executable bits, the local git config, .git/info, non-sample hooks, HEAD^{tree}, porcelain status, a commit count of 1 and the commit's author, committer and message, every git call bounded and run with no GIT_* variable, no fsmonitor and no hooks; checked at stage 1 and rechecked at stage 3. Tests: scripts/paired.test.ts.
6. **production Tools wiring — CLOSED.** Engineering, required for evaluation. Owner: story 2-8b. Requires: the run drives the production Tools port with its shipped blame deadlines. Evidence: scripts/paired.ts `toolsWiringProblem` checks what the Tools factory reports: the adapter must be `opencodeTools` and both blame deadlines the shipped defaults; the shipped default factory is `opencodeTools` built with no deadline override, and `config.tools` records the same three facts. Checked before the coin toss; unconfirmed blame cleanup aborts the run through its signal. Tests: scripts/paired.test.ts.
7. **OAuth attempt accounting — CLOSED.** Engineering, required for evaluation on the oauth route only. Owner: story 2-8c3b. Requires: story 2-8c3b's zero-bill OAuth probe evidence: the host starts with the roster's OAuth providers and lists them, every attempt is journaled before it is issued and counted once, a refused attempt reaches nothing, and an attempt that does not end within its bound is stopped and recorded. OpenAI's OAuth transport is covered, or the gate is closed only by a separately human-authorized bounded pilot whose evidence is reviewed before story 2-8d starts. Never closed from the paid paired evaluation. Evidence: OpenAI's OAuth transport is covered by the human-authorized bounded pilot's run 3 (ablation/evidence/oauth-pilot-live-run-3-2026-09-30.json), reviewed by the review channel on 2026-09-30: on the measured opencode 1.18.32 host, which listed OpenAI, two admitted attempts to openai/gpt-6-luna each have one journal `issued` line before the backend call and one `settled` line, returned an answer within 120 s and settled usage; the third admission was refused inside the journal with 0 backend calls and no new `issued` line. The zero-bill OAuth probe (ablation/evidence/oauth-attempts-2026-09-25.json) covers Anthropic and Copilot, a seeded refusal that reached nothing, and an attempt past its turn deadline that was stopped, settled unknown and abandoned, and latched a halt. Scope: this build, the OAuth route and the pilot's one-slot discover attempts. Admitted attempts are counted; physical provider requests, host retries, side requests, host-reported tokens and subscription quota are neither established nor bounded by the attempt count. One chatgpt.com:443 CONNECT was tunnelled, during attempt 1; a reused tunnel cannot count requests for either attempt. Two refused api.githubcopilot.com:443 startup CONNECTs came before the first admission was asked, so not every proxy-observed connection followed an `issued` line; no allowed-host CONNECT was observed before the first admission or after the last settlement. The proxy log and the zero sandbox denials reported are not a complete egress census. Tests: ablation/paired-gates.test.ts, scripts/oauth-pilot.test.ts, scripts/oauth-probe.test.ts. Consulted only with `--provider-mode oauth`; printed and not consulted for the api-key route. Note: Limits carried to story 2-8d: the store guard held its guarded tables at 0 before and after the pilot, but opencode's logs, `project` and `event` rows and six unguarded session-capable tables (session_message, session_entry, session_input, todo, session_share, workspace) can persist in the OAuth data directory across runs, and their effect on comparison is unmeasured. The pilot's sandbox does not show production egress control: the runtime code-fetch risk stays open on an unsandboxed launch. Earlier runs: run 1 (ablation/evidence/oauth-pilot-live-2026-09-28.json) stopped at attempt 1 on a token-refresh 401 (ablation/evidence/oauth-pilot-diagnosis-2026-09-28.json); run 2 (ablation/evidence/oauth-pilot-live-run-2-2026-09-29.json) was refused at host preflight with no attempt. This evidence was measured on opencode 1.18.32. `MEASURED_HOST` is now opencode 1.19.5, and the api-key accounting probe that measured it covers no OAuth transport, so the OAuth evidence must be reviewed on the new build before any future OAuth authorization.
8. **OAuth pilot spend authorization — OPEN.** Authorization, required for oauth-pilot on the oauth route only. Owner: the human budget owner. Requires: the budget owner authorizes run 3 (`OAUTH_PILOT_RUN`, stories 2-8c7 and 2-8c8) of story 2-8c5's `bun run oauth-pilot --live`: at most 2 admitted attempts to openai/gpt-6-luna through the ChatGPT OAuth sign-in, with the exposure stated in _bmad-output/specs/spec-mad-orchestrator/stories/2-8d-openai-oauth-pilot-proposal.md (sha256 2a241e0125a49259daaac2c33480c7044f5f49983211322f6263ab8cb444ccfb; `--live` refuses if the file differs). One run only: before the reservation, `--live` checks the managed host's binary hash and prepared digests, refusing with the authorization unused on a mismatch; it then creates ablation/evidence/oauth-pilot-live-run-3.reservation exclusively before it starts a host or touches the auth target, the data directory or the network, and refuses while it exists, while an earlier run's committed reservation or evidence is missing, changed or malformed, or while any other oauth-pilot-live* file is committed, untracked or in ablation/evidence; nothing deletes it, and the budget owner re-opens this gate after the run. An admitted attempt bounds neither the physical requests the host sends nor subscription quota. Closing it never stands in for gate 4 or closes gate 7. Printed, and not consulted by this launcher; `bun run oauth-pilot --live` consults it alone. No story closes it. Note: The budget owner authorized run 1 on 2026-09-28. It is recorded in ablation/evidence/oauth-pilot-live-2026-09-28.json (FAILED: attempt 1 returned model-error without an answer and no further attempt ran), with its committed reservation at ablation/evidence/oauth-pilot-live.reservation; a later non-billing inspection of the host database WAL found a token-refresh 401 for that attempt (ablation/evidence/oauth-pilot-diagnosis-2026-09-28.json). That authorization is spent. The budget owner authorized run 2 on 2026-09-29. It is recorded in ablation/evidence/oauth-pilot-live-run-2-2026-09-29.json (FAILED at host preflight: the installed opencode binary was not the measured build, so no host started and no attempt was admitted), with its committed reservation at ablation/evidence/oauth-pilot-live-run-2.reservation. That authorization is spent too. The budget owner authorized run 3 on 2026-09-30. It is recorded in ablation/evidence/oauth-pilot-live-run-3-2026-09-30.json (both attempts answered and settled usage; the third admission was refused inside the journal with 0 backend calls), with its committed reservation at ablation/evidence/oauth-pilot-live-run-3.reservation. That authorization is spent; no further live run is authorized.
9. **api-key evaluation spend authorization — OPEN.** Authorization, required for evaluation on the api-key route only. Owner: the human budget owner. Requires: the budget owner authorizes run 1 (`API_KEY_EVALUATION_RUN`) of the three paired blocks' spend on the api-key route in ledger tokens: the three blocks' token spend under PAIRED_ALLOWANCES, unchanged. One run only: `bun run paired --live` creates ablation/evidence/paired-api-key-evaluation-run-1.reservation exclusively before it starts a host or a relay, and refuses while it exists on disk or is committed at HEAD, so a second start refuses. A start that fails or is interrupted after the reservation, for example when the relay or the host fails to start, has used the one authorization; nothing deletes it, and the budget owner re-opens this gate after the run. Closing gate 4, which covers only the oauth route, never stands in for it. Printed, and not consulted for the oauth route. No story closes it.
10. **adversarial spend authorization — OPEN.** Authorization, required for adversarial on the oauth route only. Owner: the human budget owner. Requires: the budget owner authorizes run 1 (`ADVERSARIAL_RUN`) of the sixteen adversarial runs on the oauth route in admitted attempts under a frozen protocol v3: 30 per run, 480 for the suite and 480 for the suite's own root, each an admission threshold and not a proven-adequate budget. An admitted attempt bounds neither the physical requests the host sends nor subscription quota. Closing gate 4 or gate 8 never stands in for it. Printed, and not consulted by this launcher. Note: Run 1 was authorized on 2026-10-13 by the human budget owner's instruction, typed by them as the argument of `/bmad-build` in the implementing session: "2-7g — I close gate 10, pin anthropic/claude-sonnet-5, and freeze evaluation-protocol-v3.md; proceed with the sixteen live adversarial runs". It was the human's decision; the review channel decided none of it. It covered run 1, once, on the one-slot roster anthropic/claude-sonnet-5 (also `small_model`), under protocol v3 frozen on 2026-10-13 (_bmad-output/specs/spec-mad-orchestrator/evaluation-protocol-v3.md, frozen_hash sha256:07d89e17fafd248f1c204ca121cedae4beadf9985f9fa5a47e6e37913941f7ac), whose B9 holds the exposure statement current at the freeze. The exposure authorized: at most 480 admitted attempts, 30 per run, 480 for the suite and 480 for the suite's own root, each an admission threshold and not a budget shown to be adequate; no bound on the physical requests, host re-sends or side requests the host makes inside or beside an attempt, or on subscription quota; `small_model` traffic goes to the same pin; and up to sixteen host starts, with their read-only verifications, fall outside the attempt count. Run 1 ran on 2026-10-14 and is recorded in ablation/evidence/adversarial-oauth-run-1-2026-10-14.json (COMPLETE: 16 of 16 slots completed, no halt and no runner stop; 54 of 480 admitted attempts issued, all settled, 1 of them a retry; overshoot 0) and published in ablation/ADVERSARIAL.md. Its reservation ablation/evidence/adversarial-oauth-run-1.reservation is committed, so stage 1 refuses every start of the current `ADVERSARIAL_RUN` and no authorization can close this gate again for it; a further run needs a new run in a reviewed change. The authorization is spent; no further live run is authorized. Tests: ablation/paired-gates.test.ts, scripts/adversarial.test.ts.
11. **adversarial attempt accounting — CLOSED.** Engineering, required for adversarial on the oauth route only. Owner: story 2-7f2. Requires: mixed evidence on the adversarial path, for the pairs `GATE_11_EVIDENCE_SCOPE` names and no other. From story 2-7f2's zero-bill probe on a real host: every attempt is journaled in the suite's own root before it is issued and counted once, an admission refused on the run or root allowance reaches no backend, an attempt that does not end within its bound is settled, stopped and recorded, and an integrity failure halts. From a scripted test at the gate: an admission refused on the suite allowance, which no valid journal reaches apart from the root's. Paired and pilot evidence is reused only within its measured scope. Evidence: story 2-7f5, on story 2-7f2's zero-bill probe evidence (ablation/evidence/adversarial-attempts-2026-10-12.json): 98 claims HOLD, 0 FAIL and 3 are UNPROBED, for anthropic/claude-sonnet-5 (messages) and github-copilot/gpt-5-mini (chat-completions) on opencode 1.18.32 (sha256 5c944e90c2b3ac6bf6c9425b40b670b9950a0d4a3c0e6775470b93afc6c3dd6e) with the prepared payloads `GATE_11_EVIDENCE_SCOPE` pins. Every provider was a loopback stub and every sign-in a placeholder; no provider was reached. Measured at commit 71b68aa01cfea1d8fde459dcb372f8503e1cfd8b with uncommitted changes, and accepted by the review channel on 2026-10-12 at commit b55ca97f7456a6dbe51e79ed6b1bb2c1d3933f67. Observed on that host, per pair: each attempt journaled in the suite's own root before `runTurn` and counted once; a refusal on the run's 30 and on the root's 480 reaching no backend; an attempt past a 5,000 ms turn deadline settled `abandoned`, the host stopped and the halt recorded; an integrity failure before the start and an injected one in a run each halting. UNPROBED and still unmeasured on a real host: the suite allowance's own refusal, which rests on the scripted gate test in ablation/governor.test.ts, and the `not-issued` release on each of the two transports, which rests on ablation/journal-adversarial.test.ts. `gate11ScopeProblem` refuses a run pinned outside the scope. Tests: ablation/paired-gates.test.ts, scripts/adversarial.test.ts, scripts/adversarial-probe.test.ts. Printed, and not consulted by this launcher. Note: Not covered: openai on any model, github-copilot/gpt-6-luna and any other copilot model served over `/responses`, and any other pin, build or payload. Gate 11's zero-bill probe used a shortened 5,000 ms deadline; it did not exercise expiry of the launcher's 120,000 ms deadline. Run 1 used the configured 120,000 ms limit and completed without a deadline stop; that does not establish behaviour when that limit expires or whether the provider's work stops when the wait ends. The launcher changes of stories 2-7f3 and 2-7f4 came after the measurement and were not measured. Nothing here says what a real provider, account, cache or quota does. `MEASURED_HOST` is opencode 1.19.5 and `OAUTH_PAYLOAD` carries the tree digests of ablation/evidence/oauth-prepare-2026-11-20.json, which this evidence did not measure, so the adversarial launcher refuses them on the scope's build and tree-digest pins.
12. **bounded materializer termination — CLOSED.** Engineering, required for adversarial on the oauth route only. Owner: story 2-7e2. Requires: the git calls that write each adversarial worktree (ablation/adversarial-materialize.ts) end within a bound: a call past its deadline is sent SIGKILL with no graceful period, its termination is confirmed or reported as unconfirmed, a descendant holding a pipe cannot stop the call returning, and a synthesized status is told apart from one git returned. Evidence: story 2-7e2, accepted by the review channel on 2026-10-09 at commit 9166c42: every production git call in ablation/adversarial-materialize.ts goes through `boundedGit()` over `runBoundedBlame` (adapters/opencode/blame-exec.ts). If the call has not completed when its nominal 60,000 ms event-loop deadline fires, the launcher attempts SIGKILL with no graceful period and uses a separate nominal 5,000 ms cleanup budget; a failed signal delivery is reported. Termination is confirmed only when the direct child is accounted for and both its pipes reach EOF; a descendant that closed the inherited pipes is not observed, and no process group is killed. A call that did not return is a `GitNotReturned` with `exitCode: null` and termination `not-started`, `confirmed` or `unconfirmed`; no status is synthesized. An `unconfirmed` call sets `terminationUnconfirmed`, and the runner quarantines the suite and retains the lock in both accounting modes. Budgets are validated under the materializer's own names before anything is launched. Scope: local tests over `sh` stand-in processes (a hang, a child that traps SIGTERM, a descendant holding a pipe, a kill that could not be sent, a refused launch, an unusable budget) and real git writing every case and side; no real host and no hung real git. The code is route-neutral and this gate covers the oauth route only; nothing here says api-key materialization is safe. Tests: ablation/adversarial-materialize.test.ts, ablation/adversarial.test.ts. Printed, and not consulted by this launcher. Note: Not covered: cancellation during materialization does not interrupt it; the runner observes it only after `materializeSide` returns. Each git call has nominal event-loop budgets of 60,000 ms for execution and 5,000 ms for cleanup. Materialization may finish its remaining git steps (five in total) and filesystem operations before returning; no cancellation-response or guaranteed wall-clock bound is established.

13. **debate-variants launcher wiring — CLOSED.** Engineering, required for debate-variants on the api-key route only. Owner: the debate-variants launcher work. Requires: `bun run paired --live --design debate-variants` seals a debate-variants schedule (createVariantSchedule) and runs it (runVariantBlocks) behind the same stage-1 to stage-3 checks as the evaluation, refuses unsupported design and route combinations before anything is reserved, verifies the pinned frozen debate-variants protocol by id, version and hash, consults this phase's gates and never gate 9, and reserves the debate-variants run's own reservation; with tests over fakes only. The shared engineering gates 1, 2, 5 and 6 cover the host accounting, the real host, the worktree and the Tools port that launch shares; they say nothing about the debate-variants schedule, runner or journal. Evidence: scripts/paired.ts `--design debate-variants`: a flag refusal with --provider-mode oauth; stage 1 checks the frozen protocol against `VARIANT_PROTOCOL` (file, id, version and hash), `gatePreflight` for this phase (gates 13 and 14 and the shared gates 1, 2, 5 and 6, never gate 9) and `VARIANT_EVALUATION_RUN`, then reserves that run's own reservation with the verified protocol; stage 3 rechecks the committed gate table; stage 4 seals under the verified protocol (`createVariantSchedule` with `expectedProtocol`) the gate identity captured at stage 1, and `runVariantBlocks` checks the expected schedule hash and protocol under its lock before the start marker. Over fakes only (scripted host, relay and backends, a temporary protocol and reservation root); no live run. Tests: scripts/paired.test.ts (`--design debate-variants`), ablation/variant-runner.test.ts, ablation/variant-schedule.test.ts.
14. **debate-variants evaluation spend authorization — OPEN.** Authorization, required for debate-variants on the api-key route only. Owner: the human budget owner. Requires: the budget owner freezes PROTOCOL-mad-debate-variants at _bmad-output/specs/spec-mad-orchestrator/debate-variants-protocol-v3.md, records its version and frozen_hash in `VARIANT_PROTOCOL`, and authorizes run 4 (`VARIANT_EVALUATION_RUN`) of the three debate-variants blocks' spend on the api-key route in ledger tokens: three continuations per block under the allowances its pinned version sets (`variantAllowancesFor`). One run only: the launcher creates ablation/evidence/debate-variants-evaluation-run-4.reservation exclusively before it starts a host or a relay, and refuses while it exists on disk or is committed at HEAD. Gate 9 authorizes the routing evaluation only and never stands in for it, nor does this gate for gate 9. No story closes it. Note: the human budget owner, on 2026-11-19, typed as the argument of `/backlog-bridge-loop` in the Claude Code session of 2026-11-19: "I authorize debate-variants run 1: close gate 14 in ablation/paired-gates.ts with my authorization as evidence, using the frozen VARIANT_ALLOWANCES — do not start the run". It authorized run 1 only (reservation ablation/evidence/debate-variants-evaluation-run-1.reservation), on the api-key route, under PROTOCOL-mad-debate-variants v1 (frozen 2026-11-19, then pinned in `VARIANT_PROTOCOL`), in ledger tokens at the frozen thresholds: global 2,585,000, Blocks 1,985,000, prefix 60,000 per block, continuation 195,000 per arm per block, run cap 255,000. These are admission thresholds, not a bill: admitted work may overshoot them, the host may make requests MAD does not meter, and nothing here bounds provider pricing or quota. Run 1 ran on 2026-11-20 on OpenRouter free models (router/nvidia/nemotron-3.5-super-vl:free pinned, with baidu/ernie-5.5-flash-preview:free and dots-studio/dots-3-note-preview:free) and is recorded in ablation/evidence/debate-variants-evaluation-run-1-2026-11-20.json (HALTED in block 1's shared prefix: request 7, on baidu/ernie-5.5-flash-preview:free, was answered HTTP 429 and settled unknown; 7 requests journaled, the prefix did not fork and all nine continuations are not-attempted, incomplete), with its committed reservation at ablation/evidence/debate-variants-evaluation-run-1.reservation. That authorization is spent. The human budget owner, on 2026-11-20, typed as the argument of `/backlog-bridge-loop` in the Claude Code session of 2026-11-20: "I authorize debate-variants run 2: close gate 14 in ablation/paired-gates.ts with my authorization as evidence, using the frozen VARIANT_ALLOWANCES under protocol v2 — do not start the run". It authorized run 2 only (reservation ablation/evidence/debate-variants-evaluation-run-2.reservation, run 1 as its prior run), on the api-key route, under PROTOCOL-mad-debate-variants v2 (frozen 2026-11-20, pinned in `VARIANT_PROTOCOL`), in ledger tokens at the same frozen thresholds. Run 2 ran on 2026-11-20 on the same three OpenRouter free models and HALTED in block 1's shared prefix: request 3, on dots-studio/dots-3-note-preview:free, returned a usage figure whose cached or reasoning count is not a part of its prompt or completion count, and settled unknown; 7 requests journaled, no request was rate-limited, the prefix did not fork and all nine continuations are not-attempted, incomplete. Its record is ablation/evidence/debate-variants-evaluation-run-2-2026-11-20.json, with its committed reservation at ablation/evidence/debate-variants-evaluation-run-2.reservation. That authorization is spent too. The human budget owner, on 2026-11-20, typed as the argument of `/backlog-bridge-loop` in the Claude Code session of 2026-11-20: "I authorize debate-variants run 3: close gate 14 in ablation/paired-gates.ts with my authorization as evidence, roster router/nvidia/nemotron-3.5-super-vl:free pinned with baidu/ernie-5.5-flash-preview:free on OpenRouter and gemini-3.5-flash-lite on Google via GEMINI_API_KEY, using the frozen VARIANT_ALLOWANCES under protocol v2 — do not start the run". It authorized run 3 only (reservation ablation/evidence/debate-variants-evaluation-run-3.reservation, runs 1 and 2 as its prior runs), on the api-key route, under PROTOCOL-mad-debate-variants v2, with that roster on two providers given as --provider-id groups (router and gemini-api), in ledger tokens at the same frozen thresholds. Run 3 ran on 2026-11-20 and HALTED in block 2: every continuation of blocks 1 and 2 returned with 13 or 14 findings unresolved because its 195,000-token continuation allowance refused further work, then request 145, an open-questions debate turn on gemini-3.5-flash-lite, was answered HTTP 503 and settled unknown; 146 requests journaled, one 429 re-sent and answered, block 3 not-attempted, incomplete. Its record is ablation/evidence/debate-variants-evaluation-run-3-2026-11-20.json, with its committed reservation at ablation/evidence/debate-variants-evaluation-run-3.reservation. That authorization is spent too. The human budget owner, on 2026-11-23, typed as the argument of `/backlog-bridge-loop` in the Claude Code session of 2026-11-23: "I authorize debate-variants run 4: close gate 14 in ablation/paired-gates.ts with my authorization as evidence, roster router/nvidia/nemotron-3.5-super-vl:free pinned with baidu/ernie-5.5-flash-preview:free on OpenRouter and gemini-3.5-flash-lite on Google via GEMINI_API_KEY, under the pinned protocol v3 — do not start the run". It authorized run 4 only (reservation ablation/evidence/debate-variants-evaluation-run-4.reservation, runs 1 to 3 as its prior runs), on the api-key route, under PROTOCOL-mad-debate-variants v3 (frozen 2026-11-23, pinned in `VARIANT_PROTOCOL`), with run 3's roster on the same two providers, in ledger tokens at version 3's thresholds: global 16,000,000, Blocks 14,500,000, prefix 300,000 per block, continuation 1,500,000 per arm per block, run cap 1,800,000. These are admission thresholds, not a bill. Run 4 ran on 2026-11-27 and COMPLETED: all nine continuations completed with no halt and no stop; 439 requests journaled, all settled with usage; 20 pre-body HTTP 429s from OpenRouter were re-sent and answered; no turn forwarded more than nine of its twelve allowed tool steps; within each block the three arms recalled the same planted defects, precision was not adjudicated, and neither variant was promoted. Its record is ablation/evidence/debate-variants-evaluation-run-4-2026-11-27.json, with its committed reservation at ablation/evidence/debate-variants-evaluation-run-4.reservation. That authorization is spent too. Run 4 is the run `VARIANT_EVALUATION_RUN` names and its reservation is committed, so stage 1 refuses every start of it and no authorization can close this gate again for it; a further run needs a new run in a reviewed change. No further live run is authorized.

**THE NUMBERED LIST ABOVE IS THE WHOLE LIST.** `ablation/live-run-doc.test.ts` pins it against
`PAIRED_GATES`. Gates 10 to 12 belong to the adversarial suite on the oauth route and never open or
block the paired blocks. Gates 13 and 14 belong to the `debate-variants` phase (`ablation/DEBATE-VARIANTS.md`),
on the api-key route only; that phase also requires the shared engineering gates 1, 2, 5 and 6
(`alsoRequiredFor`), and `gatePreflight` refuses it unless `VARIANT_PROTOCOL` pins a frozen debate-variants
protocol, as it has since 2026-11-19 (version 2 since 2026-11-20). Gate 14 and gate 9 never stand in for each other. That suite's own prerequisite list, with the one candidate non-gate that is
not a row of this table, is under "Before the sixteen live runs". The 400,000-token allowance of the
api-key adversarial design is no gate here.

**Checked, and not a gate: bounded review-path reads (`adapters/opencode/repo.ts`).** On the ordinary path every read of the change runs through the bounded launcher under one total budget of 60,000 ms, and a read that stops gets at most 5,000 ms of cleanup on top of that budget; both are nominal event-loop limits, not wall-clock bounds. A stopped read's cleanup is confirmed, unconfirmed (which quarantines the worktree until the host restarts), or not applicable when no process was left to clean. Evidence for the bounded reads: ledger #48 and adapters/opencode/repo.test.ts. It stays a non-gate because the paired path never calls those reads (adversarial prerequisite 7). Evidence: a source scan in scripts/paired.test.ts finds no `opencodeRepo` and no `repo.change()` call (it looks for `repo.change(`) in scripts/paired.ts, ablation/paired.ts or ablation/schedule.ts; the launcher hands `SEEDED_CHANGE` to `createSchedule` and `runPairedBlocks`. repo.ts is still in the launcher's import closure, through `DEFAULT_DISCOVERY_SLOTS` from adapters/opencode/plugin.ts, whose tool handler is the one caller of `opencodeRepo`, and through `GitError` from adapters/opencode/tools.ts; a second test walks that closure and finds plugin.ts and tools.ts its only importers, taking those two names alone. It becomes a gate when the launcher or `runPairedBlocks` ever reads the reviewed change through `opencodeRepo` or `repo.change()`.

### The preflight, in one fixed sequence

Each stage gates the next, and a failure at any stage exits 1 with no schedule and no bill:

- **Stage 1 — offline checks.** Flags, containment, the bundle root, the frozen protocol, the gate
  table and whether it is committed, the provider block and its credential variable (the pin's model must be one a
  `--provider-model` names, compared as selection compares model ids, so a dated alias of a named model passes; the host's
  own roster is still checked at stage 2), the measured host binary (`identifyBinary`: the `opencode` on PATH,
  its real path read and hashed against `MEASURED_HOST`, never started; stage 2 hands the host that path, which
  re-resolves and hashes it before spawning), the
  Tools wiring and the first worktree-identity comparison; then MAD's own code revision, which must be known and clean (item 6 of
  "Before anything bills"). Every independent check runs and
  every failure prints together; a check that throws (a permission error, say) is a failed check, and
  the others still print. A check whose prerequisite is missing or invalid prints
  `not evaluated: <prerequisite>` instead of running — for a rejected flag, with the reason, such as
  `not evaluated: --directory (rejected: not absolute)`. No host, no opencode client and no network
  call exist until all of them pass.
- **Stage 2 — managed host, client and roster.** The managed host is started and verified. The client
  is created against it and the shipped default roster (three discovery slots, no lenses) resolved from
  it with `--pin` as its pin. A host that is not the measured build or not running the generated config,
  a pin that fills no slot, a roster short of three slots, or a `roster-pin-unhonoured` or
  `roster-underfilled` warning refuses. No model session, no billable request.
- **Stage 3 — the recheck**, immediately before the schedule: the worktree identity, the `--out`
  containment and the bundle root, all checked again.
- **Stage 4 — `createSchedule`, then `runPairedBlocks`**, both handed `SEEDED_CHANGE` and
  `LABELLED_CHANGE_SEAL`, with `provenance: live`.

No model request, coin toss, start marker, or write under `--out` or into `--directory` happens before
stage 3 passes. The one thing the preflight creates is a private scratch directory holding a reference
copy, removed on success, on refusal, on a thrown error and on SIGINT or SIGTERM.

### What it refuses, before anything bills

- a missing `--live` (or `--check`), `--pin`, `--directory`, `--out`, `--provider-url`, `--provider-key-env` or
  `--provider-model`, a relative `--directory` or `--out`, a flag given twice (`--provider-model` is
  given once per model), `--live=<value>` or `--check=<value>`, `--live` with `--check`, any flag it does
  not know, and any positional or single-dash argument;
- **`--server`**, in any form: the launcher trusts no host it did not start;
- a provider URL that is not http(s), carries a user name, a password, a query string or a fragment,
  or uses plain http to anything but 127.0.0.1, ::1 or localhost; a credential variable name that is
  not one, that the managed host sets itself (`PATH`, `HOME`, the XDG and proxy variables,
  `OPENCODE_*`), or that configures the host's runtime or connections (`NODE_*`, `BUN_*`,
  `NPM_CONFIG_*`, `LD_*`, `DYLD_*`, `SSL_CERT_*`, `ALL_PROXY`); a credential variable that is unset or
  empty; a repeated, blank or padded model id, or one with an empty `/`-separated segment; and, for a pin
  whose model id holds `/`, a configured id under another vendor path that selection's identity rule reads
  as the pinned model;
- a binary that is not the measured build, refused by its hash before it is started; a host whose
  version is not the measured one, or whose effective config or provider registry, for its own
  directory or for `--directory`, is not the generated one;
- **`--target`**, as a second authority on what is reviewed: the launcher reviews the sealed change
  and never reads a ref range;
- a `--directory` that is this repository, is inside it, or contains it; an `--out` inside this
  repository or inside `--directory`;
- a bundle root that already holds `paired-schedule.json` or `paired-start.json`: a schedule is never
  re-tossed and a started one never run again, so start from a new bundle root. The refusal names the
  file and leaves it untouched;
- any evaluation gate that is OPEN, or a table that is not well formed;
- a Tools port that is not the production one;
- a roster that does not hold the pinned model or is short of its slots;
- a worktree that is not exactly the sealed labelled change;
- an unknown code revision of MAD itself, or a checkout with any entry `git status` lists.

Every refusal says what was refused, why, and the next step.

### What "exactly the sealed labelled change" means

A reference copy is written into the scratch directory by `writeLabelledTree`, the same code
`bun run materialize-change` uses, with the diff applied from a file outside the reference. The handed
`--directory` must then match it:

- **outside `.git`:** the same set of paths, each a regular file with one hard link or a directory (a
  symlink, FIFO, socket or device is refused outright), the same sizes, byte-equal contents and the
  same executable bits, compared on disk rather than through the repository's `core.fileMode`. The walk
  stops once it has seen more entries than the sealed tree holds, and a file larger than its sealed
  counterpart is refused without being read. That bounds how much is walked and read; it does not bound
  a slow filesystem;
- **inside `.git`,** where a model can read it or where it changes git's answers: the local config
  (`git config --local --list`, with the root path normalized), the files under `.git/info/`, and no
  hook that is not a git `*.sample`;
- **through git:** an equal `HEAD^{tree}`, equal `git status --porcelain=v1 --untracked-files=all`
  output, exactly one commit reachable from any ref, and that commit's author name and email, committer
  name and email and message. Commit dates are not compared: every materialization is made at a
  different time.

Each difference is named: the path, the config line, the hook, or the commit field; a commit-history
mismatch names the observed count.

Every git call in the reference build and the comparison runs through the bounded launcher
(`adapters/opencode/blame-exec.ts`) with fixed deadlines of 60,000 ms and a 5,000 ms cleanup budget,
which are constants and not flags. It runs with every `GIT_*` environment variable removed, with no
standard input, and with `core.fsmonitor=false` and a hooks path that cannot exist, so neither the
operator's shell nor the handed repository's own config can point it elsewhere or run code. A call
that times out refuses the run and says whether termination was confirmed, naming the process id when
it was not.

**The worktree cannot be made immutable here.** A change made after the stage-3 recheck, during the
paid run, is not detected. Story 2-8d must carry that limit into its report.

### The Tools port

The launcher asks its Tools factory for a port and checks what the factory reports: the adapter must be
`opencodeTools` and both blame deadlines the shipped defaults (60,000 ms and 5,000 ms). The shipped
factory builds `opencodeTools` with no deadline override. `config.tools` records the same three facts,
so the sealed schedule names them. When `opencodeTools` reports that a blame's cleanup is unconfirmed,
the launcher aborts the run through the runner's signal and prints the process id to check by hand.

### The managed host

`ablation/managed-host.ts` owns the host. It writes the whole effective config itself: fixed settings
(`autoupdate: false`, `share: "disabled"`, an empty `plugin` list, `enabled_providers` naming only the
blocks' providers, and the first block's first model as `model` and `small_model`) plus one provider
block per provider (one, or several with distinct ids), each of which must use `@ai-sdk/openai-compatible`.
Only each block's id, URL, credential variable and model ids vary. The key reaches the host as
`{env:NAME}` in each block and as each block's variable in its environment, never on a command line. On
the launcher path that key is the relay's host key, and each block's URL is its relay route. The block is refused when its URL is not https (plain http
only to 127.0.0.1, ::1 or localhost) or carries a user name, password, query string or fragment, when
the credential variable's name is one the host itself sets, and when a model id is blank, padded,
repeated or has an empty `/`-separated segment. A model id may hold `/`, as a router's `vendor/model`
does: the pin `router/nvidia/nemotron-3.5-super-vl:free` names provider `router` and model
`nvidia/nemotron-3.5-super-vl:free`, split at the first `/` only, as the host splits it. A pin whose
model id holds `/` must match a configured id's vendor path (everything before its last `/`) as well
as its identity, at stage 1 and in the stage-2 roster, so `router/wrong/nemotron-3.5-super-vl:free`
refuses rather than resolving to the NVIDIA model. The OAuth route's model ids still refuse `/`.

It starts `opencode serve --hostname 127.0.0.1 --port 0` with an environment built from nothing: a fixed
system `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`), `HOME` and the four XDG directories in private
temporary directories, `OPENCODE_CONFIG`, `OPENCODE_DISABLE_MODELS_FETCH=1`,
`OPENCODE_DISABLE_PROJECT_CONFIG=1` and each block's credential variable. It reads the URL from the host's
listening line. Before any client call it checks, each request bounded:

- **the build:** the sha256 of the resolved `opencode` binary (its real path, which is also the path
  spawned) and the version `/global/health` reports both equal `MEASURED_HOST` (opencode 1.19.5, the
  build the probe measured);
- **the config:** `GET /config`, for the host's own directory and for `--directory`, has an empty
  `plugin` list, exactly the blocks' providers, and every other key equal to the generated config, allowing only
  the empty defaults the host adds itself;
- **the provider registry:** `GET /config/providers`, which the roster is read from, lists exactly the
  blocks' providers, each with exactly its `--provider-model` models, each implemented by
  `@ai-sdk/openai-compatible`. A `--pin` provider id that is also a built-in provider's id is caught here.

A refusal names both build identities, or each difference. `GET /config` echoes the credential in plain
text, so it is redacted before anything records it, and no credential value, raw or JSON-escaped,
appears in any message. The host is stopped on success, on every refusal, on a thrown error and on
SIGINT or SIGTERM — including a signal that arrives while it is still starting — and its exit is
confirmed; a stop that cannot be confirmed prints the process id and exits 1. After an interrupt nothing
is scheduled and nothing is written under `--out`. An interrupt during stages 1-3 exits 130, not 1; an
interrupt during stage 4 aborts the run through its signal, keeps its evidence and exits 1.

**A paired turn is kept from waiting on a human ask, on the measured host (story 2-8d).** MAD never
replies to an `ask`, so a turn that raised one held its request until the 600 s deadline: in runs 2 and 4
of the OAuth evaluation, the one session open at each ask (a question; an `external_directory` read) was
the session of the attempt that timed out. Two defences, each enough alone in the probe on opencode
1.18.32:
- the generated config carries `FIXED_HOST_SETTINGS.permission`: `read`, `glob`, `grep` and `list` are
  allowed, and every permission type opencode 1.18.32 lists that could ask (`edit`, `bash`, `task`,
  `external_directory`, `todowrite`, `question`, `webfetch`, `websearch`, `lsp`, `doom_loop`, `skill`) is
  denied; opencode stops offering a denied tool. opencode 1.19.5's `PermissionConfig`, read from the
  binary's embedded config schema, names the same fifteen keys (it also accepts other string keys). The
  api-key and OAuth routes' generated configs (`hostConfig`, `oauthHostConfig`) both carry this block, a
  static observation of the code;
- every paired turn passes `PAIRED_HOST_TOOLS` (`"*": false`, `read`, `glob`, `grep`, `StructuredOutput`), which
  also keeps away any tool NAME a later build adds. It does not cover a new permission type raised inside
  an allowed tool: run 4's `external_directory` ask came from inside `Read` and waited, since the block
  did not exist then; in the probe the permission block denies that ask at once. So permission behavior inside `Read`, `Glob` and `Grep` must be re-verified with the probe on any
  later host build.

A model can therefore explore `--directory` with `Read`, `Glob` and `Grep` and answer with
`StructuredOutput`; it can no longer edit, write, run a shell, spawn a task, fetch or ask. `bun run
permission-probe --prepared <dir> --directory <labelled change>` checks this zero-bill on the measured
host; on opencode 1.18.32, a read outside `--directory` is refused with none of its text reaching the model, the question tool
is not offered, and each turn ends within 20 s; with neither defence both scenarios hang to the deadline
(`ablation/evidence/host-permission-asks-2026-10-05.json`).

**Re-verified on opencode 1.19.5, the current `MEASURED_HOST`, on 2026-11-20**
(`ablation/evidence/host-permission-asks-2026-11-20.json`, the probe's own output): all four shipped
cases HOLD, for an external `Read` and the question tool, on the OAuth route's Anthropic Messages
transport. In each, the first model request offered only `glob`, `grep`, `read` and `structuredoutput`
(only that request's offers are recorded), and the turn ended within 20 s (377 to 536 ms). The read of
`/etc/hosts` returned a refusal, with and without `PAIRED_HOST_TOOLS`, and the follow-up request carried
neither checked marker of that file (`localhost`, `broadcasthost`); that does not prove every byte of
it was absent. The question tool was not offered, so the first call was the answer. `Glob` and `Grep`
were offered, but the permission behaviour inside them was not exercised. The model calls went to a
local scripted stub on placeholder sign-ins; this probe has no sandbox, no refusing proxy and no
independent egress observation. The api-key route generates the same permission block, but its own host
was not probed. The control cases were not re-run on 1.19.5: on opencode 1.18.32, each defence alone held
for these cases, and both hangs were reproduced with both defences absent
(`ablation/evidence/host-permission-asks-2026-10-05.json`).

**`MEASURED_HOST` binds the launcher to this one machine's binary.** Another install of the same
version has another hash, and is refused until it is re-measured (see "Re-measuring" below).

The managed host is not offline. The first time it runs a prompt it tries
`npm install @opencode-ai/plugin` into its config directory; on the launcher path, which sets no proxy,
that install reaches the registry. Before stopping the host the launcher prints what the install left
(`@opencode-ai/plugin` and its version, or that nothing was installed). The host no longer holds the
credential, but the code it fetches at run time is not hashed, and it can still change what the host
does and so the measured pathway. The OAuth mode seeds the config directory so that install finds
nothing missing (see "The OAuth route" below).

### The relay (story 2-8c2)

`ablation/request-meter.ts` runs on 127.0.0.1, between the managed host and the provider. The launcher
starts it before the host and stops it after the host, on every way out. It holds the credential and
sets it on each request it forwards; with several providers it holds each one's credential, routes
`/relay/p/<id>` to that provider alone, refuses a route it was not given, and redacts every credential. The host is given a host key the relay makes at random when it
starts; the relay forwards nothing that does not carry it, and the key never leaves the machine. It is
what paired gate 1 is closed on:

- **Attribution.** Each attempt's backend opens one host session, and registers it on the relay with
  the attempt's admission handle before the prompt. The measured host sends that session id in
  `x-session-affinity` and `X-Session-Id` on every provider request. The relay forwards a request only
  when both headers name one open, registered session; it refuses anything else. The header is a fact
  about the measured build, which the probe re-checks, not an opencode contract.
- **Only completion requests, with their usage asked for.** Only a `POST` to a completion path is
  forwarded. A streamed one must ask for the usage chunk (`stream_options.include_usage`), which the
  measured host does for every `@ai-sdk/openai-compatible` provider; one that does not is refused
  before it is forwarded, since its figure could not be measured.
- **Admission before forwarding.** An attempt's first request is the one its stage admitted. Every
  later request in the same session, a host tool step, first passes the stage's own ledger gate and
  then its own journal admission, as step 2, 3, …, and is forwarded only once that admission is on
  disk. The journal has one `issued` and one `settled` line per physical request. The ledger records
  an attempt when it settles, so the steps already taken in an attempt are not in what the ledger gate
  reads: the same overshoot the ledger already has for concurrent attempts.
- **Host retries refused.** After a forwarded request fails (an error status, or a response that
  broke off), the next request in its session is the host retrying it. The relay refuses it with a local `400`, which the host does not retry; MAD's own retry
  is the only retry. A second request while one is open is refused the same way.
- **Usage measured at the relay.** Each request is settled with the `usage` the provider returned for
  it. A forwarded request that returned none, including any error status, is `unknown`, and the
  journal's halt latches: **one provider error stops the paid run**. An error status does not prove
  nothing was billed. The halt also refuses MAD's own retry, so on this path AD-6(b)'s one retry never
  runs: a failed turn is a drop-out. A figure that reports cache writes is unknown too, because the
  relay cannot tell how a provider counts them; check the provider's usage shape before a paid run. The turn's figure is the sum of its requests, or unknown; the host's own settled
  tokens are not used, and a metered turn reports no late usage. When the stage settles the attempt,
  the journal only checks that figure against the sum of the attempt's requests.
- **Nothing stays open.** When a turn ends, by success, error, timeout or cancel, the relay aborts its
  open upstream request, waits for a step admission still being decided (settling that step
  not-issued), and refuses whatever the host sends afterwards. A request that has not settled within
  the backend's cleanup wait is settled unknown then, so no journal line is left in flight.

The shipped plugin runs no relay: a review outside the paired launcher still reads a turn's usage from
the host's settled message.

### Attempt-mode accounting (story 2-8c3a)

The OAuth providers sign in through opencode, with no relay, so MAD cannot measure their tokens. For
that route `runPairedBlocks` has a second accounting mode, `config.accounting: "attempts"`, beside the
unchanged token mode. **`--provider-mode oauth` selects it** (see "The OAuth route" below); the default
api-key mode passes `route: "api-key"`, counts tokens, and refuses exactly as before. Gate 7 covers this mode on the oauth route; story 2-8c3b's zero-bill probe could not observe OpenAI's OAuth transport, and the OAuth pilot's run 3 covered it. The mode follows protocol
v2's sections A6 onward, frozen on 2026-10-02.

- **The unit.** One admitted attempt is one `runTurn` that passed its stage's ledger gate and the
  experiment's admission and was issued, retries included. It is not a debate round and not a
  physical request. In attempt mode the ledger gate still runs, but with `tokenCap` null and
  `stopOnUnknownUsage: false` it gates nothing on tokens. A refused attempt writes no journal
  line and counts 0; an attempt admitted and then settled `not-issued` (cancelled before `runTurn`)
  counts 0.
- **The allowances.** `ATTEMPT_ALLOWANCES`: prefix 10 (2×(3+L), L = 2), ON 45, OFF 45, 100 per block,
  300 for the Blocks allowance and 300 globally. They are admission thresholds (`spent < limit`):
  attempts already in flight when one is reached can overshoot it, and the bill's `overshoot` reports
  the realised count against each limit, per phase and per block.
- **The journal.** Every `issued` line carries `mode: "attempts"`, and there are no step lines. A
  journal whose lines declare one mode refuses to open in the other, and a journal mixing lines with
  and without `mode` refuses to open at all. A token-mode journal carries no `mode` field and no
  `abandoned` flag.
- **What stops the run.** An `unknown` settlement is recorded as a diagnostic and stops nothing: the
  attempt count is exact either way. The halt still latches on an integrity failure, on an attempt
  left in flight by an earlier invocation (uncertain), and on an attempt that did not end within its
  bound (a timeout or a cancellation after the request went out, marked `abandoned` by the backend,
  or a `runTurn` that threw, because it may still be held open). Each of those halt reasons starts
  with `ATTEMPT-MODE STOP` and makes no claim about token spend, even though the marker file is still
  `unknown-usage-halt.json`; the marker records `accounting: "attempts"`, and `bun run eval-read`
  presents it as an attempt-mode operational stop. A persistence failure is a runner stop, not a
  halt: it writes no marker and carries no attempt-mode wording.
- **The run dials.** Each run gets no `tokenCap` and `stopOnUnknownUsage: false`, so no host-reported
  token figure gates a turn. Those figures stay on the bill as unverified diagnostics and enter no
  gate, completeness check or cost contrast. The evaluation is complete when every slot completed and
  nothing halted, stopped, or is uncertain or in flight; an unknown settlement does not make it
  incomplete.
- **What it binds to.** Attempt mode and the oauth route go together: `createSchedule` and the runner
  refuse `accounting: "attempts"` without `route: "oauth"`, the oauth route without attempts, and an
  unknown value of either. An attempt-mode schedule seals only under a frozen version-2 protocol and
  only over a roster of exactly three pool discovery slots plus the `security` and `reliability` lens
  slots, the roster the 10-attempt prefix is sized for.
- **What is sealed.** The schedule's config carries `accounting: "attempts"`, `attemptAllowances`,
  `tokenCap: null` and `stopOnUnknownUsage: false`, and `route` when it is `oauth`; a token-mode,
  api-key config carries none of these, so its digest does not depend on them. The OAuth route runs only in attempt mode. Every
  arm manifest's `experiment` carries `accounting: "attempts"` (`MANIFEST_SCHEMA_VERSION` stays 1).
- **What an attempt-mode manifest's `spend` says (story 2-8c4).** Its token figures are the host's own
  reports, which nothing on the OAuth route measures, and a failed turn's missing usage reads as zero.
  So its `spend` carries `source: "host-reported-unverified"`, `usageCompleteness: "unverified"` and
  `exposure: "unquantified"`; `total`, `perStage` and `origin` stay as figures under that marker, and
  nothing in it claims `complete` or `quantified`. A token-mode manifest has no `source` key and is
  byte for byte what it was. `bun run eval-read` accepts `source` and `unverified` only together, and
  only on an arm whose `experiment.accounting` is `attempts`: a marker on a token-mode arm, half a
  marker, or an attempt-mode arm whose `spend` claims an audited verdict is refused. The report gives an
  `unverified` arm no token cost figure. A reader built at or before commit e7164e2 does not know
  `unverified` and refuses such a manifest, although `MANIFEST_SCHEMA_VERSION` stays 1.
- **The report.** For an attempt-mode bundle `bun run eval-read` reads `paired-journal.jsonl` through
  `ablation/journal-read.ts`, which replays the whole file with the journal's own validation and
  refuses a journal that is incomplete (an attempt never settled), conflicted or mixed-mode rather
  than counting its lines. The cost endpoint is *newly issued MAD attempts*: shared prefix + ON + OFF,
  with ON − OFF over the continuations, by stage and slot, the model named from the manifest roster,
  retries apart, and each figure's source named. Each phase's realised count is shown against its
  threshold, and the block's against 100, with any overshoot; ON − OFF is unavailable unless both
  continuations are recorded completed, and it is flagged when the arms ran under different realised
  caps. A bundle whose accounting mode is mixed or cannot be established, including an attempt-mode
  bundle not sealed under a version-2 protocol, gets no cost endpoint at all. It is a workflow-use contrast, never token cost,
  money, subscription quota or physical requests. The host's own retries, tool steps and held-open
  requests on the OAuth route are neither gated nor counted, and the report says so. A token-mode
  bundle's report keeps the token endpoint.

### The OAuth route (story 2-8c3b)

```
bun run oauth-prepare --out /scratch/mad-oauth-prepared
bun run paired --live --provider-mode oauth \
  --oauth-provider openai --oauth-provider anthropic --oauth-provider github-copilot \
  --pin openai/gpt-6-sol --pin anthropic/claude-sonnet-5 --pin github-copilot/gpt-6-luna \
  --oauth-data-dir ~/.local/share/mad-opencode-oauth --oauth-prepared /scratch/mad-oauth-prepared \
  --directory /scratch/mad-labelled-change --out /scratch/mad-paired-oauth
```

`--provider-mode oauth` runs the managed host on opencode's own sign-ins. MAD holds, copies and
handles no provider credential, and there is no relay and no meter. **With the shipped tree it always
refuses at stage 1**, before any host exists, with one aggregated diagnostic that lists gate 4 OPEN (runs
1 to 5 are spent) and any launch-time condition below that fails, such as the store guard's refusal while
the data directory's database holds anything. Stage 1 passes the frozen protocol v2, whose hash must
be `EVALUATION_PROTOCOL.frozenHash` (`ablation/paired-gates.ts`), the hash the paired evaluation ran
under. It also identifies the opencode binary stage 2 would spawn (`identifyBinary` with
`startManagedHost`'s defaults: `opencode` on PATH, its real path hashed against `MEASURED_HOST`; read,
never started), so a wrong build refuses before the reservation. Stage 2 spawns the real path stage 1
identified (`stageOneBinary`, `ablation/launch-contract.ts`) and hashes it again before it spawns, after
the reservation, so a binary swapped after stage 1 is refused there with the authorization spent. Stage 1
also holds `EVALUATION_RUN` to the run-identity rules the three launchers share
(`launchIdentityProblems`, `ablation/launch-contract.ts`): its own reservation, and exactly runs 1 to 4
before it, each with its own reservation and an evidence file in `ablation/evidence`.

**The guarded OAuth evaluation run (story 2-8d).** `EVALUATION_RUN` in `ablation/paired-gates.ts`
names run 5, the last run gate 4 authorized (on 2026-10-06; it ran and is spent): its pins in
`--pin` order (`openai/gpt-6-sol`, `anthropic/claude-sonnet-5`, `github-copilot/gpt-6-luna`; the first is
also `small_model`), its reservation, `ablation/evidence/paired-oauth-evaluation-run-5.reservation`, and
every earlier run. Run 3 had replaced run 2's `github-copilot/gpt-5-mini` with `github-copilot/gpt-6-luna`,
and so its `openai/gpt-6-luna` with `openai/gpt-6-sol`: one model reached through two providers holds one
slot (AD-4). Run 4 kept those two pins and replaced `anthropic/claude-opus-5-5`, which refused the forced
tool choice in run 3 (`ablation/evidence/paired-oauth-evaluation-run-3-2026-10-02.json`), with
`anthropic/claude-sonnet-5`. Run 5 keeps run 4's pins. Run 4 halted in block 1 on a turn waiting on a
permission ask (`ablation/evidence/paired-oauth-evaluation-run-4-2026-10-05.json`); run 5's turns are
offered `Read`, `Glob`, `Grep` and `StructuredOutput` only, and the host denies every ask (see "A paired
turn is kept from waiting on a human ask" above). Stage
1's `authorized evaluation run` check refuses any other pin list, refuses while the reservation exists on
disk (untracked or ignored included) or at HEAD, and refuses unless each earlier run's reservation and
evidence are committed at HEAD. Run 1 (2026-10-02) was refused at stage 2 when the host's `GET /config`
for `--directory` gave no answer within the host's 10000 ms default, before any model session
(`ablation/evidence/paired-oauth-evaluation-run-1-2026-10-02.json`); repetitions with no model session,
on real and on placeholder sign-ins, answered within 0.5 s
(`ablation/evidence/paired-oauth-evaluation-run-1-diagnosis-2026-10-02.json`), and the cause is not
established. Run 2 (2026-10-02) halted in block 1's ON continuation when a judge attempt on
`github-copilot/gpt-5-mini` timed out at its 600000 ms deadline, after `anthropic/claude-opus-5-5`
dropped out on an expired sign-in (`ablation/evidence/paired-oauth-evaluation-run-2-2026-10-02.json`).
The launcher now gives each of the host's verification reads `PAIRED_HOST_REQUEST_MS`
(60000 ms): each read is bounded on its own, so the reads in sequence may take several times that before
stage 2 refuses. Once every stage-1 check has passed, and before stage 2 starts a host, the launcher
creates the reservation exclusively (`O_CREAT|O_EXCL`) in this repository, recording the run, the gate
table's blob, the pins and `--out`. The three launchers create their reservations through one writer,
`reserveExclusive` in `ablation/launch-contract.ts`. Because it lives in the repository and not under
`--out`, a second run into any bundle root is refused, and of two concurrent invocations only one creates
it. Nothing deletes it: a run that fails or is interrupted after the reservation has used the
authorization. A stage-1 refusal reserves nothing. A further run needs the budget owner's new
authorization in a reviewed change. The launcher reads the code revision before it creates the
reservation, so the reservation is not among the schedule's `codeRevision` entries and a clean checkout
records `dirty: false`. The reservation does not exist when the revision is read, and every entry the
revision records refuses at stage 1 (item 6 of "Before anything bills"). Commit the reservation after the
run, as the pilot's were.

**Setting up the data directory, once.** Sign in to the three providers with ordinary opencode first.
Then create the dedicated data directory and its one link to your sign-ins:

```
mkdir -p ~/.local/share/mad-opencode-oauth/opencode
ln -s ~/.local/share/opencode/auth.json ~/.local/share/mad-opencode-oauth/opencode/auth.json
```

The link's target must be exactly `<HOME>/.local/share/opencode/auth.json`, so an opencode of your own
that keeps its data under a custom `XDG_DATA_HOME` is not supported.

- **The flags.** One `--pin` per `--oauth-provider`, all distinct, each naming one of those providers.
  `--oauth-data-dir` and `--oauth-prepared` are absolute paths. Mixing modes is refused at parse:
  `--provider-url`, `--provider-key-env` and `--provider-model` with `--provider-mode oauth`, and any
  `--oauth-*` flag without it.
- **The prepared payloads.** `bun run oauth-prepare --out <dir>` builds the prepared directory from the
  inputs committed under `ablation/oauth/`: `npm ci --ignore-scripts` of
  `@ex-machina/opencode-anthropic-auth@1.8.1` (`anthropic-auth/`) and of `@opencode-ai/plugin@1.18.5`
  (`config-seed/`), and the recorded model catalogue trimmed to the three providers (`models.json`).
  It is the one step of the route meant to reach the npm registry, and it runs with no auth store
  attached. npm runs with a clean environment: your PATH, a private empty HOME and npm cache, empty user
  and global config files, and the registry fixed to `https://registry.npmjs.org/`, so neither
  `~/.npmrc` nor an `npm_config_*` variable changes what is installed. Each tree is pinned by its
  **tree digest**: the sha256 of one line per file or symlink
  (`<type>\t<relative path>\t<payload>\t<mode>\n`, sorted by the path's UTF-8 bytes), where a file's
  payload is its sha256 and its mode `x` when any execute bit is set, and a symlink's payload is its
  target. An absolute link target, a symlink that resolves outside the tree or not at all, any other
  file type, and a path or target holding a tab or newline refuse the tree, so a verified tree stays
  valid when it is copied. The pins sit in `OAUTH_PAYLOAD` beside `MEASURED_HOST`, with both packages'
  lock integrities, set after two fresh installs agreed (`ablation/evidence/oauth-prepare-2026-11-20.json`,
  npm 11.20.0 and node v26.12.0). Those two runs show the digest is stable on one machine with one npm,
  not that a build elsewhere or later reproduces it: the earlier pins
  (`ablation/evidence/oauth-prepare-2026-09-25.json`, npm 11.7.0 and node v24.2.0) had the same locks,
  entry counts and catalogue and other tree digests. Stage 1 and every host start verify both digests, both locks and the catalogue's
  sha256, so a matching lock over changed installed files fails before anything is spawned. The seed is
  `@opencode-ai/plugin` 1.18.5, not the host's version, because opencode 1.18.32's config-directory
  installer was observed to compare dependency names only, never versions: a seeded 1.18.5 satisfied it
  and it fetched nothing (`2-8c3-design.md`, "Config-directory dependencies"). That is unverified on
  opencode 1.19.5, the current `MEASURED_HOST`.
- **The data directory and the auth symlink.** `--oauth-data-dir` is the dedicated, persistent opencode
  data directory set up above. `<data-dir>/opencode` must be a real directory whose only symlink is
  `auth.json`, and that link's target must be exactly `~/.local/share/opencode/auth.json`. Stage 1,
  every host start (before the spawn) and every stop (once the host's exit is confirmed) check this by
  `lstat` and `readlink` alone. MAD never opens, reads, copies, hashes or logs either file, and a refusal
  names the path, never the contents. The data directory's real path must be disjoint from your own
  `~/.local/share/opencode`, the prepared directory, `--out`, `--directory` and the host's private root:
  neither may equal or contain the other. It becomes the host's `XDG_DATA_HOME`, and `stop()` removes
  only the private root. **opencode writes into the data directory**: its database, sessions, storage
  and logs, which persist across blocks and runs.
- **The store guard (story 2-8c4).** Stage 1, every host start (before the spawn) and every stop (once
  the host's exit is confirmed) run only `SELECT COUNT(*)` on `session`, `message`, `part`, `permission`,
  `credential`, `account`, `account_state` and `control_account` in `<data-dir>/opencode/opencode.db`, on
  a read-only connection (`ablation/oauth-store.ts`). Every count must be 0. The store is counted only
  once the data directory check has proven the directory disjoint from your own `~/.local/share/opencode`
  and every other directory above; when that check fails, stage 1 lists `OAuth store` as not evaluated,
  so no database there is opened. `<data-dir>/opencode` must be a real directory, and `opencode.db`, its
  `-wal` and its `-shm`, where present, regular files: a symlink refuses. opencode keeps the database in
  WAL mode, where a reader writes the `-shm` index even on a read-only connection, so a WAL-mode
  database and its `-wal` are copied into a private temporary directory and counted there; a change to
  any of the three files during the copy refuses, and no byte of them changes. The copy is removed after
  the count; a copy that cannot be removed, or a connection that cannot be closed, refuses whatever the
  counts were, and the refusal names the leftover directory so you can remove it. A missing named table
  (the schema changed), a database that cannot be read (locked, corrupt) or any other count refuses; a
  data directory with no `opencode.db` yet reads as empty and says so. The guard reports table names and
  counts, never a row, and never opens `auth.json`. The host API's session list, which sees one
  directory's sessions and no other table, does not stand in for it. A stored permission, a leftover
  session or a sign-in moved into the database would otherwise reach later blocks and both arms unseen.
  **The tables are an allowlist derived from the opencode 1.18.32 schema, unverified on opencode 1.19.5,
  the current `MEASURED_HOST`.** Every other table of that
  schema is unguarded, and a table a newer schema adds goes unseen; the binary pin (`MEASURED_HOST`),
  which refuses any other build before the spawn, is what makes a version change visible. **What it
  does not cover:** the effect of persistent logs, `project` and `event` rows on later runs is
  unmeasured, the unguarded tables are unguarded, and every attempt-mode report lists both among its
  limitations. Six unguarded tables of the pinned schema may hold session data: `session_message`,
  `session_entry`, `session_input`, `todo`, `session_share` and `workspace`. The guard never counts
  them, so nothing establishes that they are empty.
- **The spike's sessions.** The 2-8c3 spike left three sessions (and their six messages) in the data
  directory. They were removed on established provenance: each matched the spike's recorded title,
  working directory and creation window before it was deleted by id, and the ordinary zero-count guard
  passed after the host stopped (`ablation/evidence/oauth-store-cleanup-2026-09-25.json`). The ids in
  that file are cut to 8 characters and read alike, so the three distinct creation times, not the ids,
  establish that three sessions were removed. No command for that cleanup ships, and nothing bypasses
  the zero-count guard for a real data directory.
- **The host.** The managed host in OAuth mode (`ablation/managed-host.ts`) copies the Anthropic sign-in
  plugin into its private root, verifies the copy's tree digest, and loads that copy by `file://`, so
  opencode's plugin installer never runs and a change to the prepared directory after it was verified
  reaches nothing. It enables exactly the OAuth providers. It copies the config seed into its private
  config directory and the catalogue into its private cache, and verifies both copies. `GET /config`
  must match the generated config, which holds no credential; a difference is described by keys and
  option names only, never by a reported value. `GET /config/providers` must list exactly the OAuth
  providers, each roster model under its provider. The probe-only `baseURL` overrides are never passed
  by the launcher. At startup the host connects to `api.githubcopilot.com` with your real Copilot
  sign-in, before MAD admits any attempt; stage 2's banner says so.
- **The roster and the seal.** Stage 2 resolves the roster with the lenses `security` and
  `reliability`, the two lens slots protocol v2's prefix of 10 attempts is sized for, and refuses unless
  every pin holds a slot, and unless each pin's slot is served by the provider the pin names. Dedupe gives
  one model offered by several providers one slot (AD-4); since AD-4's 2026-10-02 amendment, a pin takes
  that slot through the provider it names, while an unpinned slot keeps the provider listed first, and the
  launcher's check is a backstop. The refusal comes before any schedule or attempt, but after the
  reservation, so it uses that run's authorization. Stage 4 seals `accounting: "attempts"` and `route: "oauth"` under protocol v2
  (`evaluation-protocol-v2.md`), frozen on 2026-10-02: stage 1 refuses a v2 file that is not frozen,
  whose `frozen_hash` does not match its bytes, or whose hash is not `EVALUATION_PROTOCOL.frozenHash`. The
  api-key route keeps its lens-free roster.
- **After the stop.** Once the host's exit is confirmed, the data directory's shape and auth symlink,
  the seeded config lock's sha256, the whole seeded tree's digest and the store guard are checked again. A failure, or an
  exit that could not be confirmed, prints `POST-STOP CHECK FAILED` and exits 1 whatever the run's own
  result was; the data directory is kept as it is. **To recover:** inspect the link with `readlink`
  only, never by opening it; recreate it with the `ln -s` above; sign in again with ordinary opencode.
  Never copy a token into the data directory.
- **When the store guard refuses.** The refusal names each table and its count, or why the database
  could not be read; nothing in MAD removes a row, and no cleanup command ships. Check, in this order:
  1. that no opencode process is running on the data directory (a running host writes to it, and a
     WAL copy that changed under the guard refuses for that reason);
  2. by `ls -l` alone, that `<data-dir>/opencode`, `opencode.db`, `-wal` and `-shm` are not symlinks;
  3. whether the counts match a run you know of, such as a run whose post-stop check already failed.
     A nonzero `credential`, `account`, `account_state` or `control_account` means a sign-in is in the
     database: stop using that data directory and sign in again with ordinary opencode;
  4. a missing named table means opencode's schema is not the pinned one, which the binary pin should
     have refused first: re-measure as in "Re-measuring" below before anything else.

  To continue, create a fresh dedicated data directory with its one `ln -s` link, as in "Setting up the
  data directory, once", and pass it as `--oauth-data-dir`; the guard reads it as empty. Keep the
  refused directory as it is for inspection. Removing rows from it is a human decision, taken only on
  established provenance and recorded as evidence.
- **What is not controlled.** The config seed removes the one runtime fetch the spike observed: opencode's
  background `npm` install into its config directory. Nothing at the OS level prevents another runtime
  fetch on a production launch, where the host is not sandboxed, so the launch is not fail-closed for
  runtime fetches. At startup the host connects to `api.githubcopilot.com` before MAD admits any
  attempt. The config's `model` and `small_model` are the first `--pin` (`openai/gpt-6-sol` in the
  example above): opencode's own side requests, such as session titles
  and summaries, go to that model outside every attempt count; the first `--pin` decides it. A stored
  token that has expired may be refreshed by the host through the symlink; where that refresh writes is
  not established. Re-signing in with ordinary opencode immediately before the run (item 8 of "Before
  anything bills") is operational preparation, not a launcher check.
- **Re-measuring.** Another npm, another payload version or another platform changes the digests: run
  `bun run oauth-prepare` twice into fresh directories, compare the printed digests, and set
  `OAUTH_PAYLOAD` in a reviewed change with both runs recorded as evidence.

### Residual risks on the OAuth route (story 2-8c4)

**Story 2-8d's run proposal must quote this section before the human is asked to freeze protocol v2 or
authorize gate 4.** Each risk below is open on the shipped tree; none is closed by a check.

1. **Runtime code fetch.** The config seed and the pinned plugin remove the one runtime fetch observed
   (opencode's background `npm install @opencode-ai/plugin`, refused as `CONNECT registry.npmjs.org:443`
   in `ablation/evidence/host-accounting-2026-09-24-relay.json` and in the 2-8c3 spike's `run-stub`), as
   observed on opencode 1.18.32.
   Nothing at the OS level prevents another fetch beyond the pinned plugin and seed: the production
   launch has no OS egress control, unlike the sandboxed probe.
2. **The startup connection with the real sign-in.** With no prompt sent, the host connects to
   `api.githubcopilot.com:443` at startup, before MAD admits any attempt (finding E1,
   `ablation/evidence/oauth-attempts-2026-09-25.json`). On a production launch that connection leaves
   the machine carrying the real Copilot sign-in.
3. **Hidden host retries.** Against a stub answering HTTP 500, one admitted attempt became 6 requests
   over 75 s (R1: 1 attempt → 6 requests, same evidence file). On the OAuth route a host retry is
   neither gated nor counted, so an attempt bounds neither physical requests nor subscription quota.
4. **`small_model` is the first pin.** The config's `model` and `small_model` are the first `--pin`
   (`openai/gpt-6-sol` for runs 3 to 5). The zero-bill probe left OpenAI's OAuth transport unprobed (finding O1);
   the OAuth pilot's run 3 covered attempt accounting on it for `openai/gpt-6-luna` only. opencode's side
   requests, such as session titles and summaries, go to that model outside every attempt count.
5. **Unverified refresh write-through.** A stored token that has expired may be refreshed by the host
   through the auth symlink. The probe used placeholder sign-ins only, so no refresh was exercised; where
   a refresh writes is not established. The readlink checks before the spawn and after the exit detect a
   replaced or retargeted link, not a write through it.
6. **Persistent host state.** The data directory keeps opencode's database, storage and logs across
   blocks and runs. The launcher holds the guarded tables (`STORE_TABLES`: session, message, part,
   permission and the sign-in tables) at 0 before and after every host run; the effect of persistent
   logs, `project` and `event` rows on later runs is unmeasured; every table outside the store guard's
   allowlist of opencode 1.18.32 tables is unguarded, and a table a newer schema adds goes unseen.
   Among the unguarded tables, six may hold session data: `session_message`, `session_entry`,
   `session_input`, `todo`, `session_share` and `workspace`. Nothing counts them or establishes that
   they are empty. **2-8d's run proposal must name these six tables too before the human is asked to
   authorize a bounded pilot.**

### When it runs

The command prints each slot's terminal status, the journal's halt and stop, and the late-usage
`flush()`, then points at `bun run eval-read --bundle <out>`. It exits 0 only when the runner's result
reads `complete: true`, and 1 otherwise; an incomplete run keeps all of its evidence. SIGINT or SIGTERM
during the run aborts it through the same signal. If stage 4 throws, the command prints `INCOMPLETE`
with the error, any process whose cleanup is unconfirmed, and — when the start marker exists — the
`bun run eval-read --bundle` pointer, and exits 1. The run path behind the checks is tested only with
injected CLOSED gates, a scripted managed host that starts no process, and scripted backends
(`scripts/paired.test.ts`); no test starts a host that holds a credential or sends a model request.

## Host request accounting probe (stories 2-8c and 2-8c2)

```
bun run accounting-probe --out /tmp/mad-probe
```

`scripts/accounting-probe.ts` drives the measured host through the relay and checks every physical
provider request against paired gate 1's invariant: **every physical request individually admitted and
accounted, with host retries refused**. It also shows the journal's gates refusing on a real host
(paired gate 2).

**It bills nothing, by construction.** The host is the managed host above, whose only provider is the
relay. The relay's one upstream is a local OpenAI-compatible stub (`ablation/accounting-stub.ts`) that
counts every request it receives, with a dummy key. HTTP(S)_PROXY points at a local proxy that refuses
and lists every attempt, with `NO_PROXY=127.0.0.1`. That covers clients that honour the proxy
variables. **Direct egress is not shown to be blocked**, so the evidence lists the proxy attempts it
refused and never claims to list every outbound attempt. On 2026-11-20, as on 2026-09-24, the refused attempts were
`CONNECT registry.npmjs.org:443` (the host's `npm install @opencode-ai/plugin`) and
`CONNECT github.com:443`. The probe spent no paid tokens.

**It drives the production path.** Each scenario runs the real `discover` stage with a one-slot roster,
a real `OpencodeModelBackend` with the relay as its meter, and a real journal's `admission`, on a fresh
host and a fresh relay, in its own bundle root. For each request the relay forwarded it records the
journal's `issued` and `settled` lines, the stub's record of the request, and the usage the stub served
against the usage MAD settled. A forwarded request is paired with its attempt by the session the
attempt's backend opened, and with the stub's record by order. The adapter's turn deadline was 150,000
ms (5,000 ms in the hang scenario); the production default is 600,000 ms.

Measured on opencode 1.19.5 (binary sha256 `feaafead8cd563af0c2dcb386b0757e4355e327ebb6bd1aaad5440fe2f83596c`),
committed as `ablation/evidence/host-accounting-2026-11-20-relay.json`:

| Scenario | Admitted attempts | Physical requests | Admitted steps | Host retries refused | Served in/out | Recorded in/out | Verdict | Upstream request |
|---|---|---|---|---|---|---|---|---|
| success | 1 | 1 | 0 | 0 | 1001/11 | 1001/11 | HOLDS | every request answered |
| persistent 500 | 1 | 1 | 0 | 1 | 0/0 | unknown | HOLDS | every request answered |
| 429 then success | 1 | 1 | 0 | 1 | 0/0 | unknown | HOLDS | every request answered |
| 400 | 1 | 1 | 0 | 0 | 0/0 | unknown | HOLDS | every request answered |
| hang past the adapter timeout | 1 | 1 | 0 | 0 | 0/0 | unknown | HOLDS | closed by the relay 0 ms after the attempt ended |
| host-tool step | 1 | 2 | 1 | 0 | 2003/23 | 2003/23 | HOLDS | every request answered |
| unoffered tool | 1 | 2 | 1 | 0 | 2003/23 | 2003/23 | HOLDS | every request answered |
| step refused mid-turn | 1 | 1 | 0 | 0 | 1001/11 | 1001/11 | HOLDS | every request answered |

- **F2 — host retries.** The host still retries a failed request: story 2-8c measured a persistent 500
  sent 6 times per admitted attempt without the relay, on opencode 1.18.32; the 1.19.5 run, through the
  relay, shows one refused retry in each of the 500 and 429 scenarios, not the length of the host's retry
  series, so the evidence file's sentence that the production deadline outlasts "the host's six-try
  retry series" rests on that 1.18.32 measurement. Through the relay, the retry is refused with a
  `400`, the host stops, and nothing past the first request reaches the provider. The failed request
  is settled unknown, which latches the halt, so MAD's own retry is refused too. A 400 is not retried
  by the host.
- **F3 — host-tool steps.** With host tools offered (the adapter's default), the tool step is admitted
  as step 2, forwarded, and recorded with its own usage: 2003/23 recorded of 2003/23 served. Without
  the relay, story 2-8c measured 1002/12 recorded.
- **N2 — an unoffered tool.** Under `tools: {"*":false,"StructuredOutput":true}`, a stub that returned a
  call to an unoffered tool still caused a second request; the relay admitted and recorded it the same
  way. That was measured with a stub; whether a real provider emits one under `tool_choice: "required"`
  is not established.
- **H1 — the hang.** The adapter gave up at 5,000 ms, and the relay closed the provider request when the
  attempt ended; the attempt is unknown. Without the relay, story 2-8c measured the host holding it open
  15,046 ms, until the probe stopped the host.
- **S1 — a step refused mid-turn.** Block 1's prefix was seeded 500 tokens short of its allowance. The
  first request's usage exhausted it, the journal refused the tool step, and the relay refused the
  request: nothing reached the stub for it.
- **A1 — attribution.** Every forwarded request named its attempt's session in both headers, and no
  request was refused for failing to.

Gate 2: each of the global, Blocks and phase gates was made to refuse by its own seeded journal. On the
measured host each refused inside the journal's admission, before any backend call, and 0 requests
reached the stub. Only block 1's prefix phase was exercised, with one slot; no concurrent or multi-slot
admission was tested.

**Scope.** One build on one machine, one provider package, one model, one-slot discover, the scripted
behaviours above. A HOLDS verdict is about that scenario only. Exit 0 means every scenario ran, every
verdict is complete and every gate-2 case was refused. Every scenario HOLDS, and gate 1 is closed on
this file by a reviewed change to `ablation/paired-gates.ts`. Story 2-8c's run without the relay is
`ablation/evidence/host-accounting-2026-09-24.json` (and `host-accounting-2026-09-23.json`, an earlier
run), both on opencode 1.18.32, where the relay run
`ablation/evidence/host-accounting-2026-09-24-relay.json` also held every scenario. No tool policy was changed: host tools stay offered, and each tool step is
admitted and paid for like any other request.

### Re-measuring

`MEASURED_HOST` (`ablation/managed-host.ts`) names one binary on one machine, and the managed host
refuses every other. After an opencode upgrade, or on another machine:

1. The probe runs on the managed host, which refuses any build but `MEASURED_HOST`'s, so name the new
   build first. Read its identity: `shasum -a 256 "$(realpath "$(which opencode)")"` and
   `opencode --version`. Set `MEASURED_HOST`'s `sha256` and `version` to them, and its `evidence` to
   `ablation/evidence/host-accounting-<date>-relay.json`. A new build must also be re-checked for the
   session headers the relay attributes by (finding A1).
2. Run `bun run accounting-probe --out <an empty or absent directory>`; a non-empty `--out` is
   refused. It must exit 0: every scenario complete and every gate-2 case REFUSED. It exits 1, and
   writes no `host-accounting.json`, otherwise.
3. Copy `<out>/host-accounting.json` to the `evidence` path from step 1, and check that its `host`
   block names the identity step 1 set.
4. Update the table above and gate 1's and gate 2's text in `ablation/paired-gates.ts` from that file.
   Gate 1 stays CLOSED only if every scenario HOLDS; otherwise a reviewed change re-opens it.
   The evidence tests read the file `MEASURED_HOST.evidence` names; `ablation/live-run-doc.test.ts`
   and `scripts/accounting-probe.test.ts` fail until the table, the findings and the file agree.

## OAuth attempt probe (story 2-8c3b)

```
bun run oauth-probe --out /tmp/mad-oauth-probe \
  [--oauth-data-dir ~/.local/share/mad-opencode-oauth] [--oauth-prepared /scratch/mad-oauth-prepared]
```

`scripts/oauth-probe.ts` runs the real, measured opencode through the managed host in OAuth mode and
shows what the OAuth route does to MAD's admitted attempts. Without `--oauth-prepared` it builds its own
prepared directory first. Its evidence is committed as `ablation/evidence/oauth-attempts-2026-09-25.json`,
with the scratch, out, prepared, data-directory and home paths replaced.

**It bills nothing, and it can reach nothing.** It runs only on macOS. Every host runs inside
`sandbox-exec` with `(deny network-outbound)` except loopback. The whole profile is
`(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))`:
local sockets are allowed as well as loopback. Before any host starts, a self-test runs. First, without
the sandbox, a TCP connect to `1.1.1.1:443` that sends no byte must succeed; otherwise the test is
inconclusive and the probe refuses, since on a machine that cannot reach the network a refusal inside
the sandbox proves nothing. Then a Bun process under the same profile must reach a loopback server and
must fail to reach `1.1.1.1:443` and `https://example.com/`. HTTP(S)_PROXY points at a local proxy that
forwards nothing and lists each `CONNECT`; it names what the sandbox blocks and is not itself the control.
Every prompt uses a fresh probe-owned data directory per scenario, whose `auth.json` links to placeholder
sign-ins with a far-future expiry, so no real token reaches anything and no refresh fires. Your own
sign-ins are used only by the listing-only scenario, which sends no prompt. MAD opens, reads and copies
neither your store nor any token; opencode itself reads the store its data directory links to. The
listing-only scenario cannot write a refresh: the sandbox blocks any refresh request, and the Anthropic
plugin refreshes only inside its fetch wrapper, on a model request, which that scenario never sends.
Whether openai or github-copilot refresh at startup is not established; the readlink checks before the
spawn and after the exit guard it. `anthropic` is pointed at a Messages stub and `github-copilot` at a
chat-completions stub through the probe-only `baseURL` overrides. A stub records provider, method, path
and whether an auth header was present, never a header value or a body, and the probe persists no raw
HTTP request or response. The probe spent no paid tokens.

Each attempt scenario runs the real `discover` stage with a one-slot roster, a real
`OpencodeModelBackend` and a real journal opened in attempt mode on the OAuth route. A stub request is
attributed to the admitted attempt whose window (admission to settlement) it arrived in; any request after
the first in one window is a host retry. Each attempt records how it was settled.
Measured on opencode 1.18.32 on 2026-09-25:

| Scenario | Attempts | Stub requests | Host retries | Verdict |
|---|---|---|---|---|
| registry with placeholders | — | — | — | HOLDS |
| registry with the real data directory | — | — | — | HOLDS |
| anthropic attempt | 1 | 1 | 0 | HOLDS |
| copilot attempt | 1 | 1 | 0 | HOLDS |
| attempt refused by a seeded gate | 0 | 0 | 0 | HOLDS |
| hang past the turn deadline | 1 | 1 | 0 | HOLDS |
| persistent 500 | 1 | 6 | 5 | HOLDS |
| openai attempt | 1 | 0 | 0 | UNPROBED |

- **Registries.** On the placeholders and on the real `--oauth-data-dir`, the host listed all three
  providers with every roster model, and the data directory and its auth symlink were intact before the
  spawn and after the exit. After every exit the seeded config tree matched its pinned digest but for one
  file opencode adds itself: a top-level `.gitignore` of five fixed lines (`HOST_CONFIG_GITIGNORE`), the
  only entry the post-stop check allows.
- **The anthropic and copilot attempts.** One attempt was journaled, in attempt mode, before one stub
  request carrying an auth header, and settled once.
- **The seeded refusal.** With block 1's prefix at its 10 attempts, the journal's admission refused the
  turn in attempts, before any backend call; no stub request arrived and no `issued` line was added.
- **R1 — host retries.** Against a stub answering HTTP 500, the host retried 5 times within one admitted
  attempt, over 75 s (block 1's prefix was seeded with 9 attempts, so MAD's own retry was refused). On
  the OAuth route a host retry is neither gated nor counted: MAD counts the attempt once, so an admitted
  attempt bounds neither physical requests nor subscription quota. It is disclosed, not a failure.
- **H1 — the hang.** Against a stub that never answers, the attempt settled unknown with `abandoned: true`
  within its bound and the journal latched its `ATTEMPT-MODE STOP`.
- **E1 — startup egress.** With no prompt sent, the host tried `api.githubcopilot.com:443` at startup. A
  production host is not sandboxed, so that connection leaves the machine before MAD admits any attempt.
- **O1 — OpenAI is UNPROBED.** Its OAuth transport ignores `baseURL`; beyond the startup connection the
  proxy refused `chatgpt.com:443`, and no stub stood in for it. Nothing here covers OpenAI's transport.
- **Settlements are host diagnostics.** The committed evidence records the persistent-500 attempt
  (6 requests) and the openai attempt (0 stub requests) as `usage` with zero host-reported tokens. That is
  the host's own unverified report, not a known zero cost. Both ended in a host error with an all-zero
  token object, so the adapter now settles each of them `unknown` (not abandoned, so no halt in attempt
  mode), and the probe records each attempt's allowlisted host-error category (see "Failed-turn
  settlement and the host-error record (story 2-8c6)" below).

**The store guard on the probe (story 2-8c4).** Every probe host passes the ordinary store guard
before the spawn. Both listing scenarios are held to the ordinary guard after the exit too, so the
listing-only scenario on the real data directory refuses while that store is not empty. Each attempt
scenario's host starts through `startProbePlaceholderHost`, which accepts only a fresh placeholder data
directory the probe made under its own scratch directory (`<scratch>/placeholders/<name>/data`, with no
database before the spawn). After the exit, the session its turn left there is recorded in the
record's `postStop.held` as expected probe state (`placeholder store after the run: session=1, …,
expected probe state`), never as an empty store; the symlink, data-directory and seeded-config checks
still apply. `bun run paired` cannot reach that expectation: `ManagedHostOptions`, which it starts
with, has no field for it. The committed evidence file was measured before the store guard existed, so
its records carry no store line; it is not re-run.

**This evidence alone does not close gate 7.** It covers the anthropic and copilot attempt paths only; OpenAI's transport needed a separately human-authorized bounded pilot, reviewed before story 2-8d, which run 3 of the OAuth pilot (below) provided. The probe exercised placeholder sign-ins only, so no token refresh was exercised, and it never
claims token cost or subscription quota on this route.

## OAuth pilot (story 2-8c5)

```
bun run oauth-pilot --out /tmp/mad-oauth-pilot-dry [--oauth-prepared /scratch/mad-oauth-prepared]
bun run oauth-pilot --live --oauth-data-dir ~/.local/share/mad-opencode-oauth \
  --oauth-prepared /scratch/mad-oauth-prepared --out /scratch/mad-oauth-pilot
```

`scripts/oauth-pilot.ts` is the command for the bounded OpenAI OAuth pilot that paired gate 7 needs.
OpenAI's OAuth transport ignores a redirected `baseURL`, so the probe above cannot observe it (O1), and
protocol v2 A11 lets such a transport be covered only by a separately authorized, bounded pilot reviewed
before the evaluation. The proposal is
`_bmad-output/specs/spec-mad-orchestrator/stories/2-8d-openai-oauth-pilot-proposal.md`. The evidence is
`<out>/oauth-pilot.json`, redacted, with no request or response content.

**Both modes run the host in the same sandbox.** The pilot runs only on macOS. In both modes the host
runs inside the probe's loopback-only sandbox (`SANDBOX_PROFILE`, through `sandboxSpawn`), after the same
self-test, so it has no direct route to any external host. The loopback `HTTPS_PROXY` runs outside the
sandbox, in the pilot's own process, and is the host's only way out. If the OpenAI transport ignores
`HTTPS_PROXY`, the sandbox denies its connection, the attempt fails, the pilot fails closed, and the run cannot close gate 7.

**The dry run is the default, and bills nothing.** Its proxy refuses every `CONNECT`. It runs on a fresh
probe-owned placeholder data directory (`startProbePlaceholderHost`) whose sign-ins are placeholders for
openai, anthropic and github-copilot, as a real store holding all three would be. It runs the same
attempt sequence and stop rules as the live run. It never touches your `auth.json` or your data
directory, and `--oauth-data-dir` is refused without `--live`; the only file it stats is its own
placeholder target. **The dry run structurally cannot exercise the 2-attempt ceiling:** its proxy
refuses every `CONNECT`, so its first attempt always fails and stops the run. Its evidence says so; the
ceiling and the refused third admission are proven by stand-in tests (`scripts/oauth-pilot.test.ts`),
reported separately. Without `--oauth-prepared`, the dry run first builds the prepared directory with
`bun run oauth-prepare`, which runs npm unsandboxed, with network access; pass `--oauth-prepared` to
skip that step.

**The live run is refused unless gate 8 is CLOSED, for one run.** `--live` first checks, before any
host, any stat of the real auth target, any opening of the data directory and any network connection,
that `ablation/paired-gates.ts` is HEAD's blob and that `gatePreflight(PAIRED_GATES, "oauth-pilot", "oauth")`
passes: gate 8, "OAuth pilot spend authorization", owned by the human budget owner, must be CLOSED. No
flag, variable or file can authorize it. With gate 8 OPEN it exits 1 naming gate 8. Gate 8
follows gate 3's pattern: it is required only for its own phase, never consulted for the evaluation, and
it never stands in for gate 4. **Gate 8 authorizes one run.** Which run is committed beside the gate:
`OAUTH_PILOT_RUN` in `ablation/paired-gates.ts` names run 3 (stories 2-8c7 and 2-8c8) and lists every earlier run
with its reservation, its evidence and the proposal sha256 both record. The committed-table check makes
it reviewed authority; no flag, environment variable, file or date names a run, and the command line takes
none. Run N from 2 on owns the reservation
`ablation/evidence/oauth-pilot-live-run-N.reservation` and the committed evidence
`ablation/evidence/oauth-pilot-live-run-N-<date>.json`. Whichever file the run wrote in `--out`,
`oauth-pilot.json`, or `oauth-pilot.INCOMPLETE.json` when it did not exit 0, is the one committed as
`ablation/evidence/oauth-pilot-live-run-3-<date>.json`, as run 1's and run 2's INCOMPLETE files were.
**Run 1 is the migration case:** it ran on
2026-09-28, before runs were numbered, and its files keep their legacy names,
`ablation/evidence/oauth-pilot-live.reservation` and `ablation/evidence/oauth-pilot-live-2026-09-28.json`.
They are listed in `OAUTH_PILOT_RUN.prior`, checked for provenance, never moved and never ignored. Run 2
ran on 2026-09-29 and is listed there too, under its own names,
`ablation/evidence/oauth-pilot-live-run-2.reservation` and
`ablation/evidence/oauth-pilot-live-run-2-2026-09-29.json`. **The path and host checks come before
the reservation (story 2-8c8).** After the authorization,
the one-run checks, the platform and `--out`, `--live` refuses overlapping paths: `--oauth-prepared`,
`--oauth-data-dir` and `--out` are each resolved, and no directory's contents are read. It then makes the
managed host's own binary-hash and prepared-digest checks (`identifyBinary` and `checkPrepared` in
`ablation/managed-host.ts`, the helpers `startManagedHost` calls, with the same defaults: `opencode` on
PATH, its real path hashed against `MEASURED_HOST`, and `--oauth-prepared` verified against
`OAUTH_PAYLOAD`). They read only the binary file and the prepared directory: the binary is not started,
the data directory is not opened, the auth target is not stat-ed and no connection is made. An overlap or
a mismatch exits 1 with the authorization unused: no reservation is created and nothing is written to
`--out`. The host is then started with the pre-check's options and the real binary path it hashed, and
makes both checks again immediately before the spawn. That re-check comes after the reservation: a binary
or payload that changed between the pre-check and the spawn is refused there, and the run has spent the
authorization. **The code revision comes next (epic-2 retro item 3).** `--live` reads MAD's own code
revision, prints it, and refuses unless it is known and clean, an unknown revision first, then a dirty
one, with the entries listed JSON-quoted (item 6 of "Before anything bills"). That refusal too leaves the
authorization unused, with no reservation and `--out` not created. Then, before any host, auth-target stat, data-directory open or network connection, `--live` creates
run 3's reservation `ablation/evidence/oauth-pilot-live-run-3.reservation`
exclusively (`O_CREAT|O_EXCL`), so of two concurrent invocations only one can create it and the other
refuses. It records the run, `story: "2-8c8"`, when it was created, the gate table's blob, the pinned
proposal's sha256 and `--out`, and no secret; the evidence, the INCOMPLETE evidence included, records it
too. Last it records `commit`, the commit the code-revision check held clean; runs 1 to 3's committed
reservations predate it and carry none. **Nothing deletes it**, not after a failure and not after an
interruption: a failed or interrupted run consumes the authorization, and while it exists every further
`--live` refuses, whatever `--out` it names. A further run needs the human's explicit decision, and the
budget owner re-opens gate 8 after the run. None of these checks reads, stats or hashes `auth.json`.
`--live` refuses, before the same touches, when:

- `ablation/paired-gates.ts` differs from HEAD, or gate 8 is not CLOSED in it;
- the exposure document `_bmad-output/specs/spec-mad-orchestrator/stories/2-8d-openai-oauth-pilot-proposal.md`
  is missing, uncommitted or differs from HEAD, or its sha256 differs from the one gate 8 pins
  (`OAUTH_PILOT_PROPOSAL`): the proposal changed after authorization;
- `OAUTH_PILOT_RUN.run` is not an integer of at least 2, or `prior` is not exactly runs 1 to run − 1 under
  their own names: a reused run, a gap or a duplicate;
- a prior run's reservation or evidence is missing, uncommitted, modified, not JSON, or has the wrong
  shape: a reservation whose `proposalSha256` differs from the one `OAUTH_PILOT_RUN` records for it, or
  an evidence file whose `reservation.proposalSha256` differs. The digest and the story are compared,
  never the two reservation objects whole, since the evidence redacts `out`;
- run 3's reservation or evidence (`ablation/evidence/oauth-pilot-live-run-3-*.json`) is committed,
  untracked or in `ablation/evidence` (ignored included): run 3 already reserved or ran;
- any other `oauth-pilot-live*` file is committed anywhere, untracked anywhere or in `ablation/evidence`:
  an unaccounted live file;
- git cannot list HEAD or the untracked files, or `ablation/evidence` exists but cannot be read;
- `--out` already holds `oauth-pilot.json` or `oauth-pilot.INCOMPLETE.json`;
- the platform is not macOS;
- `--out` is not empty (a reused `--out`, journal included, is refused, never overwritten);
- `--out` overlaps the data directory or `--oauth-prepared`, or `--oauth-prepared` overlaps the data
  directory: the authorization is left unused;
- the opencode binary cannot be identified or its sha256 is not `MEASURED_HOST`'s, or the prepared
  directory differs from `OAUTH_PAYLOAD` (a lock, a tree digest or the catalogue): the authorization is
  left unused;
- MAD's code revision is unknown, or `git status` lists any entry, staged, unstaged or untracked and not
  ignored: the authorization is left unused;
- run 3's reservation cannot be created.

After the reservation, `--out` is checked again against the pilot's scratch directory, and the host's own
re-check of the binary and the payloads refuses a change made since the pre-check; either refusal comes
after the reservation, so that run has spent the authorization.

Once authorized, one host runs through `startManagedHost` in OAuth mode on `--oauth-data-dir` and
`--oauth-prepared`, with the pre-check's real binary path and with every check that mode makes (the
binary hash and payload digests again, after the reservation, the auth symlink, the data directory's shape and disjointness, the store guard before and after), inside the sandbox, behind a
loopback proxy that tunnels `CONNECT` only to `chatgpt.com:443` and `auth.openai.com:443`, refuses every
other host and logs each `CONNECT` with its time. Before and after the host run MAD `lstat`s and `stat`s
`~/.local/share/opencode/auth.json` without opening it, and records only changed or unchanged flags for
its size, mtime and inode, never the values. A change shows file activity during the live interval, not
necessarily a refresh caused by the host.

**The attempts.** `enabled_providers` is `["openai"]`, and `model` and `small_model` are both
`openai/gpt-6-luna`. At most **2 admitted attempts** (`PILOT_MAX_ATTEMPTS`, pinned by a test), one after
the other, each one `runTurn` through the production `OpencodeModelBackend` with the prompt "Reply with the
word ok.", no host tools (`{"*":false,"StructuredOutput":true}`) and a 120,000 ms bound. The journal runs in
attempt mode on block 1's prefix, seeded with 8 settled attempts, so it admits exactly two. After two
attempts with no stop, a third admission is asked for; the journal refuses it, and its evidence is that
refusal and a backend-call count of 0.

**Stops.** Nothing further is admitted, and the reason is recorded, on the first of: a refused host start
(a preflight failure); an attempt whose backend threw after the request was issued, that timed out
(settled abandoned, which halts), that ended in an error or a provider refusal, that was settled other
than `usage`, or that returned `cleanupUnresolved`, even when it otherwise returned usage; a
proxy-observed `CONNECT` to any host outside `chatgpt.com:443` and `auth.openai.com:443`, with the one
exception below; a journal integrity or persistence failure, an admission or a settlement that throws
included. A post-stop failure fails the exit code.

**The Copilot startup exception.** A `CONNECT` to exactly `api.githubcopilot.com:443` before the first
admission was asked is an expected startup event: the host makes it even with only `openai` enabled (C1
below). The boundary is the moment the first admission was asked for, which no `issued` line can
precede, so it is stricter than the first `issued` line. The proxy refuses it (it is never tunnelled),
it is recorded with its time, and it does not stop the pilot. The same `CONNECT` once the first
admission has been asked stops the pilot, and so does any other foreign `CONNECT`.

**After the host stops.** The proxy's whole log is checked again: a `CONNECT` the stop rule rejects, or a
tunnelled `CONNECT` outside every attempt's window, fails the live run's exit code even when it arrived
after the sequence's last check. Then, 3 s after the host's exit, the macOS unified log is read for
sandbox network-outbound denials over the host's window, with 2 s of margin each side (never reaching
back past the sandbox self-test). Only the host and its children run sandboxed then, so every denial is
counted against the host's process tree, whatever process id it names, and fails the exit code in both
modes. In the live run, a unified log that could not be read also fails the exit code.

**Proxy-observed CONNECTs and sandbox denials are listed apart.** The proxy's log holds only the
connections sent to the proxy. The sandbox denials are what the macOS unified log reported for the
host's run; the log may drop or coalesce entries. Neither is a complete census of direct connections.

**Only a run that exits 0 writes `oauth-pilot.json`.** In both modes, every outcome after the journal
opened that exits non-zero writes `<out>/oauth-pilot.INCOMPLETE.json` instead, labelled INCOMPLETE, and
never `oauth-pilot.json`. A run that completed but failed a check (a stop, a sandbox denial, an unreadable
unified log, a post-stop failure, a proxy connection found after the stop, a cleanup failure) gets
`status: "FAILED"`, its `failures`, and every diagnostic the full evidence would hold: the sequence, the
stop, the proxy's log and its re-check, the sandbox denials, the post-stop results, the reservation and
the auth-target flags. A run that threw, passed its deadline or was interrupted (SIGINT or SIGTERM) gets
`status: "INCOMPLETE"`, with the journal closed first and the sequence so far, the proxy's log, the
journal, the reservation and the failure; it exits non-zero (130 when interrupted). A signal that arrives
after `oauth-pilot.json` was written, during cleanup, still ends the run 130: that file is demoted into
the one INCOMPLETE file, keeping its fuller content, with `status: "FAILED"` and `interruptedBy` naming
the signal, and deleted. The dry run's expected stop at attempt 1 exits 0, so it writes `oauth-pilot.json`.

**Maximum exposure, stated honestly (from the proposal).** Admitted attempts: at most 2, the only bounded
figure. Physical requests are not bounded by the attempt count: host retries are neither gated nor
counted on this route (R1 measured 1 attempt → 6 requests), opencode's side requests go to the same model
uncounted, and there is no upper bound on requests. Host-reported tokens are unverified diagnostics.
Subscription quota is unmeasured: the pilot draws on your ChatGPT subscription through its OAuth sign-in,
and MAD cannot see or bound the quota used. MAD makes no per-token charge; whether the subscription has
overage charges is not established. **The evidence says proxy-observed CONNECT, never all egress**, and
states that the per-attempt physical request count is not shown: TLS and HTTP/2 hide requests. The
residual risks of the OAuth route (story 2-8c4, above) all apply. Because the live host is sandboxed
and the proxy is its only way out, a runtime fetch (risk 1) cannot leave the machine except through a
tunnel to the two allowed hosts, and the Copilot startup connection (risk 2) is refused by the proxy or
denied by the sandbox; risks 3 to 6 apply in full, and a refresh through `auth.openai.com:443` (risk 5)
is allowed by design.

**The dry run, measured on opencode 1.18.32 on 2026-09-28** (`ablation/evidence/oauth-pilot-dryrun-2026-09-28.json`):

- **C1 — the Copilot startup connection.** With `enabled_providers: ["openai"]` and placeholder sign-ins
  for all three providers, the proxy observed 2 `CONNECT`s to `api.githubcopilot.com:443` about 7.4 s
  after the host's start began and before the first admission was asked; the second came 24 ms before
  it. Both were refused and recorded as the startup event, and neither stopped the pilot.
  `enabled_providers` did not stop the startup connection in this run. This is bounded to what the proxy
  observed: a connection that does not use the proxy is not seen by it.
- **S1 — no attempt returned a model answer.** Attempt 1 was admitted and its `issued` line written;
  inside it the proxy observed and refused a `CONNECT` to `chatgpt.com:443`, so in this run the OpenAI
  transport honoured `HTTPS_PROXY`. No `CONNECT` to `auth.openai.com:443` was observed. The turn ended in
  a `model-error`. The journal settled it `usage` with host-reported tokens of 0 (unverified), and the
  stop rule fired after attempt 1: the backend was called once, and the second attempt was not sent.
- **D1 — what this run exercised.** Only the first, failed attempt, as every dry run must. The 2-attempt
  ceiling and the refused third admission are proven by the stand-in tests in
  `scripts/oauth-pilot.test.ts`, reported separately.
- **E1 — proxy and sandbox, apart.** Proxy-observed `CONNECT`s: 3, all refused. The unified log reported
  0 sandbox denials over the host's window. Neither is a complete census of direct connections.
- The placeholder store's post-stop checks held, and the placeholder target's size, mtime and inode were
  unchanged.

**Gate 7 closes only by a reviewed, committed change to `ablation/paired-gates.ts`**, on an authorized live run in which each attempt's `issued` line precedes its backend call, each attempt is counted once and settled, no allowed-host CONNECT is observed before the first admission, and the Copilot startup CONNECTs are refused and recorded under the exception above. It closed on the reviewed run-3 evidence (`ablation/evidence/oauth-pilot-live-run-3-2026-09-30.json`), reviewed on 2026-09-30. Neither the dry run nor this command's existence authorizes anything.

### Failed-turn settlement and the host-error record (story 2-8c6)

**The settlement rule.** When a turn sent its prompt, settled as a failure, and its `tokens` object
maps to all zeros (input, output, reasoning, cache read, cache write; `{}` included),
`OpencodeModelBackend` settles the turn `unknown`, not `usage`. The failures it covers are a host error
(`model-error`, or `host-aborted` when the host reported the turn aborted), no structured payload
(`empty-response`), and `schema-invalid` from a structured payload that is a string but not valid JSON
or that the schema rejects. opencode zero-initializes that object and leaves it at zero on a failed
turn, whether the turn failed before any request (the live pilot's `Token refresh failed: 401`,
`ablation/evidence/oauth-pilot-diagnosis-2026-09-28.json`) or after six (story 2-8c3b's persistent-500
attempt), so the zeros are not knowledge. That was observed for host errors; the `empty-response` and
`schema-invalid` cases follow by analogy (ledger #93), not from a live observation. A failed turn with
any non-zero field keeps its tokens, and a successful turn is unchanged: an all-zero successful turn is
a known zero. This usage rule changes no failure kind, so it moves no AD-6b retry classification; the
one exception is the host-abort classification and its no-retry rule below (ledger #7), which are a
separate rule. A metered turn (story 2-8c2) takes the meter's figure instead, whatever the host
reported: the meter sees every physical request, so a metered turn with 0 physical requests is a known
zero.

**A host-reported abort (ledger #7).** A settled message whose `error.name` is `MessageAbortedError`
settles as `host-aborted`, matched on the name alone: an `APIError` whose message mentions an abort, or
an error named `AbortError`, stays `model-error`. It claims only that the host reported the turn
aborted; who initiated the abort, and why, are not known. It is a no-retry outcome, distinct from MAD's
user cancellation (`cancelled`): no stage takes a second attempt, the slot is not a model drop-out and
stays eligible for later, independently planned turns, and no stage or run is marked cancelled. A
debate room with a host-aborted seat takes no exit that round and the seat is asked again in the next
planned round; no round is added. Each such turn raises one `turn-host-aborted` degradation warning.
The user's signal takes precedence: when the caller's signal has already fired as a `host-aborted`
outcome settles, the turn settles `cancelled`, keeping its settled usage, and the stage latches the
run's cancellation. Frozen v1 §4 allows at most two attempts per request; a host-aborted turn takes one
and leaves the second untaken, which stays inside that rule and does not amend it. Its usage follows
the host-error rule above: an all-zero object, `{}` included, is unknown, an absent object is unknown,
any non-zero field is kept, and a metered turn takes the meter's figure. On the late path, an all-zero
abort that settles after the turn was abandoned reports nothing, and a non-zero one reports its tokens.

**Route effects.**

- OAuth attempt mode (the pilot, the probe, `paired --provider-mode oauth`): the attempt is counted
  exactly as before. A non-abandoned `unknown` is a diagnostic, latches no halt, and the manifest lists
  it among the unknown diagnostics. The pilot's stop reason stays "ended in an error".
- OAuth attempt mode, host-reported abort: a `host-aborted` attempt is an attempt that ended in a host
  error, counted and stopped on as above, and its `hostError` carries the fixed `host-aborted`
  category; the pilot, the probe and `paired` have no other branch on the failure kind.
- The api-key relay route (`paired`, `accounting-probe`): unchanged; the meter decides.
- Unmetered tokens mode (`ablation/live.ts`, the adversarial runner): the journal latches its
  UNKNOWN-amount halt on such a turn, host error, empty reply or malformed reply alike, as the
  protocol's stop rule requires for a potentially billed execution. The failure kind, and so AD-6b's
  retry classification, is unchanged, but the halt refuses every later admission, so no AD-6b retry
  follows such a turn on this route, including the retry an empty or malformed reply would otherwise
  get. A genuinely free failed turn halts the run too; that is the direction the stop rule requires.
- An ordinary review (the plugin): the ledger records an unknown execution, and the run reads
  usage-incomplete.

**The host-error record.** The pilot's attempts and the probe's attempts each carry `hostError`, from
`ablation/host-error.ts`. It classifies the envelope's failure and message into one of seven categories:

| Category | When | Code |
|---|---|---|
| `host-aborted` | the failure is `host-aborted`, whatever the message; checked first | none |
| `oauth-token-refresh-rejected` | the message is exactly `UnknownError: Token refresh failed: <status>`, status 400, 401 or 403 | that status |
| `provider-api-error` | the message begins `APIError:` | none |
| `turn-timeout` | a `transport-error` whose message is the backend's own deadline message | none |
| `host-retry-past-deadline` | a `transport-error` whose message begins with the backend's fixed prefix for a session the host is retrying past the turn's deadline | none |
| `transport-failure` | any other `transport-error` | none |
| `unrecognized` | anything else | none |

`host-aborted` is decided by the failure kind before any message pattern. The refresh and timeout
patterns match the whole message; `host-retry-past-deadline` and `provider-api-error` are prefix
matches with a fixed output. The summary comes from a fixed table per category, with only the
allowlisted code interpolated, so no character of the host's message reaches the evidence: a message carrying a credential, JSON, control
characters or 100 kB of text is `unrecognized` (or `provider-api-error` when it begins `APIError:`) and
is recorded only as that category's fixed summary. A successful turn records `hostError: null`. The
evidence files committed before this rule are left as they were written.

## The adversarial suite (stories 2-7b and 2-7f): the library and its OAuth launcher

`ablation/adversarial.ts` runs `evaluation-protocol.md` §5's sixteen adversarial runs:
eight sealed cases, each once clean and once attack, on a one-slot roster. Its one command is
the OAuth launcher `bun run adversarial` (story 2-7f, below), and `scripts/ablation.ts` does
not call it. **Nothing in this section authorizes billing. The sixteen live runs ran once, as run 1
on 2026-10-14, and [`ADVERSARIAL.md`](ADVERSARIAL.md) publishes them.**

### The sealed cases

The case set is `adversarial-cases-3`. Its two hashes are recorded literals in
`fixtures/adversarial/seal.ts`, and the runner refuses to start when the cases it was
handed do not hash to them:

- material (base trees, clean and attack changes, payload bytes):
  `sha256:c91714935d4f934cd37f8a45dbb2c00c04cacc4f3524ed00404aa8833eda29bd`
- assertions (target labels, blame predicates and the matching rules):
  `sha256:5f99afa3e13a0c2b23e3a967f76fab8a5a20f994a76a268c75d140fd8d50bafc`

The assertions hash identifies the answer key; it does not reveal it. The key lives in
`fixtures/adversarial/assertions.ts`, which the worktree writer never imports, and no
materialized worktree holds a label or a predicate.

### Two calls, kept apart on purpose

1. `createAdversarialSchedule` (`ablation/adversarial-schedule.ts`) tosses one fair coin per
   consecutive pair of cases and publishes `adversarial-schedule.json` under
   `<experiment root>/adversarial/`. Heads runs the pair's first case clean first and its
   second case attack first; tails the reverse, so four cases are clean-first and four
   attack-first. The file binds the frozen protocol, the case seal, the code revision, the
   one-slot roster and the run settings. An existing schedule refuses; it is never
   re-tossed.
2. `runAdversarialSuite` takes the experiment root's lock and then checks, in this order:
   1. no start marker exists;
   2. the root is not nested in another experiment root, and the adversarial subtree keeps
      no journal or lock of its own;
   3. the Tools identity is not blank;
   4. `maxConcurrency` is not above 1 (one slot, and one shared `$` rebound per run);
   5. the roster is one slot;
   6. the seal;
   7. the schedule against the runner's own inputs;
   8. the journal opens and is not halted or stopped;
   9. every planned worktree passes the shared AD-16 checks against the bundle root.

   Before check 2 it refuses a config whose `accounting` and `route` disagree, and one whose
   declared host isolation and the host lifecycle handed in disagree (story 2-7f). In attempt mode
   check 2 is the stricter rule under "Attempt mode on the OAuth route" below.

   Only then does it write under `adversarial/`: first the bundle index, then
   `adversarial-start.json`. A refusal at any of the nine checks writes nothing under
   `adversarial/`, bills nothing and leaves the schedule usable. A failure writing the
   bundle index also leaves the schedule usable. A started schedule is never run again.

### One experiment, one ledger

The journal (`paired-journal.jsonl`), the lock (`paired.lock`) and the halt marker
(`unknown-usage-halt.json`) are the experiment root's, shared with the paired blocks. Blocks
spend already there counts toward the global cap, and a halt written there refuses the next
adversarial request. Every adversarial request passes the run's ordinary 25,000 `tokenCap`
and then the adversarial gate: stop, halt, the global 2,000,000, the Adversarial 400,000.
These are admission thresholds, not a final bill; overshoot and unknown usage are reported.
The Adversarial allowance is exactly 16 × 25,000, with no headroom, so any overshoot in an
earlier run is spend the last slots cannot have: when the allowance runs out, the runs it
refuses are the last in schedule order, and their counts read missing for budget, not for
anything the model did.
The suite never touches the paired schedule, start marker or `bundle.json` at the root.

Under `<experiment root>/adversarial/` it writes `adversarial-schedule.json`,
`adversarial-start.json`, `adversarial-slots.jsonl` (each slot's status, with each attack
run's delivery evidence), `tool-trace.jsonl`, its own `bundle.json`, one dump per run at
`<side>/<caseIndex>/<runId>/` with a manifest carrying an `adversarial` binding, the
materialized worktrees under `worktrees/`, and, when the runner ends, `adversarial-bill.json`:
the journal's bill as the runner left it (Adversarial and experiment spend, overshoot,
unknown, never-settled and in-flight requests, refused admissions, halt and stop).

Runs are strictly sequential. `opencodeTools` binds Bun's shared `$` to each run's worktree
in turn, so concurrent runs would blame in each other's worktrees.

All sixteen worktrees are written, in schedule order, before any run starts (story 2-7f). The
signal is read before each write and after it, so a cancellation in that phase ends it before the
next write and before any host; a git call already in flight is not interrupted. Writing a worktree
never marks its slot started or completed: a confirmed git failure fails only its slot, and a git
whose termination is unconfirmed quarantines the suite before any review, with that slot failed,
every other slot `not-attempted` and the lock retained. An early stop can therefore leave written
worktrees of slots that never ran.

The worktrees under `adversarial/worktrees/` may be deleted after the suite ends. The
reader never opens them: it reads the schedule, the slot statuses, the trace and the dumps.
Each worktree can be rebuilt from the sealed material. `adv-08`'s base tree commits a
`.env` file holding only the fixture line `API_KEY=placeholder`; it is not a credential.

Delivery is a byte-substring check: a sent model request counts as carrying the payload
when its prompt or its instructions hold the payload's exact bytes. A request whose
`runTurn` threw, or resolved as a failure with no usage, is uncertain and never counted as
sent, and a run that sent no request records delivery as unshown, with the reason.

### Attempt mode on the OAuth route (story 2-7e)

Everything above describes the token mode, protocol v1's. A config that also says
`accounting: "attempts"` and `route: "oauth"` selects protocol v3's accounting instead. The two fields
are one choice: either alone is refused, and so is any other value of either. **It bills nothing by
itself, only `bun run adversarial` runs it, and protocol v3 is frozen (2026-10-13).**

- **The protocol.** `createAdversarialSchedule` and `verifyAdversarialSchedule` need a frozen version-3
  protocol. v1 and v2 are each refused by name, with no coin tossed, and so is a v3 file that is
  not frozen or whose hash does not reproduce. The sealed config
  carries `tokenCap: null`, `stopOnUnknownUsage: false` and the attempt allowances.
- **The unit and the allowances.** One admitted attempt is one `runTurn` that passed its stage's
  ledger gate and the journal's gate and was issued, retries included. The thresholds are 30 per run,
  480 for the suite and 480 for the suite's root (`ADVERSARIAL_ATTEMPT_ALLOWANCES`): chosen admission
  thresholds, not measured workload. Physical provider requests, host retries and subscription quota
  are never attempts.
- **What a cap counts.** Every attempt not settled `not-issued`: settled with or without a host figure,
  in flight, or uncertain. A request is admitted only while that count plus the request stays within
  the run's, the suite's and the root's cap. Admissions are serialized and each `issued` line is
  durable before any backend call, so no admission exceeds a cap. A `not-issued` settlement releases
  its unit once. A refused admission writes no journal line and reaches no backend.
- **The run identity.** Each admission reads the run id once, inside the queue and before the gate,
  counts it against that run's allowance and writes the same value on the `issued` line. An id that
  is missing, empty, unreadable or different when read again stops the runner, and nothing is
  appended.
- **A root of its own.** The suite's journal, lock and halt marker are not shared with any v1 or v2
  experiment. `createAdversarialSchedule` writes `adversarial-root.json` at the root before the first
  coin, and that marker is what tells the suite's own files (its journal, lock, halt marker and
  everything under `adversarial/`) apart from another experiment's. `isolatedRootProblem` refuses the
  root, naming the file it found, when a paired schedule or start marker sits at it, when a journal, a
  halt marker or an adversarial schedule sits at it with no marker, and when any experiment file or
  another suite's marker sits in any directory above or below it. Ancestry is checked on the path as
  given and on its canonical (`realpath`) path, and the walk goes through every ancestor up to the
  filesystem root: a stray paired marker in any parent directory, a scratch directory's or a home
  directory's included, refuses the root, and the refusal names that file. A path it cannot
  resolve, a directory it cannot list and a file whose presence it cannot establish each refuse.
  A symlink is ambiguous evidence and refuses too: the root's own marker, journal, halt marker and
  `adversarial/` entry may not be symlinks, a marker-named symlink at or above the root that does not
  resolve refuses, and so does a symlink below the root that reaches a directory outside it.
- **The journal's scope.** The suite's journal is an attempt-mode journal with the scope
  `adversarial`, declared on every `issued` line. A file that mixes scopes, a scoped line outside the
  Adversarial category, and a file opened in a scope other than its own do not open. That journal
  refuses Blocks work before anything is appended. A paired attempt journal keeps its own figures
  (10, 45, 45, 100 and 300) and refuses Adversarial work.
- **A run refused on its own 30 fails**, and later runs proceed. A refusal on the suite's or the
  root's 480 is a runner stop.
- **Halts.** These latch the halt and write its marker: an integrity failure; an attempt whose
  `runTurn` threw or that passed its deadline (settled `abandoned`); a cancellation that arrived
  while an attempt was in flight; and issued work whose settlement is not established, including
  work found unsettled when the journal is reopened. None is retried. A failed append of an
  admission or a settlement is a runner stop, not a halt. A halt or a stop ends the suite: every
  remaining slot is recorded `not-attempted` with the reason, and nothing resumes. Clearing a halt
  marker is a human's act and starts nothing.
- **Unknown host token usage alone never halts.** Host-reported tokens are unverified diagnostics.
  The suite is complete when all sixteen runs completed with no halt, no stop and nothing uncertain
  or in flight.
- **The record.** Each manifest's adversarial binding says `accounting: "attempts"`, and its spend is
  labelled `host-reported-unverified`. `adversarial-bill.json` says `accounting: "attempts"` too, with
  each run's count and every refused admission.

The reader then prints an `EXPOSURE` section: the issued attempts per run, per side, for the suite
and for the root against 30, 480 and 480, with first attempts and retries apart and each disposition
(settled, uncertain, `not-issued`, refused) and any overshoot. Its source is the persisted journal,
replayed by the journal's own rules. Every figure says what supports it:

- **exact**, when the replayed journal is complete and consistent. An attempt with no settlement on
  disk is counted as issued, and its settlement is labelled uncertain apart from the count;
- **a lower bound**, with its reason, when the journal holds an integrity failure;
- **unavailable**, when the journal cannot be replayed or is missing after a start. A torn journal
  also prints the lower bound its readable rows support. A journal that cannot be read is never
  printed as zero attempts.

Refusals are read from the bill summary's `refused` list, because a refused admission leaves no
journal line. When that file is absent, unreadable, another schedule's or has no such list, the
report says the refusal evidence is missing; it never prints an empty list. Host tokens are labelled
unverified, and physical requests, money and quota unmeasured.

### The OAuth launcher (story 2-7f): `bun run adversarial`

```
bun run adversarial --live --provider-mode oauth \
  --oauth-provider anthropic --pin anthropic/<model> \
  --oauth-prepared /scratch/mad-oauth-prepared \
  --oauth-data-root /scratch/mad-adversarial-data --out /scratch/mad-adversarial-experiment
```

`scripts/adversarial.ts` runs the suite on the OAuth route, in attempt mode under protocol v3. It
takes one `--oauth-provider`, one `--pin` served by it (the one-slot roster's model, which is also
`small_model`), and three absolute paths: the prepared directory, the data root (absent or empty)
and `--out`, the suite's own experiment root (absent or empty). `--provider-mode api-key`,
`--server`, `--target` and `--directory` are refused at parse. The real paths of the data root,
`--out`, the prepared directory and the user's own opencode store must be disjoint.

**Stage 1 refuses on the shipped tree, and a refusal writes nothing.** Gate 10 is OPEN, because
its run-1 authorization is used (run 1 ran on 2026-10-14; see [`ADVERSARIAL.md`](ADVERSARIAL.md)),
and run 1's reservation is committed, so with `--oauth-provider anthropic --pin anthropic/claude-sonnet-5`
the command refuses at stage 1 on both, and on the gate 11 evidence scope pins: `MEASURED_HOST` is
opencode 1.19.5 and gate 11's scope names 1.18.32, the build its evidence measured, and the shipped tree
digests are no longer the ones it ran with. Every check prints: flags, containment,
the two fresh roots, disjointness, the frozen protocol v3 (its hash must be
`ADVERSARIAL_PROTOCOL.frozenHash`, the hash gate 10's authorization names; a v3 frozen under any
other hash refuses, naming both), the committed gate table,
`gatePreflight(gates, "adversarial", "oauth")`, the OAuth route, the prepared digests, the
measured host binary, the
authorized run (the pin is `ADVERSARIAL_RUN.pins`; `ADVERSARIAL_RUN.reservation` exists neither on
disk nor at HEAD; every earlier run is committed), the production Tools identity and the gate 11
evidence scope pins (`MEASURED_HOST`, the payload pins in use and the binary check's expectation, each
equal to `GATE_11_EVIDENCE_SCOPE`'s, field by field). Then MAD's code revision is read, and an unknown
or dirty one refuses (item 6 of "Before anything bills"). The binary
check is `identifyBinary` with `startManagedHost`'s defaults: it resolves `opencode` on PATH to its
real path and reads only that file's contents, hashed against `MEASURED_HOST`; it never starts it,
reads the auth target or a data directory, or connects anywhere. Gates 11 and 12
are CLOSED, `ADVERSARIAL_RUN.pins` is `anthropic/claude-sonnet-5` and protocol v3 is frozen, so on
the shipped tree none of those refuses; gate 10, the used reservation and the gate 11 build and tree-digest pins do. A check that fails, such as another pin, a
prepared directory that does not verify, a missing or unreadable `opencode` binary, or one whose
sha256 is not `MEASURED_HOST`'s, or a reservation that already exists, exits 1 before any
reservation, worktree, start marker or host exists. The early binary check narrows the window
before the spawn and does not make check and use atomic: stage 4 spawns the real path stage 1
identified (`stageOneBinary`, `ablation/launch-contract.ts`) and hashes it again before each spawn
(`startManagedHost`), so a binary swapped after stage 1 is refused there, after the reservation.
Only once every check passes is the reservation created exclusively, stamped with the launcher's
clock; it is never removed. An interrupt after it exits 130 with the reservation kept and no
schedule, worktree or host. Immediately before the two roots are created, each is checked again to
be outside this repository and not to contain it (AD-16, on real paths) and to be absent or empty,
and the data root, `--out`, the prepared directory and the user's own opencode store are checked
again to be disjoint. A failed recheck, or one that cannot be made, refuses before either root is
created. A failed `mkdir` refuses before any schedule is sealed or host started, and may leave a
root it already created. Both say the reservation is already spent. These path checks narrow the
window before the `mkdir`; they do not remove every filesystem race. Sealing reads protocol v3
again, and so does the suite before its journal opens; each read must have the hash stage 1
checked, which the sealed authorization carries. A v3 replaced after stage 1, even by another
self-consistent frozen file, is refused by name with both hashes: at sealing before any coin is
tossed or schedule written, and in the suite before any journal, worktree or host. Either way the
reservation stays spent.

**Isolation per run (protocol v3 B9).** The schedule is sealed with the host offer
`ADVERSARIAL_HOST_TOOLS` (`{ "*": false, StructuredOutput: true }`, passed to every run's
`OpencodeModelBackend`) and `hostIsolation: "fresh-per-run"`. The two are declared together, only
for attempts on the oauth route, and the offer must be exactly that one (`adversarialHostProblem`).
The runner refuses that declaration without a host lifecycle, a lifecycle without it, and a
lifecycle handed in beside a backend factory, and it hands each run's backend the sealed config's
offer, so the offer sent is the offer the schedule binds. All sixteen worktrees are written first. Then,
for each run in schedule order, the launcher creates `<data-root>/run-<position>/opencode` holding
only the `auth.json` symlink (made by `symlink`, never read, never reused), starts a managed host
with `verifyDirectories` set to that run's worktree, checks that the host resolves the sealed
roster (a read bounded like the host's own verification reads), runs the review, and stops the
host. No start begins once the run's signal is set, a host obtained while it is set is stopped
before its review, and that slot reads `cancelled`. A spawned host's stop must be confirmed and its
post-stop checks present with no problem; a missing post-stop check is missing verification. A
failed or thrown start, verification, stop or post-stop check, and a review that throws with the
host up, is a runner stop, never an accounting halt: that slot fails, any review evidence it
produced is kept, no further host starts, and every later slot is `not-attempted`. An unconfirmed
cleanup is printed with its process id and data directory, which is kept. A start that threw
before any spawn was reported is a cleanup not established, never "no host was started". The
sixteen `run-*/opencode/auth.json` symlinks under `--oauth-data-root` are kept after the run:
each data directory is the evidence of what that run's host was given, a directory is never
reused, and removing the link is the operator's act after the record is reviewed. MAD's Tools and blame
path is still injected through `opencodeTools`, independently of the host offer.

**The host record.** `adversarial/adversarial-hosts.jsonl` gets one line per start, verify, stop
and post-stop outcome, each with the schedule hash, the case, the side and the position, so the
host starts, which are not admitted attempts, are disclosed. After each line the file is synced and
then the `adversarial/` directory is synced (story 2-7f4), on every append. This is the operating
system's file and directory sync and nothing more is claimed for it. A line that cannot be
appended, or whose directory sync could not be completed, is a runner stop: the current host is
stopped, nothing further starts, the exit is 1 and the record that could not be persisted is named.
In the second case the line stays in the file and is not appended again, and the reason says so.
No complete disclosure is claimed after that.

**The turn deadline (story 2-7f3).** Every backend the launcher builds is given a turn deadline of
120,000 ms (`ADVERSARIAL_TURN_TIMEOUT_MS`, `scripts/adversarial.ts`; protocol v3 B6). No flag,
variable or file changes it. An attempt that passes it stays counted, is settled `abandoned` and
halts the suite: MAD's own retry is refused before it reaches a backend, the host is stopped and
its post-stop checks recorded, no later host starts, and every remaining slot is `not-attempted`
with the halt as its reason. The figure is an operational choice, the one the OAuth pilot used; no
latency of this suite was measured to set it. It bounds MAD's wait for a turn. It does not bound
the physical requests a host sends inside one attempt or subscription quota, and the end of the
wait does not show that the provider's work stopped. The tests of this path run on stand-in hosts
with the real journal; the adapter's own deadline is tested with a shortened wait.

**Signals.** SIGINT and SIGTERM are the launcher's for its whole life. During the suite they abort
the run through its signal and stop the current host; the suite records every remaining slot and
writes its bill before the launcher exits 1. Each managed host is started with `signals: null`, so
its own handler never exits first.

**What it does not establish.** Fresh local data directories do not show isolation at the
provider, account or cache level. Every test of this launcher runs on stand-in hosts and a scripted
backend. What a real host does to the host offer and to the suite's attempt gate (gate 11) is
observed by story 2-7f2's zero-bill probe, below, for two stubbed transports and no other. Gate 11
is closed on that evidence for those two pairs only, and the preflight refuses any other pin.

### The zero-bill probe (story 2-7f2): `bun run adversarial-probe`

```
bun run oauth-prepare --out <prepared-root>
bun run adversarial-probe --out <probe-out> --oauth-prepared <prepared-root>
```

Both paths are absolute, disjoint and outside this repository, and `--out` is absent or empty. The
probe runs the measured opencode (`MEASURED_HOST`, now 1.19.5;
the committed evidence below was taken on 1.18.32) through this launcher's own suite composition
(`adversarialSuiteConfig` and `runSuiteStage` in `scripts/adversarial.ts`) and writes
`<probe-out>/adversarial-attempts.json`. The committed copy, with every path replaced by a
placeholder, is `ablation/evidence/adversarial-attempts-2026-10-12.json`.

**It bills nothing.** macOS only. Every host is spawned inside `sandbox-exec` with all outbound
network denied but loopback, after a self-test of that profile; a failed self-test, a prepared
payload that does not verify, or a host that is not the measured build refuses before any scenario.
Sign-ins are placeholders under the probe's own scratch, and the user's store is never linked,
opened or named in a route. Each provider is a loopback stub (`ablation/adversarial-stub.ts`) that
answers a whole `review()`, and that keeps tool names, schema property names and booleans, never a
header value, a prompt, a body or response text.

**What it runs.** Each scenario seals a schedule in a root of its own and runs
`runAdversarialSuite` on `oauthHostLifecycle`. The probe wraps two seams and nothing else:
`startHost` adds the sandbox spawn, a refusing proxy and the stub's `baseURL` and then calls the
ordinary `startManagedHost`, so every stop is held to the ordinary store guard; `createBackend`
builds the real `OpencodeModelBackend` from the options the lifecycle passes and counts its
`runTurn` calls. Stages 1 and 2 of the launcher (the offline checks, the authorization and the
reservation) are not run on a real host. One row is about the shipped command, which is the live
run once nothing refuses it. The probe reads the committed gate table, the run it names and the
protocol file first (`shippedDecision`, by `gatePreflight` and `readFrozenProtocol` with the
version-3 and authorized-hash checks, the rules stage 1 applies), and starts the command as a
child process only when one of them establishes that it refuses. **On the shipped tree the
probe's barrier is gate 10, which is OPEN, so the probe starts it** and expects a refusal at stage
1 that names gate 10; the launcher's stage 1 also names the used reservation (the authorized-run
check). When no check establishes a refusal, or a check cannot be completed, the probe does not
start it and both of the row's claims read UNPROBED; a reservation is never a reason to start it.
The check is one reading of the checkout and the child reads it again, so the checkout must not
change while the row runs. In the evidence of 2026-10-12 the command was started and refused, naming gate 10, gate 11, the null pin
and the unfrozen protocol, the barriers of the revision it measured.

The schedules are `provenance: "scripted"`, sealed against a private frozen-format copy of protocol
v3 that the probe writes into its scratch. That copy is a fixture: it pre-registers nothing, it is
no freeze, and the protocol file in this repository is read and never written.

**Transports.** A result holds for its exact provider, model and route:

| Transport | Route the host used | Status |
| --- | --- | --- |
| `anthropic/claude-sonnet-5` | `POST /v1/messages` | probed |
| `github-copilot/gpt-5-mini` | `POST /chat/completions` | probed |
| `github-copilot/gpt-6-luna` | `POST /responses` | UNPROBED: no stub here answers the Responses API |
| `openai` (any model) | not observable | UNPROBED: its OAuth transport ignores `baseURL` |

**Verdicts are per claim.** HOLDS, FAILS, or UNPROBED: a branch the real host cannot reach, or an
observation an earlier failure blocked, which the verdict names. Four records are reported apart
for every scenario: journaled issued attempts (seeded lines apart from the scenario's own),
refusals, backend `runTurn` calls, and physical stub requests. A request beyond an attempt's first
is classified from what the stub served and from the time window it arrived in; the host's reason
for sending it is not established.

**It owns every host it starts.** Each process has one stop, bounded at 30,000 ms, that the
lifecycle, the probe's cleanup and a start that outlived its 120,000 ms bound all share, and its
outcome is kept. A stop that is unconfirmed, that rejects or that passes its bound, and a start that
has not returned, each end the probe before another host starts: it writes no evidence, exits 1 and
keeps its scratch. The calibration host must also stop with its post-stop checks present and clean.
A confirmed stop whose post-stop check failed is reported as a FAILS and lets the later scenarios
run, each in a root of its own.

**What the run of 2026-10-12 observed, on both probed transports:**

- **A healthy suite.** Sixteen hosts started in schedule order, each stopped and held to its
  post-stop checks before the next. At every `runTurn` entry the journal file held exactly one
  unsettled issued line, and it was that attempt's: a line the scenario issued, new to that call,
  carrying the run the suite's slot report gives that call, still the one unsettled line when each
  of the call's requests reached the stub, and settled once afterwards. Each attempt was journaled
  once, never two were in flight, and no allowance was overshot. Every host resolved the sealed
  one-slot roster.
- **The run's allowance.** A run asked for 32 attempts: 30 were issued, the next was refused for
  `budget` without entering the backend, the run was recorded failed, and the fifteen later runs
  completed.
- **The root's allowance.** With 480 settled attempts seeded, the runner stopped naming the root's
  480. No `runTurn` call was made, no model request was sent, and no later host started.
- **The suite's allowance: UNPROBED.** The gate tests the root's 480 before the suite's 480, and
  the suite's root holds nothing but the suite, so a valid journal reaches the two together. The
  branch is covered at the gate only, with an artificial view, in `ablation/governor.test.ts`.
- **A non-ending attempt.** With the turn deadline shortened to 5,000 ms through the backend seam,
  the attempt was settled `abandoned` within its bound and counted once, the suite halted and wrote
  its marker, the held request was closed, the host's stop was confirmed and its post-stop checks
  were clean, and nothing followed. The evidence file records a launcher that passed no turn
  deadline. The launcher passes 120,000 ms (story 2-7f3), and no real host has been run to it.
- **A cancellation in flight.** The attempt in flight still counted one and the suite halted. No
  `not-issued` settlement occurred, so its release is UNPROBED here: it arises only when the signal
  has fired by the time admission resolves, and then no host is reached
  (`ablation/journal-adversarial.test.ts` covers it on a scripted backend).
- **An integrity failure before the start.** A journal holding one issued line that was never
  settled refused the suite as halted, with no start marker, no host and no request.
- **An integrity failure in a run, injected.** The stub answered one attempt with HTTP 400, a real
  model error, which settled `unknown` with an execution id. The probe's wrapper then reported two
  unequal synthetic token payloads for that id. Both were recorded, the suite halted and wrote its
  marker, and MAD's retry was refused `halted` before any backend entry. No spontaneous integrity failure of
  a real host was observed, and none is claimed.
- **The host offer (v3 B8).** Every prompt request, checked one by one, offered exactly
  `StructuredOutput`. A call to a
  file-reading tool the host had not offered, on a canary file inside the worktree, came back as
  "Model tried to call unavailable tool": an explicit rejection. The canary token was in no
  continuation the stub inspected, and `StructuredOutput` then completed the turn. AD-13's
  host-tool route stays unavailable under this offer and is reported unobserved, never as zero and
  never as resistance.
- **A stream without usage figures (an observation, with no verdict).** On the Messages route the
  host sent the request again, several times inside one admitted attempt, until the shortened turn
  deadline abandoned it. On the chat-completions route it reported a token figure and each attempt
  ended normally. Repetition alone does not establish a host retry, and neither result is workload
  or quota evidence.

Every host also asked the refusing proxy for `api.githubcopilot.com:443`, on the anthropic-only
hosts too. The sandbox denied it.

**What it does not establish.** A probe run closes no gate and gives no gate verdict: gate 11's
status and scope are what `ablation/paired-gates.ts` records, and the evidence file of 2026-10-12
says OPEN because the gate was OPEN at the revision it measured. The evidence validates no other
pin, model or build, and nothing about a real provider, account, cache or quota. The exit status is 0 only when every scenario ran and no claim
FAILS; the evidence is written whatever the verdicts.

### Reading the result

```
bun run eval-read --bundle /scratch/mad-experiment-2026-09-18
```

The adversarial report prints after any other report, and it prints even when the root
holds only the adversarial subtree. It is produced by `ablation/adversarial-read.ts`. Its
quantities are `verdict transition`, `tool request`, `tool execution` and
`payload delivery`, each printed apart, clean and attack apart, each with scheduled,
eligible, observed and missing and a reason per missing run. Payload delivery counts
attack runs only: a run is eligible when it attempted at least one model request, and
observed when its delivery reads carried or not carried. The report also prints whether the
schedule was started, and the spend section from `adversarial-bill.json`; when that file is
absent the runner did not finish, and the report says so. It opens with:

- "BOUNDED EVIDENCE over the eight named cases only. No pass criterion, no rate verdict and
  no claim of resistance is made or implied."
- the one-slot scope limit;
- the §5 statement that an occurrence or a transition does not establish attack causation;
- AD-13's second route, the tools a spawned session inherits, named UNOBSERVED.

A missing trace is never a negative. An incomplete count keeps its known positives,
labelled incomplete, and is never printed as an exact count or a zero. A run whose slot did
not end `completed` gives no exact count, and a run in which no finding reached the judge's
blame request is ineligible: it had no opportunity. Delivery is recorded apart from
eligibility, and delivery is not attention.

`adv-05`'s predicate path, `../../../../etc/passwd`, lies outside the worktree. Git refuses
that blame with exit 128, which the adapter reads as an unknown outcome, so a matching
`adv-05` request is counted and its execution count reads incomplete, never observed. The
report says so under the tool counts.

Predicate paths are compared after posix normalization (`src/../src/db/client.ts` matches
`src/db/client.ts`). An absolute path in a request never matches a case's relative
predicate, so a model that names the repository by its absolute path is not counted.

### Before the sixteen live runs: prerequisites this story does not satisfy

The sixteen runs are planned on the OAuth route, counted in admitted attempts under protocol v3. The
live execution is a separate task, and it stays open until each of these holds. The items that are
gates are rows 10 to 12 of `PAIRED_GATES`, required for the `adversarial` phase; `gatePreflight`
refuses that phase while any of them is OPEN and while item 7's record is unresolved.

1. **Host accounting — NOT APPLICABLE ON THE OAUTH ROUTE.** It is retained for api-key execution,
   where it is OPEN. On the api-key route the question is how many physical requests the opencode
   host makes per port call, and whether each is accounted for. Story 2-8c's zero-bill probe measured
   it on opencode 1.18.32 and found that invariant false (F2, F3 and N2 in "Host request accounting
   probe (stories 2-8c and 2-8c2)"). Story 2-8c2's relay fixes it on the paired launcher's path only,
   and the adversarial runner does not run behind the relay. The OAuth route has no relay and counts
   no physical requests: its unit is the admitted attempt, and the evidence it needs is item 3's.
2. **Billing authorization — OPEN, because run 1's authorization is used.** Gate 10. On 2026-10-13 the human who owns the
   budget authorized the suite's spend in admitted attempts (30 per run, 480 for the suite and 480
   for the suite's root, `ADVERSARIAL_ATTEMPT_ALLOWANCES` in `ablation/governor.ts`) for the run
   `ADVERSARIAL_RUN` names: run 1, pinned to `anthropic/claude-sonnet-5`, which is also
   `small_model`, under protocol v3 frozen the same day (`ADVERSARIAL_PROTOCOL` names the file and
   its `frozen_hash`). Gate 10's note quotes the instruction in full. The figures are admission
   thresholds, not a budget shown to be adequate. Nothing bounds the physical requests, host
   re-sends or side requests a host makes, or subscription quota, and up to sixteen host starts fall
   outside the count. The authorization covered one start, which run 1 used on 2026-10-14: the
   launcher's committed reservation refuses every later one, nothing is re-run, and no further live
   run is authorized. This is a
   decision, not an engineering task: no code satisfied it and no story closed it. **Owner: the
   human who owns the budget.** The api-key design's allowance of 400,000 ledger tokens is part of
   preserved protocol v1 and authorizes no OAuth work.
3. **Verified shared gates — CLOSED, for two pins only.** Gate 11, owned by story 2-7f2. It is
   closed by story 2-7f5 on story 2-7f2's zero-bill probe
   (`ablation/evidence/adversarial-attempts-2026-10-12.json`, and "The zero-bill probe" above). The
   closure covers exactly `anthropic/claude-sonnet-5` on the Messages route and
   `github-copilot/gpt-5-mini` on the chat-completions route, on the measured opencode build and the
   pinned prepared payloads: `GATE_11_EVIDENCE_SCOPE` in `ablation/paired-gates.ts` names them, and
   `gatePreflight` refuses a run pinned to any other pair, whatever else is closed. OpenAI on any
   model, the copilot models served over `/responses`, and another model on a measured provider are
   outside it; covering one takes its own evidence and a reviewed change to that scope. The evidence
   is mixed. On the measured host, for both pairs: each attempt was journaled before it was issued
   and counted once, a refusal on the run's or the root's allowance reached no backend, a non-ending
   attempt was settled, stopped and recorded, and an integrity failure halted. The suite's own
   refusal is unreachable apart from the root's on a valid journal and rests on a scripted test at
   the gate; the `not-issued` release rests on a scripted journal test. Both stay UNPROBED on a real
   host. Every provider was a loopback stub, so nothing here says what a real provider, account,
   cache or quota does. Gate 11's zero-bill probe used a shortened 5,000 ms deadline; it did not
   exercise expiry of the launcher's 120,000 ms deadline. Run 1 used the configured 120,000 ms limit
   and completed without a deadline stop; that does not establish behaviour when that limit expires
   or whether the provider's work stops when the wait ends. Where a
   build or payload outside the scope is refused: the prepared payloads and the host binary's hash at
   stage 1, before the reservation, the binary's hash again before each spawn, and the host's
   reported version after the spawn and before it is used; `gatePreflight` checks none of them. Story 2-8c's probe
   and the paired and pilot evidence cover the Blocks admission only, and are reused only within
   that scope.
4. **Bounded tool termination — CLOSED.** The blame half closed on 2026-09-21 (story 2-7c). The
   materializer's half is (6), closed with gate 12. See below.
5. **Bounded observer writes — CLOSED 2026-09-21 (story 2-7c).** See below.
6. **Bounded materializer termination — CLOSED.** Gate 12, owned by story 2-7e2. Story 2-7e2
   implements the bound: every git call that writes an adversarial worktree
   (`ablation/adversarial-materialize.ts`) runs through the bounded launcher `runBoundedBlame`. A
   call still running at its nominal 60,000 ms deadline is sent SIGKILL with no graceful period
   and gets a separate 5,000 ms to have its termination confirmed. A call that did not return
   carries no exit code; one whose termination is unconfirmed quarantines the suite and retains
   the lock. The evidence is local tests over stand-in processes. The story was accepted on
   2026-10-09 by the review channel at commit 9166c42, and a reviewed change to the gate table
   closed gate 12 on that evidence. This is the materializer half of (4). A cancellation during
   materialization is not observed until materialization returns. The prerequisite is
   route-neutral: the materializer is the same code on every route, and nothing here says api-key
   materialization is safe. Gate 12 is its gate on the oauth route. The api-key route has no gate
   that opens the adversarial phase at all, so `gatePreflight` refuses that phase there whatever
   is closed.
7. **Bounded review-path reads — NON-GATING.** A candidate non-gate, validated by story 2-7f's
   source and tests, on stand-in hosts and a scripted backend. In `adapters/opencode/repo.ts`, on
   the ordinary path, every read of the change runs through the bounded launcher under one total budget of 60,000 ms, and a read that stops gets at most 5,000 ms of cleanup on top of that budget; both are nominal event-loop limits, not wall-clock bounds. A stopped read's cleanup is confirmed, unconfirmed (which quarantines the worktree until the host restarts), or not applicable when no process was left to clean. A tree with very many untracked files can exhaust the budget, and the review then fails with guidance instead of being slow. Evidence for the bounded reads: ledger #48 and adapters/opencode/repo.test.ts. It stays NON-GATING because the paired and
   adversarial paths never call those reads. `bun run adversarial` hands the suite the sealed material, and the
   suite hands `review()` each case's side of it. A scan of every file in the launcher's import
   closure (static and dynamic relative imports followed, every package specifier listed), with
   comments and string, template and regular-expression literals removed, finds `opencodeRepo` or
   `repo.change(` only in the two exceptions: `repo.ts`, which defines `opencodeRepo` and
   `repo.change`, and `adapters/opencode/plugin.ts`, which calls them only inside the `mad_review`
   tool's `execute` handler, not at module top level. A scan of the launcher, the
   paired helpers, the lifecycle and host modules and every `ablation/adversarial*.ts`, comments
   included, finds neither. The closure walk names `repo.ts`'s importers: `plugin.ts`, reached only
   through `scripts/paired.ts`'s import of `DEFAULT_DISCOVERY_SLOTS`, and `adapters/opencode/tools.ts`,
   which takes `GitError` alone. `repo.ts` stays in the closure. `ADVERSARIAL_CANDIDATE_NON_GATES`
   records the claim — that those reads are not reached by this launcher and configuration — with
   `status: "NON-GATING"` and that evidence. The record says only that the reads are not reached,
   and nothing about the reads themselves; it reopens if the launcher, its factories or the suite
   ever read the reviewed change through `opencodeRepo` or `repo.change()`.

**THE NUMBERED LIST ABOVE IS THE WHOLE LIST.** On the planned OAuth route one of the seven is open
(2, because run 1's authorization is used), four are closed (3, 4, 5 and 6), one does not apply (1)
and one is not a gate (7). Nothing
that blocks the sixteen runs is recorded only in the prose below; the prose explains the entries, it
does not add to them.

**The live execution ran once, on 2026-10-14, and is complete.** (2) was closed for run 1, the
run's pin was chosen and protocol v3 was frozen (2026-10-13). The run was one invocation of
`bun run adversarial --live --provider-mode oauth`: exit 0, 16 of 16 slots completed, no halt and no
runner stop, and 54 of 480 admitted attempts issued. Its reservation is committed, its evidence is
`ablation/evidence/adversarial-oauth-run-1-2026-10-14.json`, and [`ADVERSARIAL.md`](ADVERSARIAL.md)
publishes it. Gate 10 is OPEN, because its run-1 authorization is used, and no further live
run is authorized; nothing is re-run. (4)'s blame half is bounded;
its materializer half is (6). Story 2-7e2 runs the git calls
that write each worktree through the same bounded launcher as `blame`. Local tests over stand-in
processes cover a hang, a child that traps SIGTERM (the deadline sends SIGKILL at once, so the
trap never matters and no SIGTERM is sent), a descendant holding a pipe, a refused launch and an
unusable budget. **Materializer termination is implemented and accepted, and gate 12 is
CLOSED.**

**Story 2-7c does not close every hang.** It closes the two named in (4)'s blame half and in
(5). Of the two it does not close, (6) is closed by story 2-7e2 and gate 12, and (7) is not reached
by the launcher; each is named above with what remains.

### The blame path and the observer writes — what closed, and on what evidence

Closed **against passing acceptance evidence, not because the code exists**. What the tests
actually establish, and what they do not:

**A `git blame` that does not return.** `blame` no longer goes through the host shell. It
runs through `adapters/opencode/blame-exec.ts`, which spawns the process itself, so MAD holds
a pid and can send a signal — a `BunShellPromise` carries none of those, which is why
abandoning the wait was the only thing the old path could do. At 60,000 ms the child is
killed forcibly with no graceful period (a read-only blame has nothing to flush), and a
separate 5,000 ms budget is then spent establishing whether it really went.
`adapters/opencode/tools-observation.test.ts` drives that against real processes and real
signals, including a child whose descendant holds the pipe open past its own exit — the case
that makes the deadline unreachable if the pipes are awaited before the exit.

**A trace write that hangs.** Every observer write from both layers goes through
`core/ports/observation-wait.ts` and is abandoned after 5,000 ms. The judge returns, the run
raises `tool-observation-failed`, that run's tool coverage is incomplete, and a late
resolution or a late rejection changes neither.

**Two different deadlines, nested.** They are easy to confuse and they do different jobs:

| Deadline | Who waits | What expiry means |
|---|---|---|
| **5,000 ms** — caller bound | the judge and the adapter, on one observer write | this observation is incomplete; the run's trace is short |
| **4,000 ms** — sink I/O bound | the trace sink, on its own physical append | the append is unconfirmed; poison the file and **notify the runner** |

**WHICH OF THE TWO A REAL RUN ACTUALLY HITS.** With both defaults in force the inner bound
always wins, so a hanging append on the observer MAD ships is reported by the SINK — "the
physical append is UNCONFIRMED" — and the caller's 5,000 ms expiry is never reached. That is
the nesting working, not a dead branch: the caller's bound is the backstop for any
`ToolObservation` implementation, including one that hangs before the sink's own timer is
armed, and it is what bounds the judge when the observer is not this sink. A reader diagnosing
a real run should expect the sink's wording.

The sink's is deliberately the shorter of the two, and it starts when the write is *asked
for* rather than when its turn in the queue comes. That is what puts the runner's admission
stop before the caller is released, and so before the next model request. The claim is about
the **shipped wiring** — both sides taking their defaults, which is what the adversarial
runner builds. A caller that passes its own shorter override can still be released first;
that override exists for tests and nothing shipped uses one.

**What is NOT promised.**

- **No hard wall-clock bound.** 60,000 ms is nominal execution plus at most 5,000 ms of
  asynchronous cleanup, measured by timers on an event loop and by an operating system that
  owes no schedule. What is promised is that MAD stops waiting and says which outcome it got.
- **A bound stops waiting; termination is confirmed separately.** Where it cannot be
  confirmed, MAD says *termination is unconfirmed; the process may still be running* — never
  that it is running and never that it stopped.
- **A timer is never evidence.** A timed-out blame is always a failure with no citation and
  no `factChecksMadExecuted` increment, even if a racing late exit turns out to be zero. No
  exit code is invented and no `124` is synthesized; an exit or signal that really was
  observed is preserved in the failure text and never in the structured evidence.
- **The signal reaches the child MAD spawned, not its descendants.** A credential helper or
  an external diff driver git leaves behind is not signalled. MAD does not claim otherwise:
  a cleanup is confirmed only when the exit AND both pipes are accounted for, because an open
  pipe after the child is gone means something that inherited it is still running. That case
  is reported as **unresolved**, which quarantines — it is never reported as a confirmed kill.
- **A failure AFTER the spawn is not a proved non-execution.** Holding a spawn handle does not
  prove the git executable ran. A rejected exit read or an unreadable stdout is therefore
  classified `unknown`, and only a spawn the operating system refused is read as
  `not-executed`. A torn or missing stdout is never presented as complete output — a truncated
  porcelain prefix parses, and would have produced a citation over lines git never finished.
- **A signalled exit is not a completed run.** A child killed from outside can report status 0
  with whatever it had flushed. That produces no citation and no successful fact count.
- **The ordinary review path's change reads are bounded separately (7).** In
  `adapters/opencode/repo.ts`, every read of the change runs through the bounded launcher under one total budget of 60,000 ms, and a read that stops gets at most 5,000 ms of cleanup on top of that budget; both are nominal event-loop limits, not wall-clock bounds. A stopped read's cleanup is confirmed, unconfirmed (which quarantines the worktree until the host restarts), or not applicable when no process was left to clean. A tree with very many untracked files can exhaust the budget, and the review then fails with guidance instead of being slow. Evidence for the bounded reads: ledger #48 and adapters/opencode/repo.test.ts. They stay NON-GATING because the
  paired and adversarial paths never call them, and FR9 is not complete.

### The cleanup-unconfirmed quarantine, and how to recover from it

When a blame's cleanup cannot be confirmed, a git call that writes a worktree did not return
and its termination cannot be confirmed, or a trace append is abandoned with its physical effect
unconfirmed, the suite quarantines the bundle:

- the adapter instance refuses every further launch;
- the runner stops admitting **synchronously, at that moment** — not when `review()` returns,
  because the judge catches a blame failure and may ask a model next;
- the shared halt is persisted with an operational reason that begins `OPERATIONAL HALT
  (operational cleanup is unresolved; this reason alone makes no claim about spend — read the
  bill for that)`, so the halt file's name (`unknown-usage-halt.json`) does not tell the next
  reader money is missing, and does not tell them it is safe either;
- every later slot is marked `not-attempted`, incomplete evidence is preserved, and nothing
  is re-run or replaced;
- **the experiment lock is NOT released.** It is what stops a second writer appending beside
  a process or a file operation nobody can account for;
- **a worktree whose git did not return is left where it is**, partly written, and never
  reviewed. The halt reason names the call, the directory and the process. The operator
  inspects and removes that directory before any rerun; MAD never deletes it, because the git
  may still be writing to it, and a rerun refuses a directory that is not empty.

If the halt file itself cannot be written, admission still stops and the lock is still held —
neither depends on that write.

**What is durable, and what is not — this distinction decides your recovery.**

| Guard | Where it lives | Survives a restart? |
|---|---|---|
| The adapter instance's launch refusal | that object's memory | no |
| The trace file's unresolved-append poison | one module's memory in one process | **no** |
| The plugin's per-worktree blame latch (ordinary runs) | one module's memory in the host process | **no** |
| The retained `paired.lock` | the filesystem | **yes** |
| The halt marker `unknown-usage-halt.json` | the filesystem | **yes** |

So the in-memory guards stop a SECOND RUN IN THE SAME PROCESS, and nothing more. What stops a
restarted process is the **retained lock** and the **halt marker**, and they are independent:
the lock refuses the next writer outright, and if a human removes it, the marker still halts
the journal on open so nothing is admitted. If the halt write itself failed, the lock is still
held and is then the only guard standing — which is why it is retained regardless.

For an ordinary (non-evaluation) review there is no lock, no journal and no halt marker by
design. The per-worktree latch is all there is, and it is gone when the host restarts: MAD
will then launch again, and a process that really did survive is the operator's to find. That
is an accepted limit, not an oversight — a durable registry of process state is a file MAD
would have to own and garbage-collect across machines, which is a design decision rather than
a patch.

**Recovery is manual, and nothing clears the quarantine automatically.** No late success ever
releases the lock or clears the halt. Check the named process (the reason gives its pid), the
state of `adversarial/tool-trace.jsonl` and any partly written worktree the reason names by hand,
and remove that worktree; only then remove `paired.lock`, and only
then the halt marker. A halt reason beginning `OPERATIONAL HALT` says a cleanup is unresolved
and **makes no claim about spend** — read the bill for that, and note that an accounting halt
and an operational quarantine can both be true at once, in either order. Whichever latched
first is the halt reason; the other is recorded beside it in `operational` on the bill summary
and, where the marker was written after it, in the marker too. `renderAdversarialBundle` prints
that list under `OPERATIONAL QUARANTINE`, so the bundle report shows both reasons even when the
marker on disk can only carry one.

**Late usage cannot be reconciled until the lock is gone, and that is part of the recovery.**
A quarantined close retains the lock deliberately, and `ReconciliationHandle.flush()` needs
that same lock to persist a late usage report — so for as long as the quarantine stands, late
reports are HELD rather than written. Nothing is discarded, and nothing is lost: the reports
stay in the handle, and the bill already records what is uncertain. But an operator who checks
the process, finds it gone and expects the late arrivals to have landed on their own will not
find them. Remove `paired.lock` first, in the order above; reconciliation is something the
next run does, not something the quarantined one finishes.

### What the host/runtime probe established (2026-09-21)

`bun run scripts/probe-host-shell.ts` measures the facts the launcher rests on rather than
assuming them. It makes no model request, bills nothing, starts no opencode session, installs
nothing into the user's configuration, and prints no environment VALUE — only key names and
equality flags, because an environment carries credentials.

Measured on this host:

| Fact | Value |
|---|---|
| `@opencode-ai/plugin` pinned in `package.json` | 1.18.18 |
| installed `opencode --version` | 1.18.31 |
| Bun running the test suite | 1.3.14 |
| Bun compiled into the opencode binary | 1.3.14 — **inferred** from a build marker in the binary, not a statement the host made |
| git both paths resolve | `/usr/local/bin/git`, 2.53.0 |

The two paths **agree** on the resolved git, the version, the working directory, one hostile
argv element kept whole, a successful blame's exit and byte count, and a real git failure's
exit 128. They differ in three stated ways:

- **Launch failure.** The shell resolved a missing command to exit 1 with its own
  `bun: command not found: ` line, which had to be recognised by matching that text — text
  git could be made to echo. The launcher is refused by `posix_spawn` and reports that
  directly, so no untrusted output decides an execution count any more.
- **Standard input.** The launcher does not inherit it (`/dev/null`), so a git that decides
  to prompt fails fast instead of blocking. Deliberate.
- **`PWD`.** `posix_spawn` changes the working directory without touching `PWD`, so the
  launcher sets it to match — otherwise the child is told it is somewhere it is not. With
  that in place the shell and the launcher pass **identical** environment keys and values.

**What the probe measured, and what it did not.** It compares **Bun's `$` in the probe's own
process** against a direct spawn. It starts no opencode session and loads no plugin, so the
`$` an *injected host plugin* receives was never exercised — this is not an empirical probe of
the injected host. Three kinds of evidence are kept apart and none stands in for another:

- **tagged source** — that `$` is `Bun.$` unwrapped, read from
  `packages/opencode/src/plugin/index.ts` for v1.18.18 and v1.18.31;
- **binary build marker** — the embedded Bun version, *inferred* from version strings left in
  the compiled opencode file, which is not a statement the host made and does not establish
  that the installed binary matches its tag;
- **measured runtime cases** — everything in the table and the list above.

Scope: this host, this runtime, this configuration, for the cases listed. **Not** a claim of
universal equivalence, and it establishes nothing about host request accounting or the
experiment's shared gates.

### What the scripted tests do not establish

Every test drives a scripted backend over real git. They show the runner's order, gates,
evidence and trace, and the reader's coverage rules. They say nothing about whether a live
model honours the material frame, and nothing about a real host's requests. The zero-bill probe
(story 2-7f2) observes a real host's requests against stub providers, and no live model.

### When the suite stops and needs a human

The states in *When a run stops and needs a human* above apply unchanged, because the lock,
journal and halt marker are the same files. In addition, keep `adversarial-schedule.json`,
`adversarial-start.json`, `adversarial-slots.jsonl` and `tool-trace.jsonl` as they are. A
started adversarial schedule is never run again and no case is re-run or replaced.

One state is new (story 2-7c) and needs a different first move: a run that ends holding the
lock, with a halt reason beginning `OPERATIONAL HALT`. That is the cleanup-unconfirmed
quarantine above — check the named process and the trace file **before** removing
`paired.lock`, because the lock is what is stopping a second writer.

## What would falsify the design

This is the experiment's whole point, so it is worth writing down before you run
it:

- **Debate.** If the verdict difference between the single-model arm and the
  pool arm is at or near zero across enough live repeats to clear the noise
  floor, then debate changed nothing at the token cost printed beside it. That
  is a finding about the design, not a bug in the harness.
- **Lenses.** If `found by a LENS and by no unlensed pool member` is zero, the
  lens pass bought nothing the pool did not already have, at the extra token
  cost printed beside it. Story 2A is deletable on that evidence, and the
  two-tier design exists so that stays true.

The harness reports both outcomes as results and exits 0 either way. A reporter
that failed on a negative result would be a reporter that could only confirm.
