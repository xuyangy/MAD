# MAD — multi-agent debate code review for OpenCode

MAD adds the `mad_review` tool to OpenCode. Several models review your Git changes independently, debate disputed findings, and send them to a judge. You get a ranked report showing what the reviewers found, how many answered, and what they left unresolved. MAD leaves your repository unchanged.

**Compatibility** — MAD targets OpenCode 1.19.5. The [live checks](EVIDENCE.md) covered the TUI and `opencode run` before the [v1.1.0 runtime changes](RELEASE-NOTES.md). Those changes have only been checked offline.

## Quick start

You'll need Git, Bun 1.4.3, and OpenCode 1.19.5 with a provider already configured. At least one available model must be able to call tools and return structured answers.

### Installation

1. **Clone MAD somewhere you can keep it**, outside the repository you want to review. Install dependencies with Bun 1.4.3, the version CI uses. The last command prints the plugin URL to copy.

   ```sh
   git clone https://github.com/xuyangy/MAD.git
   cd MAD
   bun install --frozen-lockfile
   bun -e 'console.log(require("node:url").pathToFileURL(process.cwd()).href)'
   ```

2. **Enable the plugin.** To register it with OpenCode 1.19.5 for all projects, open or create `~/.config/opencode/opencode.json` (or `$XDG_CONFIG_HOME/opencode/opencode.json` if set). Replace the example URL with the one you copied. If you already have a `plugin` array, append the URL and keep your other entries and settings.

   ```json
   { "plugin": ["file:///absolute/path/to/MAD"] }
   ```

   For a single project, use that project's `opencode.json` or `.opencode/opencode.json` instead. You can also use the config file named by `OPENCODE_CONFIG`.

3. **Restart OpenCode** in the repository you want to review. OpenCode loads MAD directly from the checkout, so keep it at the registered path.

### Run your first review

**Before you start**, run `git status --short` in your project. The default review includes staged changes, unstaged edits and **untracked files**. MAD sends the change to the models it selects from your configured providers. Check for sensitive files and expect possible provider charges. The [token budget](#what-the-cost-figures-mean) can be exceeded.

In the OpenCode terminal interface (TUI), ask the agent to run the review.

> Use mad_review to review my uncommitted changes with the quick preset. Show me the report.

You can also run the same request from your project's terminal.

```sh
opencode run "Use mad_review to review my uncommitted changes with the quick preset. Show me the report."
```

Look for a `mad_review` tool call. The plugin returns the report when it finishes, with no live progress display. If the tool is missing or the review stops, see [Troubleshooting](#troubleshooting).

### Read the result

If three reviewers answer and find nothing, the report includes this line.

```text
No findings were raised by the 3 model(s) that answered.
```

Check how many models answered before relying on the result. If only one answered, that model may also have judged its own findings. For a report with findings, start with the highest-ranked claims and their verdicts. Check `UNRESOLVED` for claims the judge couldn't decide.

## Common requests

Ask your OpenCode agent to call `mad_review`. Each example gives the tool arguments for one request.

| Goal | Prompt |
|------|--------|
| Review committed changes on your branch | Call `mad_review` with `{"target":"main...HEAD"}`. |
| Request two reviewers with a smaller budget | Call `mad_review` with `{"slots":2,"budget":200000}`. |
| Add a security review | Call `mad_review` with `{"lenses":["security"]}`. |
| Skip a model that refuses requests | Call `mad_review` with `{"exclude":["anthropic/claude-opus-5-5"]}`. |
| Get a machine-readable report | Call `mad_review` with `{"format":"json"}`. |

Replace `main` with your base branch. The three-dot range compares the common ancestor with `HEAD` and leaves out uncommitted work.

## Presets and costs

MAD requests three reviewers by default. Choose `quick` to send more findings straight to the judge, `normal` for the default review, or `paranoid` for three additional focused reviews. A lens gives a reviewer a specific topic to investigate.

| Preset | Co-discovery threshold | Lenses | Peak concurrent turns | Default budget (tokens) |
|--------|------------------------|--------|-----------------------|-------------------------|
| `quick` | 0.5 | none | 4 | 400000 |
| `normal` | 0.8 | none | 4 | 450000 |
| `paranoid` | 1 | `security`, `reliability`, `outsider` | 6 | 650000 |

A finding raised by at least the threshold fraction of the models that answered goes straight to the judge. Below it, the finding is debated. A critical finding is debated at any threshold. Each lens is another discovery turn, so `paranoid` with the default 3 slots runs 6 discovery turns rather than 3.

## What the cost figures mean

- **Tokens, not money.** MAD counts tokens. What a token costs is your host's and provider's business, and MAD makes no promise about your bill, a quota, latency, or whether the review will be useful.
- **The budget is an admission budget.** It is an admission budget, not a hard bill or quota ceiling. MAD checks it when it admits work: each discovery attempt, each debate round as a whole, each judge step. Work already admitted, a debate round's retries included, can take the total past it. A stage marked OVER in the report shows that overshoot.
- **MAD starts a review it may not be able to finish.** It never refuses up front for cost. When the budget runs out, the report says where the review stopped and lists each undecided finding, with its cause, under UNRESOLVED.
- **Unreported usage may have been billed.** When the host reports no usage for a turn MAD issued, the turn is not counted as free. The report calls the total OBSERVED spend and a floor, says how many turns have unknown usage, and says they may have been billed.
- **Host activity MAD does not see.** MAD does not meter all host retries and tool steps, so the host may bill more than the TOKENS figure.

Every returned review ends with a note, outside the report, naming the budget it ran under and repeating these limits.

## Troubleshooting

| Symptom | What to check |
|---------|---------------|
| OpenCode can't find `mad_review` | Check that the plugin URL points to the MAD directory containing `package.json`. Confirm you installed dependencies there and restarted OpenCode. The first launch may take about 30 seconds while OpenCode fetches its plugin dependency. |
| Nothing to review | Check the current repository and `git status --short`. If you already committed your work, use a range such as `main...HEAD`. |
| No eligible models or fewer answers than expected | Check your providers' credentials, quota and tool-calling capabilities. Read the report for failed models. You can [exclude a model](#using-mad_review) that rejects structured answers. |
| MAD refuses a Git filter | Run `git config --show-origin --get-regexp '^filter\.'` to locate executable filters. Global Git LFS filters can affect every repository. |
| MAD refuses its config file | Check the [optional MAD config](#user-config-file) for invalid keys and make sure it lives outside the repository under review. |

## Compatibility and registration details

See [live compatibility evidence](EVIDENCE.md) for the recorded runs and limitations.

<details>
<summary>Host versions, plugin loading and live review results</summary>

**Status: checked offline; reviewed live on one host version, before v1.1.0's runtime changes.** The behaviour this README describes is checked by an offline test suite with a scripted fake host and fake models (`bun test`). No test here runs against a real OpenCode host. On opencode-ai 1.19.5, two reviews were run by hand, and authorized reviews were run and recorded on each route from 2026-11-12 to 2026-11-18, all on runtime code from before the changes v1.1.0 lists in `RELEASE-NOTES.md`, which no recorded live compatibility run through the TUI or `opencode run` covers; *What a live review showed* and *Target host* below say what they did and did not show. Whether MAD is useful on your changes is a separate, later question.

## Target host

MAD targets opencode-ai 1.19.5, used through the TUI and through `opencode run`. No other host version or route is targeted.

| Route | Status |
|-------|--------|
| TUI | compatible with listed limitations |
| `opencode run` | compatible with listed limitations |

A route's compatibility is not established until a recorded, authorized live run on 1.19.5 shows it. The two hand reviews below predate that record, and they are not validation. The latest verdicts, measured before v1.1.0's runtime changes: both routes are *compatible with listed limitations*, the TUI from a run on 2026-11-17 and `opencode run` from a run on 2026-11-18. The v1.0.0 release gate rested on the 2026-11-17 TUI run and a 2026-11-16 `opencode run` run; the 2026-11-18 run came after the tag, on the same runtime code, and replaced the 2026-11-16 one as that route's evidence without changing its verdict. Each run returned a judged finding and left the reviewed repository unchanged. One run per route is a bounded compatibility check, not a claim about reliability or usefulness. The 2026-11-18 `opencode run` review pinned `anthropic/claude-sonnet-4-6`, `openai/gpt-6-luna` and the OpenRouter model `openrouter/nvidia/nemotron-3.5-lightning:free`; all three answered, no turn failed or was refused, MAD retried none, and it took 64 seconds. MAD's lineage table does not know the OpenRouter model's family, so the report counted two verified lineages, and said so. Which upstream served that model, and its logging and retention terms, are unknown. An earlier `opencode run` review, on 2026-11-16, pinned three models, and `anthropic/claude-opus-5-5`'s endpoint rejected the forced tool choice MAD's structured answers use, although the same model worked as the outer agent; MAD recognised the rejection as a capability refusal and did not retry it, and because the slot was pinned it was not replaced. Only `openai/gpt-6-luna` answered there, and the judge ran on that same model. The TUI was not compatible after its 2026-11-16 run: three verified model lineages were selected, two answered after an ordinary drop-out, and MAD's report did not warn that fewer verified lineages answered, a warning the criteria require; MAD then warned only after a refusal. MAD now warns whenever fewer verified lineages answer discovery than were selected, whatever the cause, and the 2026-11-17 TUI run showed it: one slot was pinned to `openai/gpt-6-luna` and `exclude` kept `anthropic/claude-opus-5-5` out; MAD chose `anthropic/claude-sonnet-4-6` and `opencode/deepseek-v4.1-flash-free` itself; `openai/gpt-6-luna` failed both attempts on its account's usage limit, the free model hit its usage limit, and the report warned that one of three verified lineages answered. The review rested on `anthropic/claude-sonnet-4-6` alone, which also judged its own finding. A free `opencode` model hit its usage limit in the 2026-11-16 `opencode run` review and the 2026-11-17 TUI review (`nemotron-3.5-lightning-free` and `deepseek-v4.1-flash-free`), and the host kept retrying it with its next try scheduled past MAD's turn deadline. MAD stopped waiting at its first read of the host's session status, about five seconds in, and retried each such turn once as an ordinary failure, which stopped the same way. Neither usage limit is treated as a refusal. The TUI review took 2 minutes 43 seconds, where each attempt on the pinned model's usage limit took about 75 seconds. The runs, the verdicts and every listed limitation are recorded as N7 and the 2026-11-18 `opencode run` verdict, and N8 and the 2026-11-17 TUI verdict, in the validation spec's live-evidence record, which is not among this repository's tracked files. `EVIDENCE.md` is the tracked summary of those verdicts, the runs they rest on and their limitations. The replacement of refused slots, the replacement session's policy check, a refusal in debate or the judge, a refusal stopping MAD from asking the slots it covers, and the tool-calling filter's exclusions have run only in the offline tests.

These are the host facts MAD relies on, and the evidence for each on 1.19.5:

| Fact | Evidence on 1.19.5 |
|------|--------------------|
| How a plugin is loaded from a package | read from the 1.19.3 bundle; in 1.19.5 only the wrapper around a plugin's tools was read, and the loader itself is unverified. Registration was observed by hand on 1.19.5 (historical registration report E1, source commit `12af673`). |
| The plugin reaches the host through the client OpenCode hands it | observed by hand on 1.19.5 in historical hand-review reports E2 (`opencode run`) and E3 (TUI), source commit `f7efaa0` |
| How the review-session permission rules are evaluated | read from the 1.19.5 bundle |
| A `json_schema` prompt's answer is recorded through the host's `StructuredOutput` tool | read from the 1.19.5 bundle |

## Registration

For setup instructions, see [Installation](#installation).

MAD is a TypeScript checkout. It is not published to npm: `package.json` marks it `private`, which only keeps it off the npm registry. Its source repository is public.

| What | Where |
|------|-------|
| package `main` | `adapters/opencode/entry.ts` |
| package export `.` | `./adapters/opencode/entry.ts` |
| package export `./server` | `./adapters/opencode/entry.ts` |
| package export `./core` | `./core/run/review.ts` |
| entry module exports | the default export `MadPlugin`, and nothing else |

The entry module exports only the plugin because the host calls every export of a plugin module as a plugin. MAD's own code imports from `adapters/opencode/plugin.ts`. The `./core` export is MAD's core `review` entry point, used by MAD's own evaluation scripts. OpenCode does not load it as a plugin, and it is not a promised stable public API.

What this rests on, and what it does not:
- **What was read.** The opencode-ai 1.19.3 bundle was read, not run. From it: the config locations above; that a server plugin is taken from a package's `exports["./server"]` or its `main`; that every export of that module is called as a plugin; and how the review-session policy below is evaluated. The opencode-ai 1.19.5 bundle was read the same way for the review-session policy, which it evaluates as described below, and, for the live-run authorization, for how `opencode run` chooses the outer agent's model and handles permission requests, and how a plugin's tools are wrapped. Its plugin loader was not re-read in full.
- **Where the `file://` form comes from.** It is the form this repository's own managed test host uses to load a local plugin package (`ablation/managed-host.ts`).
- **What was verified.** Registration was verified by hand on opencode-ai 1.19.5: `opencode serve`, started with `OPENCODE_CONFIG` naming a file that holds only the `file://` entry above, loaded MAD and listed `mad_review` among its tools (historical registration report E1, source commit `12af673`). That check ran no review and no model.
- **The host's first start.** On first start with an external plugin and a fresh config directory, OpenCode 1.19.5 can fetch `@opencode-ai/plugin` from npm. In a local, model-free check on `219d8f3` on 2026-12-21, startup took about 32 seconds with either MAD or a trivial plugin. Allow extra time before checking the tool list. In that check OpenCode 1.19.5 listed `mad_review`; it checked registration only.
- **What a live review showed.** A review was run by hand on opencode-ai 1.19.5, once through `opencode run` and once in the TUI, each with `{"preset":"quick","budget":100000}` on a scratch repository holding one uncommitted file (historical hand-review reports E2 (`opencode run`) and E3 (TUI), source commit `f7efaa0`). In both, MAD's session-policy check passed, a model returned structured findings, the judge decided them, the host reported usage for the turns that completed, and the repository was left unchanged. Each run also had four failed attempts whose usage the host did not report, so each run's token total is a floor, not its full spend. In both, two of the three models MAD chose dropped out (one provider was out of credits, and one model had no endpoint that supports structured output), so each review rested on one model. Those runs predate the tool-calling filter and the replacement of refused slots described under `slots` below. In the authorized TUI runs of 2026-11-16 and 2026-11-17 (see *Target host*), MAD chose two slots itself from models the host declares able to call tools; each time all 69 models the host offered declared tool calling, so the filter left none out. The filter's exclusions and the replacement of refused slots have not been run against a live host.
- **How MAD reaches the host.** MAD sends every request through the client OpenCode hands the plugin, never to the plugin's `serverUrl`: outside `opencode serve`, OpenCode 1.19.5 passes a placeholder URL that nothing listens on. `serverUrl` is not a supported way for the plugin to reach the host; MAD's evaluation and probe scripts keep it as their transport to a server they start or are given. That client is OpenCode's v1 SDK, whose request types do not declare two fields MAD sends: `permission`, when it creates a review session, and `format`, when it asks for structured output. MAD sends both in the request body, and `adapters/opencode/host-session.test.ts` pins the three session requests it sends this way: create, prompt and delete.
- **What is untested.** No test here runs that registration or a live review. Other host versions are unverified.
- **What the repository does not do.** Nothing in it installs, registers or starts MAD in your host.

</details>

## Using `mad_review`

The plugin adds one tool, `mad_review`. You ask your OpenCode agent to call it, for example "review my working tree with mad_review". The agent fills in the arguments.

| Argument | Type | Default | Bounds |
|----------|------|---------|--------|
| `target` | string | the working tree against `HEAD` | must not start with `-` |
| `slots` | integer | 3 | 1 to 12 |
| `lenses` | list of lens ids | the preset's lenses | at most 8 |
| `budget` | integer, tokens | the preset's default budget | 0 or more |
| `preset` | `quick`, `normal` or `paranoid` | `normal` | one of the three |
| `models` | list of `provider/model` | MAD chooses the whole roster | at most 12 |
| `exclude` | list of `provider/model` | nothing excluded | at most 64 |
| `stack` | stack name | none | letters, digits, `-` and `_`, at most 64 |
| `format` | `text` or `json` | `text` | one of the two |

- **`target`.** Omit it to review uncommitted work: tracked edits and untracked files, against `HEAD`. Pass a ref, a commit or a range such as `main...HEAD` to review that instead; untracked files are then not read. A target that starts with `-` is refused before anything runs, because git would read it as an option.
- **`slots`.** How many discovery models review the change in parallel. MAD fills them from the providers your host already has configured, preferring distinct model families. It uses only models the host declares able to call tools, because OpenCode returns MAD's structured answers through a tool call; a model offered through several providers is used through the first one that declares it, and the report says how many offerings were left out. A declared capability does not guarantee a working endpoint.

  <details>
  <summary>Model refusals, retries and replacements</summary>

  If no offered model declares it, MAD refuses before asking any model. When a provider refuses a request in a way MAD recognises, MAD does not retry it, whether the request was a discovery, debate or judge turn; a refused debate or judge model drops out of that stage and is not replaced. A recognised refusal is an authentication or payment refusal, such as GitLab's no-credits error, or a capability refusal: an `APIError` whose message is exactly `tool_choice: type "tool" and "any" are not supported for this model.`, with `isRetryable` absent or false, whatever its status code (a 401, 402 or 5xx carrying this text is a capability refusal, not an authentication or payment one), which means the route rejects the forced tool choice MAD's structured answers need. A 429 quota error, a 403, GitLab's no-credits text under a provider id other than `gitlab`, or a refusal in the prompt envelope's `result.error` is treated as an ordinary failure. It can receive the ordinary retry if the stop and budget gates permit it; that error alone does not qualify the slot for replacement. For a recognised refusal, once every first-round discovery turn has finished, MAD replaces the refused slot once with a model not in the pool (one a lens already used may be chosen) on a provider and route that were not refused, preferring a model family the models that answered lack, if one is available and the budget admits it; the report names both models, keeps the refused model's row, and the title counts the replacements. A generic 401 or 402 error and a capability refusal each refuse only that route, meaning that model on that provider, so another model on the same provider can be chosen as the replacement, and may be refused the same way. A recognised refusal also stops MAD asking any other slot it covers for the rest of the run, lens slots included: one on the same route, or, for a refusal of the whole provider, one on that provider; this starts at the next stage, the next debate round or the next judged finding, so a turn issued alongside the refused one (in discovery's concurrent first round, or in the same debate round) still counts, and the report names each slot it stopped asking. A slot you pinned with `models` is not replaced, and lens slots are never replaced. If the host offers fewer models than slots, the run continues with fewer and says so.

  </details>

- **`lenses`.** Extra discovery turns, each with a persona that narrows what it looks for. The shipped ids are `security`, `performance`, `maintainability`, `reliability`, `tests`, `privacy-a11y`, `intent` and `outsider`. An unknown id is accepted and its instruction is generated at run time, and the report says so. Lens findings add coverage; they carry no co-discovery fraction.
- **`budget`.** The token admission budget; see [What the cost figures mean](#what-the-cost-figures-mean). `0` starts no model turn.
- **`preset`.** Selects the [review settings](#presets-and-costs) for this call.
- **`models`.** Models to pin, filling slots in the order given before MAD chooses the rest. A model the host does not offer is reported, and its slot is filled automatically. MAD holds no credentials and adds no provider.
- **`exclude`.** Models MAD must not use in this review. Each entry names one provider's offering of one exact model id; the provider is matched without regard to case. The same model through another provider, and another model id the same provider lists for it, stay eligible. An excluded model fills no slot, no lens and no replacement, and a model you both pin and exclude is reported as excluded and its slot is filled automatically. The report names every exclusion and how many offerings it removed, including an exclusion that matched nothing. An entry that is not `provider/model`, or a list longer than 64, refuses the review before any model is asked, and a list that excludes every offering is refused too. MAD does not remember a refusal from one review to the next, so a route you know rejects MAD, such as one that returned the capability refusal described under `slots`, is excluded only for the reviews you pass it to. Why `anthropic/claude-opus-5-5` rejected the forced tool choice in the 2026-11-12 and 2026-11-16 runs is not established.
- **`stack`.** The name of a stack in MAD's user config file (see *User config file* below). Its `models`, `exclude` and `preset` apply where this call does not pass them. A stack the file does not hold, or a stack named when there is no file, refuses the review before any model is asked.
- **`format`.** `text` returns the text report. `json` returns one JSON document in its place, in the same labelled `review report` span, on every result `mad_review` returns, and leaves the title, the result metadata and MAD's notes outside the span unchanged. The document's `schema` is `mad.review/1`. A completed run gives its `state` (`clean`, `degraded` or `stopped`), who stopped it, the numbers of models requested and answered, the budget with observed tokens and turns of unknown usage, warnings and disclosures, the ranked findings, and under `host` the facts MAD's notes state. Each finding has a debate status, a judgment status and a verdict as separate fields, and its claim and path under `untrusted`. When no review ran, `state` is `not-run` and `outcome` says why (`stopped`, `refused`, `failed` or `nothing-to-review`), with MAD's message as `diagnostic` and any cleanup facts under `facts`; such a document has no findings list. Finding ids are local to the run. Warning and other `diagnostic` text is MAD's, but it can quote git, provider and argument text. To read it, take the whole tool output, find the line that opens the `review report` span, find the closing line (the same run of backticks, alone on its line), and parse the lines between them. A transcript a host shortened may have lost the closing line, and nothing makes that parseable.

An argument you pass always beats the preset, including an explicit empty `lenses` list under `paranoid`.

### User config file

MAD reads one config file of its own: `$XDG_CONFIG_HOME/mad/config.json` when `XDG_CONFIG_HOME` is an absolute path, and `~/.config/mad/config.json` otherwise. It never reads plugin options for this, nor the repository under review, the working directory or `OPENCODE_CONFIG`, because OpenCode merges a project's `opencode.json` into the plugin's options, and a change under review must not choose its own reviewers. The file is optional; without it nothing changes.

```json
{
  "defaults": { "exclude": ["anthropic/claude-opus-5-5"] },
  "stacks": { "cheap": { "models": ["openai/gpt-6-luna"], "preset": "quick" } }
}
```

`defaults` and each stack may set `models`, `exclude` and `preset`, under the same rules as the arguments. For each of the three, the argument you pass wins, then the stack you name with `stack`, then `defaults`, then MAD's own default. An empty list is a value: it clears the list it would have inherited. `lenses`, `slots`, `budget` and `format` come only from the call.

MAD resolves the file's path itself, symlink by symlink. A file that exists is refused when any step of that resolution is inside the repository under review, by name or as the same directory. A file that is malformed, unreadable, not a regular file, or holds an unknown key or an invalid entry is refused as a whole. A refused file refuses the review before any model is asked; MAD never applies part of it. When the file took part, or a stack was named, a note outside the report names the file's path and which of the three came from it. The result metadata's `configSources` gives each of the three's source (`argument`, `stack`, `defaults` or `none`) and whether an explicit empty list took effect. The JSON document's `host.config` gives the file's path, the stack named (or `null`) and the same sources.

## How MAD works

Compared to an ad-hoc multi-model review prompt, MAD enforces its review pipeline, safety boundaries and failure accounting in TypeScript:

- **Anti-bias and independence.** Discovery prefers distinct model lineages (`core/roster/select.ts`). Optional persona lenses add coverage without counting toward unprompted co-discovery (`core/stages/cluster.ts`). Before judging, debate speakers are anonymized and their order is randomized per finding (`core/judge/anonymize.ts`), and model-authored prose is fenced as untrusted material separate from MAD-computed facts (`core/stages/judge.ts`).
- **Cost-aware routing and sparse debate.** Findings meeting the preset's co-discovery threshold skip debate and go to a single `verify-independently` judge turn; only contested or `critical` findings are debated (`core/stages/route.ts`). Debate rooms are sparse (author, co-finders and one non-author), batch all of a model's rooms into one call per round, exit early on `converged` or `stalled`, and treat silent slots as abstentions rather than blocking the round (`core/stages/debate.ts`).
- **Decomposed, evidence-grounded judging.** Contested findings go through Extract, parallel Fact-Check and Logic-Evaluate, and Aggregate (`core/stages/judge.ts`). Fact outranks logic (the logic evaluation is advisory), the Fact-Checker receives read-only `git blame` output that MAD runs itself (`core/judge/blame.ts`), and rejected claims remain in the report as `judge-ruled-invalid`.
- **Hard read-only host and git isolation.** Review sessions deny every host tool except `StructuredOutput`, checked before prompting and on every tool call. Git runs read-only with pagers, external diff drivers and network transport disabled; executable git filter drivers and `U+FFFD` filenames are refused (`adapters/opencode/change-input.ts`), and a timed-out git process is sent `SIGKILL` and its worktree quarantined if MAD cannot confirm it ended.
- **Explicit budget and degradation reporting.** Calls are admitted against a token budget (`core/budget/ledger.ts`, `core/budget/limiter.ts`), refusals are classified and unpinned refused slots replaced once (`adapters/opencode/refusal.ts`), and the report discloses every drop-out, lineage shortfall, unresolved item, budget overshoot and observed-floor token total.

These are architectural guarantees verified by the offline suite (`bun test`); slot replacement, debate/judge refusals and multi-model co-discovery/debate have not been exercised in live runs (see *Target host* and `EVIDENCE.md`).

## Evaluation-only options

`mad_review` does not expose these. They are options of the core `review()` (`ReviewDeps`) and of an evaluation arm (`ArmSpec` in `ablation/arms.ts`), all off by default, for measuring whether a change to the debate or to reasoning effort helps before it becomes a default.

- **Debate references** (`debateReferences`, arm `debate.references`) and **open questions** (`debateMissingEvidence`, arm `debate.missingEvidence`). The comparison that would make either a default is fixed in `ablation/DEBATE-VARIANTS.md`.
- **Reasoning variants** (`reasoningVariants`, arm `reasoningVariants`): a host variant name per stage (`discover`, `debate`, `judge`), sent as the prompt's `variant` on every request that stage issues. The report says which variants were configured, and that whether a provider applied one is not established. When the host's model list is supplied as well (`variantCandidates`, which an arm passes), the record and the report list, for each configured stage and each slot that issued a request in it, what the host advertised for that slot's provider and model: `advertised` (the model's variant list names it), `not-advertised` (the model has a variant list, possibly empty, without it) or `unknown` (the host gave no variant list for that model, or listed no such model). This is what the host advertised, not what a provider did.

## What a review runs, reads and changes

**It changes nothing in your repository.** MAD's repository access has no write operation. Outside the repository, the environment variable `MAD_ARTIFACTS` turns on a debug dump of each run, and only that:
- unset or empty: nothing is written;
- `MAD_ARTIFACTS=1` (or `true`, `yes`, `on`): the dump goes to `mad-runs` under the system temp directory;
- any other value: the dump goes to that directory, which must be an absolute path outside the repository under review. A relative path, or one inside the repository, is refused.

When the dump is on, it also holds `session-status.jsonl`: one line for each of the host's session-status answers MAD read while one of its prompts was pending. Each line names MAD's session, slot and turn, and gives the read's order, whether it was answered or failed, and only that session's `type`, `attempt`, `next` and message. `next` is the host's own number, and text is flattened and capped at 300 characters. It also says whether MAD acted on that answer. No other session's status is kept. The message is the provider's text as the host reports it, so it can include account wording.

**It sends the change to each model it asks.** The report's disclosure lists every provider and model in the roster. A slot the report marks NEVER ASKED, a zero budget, or a run stopped early sends it to fewer.

**It runs git, and only git, read-only.**
- MAD's own git processes read the change and, for the judge, `git blame` over the lines a finding cites. Every one runs with pagers, external diff drivers, text conversion, file-system monitors and colour turned off. It runs without the `PAGER` and `GIT_*` variables it would inherit, and with MAD's own `GIT_ALLOW_PROTOCOL`, `GIT_NO_LAZY_FETCH`, `GIT_OPTIONAL_LOCKS` and `GIT_TERMINAL_PROMPT` set in their place, so no network transport is allowed.
- A repository whose effective git config defines executable filter drivers (clean, smudge or process commands) is refused before anything is read, because git could run them while reading. That includes a filter set in your global config, such as the one `git lfs install` writes there, which makes MAD refuse every repository on that machine.
- A submodule is reviewed as its commit pointer only. Uncommitted changes inside a submodule are not read, and the report says so.
- A file name MAD cannot read exactly, or an untracked file that vanishes or cannot be read, is refused by name. MAD never reviews it as an empty or clean file. A name containing the character U+FFFD is always refused, because MAD cannot tell it from bytes that are not UTF-8.

**Review sessions get no host tools.** Every session MAD creates carries the permission rules `* * deny; StructuredOutput * allow`. That denies every host tool, custom tools and delegation to another agent included. `StructuredOutput` is the host's own tool for recording the structured answer every MAD turn asks for. MAD checks the host's record of the rules before prompting a session. A second check refuses any tool call the host routes through the `tool.execute.before` hook for a session MAD created. Each prompt also tells the model that host tools are unavailable and that it should report a check it cannot make as unchecked. If the host does not record the rules MAD sent, MAD refuses to review before asking any model, or stops the run if a later session's rules differ, and says which. MAD's own `git blame` read is not a host tool, and it is how evidence reaches the judge.

The offline tests show that every session request carries these rules and that MAD's own checks behave as described. They use fake requests, so they prove the wiring, not that a real host enforces the rules.

## Stopping and cleanup

When you stop a review in OpenCode, MAD sees the stop and starts no further model turn, retry or git read after it.

- **Model turns already issued.** In OpenCode, MAD stops waiting for model turns it already issued but does not abort them, so they may keep running on the host and be billed. The report says so whenever a turn had been issued.
- **Git processes.** When you stop, or a git read passes its deadline, MAD sends that git process SIGKILL at once, or reports that SIGKILL could not be sent. It then waits a short cleanup period to confirm that the process ended and its output closed. If it cannot confirm that, the report says the process may still be running, gives its pid, and quarantines the worktree until OpenCode restarts. After a change read, MAD reads nothing more in that worktree. After a `git blame` read, it runs no further `git blame` there.
- **Confirmed means observed.** A confirmed cleanup means the git process MAD started was reaped and its output reached its end. MAD does not kill a process group. A helper git started that let go of its output, or wrote it elsewhere, could outlive the kill, and MAD would not see it.

| Limit | Deadline (ms) | Cleanup (ms) |
|-------|---------------|--------------|
| reading the change, all git reads together | 60000 | 5000 |
| one `git blame` evidence read | 60000 | 5000 |
| one model turn | 600000 | — |

These are operational limits, not measured latencies.

## Known limitations

- **Another spelling of the same path.** If the same worktree is opened under another spelling of its path, MAD does not recognise that it is quarantined.
- **Large changes in memory.** A very large diff, or a git helper that writes a lot of output, is held in memory in full.
- **Many untracked files.** A working tree with very many untracked files can use up the change read's time limit, and the review then fails instead of starting.

These are stated so you can plan around them. No fix is implied.

## Development

The offline tests are run with Bun 1.4.3, locally and in CI (`.github/workflows/ci.yml`). The snapshot that checks the repository under review is unchanged needs directory entries as raw name bytes, and stops with an error on a Bun that returns them as strings.

```sh
bun run typecheck
bun run lint
bun test
```

`bun test` includes the offline acceptance scenarios. They drive the real `mad_review` entry against a fake host with a network guard, and each checks that the repository under review is unchanged afterwards. `scripts/readme.test.ts` fails when this README disagrees with the shipped code on registration, arguments and defaults, presets, the session rules, the budget note, the stop note or the limits above.
