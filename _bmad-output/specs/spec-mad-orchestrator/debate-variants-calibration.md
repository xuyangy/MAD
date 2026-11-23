---
id: PROTOCOL-mad-debate-variants-calibration
status: superseded
version: 1
frozen_hash: PENDING
---

# Debate-variants calibration — version 1 (SUPERSEDED)

> **Superseded on 2026-11-23, never frozen and never run.** Questioned on this plan, the human decided that
> a calibration measuring cost and its spread would need three blocks on run 4's roster: the shape of run 4
> itself. So no calibration run is made. Version 3 of the protocol is frozen with high thresholds (its D5:
> prefix 300,000; continuation 1,500,000; run cap 1,800,000; Blocks 14,500,000; global 16,000,000), and
> run 4 records the costs, the tool steps and the request timings (its D6 and D10). The text below is kept
> as the plan that was weighed, unchanged.

> **This is a DRAFT. It binds nothing until the human freezes it and it is pinned, and it authorizes
> nothing even then: the calibration run needs its own authorization, gate 15.** It exists because the
> version 3 draft (`debate-variants-protocol-v3.md`) may not be frozen "until a calibration run has
> measured a complete capped continuation on the roster to be authorized" (v3 D5, D10). This document
> says how that run measures one, what it must record, and how its numbers become version 3's D5.
>
> **It is not an evaluation run.** Its bundle is never read as evidence about the arms. No contrast,
> recall, precision or promotion figure from it may be reported as a finding about debate variants, and it
> does not count among the evaluation's runs (`VARIANT_EVALUATION_RUN`).

## C1. Rules

Every rule of the version 3 draft applies, **as that file stands at the hash this document names when it is
frozen** (`v3_hash` below), except:

- **D5's allowances are replaced by C3's measurement ceilings.** v3's D5 figures are what this run tests.
- **D1's schedule is one block**, not three (C2).
- **D10's runs** are not changed. This run is not one of the evaluation's runs.

The version 3 rules this run therefore exercises live: D5b's caps (at most 5 findings carried into each
continuation, at most 12 tool steps in one attempt), D9's re-sends, known zeros, containment, additive usage
readings and the 2,100 s turn deadline.

`v3_hash`: the sha256 of `debate-variants-protocol-v3.md`'s bytes at freezing. It is recorded in the
calibration schedule. A later edit to the v3 draft changes nothing this run ran under.

## C2. The run

- **One block:** the shared prefix, forked into the three arms (baseline, references, open-questions) in an
  order drawn as in D1. Three arms, because each arm's debate costs differently (the references arm cites,
  and the open-questions arm hands the Fact-Checker more to check). The continuation allowance must cover
  the dearest of them.
- **The roster and change are the ones to be authorized for run 4:** the labelled change
  (`labelled-change-1`) on the run 3 roster (`router/nvidia/nemotron-3.5-super-vl:free` pinned, with
  `baidu/ernie-5.5-flash-preview:free` on OpenRouter and `gemini-3.5-flash-lite` on Google as provider
  `gemini-api`). A calibration on another roster calibrates nothing for run 4. If the roster changes,
  calibration is repeated.
- **Launch:** `bun run paired --check` with the calibration design must pass first, then the same command
  with `--live`, under gate 15. The command is the same one, with `--design debate-variants-calibration`.

## C3. Measurement ceilings

Admission thresholds as in D5 (`spent < limit` at admission; admitted work may overshoot; reported; never
a bill). They are set high so that a continuation stops on its own work, not on a threshold, because a
continuation cut by a threshold measures the threshold.

| Threshold | Tokens | Why |
|---|---|---|
| global | **5,400,000** | Blocks plus 600,000 |
| Blocks | **4,800,000** | the phases' sum, 300,000 + 3 × 1,500,000 |
| prefix | **300,000** | about 4 × run 3's largest prefix (72,271) |
| continuation | **1,500,000** | about 2.7 × the top of v3's estimate (550,000) |
| run cap | **1,800,000** | prefix plus one continuation |

These are the most this run can admit. They are not what run 4 will be allowed; C6 derives that.

## C4. What counts as a complete capped continuation

A continuation is a **complete capped continuation** when all of these hold:

1. its slot is `completed` and its manifest reads as finished;
2. it carried its block's findings under D5b (`findingsCarried` recorded and checked against the prefix
   pool), and **every carried finding reached a verdict**: none unresolved, none stranded, none not
   examined;
3. **nothing was denied:** no refusal by an allowance, a halt or the run's own ledger, and no unanswered
   step-cap stop;
4. **its usage is complete:** no request settled unknown, an audited ledger, and no unknown-usage turn;
5. no threshold of C3 was reached in its phase (so its cost is its work's, not a ceiling's).

The calibration **succeeds** when all three continuations of the block are complete capped continuations
and the prefix forked with complete usage. Otherwise it is recorded as **incomplete**, with every unmet
condition named, and **no D5 figure may be taken from it**. A second calibration then needs a new
authorization. Known zeros (re-sends) and step-cap stops whose turn answered do not make a continuation
incomplete. They are recorded (C5), and a step-cap stop is itself evidence about the 12-step cap.

## C5. What it must record

Everything a debate-variants evaluation run records (reservation, bundle copy with `SHA256SUMS`, console and
`eval-read` output with paths redacted, a summary JSON and an evidence test), and in addition, in the
summary JSON and in the report:

- **Per phase (prefix and each continuation), executed here:** tokens by category (input, output, reasoning,
  cache read, cache write) and their sum; the same split by stage (discover, debate, judge); turns,
  attempts and physical requests.
- **Debate, per round:** each participant's turn in each round, with its tokens. A debate turn asks one
  participant about every finding still open in that round at once, so its tokens belong to the round, not
  to any one finding. Per carried finding, the record gives the route, the rounds it was open in, the
  positions stated and how it exited.
- **Judge, per carried finding:** each judge turn (evidence extraction, fact-check, logic evaluation,
  aggregation) with its role,
  attempt and tokens, so a per-finding judge cost can be read exactly. v3's estimate of 70,000–100,000
  tokens per finding comes from an incomplete run. Today neither a ledger entry nor a journal row names
  the finding or the role a judge turn served, and the fact-check and logic-evaluation turns run in
  parallel, so their order does not tell them apart. Recording both is engineering to do before the run
  (C7).
- **The work caps:** the prefix pool's size, the carried and not-carried ids, the most tool steps any
  attempt asked for, and every step-cap stop and whether its turn answered.
- **Provider errors (D9):** per provider and status, the requests settled a known zero, re-sends, planned
  and actual waits, each chain's end, and every unknown with its request.
- **Time:** each physical request's start, first byte and end, and each attempt's wall-clock duration, so
  the longest attempt can be set against the 2,100 s deadline. Today the relay holds these times but
  prints only a summary, so recording them is engineering to do before the run (C7).
- **The C4 verdict** for each continuation, with every condition and its value.

## C6. From the measurement to version 3's D5

Only from a successful calibration, with `m_c` the largest continuation's executed-here sum and `m_p` the
prefix's:

- **continuation** = `m_c` × 1.5, rounded up to the next 50,000;
- **prefix** = `m_p` × 1.5, rounded up to the next 10,000;
- **run cap** = prefix + continuation;
- **Blocks** = 3 × (prefix + 3 × continuation) + 1% of that, rounded up to the next 10,000;
- **global** = Blocks + 10% of Blocks, rounded up to the next 100,000.

The factor 1.5 covers one block measuring three of nine continuations. It is a margin, not a bound:
calibration measures one draw of the models' behaviour.

- **Tool steps:** if any attempt asked for more than 9 tool steps, the human decides whether 12 stays.
  Otherwise 12 stays.
- **Turn deadline:** if any attempt's own work (its duration less its waits) exceeded 450 s, the human
  decides whether 600 s of own work stays. Otherwise 2,100 s stays.

The human applies these to the v3 draft, then freezes it. The derived figures and the calibration's
evidence path are written into v3's D5 and D10 before freezing.

## C7. What must be built before the run (each a reviewed item)

1. **The calibration design:**
   - design `debate-variants-calibration` in the launcher and runner: one block, C3's ceilings, version 3's
     rules, and v3's protocol hash sealed in the schedule;
   - its pin (`CALIBRATION_PROTOCOL`), gate 15 and its run identity (`calibration run 1`), with the
     reservation-before-relay rule and the prior-evidence rule of the evaluation runs;
   - `--check` support.
2. **The records C5 adds:**
   - each judge turn's finding id and role, recorded where its tokens are (its ledger entry), and read
     back as per-finding judge tokens;
   - per-stage tokens, and debate tokens per round and participant, in the reader;
   - the relay's per-request times and the most tool steps per attempt, persisted to the bundle and read
     back;
   - the C4 verdict.
3. **The calibration report and C6's arithmetic**, as a reader command that prints the derived figures. The
   human applies them; the command changes nothing.
4. **A rehearsal** of the calibration design on stand-in providers, as item 5 did for version 3.

## C8. Not established by calibration

- **One block, one draw.** Three continuations of one block do not bound the other six of a run, or the
  same arms on another day. C6's factor is a judgment, not a measured bound.
- **Free-tier behaviour.** Two of the three models are OpenRouter `:free` models, whose rate limits and
  queueing can change between the calibration and run 4.
- **Not a bill**, as D10 says: the ceilings and the derived figures are admission thresholds.
