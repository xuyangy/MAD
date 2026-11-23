---
id: PROTOCOL-mad-debate-variants
status: frozen
version: 3
frozen_on: 2026-11-23
frozen_hash: sha256:efa867c6e611022c4f4eb425cb9142521ce3b48c34227d9933cac5a2c02a48f0
governs: the debate-variants comparison of ablation/DEBATE-VARIANTS.md (baseline, references, open questions)
companion_of: SPEC.md
supersedes: version 2 (debate-variants-protocol-v2.md, frozen 2026-11-20), once pinned
decided_by:
  - "2026-11-20 — the human, in the Claude Code session of 2026-11-20, after run 3: \"I want you to fix all
    possible issues that may occur in run 4 instead of fix one issue, fail, record evidence, fix another, run 5
    and go forever\". Asked how a version 3 should fix the budget, the human chose \"Cap work, then calibrate\"
    (carry at most N findings into each continuation and cap tool steps per turn, then set the allowances from a
    calibration run), then said \"increase the budget\"; asked how it should treat provider errors, the human chose
    \"Re-send + contain\" (re-send a pre-body error like a 429; what stays unknown fails only its slot, and the
    run halts only past a small bound). This file is that draft. Freezing it, pinning it and authorizing a run
    remain the human's decisions."
  - "2026-11-23 — the human, questioned on a calibration plan (debate-variants-calibration.md): calibration
    would have to measure cost and its spread over three blocks on run 4's roster, the same shape as run 4,
    so no separate calibration run is made; this version is frozen with high allowances (prefix 300,000;
    continuation 1,500,000; run cap 1,800,000; Blocks 14,500,000; global 16,000,000) and run 4 records the
    costs; run 4 also records, per arm, the OpenRouter backend that served each response, and per request
    its timings and the most tool steps any attempt asked for; the 12-step cap and the 2,100-second turn
    deadline stay."
  - "2026-11-23 — the human, typed as the argument of `/backlog-bridge-loop` in the Claude Code session of
    2026-11-23: \"I freeze debate-variants-protocol-v3.md: set status frozen, frozen_on today and frozen_hash
    by the reader's rule, then pin it in VARIANT_PROTOCOL in ablation/paired-gates.ts and run bun run paired
    --check under v3 against the real host with the run 3 roster; don't start anything paid\". This records
    that freeze, with D1–D10 as drafted. It authorizes no spend: gate 14 stays OPEN."
---

# Debate-variants protocol — version 3

> **This protocol is FROZEN at version 3 as of 2026-11-23, with every number and rule as drafted.
> The freeze authorizes nothing.** `VARIANT_PROTOCOL` in `ablation/paired-gates.ts` pins this version
> and `frozen_hash`, so every new launch is held to it. Version 2 (`debate-variants-protocol-v2.md`,
> frozen 2026-11-20) stays frozen as the protocol runs 2 and 3 ran under, and version 1 as the protocol
> of run 1. Gate 14 is OPEN: no run is authorized.
>
> **Why version 3.** Three runs each failed on the first thing nothing had shown would hold: run 1 halted on
> a 429 (version 1 had no re-send), run 2 halted on a usage figure MAD could not place, and run 3's six
> continuations each spent their 195,000-token allowance with 13 or 14 of 14 or 15 findings unresolved,
> then a 503 from Google halted it. Version 3 changes four things and nothing else:
>
> 1. **D5, the allowances**, raised well above the capped work of D5b, so that a continuation stops on its
>    own work and not on a threshold. No calibration run precedes this version: run 4 records what the
>    work costs (D10).
> 2. **D5b, the work caps (new):** at most **5** findings carried into each continuation, chosen the same
>    way for all three arms, and at most **12** tool steps in one attempt.
> 3. **D9, provider errors:** a pre-body error status (429, 408, 409, 425, 500, 502, 503, 504, 520–524, 529)
>    is a known zero and is re-sent like version 2's 429, with longer waits; a pre-body error that is not
>    re-sent ends its attempt as a known zero and latches no halt; **an unknown amount fails only its own
>    slot**, and the run halts only when unknown amounts reach the bound of D9.
> 4. **D9, usage figures:** a figure whose cached count exceeds its prompt count, or whose reasoning count
>    exceeds its completion count, is read with that count *added*, not rejected; a non-zero cache-write
>    count is counted as cache write; within one stream the last readable figure is the request's.
>
> D1–D4 and D6–D8 are version 2's, word for word, except D6's recall, precision and new counts and D7's
> *Unknown usage*, which say what the caps and containment change. D10 records runs 1 to 3.
>
> **Freezing, pinning and authorizing are three separate decisions, all the human's**, exactly as in version
> 2: freezing sets `status: frozen`, a `frozen_on` date and the `frozen_hash` by the reader's rule (the
> `frozen_hash:` line replaced by the literal `frozen_hash: PENDING`, nothing else altered, the file's bytes
> hashed with SHA-256, recorded as `sha256:<hex>`); pinning records that version and hash in
> `VARIANT_PROTOCOL`; authorizing is the budget owner closing gate 14 for the run `VARIANT_EVALUATION_RUN`
> names. `bun run paired --check` runs a launch's stages 1 to 3 without reserving it.

## D1. Scope

As version 2: only a debate-variants schedule (schedule version 2, design `debate-variants`), sealed for the
**api-key route**, in **token accounting**. Attempt accounting and the OAuth route are not defined for this
design. One or several providers may serve the roster (`--provider-id` groups); every rule here applies to
each provider's requests alike.

## D2. The arms, and the intervention

Version 2's, word for word: each block's shared prefix (discovery and clustering) is forked into three
continuations that differ only in two debate options, all under the shipped routing policy.

| Arm | Routing policy | `debateReferences` | `debateMissingEvidence` |
|---|---|---|---|
| `baseline` | `shipped` | false | false |
| `references` | `shipped` | true | false |
| `open-questions` | `shipped` | false | true |

The mapping is sealed into the schedule's config and every arm's manifest records the options it ran with;
a reader holds both to this table.

## D3. The change and the labels

Version 2's, word for word: the seeded change (`SEEDED_CHANGE`, diff hash
`sha256:cea5679939f5cb4ccd90230a4eddde861119f375ced04cad474fc2b0ec57e213`), never read from the reviewed
worktree; the fixture seal `labelled-change-1` (material hash
`sha256:76523deb36aee41eb6ce9aaf1f9a51efbde5b404f839b1b20483016968fd848d`, labels hash
`sha256:8e95a53afd7ef9216715f90e9a6f28b34c6b60ecca3bff1882eefb83b8a75105`); the 13 planted defects
(`SEEDED_DEFECTS`) as labels, whose answer keys are never inside the reviewed worktree.

## D4. The schedule

Version 2's, word for word: 3 blocks and 9 continuations; one prefix per block; the arm order drawn from
one cryptographic byte (redrawn while 252 or more) as one of the twelve 3×3 Latin squares, by version 2's
rule; the schedule sealed before any admission, binding this protocol's id, version and hash, the fixture
seal, the code revision, the roster and providers, the change's diff hash, every non-intervention setting,
the arm options of D2, the allowances of D5 and the caps of D5b.

## D5. The unit, and the allowances

The unit is **ledger tokens**: input, output, reasoning, cache read and cache write, summed, as in version 2.

The thresholds, as literals. **These literals are the contract.**

| Threshold | Tokens | What it bounds |
|---|---|---|
| global | **16,000,000** | known persisted spend over every category of this bundle root |
| Blocks | **14,500,000** | known spend of the Blocks category |
| prefix | **300,000** | new consumption of one block's shared prefix |
| continuation | **1,500,000** | new consumption of one arm's continuation in one block |
| run cap | **1,800,000** | each run's own attributed `tokenCap`, enforced by the run, the inherited prefix included |

- **Where the figures come from.** Run 3 (`ablation/evidence/debate-variants-evaluation-run-3-2026-11-20.json`)
  measured, per continuation on its roster, 42,779–83,211 tokens for the whole debate of 14–15 findings
  (one continuation's debate, cut short by the 503, excepted) and 108,798–158,682 tokens of judging that
  reached a verdict on only one or two findings, cache reads included: on that evidence, judging costs
  roughly 70,000–100,000 tokens per finding. Five findings (D5b) then put a continuation at roughly
  400,000–550,000 tokens, an estimate from an incomplete run. The continuation threshold is about 2.7 times
  its top, and the prefix threshold about 4 times run 3's largest prefix (72,271; its other was 50,703, a
  spread of 1.43 between two draws). They are set this high on purpose: a continuation cut by a threshold
  measures the threshold, and run 3 failed on thresholds too low, while a high one only raises the most
  that admitted work can reach. The run cap is the prefix plus one continuation.
- The sum of the phase thresholds is 3 × (300,000 + 3 × 1,500,000) = **14,400,000**. The Blocks threshold
  leaves a margin of **100,000** above it, and the global threshold a margin of **1,500,000** above the
  Blocks threshold.
- **Thresholds, not bills**, as in version 2: every test is `spent < limit` at admission, admitted work may
  overshoot, the overshoot is reported and never borrowed, and none of these figures is a maximum bill
  (D10).
- Every arm's continuation has the same limit.

## D5b. The work caps (new in version 3)

Both caps apply to every arm alike, are sealed in the schedule, and are recorded in every manifest.

- **Findings carried into a continuation: at most 5.** After the block's shared prefix clusters its
  findings, the same at most five of them are carried into each of the block's three continuations,
  chosen from the clustered pool by: effective severity, highest first; then the number of models that
  raised the finding (its co-discovery count), most first; then the finding's canonical id, ascending in
  lexicographic code-unit order. Every other finding of the pool is **not carried** in that block: it is
  removed from each continuation's findings before routing, so it is neither routed, debated nor judged in
  any arm, and it appears in no continuation's route, debate or judge counts. A finding not carried is
  recorded with that reason; it is **not** a finding left unresolved, not denied work (D9), and distinct
  from a finding the judge could not examine because no reviewer model was left (`notExamined`) and from a
  finding left without a verdict (`unjudged`). The prefix pool and the chosen five are both recorded, so a
  reader can check the choice.
- **Tool steps in one attempt: at most 12.** An attempt's first request and at most 12 further tool steps
  are forwarded; D9 re-sends are not tool steps and do not count toward the cap (D9 caps them on its own).
  The 13th tool step is refused before it is forwarded and recorded as stopped by the step cap. The host
  then ends that attempt without an answer, so the stage fails it as any failed attempt, and MAD's own
  retry policy may retry it once as a new attempt with its own 12 steps. A step-cap stop whose retry
  answers costs the turn nothing and is **not** denied work. When the stop leaves the turn without an
  answer, so that its model drops out of the stage under MAD's ordinary drop-out rule, **that drop-out is
  denied work** and its continuation is failed (D9), whichever arm it happens in. A request refused by an
  allowance (D5) or by a halt (D9) is denied work as in version 2.

## D6. Measures

Version 2's, word for word, except:

- **Planted-defect recall** counts distinct label ids matched by the continuation's upheld findings, as in
  version 2; the denominator is still the 13 labels, so a label whose only matching finding was not carried
  (D5b) is a miss in every arm of that block alike. The report also names, per block, the labels matched by
  the prefix pool and the labels matched by the five carried findings, so a reader sees what the cap left out.
- **Precision:** as version 2, except that each block's page of the blind adjudication sheet holds one
  label per **carried** candidate (D5b) of that block's prefix pool, and a page is filled when every carried
  candidate is labelled; a finding not carried can never be upheld, so it is never labelled.
- **Findings not carried** (D5b) are reported per block, and are never counted as unresolved, not
  examined or unjudged.
- **Tool steps stopped by the cap** (D5b) are counted per continuation and per prefix.
- **Recorded, not compared:** per arm, the OpenRouter backend that served each response (the provider the
  response names), so a reader can see whether the arms met the same backends; and per physical request,
  when it was sent, when its first byte and its end arrived, and per attempt the most tool steps it asked
  for. None of these is a measure the arms are compared on, and none is a gate. A backend that changes
  between arms is reported, and run 4 is not stopped for it.

## D7. Handling of gaps

Version 2's, word for word, except *Unknown usage*:

- **Unknown usage:** a continuation with any turn of unknown usage, or an unaudited ledger, has incomplete
  token cost; its tokens are a floor and the cost gate cannot be met in that block. Under version 3 such a
  continuation is also **failed** (D9), so its contrast is withheld as for any failed continuation.

## D8. Promotion

Version 2's, word for word.

## D9. Halt, stop and completion

Version 2's rules, except where this section says otherwise.

- **Pre-body error statuses are known zeros (new in version 3).** A physical request the provider answers,
  **before any response body**, with one of **408, 409, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523,
  524 or 529** produced no output: it is settled as a **known zero**, marked with its status, and latches no
  halt. While fewer than **five** re-sends of it have been made, the relay re-sends **the same request body
  to the same model** — never another model or provider — after a wait:
  - the wait the response names: `Retry-After` (whole seconds, or an HTTP-date in any of RFC 9110's three
    formats), else `X-RateLimit-Reset` (an epoch in milliseconds, an epoch in seconds, or seconds to wait);
  - if it names none, **10, 30, 60, 120, then 240 seconds** for the first to the fifth re-send;
  - every wait **capped at 300 seconds**; a named wait longer than that is not waited for: the chain ends
    there, as below.

  Each re-send is a further step of the same attempt, admitted before it is forwarded against D5 as any
  step (it is not a tool step, so D5b's cap does not count it), and journaled with `retryOf` naming the
  request it re-sends; version 2's rules on one chain
  per request, valid chains on replay, and the attempt holding no other request while a re-send is pending
  are unchanged. **When the chain ends** — five re-sends made, a named wait over 300 seconds, a refused
  re-send, or the attempt or host request ended — the last request stays a known zero and the host is given
  that error: the attempt fails as a model error, which MAD's own retry policy may retry once as a new
  attempt, admitted as any attempt. **No pre-body error status latches a halt.**
- **Every other status is unknown.** Any other non-success status (400, 401, 402, 403, 404, 413, …) is an
  unknown amount, as in version 2: an error status does not prove that nothing was billed.
- **An unknown amount fails its slot, not the schedule (new in version 3).** A request settled unknown — an
  error status not listed above, a request that failed before any response, a stream that broke, ended
  without a usage figure, or reported an error after it began, or a figure MAD cannot read — stops the
  `RunRecord` it belongs to from spending (that run's `stopOnUnknownUsage`, as in version 2). **Any
  continuation with a request settled unknown, or whose usage is otherwise incomplete, is failed**,
  whether or not a later turn of it was refused, even when the unknown request was its last. The journal
  then **does not latch a halt** for it, and the other slots go on, unless:
  - the request belongs to a block's **shared prefix**: that prefix's run stops spending and the block is
    not forked; its three slots are `not-attempted` with the reason, and the **next block runs**, since no
    halt latched; or
  - it is the **third** request in the schedule's journal (across all blocks, prefixes and continuations)
    settled unknown: the halt latches as in version 2, and every remaining slot is `not-attempted` with the
    reason.

  The other halts of version 2 are unchanged: an uncertain request at reopen and an integrity failure latch
  the halt.
- **Usage figures (new in version 3).** A provider's usage figure is read as version 2 reads it, except
  that a figure is not rejected for these, and each is recorded as read this way:
  - a cached count larger than the prompt count is read as cache read **in addition to** the prompt count;
  - a reasoning count larger than the completion count is read as reasoning **in addition to** the
    completion count;
  - a non-zero cache-write count (`cache_creation_input_tokens`, `cache_write_tokens`,
    `cache_creation_tokens`, top level or in `prompt_tokens_details`) is counted as cache write;
  - within one stream, the **last** event that carries a readable figure is the request's figure, and an
    unreadable figure earlier in the stream does not make it unknown.

  A figure without whole prompt and completion counts is still unknown. Each of these readings counts at
  least as many tokens as the provider reported, never fewer.
- **The turn deadline** is sealed in the schedule: 600 seconds for the turn's own work, plus the most the
  waits of one request's five re-sends can add when each is at the 300-second cap (5 × 300 = 1,500
  seconds), so **2,100 seconds**; no permitted wait can outlast it. A turn past its deadline is ended and
  its open request settled as version 2 settles it.
- **Completion** and **no restart:** version 2's, word for word, except that a block skipped for an unknown
  prefix request (above) leaves its slots `not-attempted`, so a run with one is incomplete.
- **Reported:** as version 2 reports rate limits, for every listed status: each request settled with a
  pre-body error status, each re-send, each planned and actual wait, and each chain's end; and each slot
  failed for an unknown amount, with the request that made it.

## D10. Exposure, and what is not established

- **Not a bill**, as in version 2: the figures of D5 are admission thresholds, and nothing here bounds
  provider pricing or quota.
- **Three live runs** of this design have happened, all incomplete: run 1 (version 1, a 429), run 2
  (version 2, an unreadable usage figure) and run 3 (version 2, two providers: every continuation of blocks
  1 and 2 exhausted its allowance, then a 503 halted it).
- **No calibration run.** A calibration plan (`debate-variants-calibration.md`, superseded) would have
  measured three blocks on run 4's roster, the shape of run 4 itself, so the human chose to freeze this
  version with high thresholds and let run 4 record the costs. Whether D5's figures suffice is **not
  established** until a run under them completes; the costs run 4 records (D6) are what a later version
  may set its thresholds from.
- **High thresholds.** Admitted work may reach the D5 figures: at most 16,000,000 known tokens over the
  bundle root, and 1,800,000 attributed to one run. With two OpenRouter `:free` models on the roster, the
  priced spend is mostly Google's. The 12-step cap and the 2,100-second turn deadline are not calibrated
  either; D6 records the tool steps and timings that would show whether they came close to binding.
- **Free-tier backends.** OpenRouter may serve a `:free` model from a different backend at any time. D6
  records the backend per response, so a change between arms is visible; nothing here prevents it.
- **Pre-body errors.** That a pre-body error status billed nothing rests on the provider producing no output
  for it; no provider invoice is checked.
- **Containment.** Up to two requests across the schedule can be settled unknown without halting it; their
  amounts are not known, so the schedule's known spend is a floor, and no figure here bounds them.
- **Step-cap stops.** A turn stopped by the step cap and answered by its retry costs the retry's tokens; a
  drop-out the cap causes fails its continuation. Neither is shown not to fall more on one arm than another
  (the open-questions arm hands the Fact-Checker more to check); D6 counts the stops per continuation.
- **Added counts.** The usage readings of D9 may count tokens a provider also counted inside another field;
  they never count fewer than the provider reported.
- **The caps change what is compared.** With five findings carried per block, every arm debates and judges
  the same five; a variant's effect on the other findings of the pool is not measured.
- **Blinding is procedural** (D6), as in version 2.
- **Tested on fakes only** until a live run under this version: the re-sends, containment, usage readings
  and caps are exercised on local upstreams and journals in temporary directories, and by the zero-bill
  provider-routing probe and `bun run paired --check` on the real host.
