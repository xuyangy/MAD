# MAD release notes

## v1.1.0

v1.1.0 adds the `mad_review` arguments `format` and `stack` and a user config file for plugin users, and opt-in options of the core review for evaluation, and fixes how a change read reports a stop during untracked files. Every v1.0.0 argument is still supported, and `text` stays the default `format`. A user config file that is invalid or that MAD cannot read stops the review before any host request, and so does a config path MAD cannot inspect, such as a symlink on it that leads nowhere; when the file is simply absent, nothing changes.

### Compatibility

v1.1.0 targets opencode-ai 1.19.5, used through the TUI and through `opencode run`, as v1.0.0 does. **No recorded live compatibility run through the TUI or `opencode run` covers v1.1.0's runtime changes.** The route verdicts below are v1.0.0's, from runs on `7622913` (TUI, N8) and `59d27dd` (`opencode run`, N7), and they predate every change listed here. In a local, model-free check on `219d8f3`, OpenCode 1.19.5 listed `mad_review`. This checked registration only. [`EVIDENCE.md`, *Changes since the runs*](EVIDENCE.md#changes-since-the-runs) says which runtime changes came after those runs.

| Route | Verdict |
| --- | --- |
| TUI | compatible with listed limitations |
| `opencode run` | compatible with listed limitations |

### For plugin users

- **`format`** (`text` or `json`, default `text`): `json` returns one JSON document, schema `mad.review/1`, in place of the text report, on every result `mad_review` returns ([README, *Using `mad_review`*](README.md#using-mad_review)).
- **A user config file**, `$XDG_CONFIG_HOME/mad/config.json` (when `XDG_CONFIG_HOME` is an absolute path) or `~/.config/mad/config.json`, optional, with `defaults` and named stacks that may set `models`, `exclude` and `preset`. An argument passed to `mad_review` wins over the stack it names, which wins over `defaults`. MAD never reads this from plugin options, the repository under review, the working directory or `OPENCODE_CONFIG` ([README, *User config file*](README.md#user-config-file)).
- **`stack`** (a stack name): picks one of the config file's named stacks for this call.

### For evaluation and the core API

Debate references, open questions and reasoning variants are options of the core `review()` (`ReviewDeps`) and of an evaluation arm, all off by default. `mad_review` does not expose them.

- **Debate references** and **open questions**: opt-in changes to the debate. Debate-variants run 4 compared both with the baseline on one labelled change and one roster and promoted neither; the budget owner accepted it as that evaluation's outcome ([`ablation/DEBATE-VARIANTS-RESULTS.md`](ablation/DEBATE-VARIANTS-RESULTS.md)). Run 4 was an evaluation through MAD's relay, not a compatibility run on either route.
- **Reasoning variants**: a host variant name per stage, sent on every request that stage issues. Whether a provider applied one is not established.

The core also gains **a progress port**: `review()` reports stage snapshots to an optional sink (`ReviewDeps.progress`), which is not an evaluation-arm option. No adapter consumes them, so the OpenCode plugin does not show progress while a review runs.

### Fixes

- A change read that stops while reading untracked files now says how many were listed and how many were fully read, and for a budget or deadline stop it suggests git ignore rules for unrelated untracked files, or an explicit ref range, which reads committed history only.

The other fixes since v1.0.0 are in the evaluation tooling and the core's fork of a prepared review, which `mad_review` does not use: an evaluation run stopped by unknown usage now says so instead of naming the budget, a forked branch can no longer be given a run id its own record already names, and the debate-variants reader checks the tool-step cap per turn.

### Known limitations

v1.0.0's known limitations below still hold, and so do these:

- The OpenCode plugin does not show progress during a review.
- On first start with an external plugin and a fresh config directory, OpenCode 1.19.5 can fetch `@opencode-ai/plugin` from npm. In a local check, startup took about 32 seconds with either MAD or a trivial plugin. Allow extra time before checking the tool list.
- A working tree with very many untracked files can still use up the change read's time limit; the stop now says how far it got.

## v1.0.0

MAD reviews a code change with several models at once, inside OpenCode. Each model reviews the change on its own, contested findings are debated, and a judge checks each finding against the code. The report says every way the run was degraded, stopped or left incomplete.

### Compatibility

v1 targets opencode-ai 1.19.5, used through the TUI and through `opencode run`. No other host version or route is targeted.

| Route | Verdict |
| --- | --- |
| TUI | compatible with listed limitations |
| `opencode run` | compatible with listed limitations |

The release gate rested on one authorized live run per route: `opencode run` on 2026-11-16, and the TUI on 2026-11-17. The TUI's re-check run on 2026-11-16, N6, was *not compatible*: fewer verified model lineages answered than were selected after an ordinary drop-out, and MAD did not warn about it. MAD now warns in that case, and the 2026-11-17 TUI run showed the warning. The runs, the criteria and the revisions they used are in [`EVIDENCE.md`](EVIDENCE.md).

**Validation update after the release (2026-11-18).** An authorized `opencode run` run after the tag, N7, on the same runtime code as v1.0.0, now carries that route's verdict in place of the 2026-11-16 run; the verdict is unchanged. It pinned three models, one of them an OpenRouter model, and all three answered. The tagged copy of these notes predates this update.

### What is in v1

- `mad_review`, one OpenCode tool, with the arguments `target`, `slots`, `lenses`, `budget`, `preset`, `models` and `exclude` ([README, *Using `mad_review`*](README.md#using-mad_review)).
- Discovery by several models in parallel, chosen from the providers the host already has configured, preferring distinct model families and using only models the host declares able to call tools. `models` pins models and `exclude` keeps models out.
- Optional lenses: extra discovery turns that narrow what a model looks for. Lens findings add coverage and carry no co-discovery fraction.
- A co-discovery fraction for findings that several pool models raise independently.
- The presets `quick`, `normal` and `paranoid`, which set the co-discovery threshold, the lenses, peak concurrency and the default budget. A finding below the threshold, or a critical one, is debated.
- A judge that checks each finding against the code, with a `git blame` MAD runs itself, read-only.
- Recognised provider refusals are not retried; a refused discovery pool slot that was not pinned is replaced once, from a route that was not refused.
- A token admission budget, with a report that marks overshoot, unknown usage and anything the budget left unresolved.
- An optional debug dump of each run (`MAD_ARTIFACTS`), written only outside the repository under review.

### Installation

MAD is a private source checkout, not published to npm. Install its dependencies from the checkout's root with Bun 1.4.3, the version CI uses:

```sh
bun install --frozen-lockfile
```

Then add the checkout's absolute path to the `plugin` list of an OpenCode config file as a `file://` entry. The full steps are in the [README, *Registration*](README.md#registration).

### Known limitations

These match [`EVIDENCE.md`, *Residual limitations*](EVIDENCE.md#residual-limitations) and the [README, *Known limitations*](README.md#known-limitations).

- Replacement of a refused slot, the replacement session's policy check, a refusal in debate or the judge, and a refusal stopping MAD from asking the slots it covers have run only offline.
- A model that declares tool calling can still have an endpoint that rejects MAD's forced tool choice. `exclude` keeps such a route out, for the reviews it is passed to.
- A model at its usage limit, free or on a paid account, is retried once as an ordinary failure; it is not classified as a refusal.
- Few models may answer, and a model may judge its own finding.
- MAD's lineage table does not know every model's family; an unknown one is reported and not counted as a distinct lineage. Which upstream OpenRouter routes a model to, and its logging and retention terms, are not established by MAD.
- The tool-calling filter's exclusions, and refusing a review when no offered model declares tool calling, were not exercised live.
- The budget is an admission budget, not a spend cap. A known token total is a floor when a turn's usage is unknown, the host may bill steps MAD does not meter, and the outer agent's usage is not metered.
- A finding's line is the reviewing model's citation; findings on one defect at different lines may not be merged.
- Which version of the host's authentication plugin loaded is unknown, and the host's config merge was not read in full.
- Four refusal shapes stay ordinary failures. `serverUrl` is not a supported plugin route.
- If the same worktree is opened under another spelling of its path, MAD does not recognise that it is quarantined.
- A very large diff, or a git helper that writes a lot of output, is held in memory in full.
- A working tree with very many untracked files can use up the change read's time limit, and the review then fails instead of starting.

### What v1 does not claim

One run per route is a bounded compatibility check. v1 makes no claim about reliability in production, about another host version, or about whether MAD's reviews are useful on your changes.

### License

GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [`LICENSE`](LICENSE).
