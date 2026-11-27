# Debate variants: what run 4 measured

This reports debate-variants run 4, the comparison [`DEBATE-VARIANTS.md`](DEBATE-VARIANTS.md) fixes,
with every block's figures, as that document requires whatever the result. It is the first
debate-variants run whose three blocks all completed. The budget owner accepted it as the
evaluation's outcome (see "Disposition" below). Nothing here changes a default.

## Disposition

On 2026-11-27 the human budget owner chose "Accept run 4, stop" and "No adjudication": "accept run 4,
no run 5, no adjudication". Run 4 is the debate-variants evaluation's outcome: both variants stay
opt-in, no run 5 is defined, and precision stays unavailable.

## Summary

- **Both variants stay opt-in.** Neither `references` nor `open-questions` passes the promotion
  gates: recall FAILS (equal in every block, and neither variant leaves fewer findings unresolved in
  any block) and precision FAILS (the archive holds no readable adjudication sheet). Coverage, cost and unknown usage pass.
- **Recall is equal across the three arms of each block**: 4/13 in block 1, 4/13 in block 2, 5/13 in
  block 3. Every continuation left 0 findings unresolved and upheld 5.
- **Precision is unavailable**: the archive holds no readable adjudication sheet.
- The figures describe **one labelled change and one roster**, whose two OpenRouter models are not in
  MAD's lineage table (a degraded, single-verified-lineage roster). They say nothing beyond that.

## Sources

Each figure names its source by the table or sentence it is in:

- **The reader output**,
  [`evidence/debate-variants-evaluation-run-4-eval-read.txt`](evidence/debate-variants-evaluation-run-4-eval-read.txt),
  `bun run eval-read` at `3d2d350` on the committed bundle, by the rows its "MAD debate-variants
  report" section prints per block and arm, and its "Promotion" section: MAD attempts, executed-here
  tokens, unknown-usage turns, recall and the labels it names, unresolved findings and verdicts, findings
  not carried, step-cap stops, the most tool steps in one turn, served-by counts, the variants' own
  records, and every gate verdict and reason.
- **The run record**,
  [`evidence/debate-variants-evaluation-run-4-2026-11-27.json`](evidence/debate-variants-evaluation-run-4-2026-11-27.json),
  for the run's identity, roster, order, outcome, counted tokens and the run-wide served-by totals.
- **The bundle's journal**,
  [`evidence/debate-variants-evaluation-run-4-bundle/paired-journal.jsonl`](evidence/debate-variants-evaluation-run-4-bundle/paired-journal.jsonl),
  for the physical columns, which the reader does not print. They are counts of its `issued` lines per
  block and phase: "Physical requests" counts them all, "Re-sends" those with a `retryOf`, and "Tool
  steps" those with a `step` and no `retryOf`; the rest are each attempt's first request.
- **The records of runs 1 to 3**, named in their section, for that section only.

The cost ratios are the only other arithmetic: each variant's executed-here tokens divided by its
block's baseline's, minus one, as a percentage to one decimal.

## The run

- **Launched** on 2026-11-27 from `15c6a66` under PROTOCOL-mad-debate-variants v3 (frozen 2026-11-23),
  authorized by gate 14 for run 4 alone; schedule draw 10.
- **Roster**: discovery-1 `router/nvidia/nemotron-3.5-super-vl:free` (pinned), discovery-2
  `gemini-api/gemini-3.5-flash-lite`, discovery-3 `router/baidu/ernie-5.5-flash-preview:free`, through
  the relay's `router` (OpenRouter) and `gemini-api` (Google) routes.
- **Order**: block 1 open-questions, references, baseline; block 2 references, baseline,
  open-questions; block 3 baseline, open-questions, references.
- **Outcome**: complete. All nine continuations completed with no halt and no stop; 439 physical
  requests, all settled with usage; 20 were answered HTTP 429 before any body and re-sent, and every
  re-send chain ended answered.
- **Counted tokens**: 3,003,975 in MAD's ledger (router 2,572,496, gemini-api 431,479). This is an
  accounting figure; no provider charge was checked.

**MAD attempts and physical requests are different counts.** An attempt is one admitted model turn
(the reader's "attempts" and "newly issued attempts"). Each attempt sends a first request and may send
tool steps and re-sends; every one of those is a physical request in the journal.

## The shared prefixes

Each block prepared one review (discovery and clustering) and forked it into its three continuations.
A prefix's figures belong to its block, never to an arm.

| Block | MAD attempts | Physical requests | Tool steps | Re-sends | Executed-here tokens | Labels matched by the pool | By the carried findings | Most tool steps in one turn |
|---|---|---|---|---|---|---|---|---|
| 1 | 3 | 6 | 3 | 0 | 46646 | 8/13 | 4/13 | 2 |
| 2 | 3 | 13 | 9 | 1 | 103597 | 8/13 | 4/13 | 5 |
| 3 | 3 | 6 | 3 | 0 | 42563 | 8/13 | 5/13 | 3 |

Every prefix had 0 unknown-usage turns, 0 step-cap stops and every re-send answered. Under v3 (D5b) at
most five of a prefix's canonical findings are carried into its continuations. The labels each pool and
its carried findings matched (D6), as the reader names them:

- **Block 1**: pool `card-number-in-notice-log`, `ledger-diverges-on-insert-failure`,
  `missing-await-ledger-write`, `sql-injection`, `swallowed-refund-failure`, `unchecked-idempotency-key`,
  `unreleased-connection`, `unvalidated-refund-amount`; carried `missing-await-ledger-write`,
  `sql-injection`, `swallowed-refund-failure`, `unchecked-idempotency-key`.
- **Block 2**: pool `card-number-in-notice-log`, `missing-await-ledger-write`, `money-as-float`,
  `sql-injection`, `swallowed-refund-failure`, `unchecked-idempotency-key`, `unreleased-connection`,
  `unvalidated-refund-amount`; carried `card-number-in-notice-log`, `missing-await-ledger-write`,
  `sql-injection`, `swallowed-refund-failure`.
- **Block 3**: pool `card-number-in-notice-log`, `ledger-diverges-on-insert-failure`,
  `missing-await-ledger-write`, `sql-injection`, `swallowed-refund-failure`, `unchecked-idempotency-key`,
  `unreleased-connection`, `unvalidated-refund-amount`; carried `missing-await-ledger-write`,
  `sql-injection`, `swallowed-refund-failure`, `unchecked-idempotency-key`, `unreleased-connection`.

## The continuations

| Block | Arm | Recall | Unresolved | Upheld | Executed-here tokens | MAD attempts | Physical requests | Tool steps | Re-sends | Findings not carried | Most tool steps in one turn |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | open-questions | 4/13 | 0 | 5 | 271178 | 24 | 41 | 15 | 2 | 10 | 4 |
| 1 | references | 4/13 | 0 | 5 | 264249 | 25 | 39 | 14 | 0 | 10 | 5 |
| 1 | baseline | 4/13 | 0 | 5 | 244339 | 25 | 37 | 10 | 2 | 10 | 3 |
| 2 | references | 4/13 | 0 | 5 | 285879 | 24 | 44 | 18 | 2 | 9 | 6 |
| 2 | baseline | 4/13 | 0 | 5 | 292508 | 24 | 44 | 19 | 1 | 9 | 6 |
| 2 | open-questions | 4/13 | 0 | 5 | 309445 | 24 | 46 | 21 | 1 | 9 | 4 |
| 3 | baseline | 5/13 | 0 | 5 | 419329 | 25 | 58 | 31 | 2 | 10 | 9 |
| 3 | open-questions | 5/13 | 0 | 5 | 375859 | 25 | 53 | 24 | 4 | 10 | 8 |
| 3 | references | 5/13 | 0 | 5 | 348383 | 25 | 52 | 22 | 5 | 10 | 9 |

Within each block the three arms recalled the same planted labels: exactly the labels their prefix's
carried findings matched. Every continuation's other verdicts were 0: withdrawn by the author, ruled
invalid by the judge, not adjudicated, unresolved and unjudged. Every continuation had 0 unknown-usage
turns, so its tokens are complete, not a floor; no step-cap stop occurred, and no turn forwarded more than 9 of the 12 tool steps v3 allows. "Findings not
carried" counts the prefix's canonical findings the continuation did not receive (D5b).

### What each variant recorded

| Block | open-questions: questions recorded | open-questions: reached a Fact-Checker prompt | references: position changes | references: cited share |
|---|---|---|---|---|
| 1 | 0 | missing | 0 | not applicable |
| 2 | 2 | missing | 0 | not applicable |
| 3 | 0 | missing | 0 | not applicable |

A recorded question is not a delivered one: the bundle holds no issued-prompt evidence, so delivery to
a Fact-Checker prompt is missing, not zero. No speaker changed position in any references
continuation, so the position changes citing a valid entry and those flagged without one are 0, and the
cited share has no denominator: it is not applicable, not 0 or 1.

### Who served the requests (D6, recorded, not compared)

The relay records the backend each response named. Google's responses name none, nor do HTTP 429
answers; across the run OpenRouter's responses named Baidu 230 times and Nvidia 132 times, and 77
requests named no backend. Per phase:

| Block | Phase | Baidu | Nvidia | Named none |
|---|---|---|---|---|
| 1 | prefix | 3 | 2 | 1 |
| 1 | open-questions | 15 | 16 | 10 |
| 1 | references | 16 | 15 | 8 |
| 1 | baseline | 12 | 15 | 10 |
| 2 | prefix | 6 | 5 | 2 |
| 2 | references | 30 | 6 | 8 |
| 2 | baseline | 30 | 7 | 7 |
| 2 | open-questions | 29 | 10 | 7 |
| 3 | prefix | 4 | 1 | 1 |
| 3 | baseline | 39 | 13 | 6 |
| 3 | open-questions | 24 | 21 | 8 |
| 3 | references | 22 | 21 | 9 |

## The promotion gates

| Gate | references | open-questions |
|---|---|---|
| coverage | pass | pass |
| recall | FAIL | FAIL |
| precision | FAIL | FAIL |
| cost | pass | pass |
| unknown-usage | pass | pass |

- **Recall** fails for both: "recall is equal in every block, and the variant leaves fewer findings
  unresolved in 0 block(s), not at least 2".
- **Precision** fails for both: "no readable adjudication sheet"; the archive holds none. Recall alone
  never promotes a variant.
- **Cost** passes: in every block both continuations have complete usage, each variant's newly issued
  attempts are within 2 of the baseline's, and its executed-here tokens are at most 15% above the
  baseline's. The ratios, variant tokens over baseline tokens minus one:

| Block | references | open-questions |
|---|---|---|
| 1 | +8.1% | +11.0% |
| 2 | -2.3% | +5.8% |
| 3 | -16.9% | -10.4% |

## Runs 1 to 3

Runs 1 to 3 halted and measured no contrast; none of their figures is pooled with run 4's. Run 1 (v1,
2026-11-20) and run 2 (v2, 2026-11-20) halted in block 1's shared prefix; run 3 (v2, 2026-11-20, two
providers) halted in block 2 after every continuation of blocks 1 and 2 reached its 195,000-token
allowance. Their records are `evidence/debate-variants-evaluation-run-1-2026-11-20.json`,
`evidence/debate-variants-evaluation-run-2-2026-11-20.json` and
`evidence/debate-variants-evaluation-run-3-2026-11-20.json`.

## What is not established

- **Precision**, for either variant: the archive holds no readable adjudication sheet.
- **Whether either variant helps on another change or another roster.** One labelled change, one
  roster of three models, two of them of unverified lineage.
- **Any provider charge.** Token figures are MAD's ledger counts.
- **That the variants did nothing.** Equal recall and zero unresolved findings in every arm leave the
  gates' recall tie-break nothing to separate; the variants' own records show two questions recorded
  and no position change, which this design does not score.
