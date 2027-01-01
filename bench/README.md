# @lakar/bench

Benchmark harness for Lakar vs pen.dev: a pen.dev baseline per prompt, rounds A–E (one `claude -p` agent per tool), a blind
judge 3×, and reports `bench/round-<id>.md|json`, `bench/score-<prompt>.md|json` (official rounds ≥ 2:
`bench/round-<n>/score-<prompt>.md|json`).

- **Related AD:** AD-13 (frozen protocol, C7: the judge text has no tool names or internal terms).
- **Dependency direction:** `bench → schema` only (its own lakard HTTP client, without importing mcp/daemon).

## Commands

```bash
/opt/node-26/bin/node bench/dist/cli.js pendev-baseline [--prompts X,Y] [--dry-run]
/opt/node-26/bin/node bench/dist/cli.js round --round <uji-k|n> [--dry-run] [--resume]
/opt/node-26/bin/node bench/dist/cli.js rejudge --from <uji-k|n> --label <slug> [--resume] [--dry-run]
/opt/node-26/bin/node bench/dist/cli.js rubric-snapshot [--version <v>]
/opt/node-26/bin/node bench/dist/cli.js practice [--series practice|effects|polish] --iter <k> [--only P1,P3] [--reuse-pendev <j>|P8=1,P9=1] [--resume] [--dry-run]
```

## Protocol A–E and per-prompt hashes

`bench/protocol/` holds the wrapper, the golden prompts A–E (`prompts.json` = the golden-set blockquotes exactly, C7 (a)) and
the config (`protocol.json`, `promptIds` A–E). The baseline guard uses a **hash per prompt** (`promptHash`): sha256 of canonical
JSON (sorted keys) `{scheme: "lakar-bench-prompt/1", wrapper, config (protocol.json without promptIds), prompt}`. Adding a prompt
does not change the hashes of other prompts; changing the text of one prompt changes only that prompt's hash; changing the wrapper
or another config field changes all of them. `protocolHash` (the bytes of the three files) is still recorded as information.
`bench/mcp/pencil.json` is not hashed (the tool version is checked separately).

- **G0 migration:** `bench/protocol/legacy/907cb36f/` = a frozen snapshot of the G0 protocol (`git show 925c66d:bench/protocol/*`).
  `bench/baseline-pendev.json` gains `promptHashes {A, B}` (computed by code from that snapshot) and `promptHashMigration
  {fromProtocolHash, legacyDir, date}`; other fields are untouched. Tests prove `protocolHash(legacy)` = `907cb36f…`,
  the legacy wrapper/prompts = the content of the old baseline, and the A/B prompt hashes from legacy = from the new protocol = the recorded ones.
- **Baseline per prompt** (`bench/src/baselines.ts`): index `bench/baseline-pendev.json` + `bench/baseline-pendev-<IDS>-<date>.json`.
  A prompt covered by several files uses the latest `date`; the others are recorded as superseded. A prompt with fewer successes
  than `runsPerPrompt` is not used. A file without `promptHashes` = a problem (no fallback to the whole hash).
- **`pendev-baseline [--prompts X,Y] [--dry-run]`:** default = the prompts without a valid baseline (not measured yet, or the prompt
  hash, model, Claude Code or pen.dev desktop ≠ baseline). The interleaved series has only the selected prompts (C1 D1 E1 C2 …;
  `seriesOutcome` with the selected prompts). Exclusive output `bench/baseline-pendev-<IDS>-<YYYY-MM-DD>.{md,json}` with
  `promptHashes` (already exists → exit 64, also in a dry run); the G0 `bench/baseline-pendev.{md,json}` is never overwritten.
  `--dry-run` prints the baseline status, hashes and argv per prompt without spawning.
- **Binding sizes C–E** (`GOLDEN_BOARD_SPECS`): C 1440×1024 and E 1440×900 exactly; D width 390 with height ≥ 844
  (`heightMode: 'min'`, whatever the rubric version). A/B still follow `sizeRuleFor`.

## Judge rubric (v2) and snapshots

The judge rubric is built at runtime from DESIGN.md Lampiran B and the golden criteria of the protocol prompts (`promptIds`,
now A–E; both are excluded from git). The current rubric is **v2.3** (story 2.2, 2026-11-19): golden B1 = a board 390 wide and
≥ 844 high (not exactly 390×844); D2 = one long board 390 wide (the height follows the content, min 844), with the header at the
top and the payment bar stuck at the bottom, not two boards or a combined strip. Snapshots v1–v2.2 only hold the A/B judge text
and are not changed. The history is kept tracked in `bench/rubric/`:

- `rubric-snapshot` writes `bench/rubric/v<ver>/{lampiran-b.md, golden-kriteria.md, judge-text-<id>.md}` for every protocol
  `promptIds` entry (v2.3: A–E) exclusively (the dir exists and is identical → no-op; different → error, raise the version) and
  updates `bench/rubric/rubric.json` `{version, date, judgeTextSha256:{A..E}, sourceSha256}`. The version is read from the line
  `Versi rubrik: <v> (<date>)` in Lampiran B; `--version` is only for v1 (no version line yet).
- Rubric v2: eight judge criteria (R1, R2, R4, R5, R6, R8, R9 richness of information & detail, R10 polish of colour &
  components), max score 16. Decision rule v2 (`decide`): T = median total, D = R9 + R10; a loss on appeal
  (D_L ≤ D_P − 2 or R9/R10 0 vs 2) is neutralized to Setara (on par) only when pen.dev breaks the binding brief
  (`boardSizeProblems` of the pen.dev frame, or median pen.dev R1 = 0); Lebih baik (better) needs T_L ≥ T_P + 3 and D_L ≥ D_P.
  The judge does not see the decision rule.
- **Binding size rule (story 24):** `sizeRuleFor(<frozen rubric version of the run>)`. Rubric < 2.2 (or unknown) =
  exact. Rubric ≥ 2.2 = for mobile screen specs (fixed height, width ≤ 480) the same width and a height ≥ the requested one
  (one long scrolling board is valid); landing still only width, app still exact. The same rule is used for the Lakar gate and
  for pen.dev brief violations (symmetric). Golden B1/D2 v2.3 match this rule (test `lakar.test.ts`); the size gate does not
  count boards, so D2 (one long board) is scored by the judge through R1. The version is taken from the run's
  `frozen.json` (rounds: `judge.rubricVersion`, practice: `rubric.version`; `rejudge`: the frozen version of the source round), so
  old reports rendered again do not shift.
- **Sha guard:** every `round`/`rejudge` report records the rubric version and the sha256 of the judge text per prompt; the judge
  text is also copied to `<run>/judge/<prompt>/judge-text.md`. Official rounds are aborted (`officialFreezeProblems`) and
  `rejudge` refuses to run when the current judge text sha ≠ `bench/rubric/rubric.json` (DESIGN.md/golden-set.md
  changed without `rubric-snapshot`).

## Judging again (`rejudge`)

Judges the PNG strips of an existing round (`bench/round-<from>.json` + `bench/runs/rounds/<from>/*.png`) again with the
current rubric, without design agents: only the `claude -p` judge (3 repeats per prompt, X/Y labels randomized with `crypto`,
blind as in `round`), without lakard, without pen.dev, without touching `.pen`. Run status and Lakar gate come from the source.

- Preflight before spawning: the source strips and report exist (the message names the path), the judge text passes the leak
  guard + C7, sha = `rubric.json`. `--dry-run` prints the judge text, sha and argv without spawning.
- An existing label (`bench/runs/rejudge/<label>/` or `bench/rejudge-<label>.md`) is refused (exit 64);
  `--resume` reuses `ok` repeats.
- Raw output is gitignored in `bench/runs/rejudge/<label>/`; tracked report `bench/rejudge-<label>.md|json`
  (source, model, Claude Code, HEAD, rubric version, sha per prompt, median score + range, T and D, v2 decision vs
  source decision vs Adam's decision, R9/R10 evidence per repeat, pen.dev brief violations, cost). For `--from 1`
  the report also scores the calibration pass threshold set before the run; other rounds = hold-out, only reported.

## Skill practice (`practice`)

Practice tests Lakar skill revisions on four practice prompts (`bench/practice/prompts.json`, P1–P4, not A–E) with the same
runner, wrapper (`bench/protocol/wrapper.txt`, read-only) and current-rubric judge as `round`.
**Practice is not the G0 gate**: the G0 decision comes only from official A/B rounds. The results are used to iterate the skills.

- **Frozen prompts:** the sha256 of `prompts.json` is locked in `bench/src/practice/prompts.ts` (`PRACTICE_PROMPTS_SHA256`);
  the loader refuses other content. Test `tests/practice-prompts.test.ts`: the sha, no 6-word n-gram of prompts A–E (the standard
  closing sentence removed), no golden Kriteria/Prosedur/Risiko phrases or banned tokens, product names not in the golden set.
  `tests/skills-c7.test.ts` treats the practice text and product names as banned sources/tokens for skills.
- **Judge:** the judge text is built without golden criteria (`buildJudgeTextWith(design, undefined, prompt)`: the criteria part
  is replaced by one neutral sentence). Preflight requires rubric `rubric.json` (≥ 2.1, version recorded in `frozen.json`) = the
  version line of Lampiran B and the Lampiran B sha = the snapshot, then the judge leak guard + C7 (target `c7Targets` + the
  rendered practice prompts).
- **Run:** per prompt pen.dev (through `runOne`, a verified new document), then Lakar; one run per tool per prompt per
  iteration (C8). Before a run, other bench Lakar documents (`runs/rounds` + `runs/practice`) are archived and lakard is
  **always** restarted, then `startedAt` must be > the latest mtime of `packages/*/dist`. `frozen.json` records HEAD, porcelain,
  skill sha, dist sha, claude/pen.dev versions, prompt and judge text sha.
- **Decision:** strip → judge 3× → `aggregateScores` → `decide` v2 with `lakarGate` using the pen.dev wall time of the same
  prompt as the time baseline (≤ 1.5×) and the size from the prompt spec (`boardSizeProblemsFor`). An iteration passes when
  Lakar is Setara/Lebih baik on ≥ 3 of 4 prompts and on every prompt time ≤ 1.5 × pen.dev, Lakar emoji (a)/(b)/(c) = 0,
  layout_check gate = 0.
- **`--reuse-pendev <j>` or `--reuse-pendev P8=1,P9=1`:** the pen.dev run of iteration j is used as is for all prompts, or per
  prompt according to the map (recorded per prompt in the report, its cost is not counted again); prompts outside the map run a
  new pen.dev. Incomplete source iteration → Abort before spawning. When every prompt reuses, preflight does not require the
  pen-desktop service to be active; when there is a new pen.dev run, the pen-desktop preflight and the pen-desktop restart after
  the series apply (the `.pen` md5 guard always runs). `--resume` only repeats `aborted`/`invalid` runs.
- **Budget:** max 8 iterations (iterations 4–6, confirmation iteration 7, then iteration 8 = a full repeat of iteration 7, which
  was voided by a harness defect; opened by Adam 2026-11-18); cumulative cost (from `bench/practice-<j>.json`) + estimated
  remainder > $58.09 → Abort.
- **Output:** `bench/practice-<k>.md|json` (tracked), Lakar strips `bench/practice/<k>/<P>-lakar.png` (tracked,
  exclusive), raw artifacts and pen.dev strips/`.pen` local in `bench/runs/practice/<k>/` (EULA). Skill iteration log:
  `bench/practice/LOG.md`.
- Archiving Lakar slugs before a run (every series and `round`) scans `runs/rounds`, `runs/practice`, `runs/practice-effects` and `runs/practice-polish`.

### Effects series (`practice --series effects`, story 22)

The second practice series, for visual effects (conic gradient, grain/noise, mesh): two frozen prompts
`bench/practice/effects/prompts.json` (P5 dark landing with effect background, P6 dark mobile onboarding with gradients; sha
`EFFECT_PROMPTS_SHA256`, same loader and tests, n-gram guard also against P1–P4). Runner, wrapper, judge v2.1, `decide`, C8,
`--reuse-pendev` and the `.pen` md5 guard are the same as in the `practice` series; without `--series` the P1–P4 series behaves
as before.

- **Series config** (`SERIES` in `bench/src/practice/main.ts`): max 3 iterations, cumulative series budget $15 (from
  `bench/effects-<j>.json`), passes when P5 **and** P6 are Setara/Lebih baik with the same time/emoji/gate gates.
- **Output:** `bench/effects-<k>.md|json` (tracked), Lakar strips `bench/practice/effects/<k>/<P>-lakar.png` (tracked),
  raw artifacts and pen.dev strips/`.pen` local in `bench/runs/practice-effects/<k>/` (EULA). Iterations > 1 include a table of
  Lakar iteration 1 (before the changes) vs after.
- **pen-desktop restart** (with Adam's permission): once per iteration that runs pen.dev, after the last pen.dev run and
  before the judge (`restartPenDesktopAfterSeries`, `bench/src/sys.ts`): `systemctl restart pen-desktop`, wait for `is-active`
  and one successful pencil MCP read call (`get_app_state`), max 120 s. The result and duration are recorded in the report;
  failure → the report is flagged, the judge still runs. Never with `--reuse-pendev` or `--dry-run`.

### Polish series (`practice --series polish`, story 23)

The third series, for spacing and component discipline: three frozen hold-out prompts `bench/practice/polish/prompts.json`
(P7 light mobile, P8 1440×900 dashboard, P9 landing; sha `POLISH_PROMPTS_SHA256`, n-gram guard also against P1–P6). Config:
max 6 iterations, cumulative budget $34.58 (`bench/polish-<j>.json`; story 23 $15 + story 24 $17.50 after iteration 2;
story 2.16 = $22.58 used after iteration 4 + $12), estimated cost per prompt pen.dev $0.6 / Lakar $1.15 / judge $0.8,
every prompt must be Setara/Lebih baik. Iteration 1 = baseline with the old skill/check (pen.dev + Lakar + judge); iteration 2 =
after story 23 with `--reuse-pendev 1` (C8); iterations 3–4 = story 24 (`--reuse-pendev P8=1,P9=1`: a new pen.dev for P7);
iterations 5–6 = story 2.16 (domain skills, `--reuse-pendev 1`). Extending to 6 iterations / $34.58 = the decision of plan
checkpoint 2.16 (orchestrator, delegated by Adam, 2026-11-19): iteration 6 only when iteration 5 drops from polish-4 or the time
ratio > 1.5, with enough story budget left. The report has a table of iteration 1 vs after; iterations ≥ 3 add the rubric
version per iteration and the pen.dev wall time of iteration 1 vs now. Runs in `bench/runs/practice-polish/<k>/`,
Lakar strips `bench/practice/polish/<k>/`.

## Constraints

- `bench/protocol/*` (per-prompt hashes; snapshot `legacy/`) and `bench/mcp/pencil.json` are frozen; the judge text and the
  agent/judge argv of `round --dry-run` must not change without a new decision. Add prompts only through `prompts.json` + `promptIds`.
- The behaviour of the `claude` process (spawn, arguments, env) and the score/emoji/metric calculations are part of the result;
  refactors must not change them.
- Run artifacts are in `bench/runs/` (gitignored). The transcript fixtures for tests are in `tests/support/stream.ts`.

## Official rounds

One round = all protocol `promptIds` (A–E): the runs per prompt pen.dev then Lakar (10 runs), then the judge 3× per prompt.
Every non-dry-run round (test and official) is aborted before running when a prompt has no valid baseline by hash (not measured,
prompt hash ≠ baseline, baseline file without `promptHashes`); `--dry-run` only prints it.

A plain number ID (`--round 1`, …) is an official round; `uji-<k>` is a test round and skips the checks below.
Before any run, an official round is aborted when `officialFreezeProblems` finds a problem: `git status --porcelain` of the
product + harness code (`packages tools scripts bench/src bench/protocol bench/mcp bench/package.json package.json
pnpm-lock.yaml .mcp.json`) is not empty; per prompt: no baseline yet, or the prompt hash, model, Claude Code or pen.dev
desktop ≠ the latest baseline covering that prompt (Claude Code/pen.dev changed → the freeze fails until the baseline is measured
again); `fonts.missing` is not empty or the pool is not ready; judge text sha256 ≠ `bench/rubric/rubric.json`; lakard
`schemaVersion` ≠ the bench `SCHEMA_VERSION` (f); the photo provider in `/status.photos` is not `unsplash` (g; Unsplash key
installed, plan 1.24); or, after the mandatory lakard restart (also when the archive is empty), lakard `startedAt` is not newer
than the latest `packages/*/dist` files. After the restart, the harness runs one photo rate limit probe (`POST /photos/search`,
a neutral query through a new session): the provider must be `unsplash`, ≥ 1 result, and `fallbackReason` must not start with
`unsplash-`. Probe fails → abort before `frozen.json` and the runs, without automatic retry. The provider, key and probe result
are recorded under the frozen versions. `--dry-run` only prints the check results and the probe and restart plan. The code is
committed before a round so the frozen SHA holds both product and harness.
The report holds the provisional decision, a direction evaluation when it has not passed, and an "Adam's confirmation" section
that only Adam fills in. Old A/B rounds (G0) use `decideG0` and are re-rendered unchanged. A–E rounds (G1) use the
**G1 decision** section (`decideG1`) in place of the G0 one:

- **Lakar G1 gate** = the G0 gate (layout_check gate = 0, size, time ≤ 1.5 × the baseline median of that prompt) + mechanical
  R3/R7 (`technicalScores`, Lampiran B §Kualitas teknis) from the final `layout_check` findings of the Lakar board per rule ID.
  R3 = 2 when LC-07, LC-11, LC-06 are all 0; 1 when their total is ≤ 5; 0 when > 5. R7 = 2 when 0 non-gate errors (rules that
  are not gates per the `@lakar/schema` catalog) and ≤ 3 structural warnings (LC-03/13/14/17/18/21); 1 when ≤ 2 non-gate errors
  and ≤ 8 structural warnings (non-gate errors > 0 are flagged for Adam to check for false positives); 0 otherwise. Rules that
  do not exist yet = 0 findings. R3 = 0 or R7 = 0 → the gate fails (prompt Kalah, lost). A/B and practice rounds do not compute R3/R7.
- **`decideG1`:** cancelled → cannot be decided; passes when ≥ 4 of A–E are Setara/Lebih baik, ≥ 1 Lebih baik, Lakar emoji
  (a) agent input, (b) LC-01a + LC-01b, (c) judge median = 0, and time ratio ≤ 1.5 on every prompt; fails when any emoji > 0,
  ratio > 1.5, or that count can no longer be reached even if the undecided prompts end Lebih baik (e.g. 2 Kalah);
  otherwise (a missing/unscorable prompt that could still change the result, unmeasured time/emoji) → cannot be decided.
- `rejudge` builds and checks the judge text sha only for the prompts of the source round (A/B for G0 rounds); since v2.3
  (story 2.2) the A–E judge texts are snapshotted. `rejudge` still uses the size rule of the source round's frozen version for
  pen.dev brief violations (e.g. round-2 = v2.1 → exact). Official A–E rounds still require the A–E judge text sha =
  `bench/rubric/rubric.json`. Lakar strips are copied to `bench/round-<n>/<prompt>-lakar.png` (tracked, exclusive); pen.dev
  strips and `.pen` stay local in `bench/runs/rounds/<n>/` (EULA, not committed).
Official rounds ≥ 2 write scores to `bench/round-<n>/score-<prompt>.md|json` so the judge evidence of round 1
(`bench/score-<prompt>.*`, referenced by `bench/round-1.md`) is not overwritten. The report also has the ratio of this round's
pen.dev wall time / the baseline median as a drift indicator (not a gate).

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm --filter @lakar/bench test   # = vitest run --root .. bench/
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
