# Guided Story Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `guided` mode to Storyweave (passage-by-passage chaptered story writing with durable plot points) alongside the existing `roleplay` mode.

**Architecture:** `story.yaml` gains `mode:` and a `guided:` block; the server reads it at the pinned commit and reports `mode` from `get_scene_context`. Three new server tools (`list_plot_points`, `update_plot_points`, `save_chapter`) store plot points in a new canon file `13_PLOT_POINTS.md` and chapters under `canons/<ID>/chapters/`. The skill becomes a router on `mode` with new guides under `skills/storyweave/guided/`. Roleplay behaviour is untouched.

**Tech Stack:** Node 22 ESM (dependency-free, `node --test`), Python 3 validators (`unittest`, PyYAML), Markdown skill text.

**Spec:** `docs/superpowers/specs/2026-12-17-guided-story-mode-design.md`

## Global Constraints

- Server is dependency-free ESM, Node 22+, host-neutral and Cloudflare-Worker compatible (no `fs`, no Node-only APIs in `server/src`).
- `mode` defaults to `roleplay`; a story with no `mode:` key must behave exactly as today.
- Write tools are dry-run by default (`apply: true` to commit), refused with `WRITES_DISABLED` unless `STORYWEAVE_CHECKPOINT_WRITES=enabled`, commit non-force, and re-read what they wrote (same rules as `capture_visible_tail` / `save_checkpoint`).
- Plot point statuses: `OPEN | DUE | RESOLVED | DROPPED`; types: `immediate | upcoming | long-term`. IDs are `PP-NNN`.
- Guided passage default is 150–400 words; `[[mode guided]]` / `[[mode roleplay]]` switch a session without editing `story.yaml`.
- Plot points live in `canons/<ID>/13_PLOT_POINTS.md`, separate from `05_Open_Threads_and_Unfinished_Business.md`.
- Chapters are Markdown files at `canons/<ID>/<chapter_dir>/NN_<slug>.md`, saved only on the owner's request.
- One skill source in `skills/storyweave/`; no per-mode build.
- Deviation from the spec, forced by MCP: `tools/list` is static, so the new tools always appear; in a `roleplay` story they fail with `WRONG_MODE`.

## Review Focus

- `story.yaml` that the server's mini YAML reader cannot parse (roleplay story must still ground; a warning, not a failure).
- Canon with no `13_PLOT_POINTS.md` or no `chapters/` directory yet (guided story's first session).
- Two chapters or plot-point updates racing: branch advanced between read and commit must fail with a conflict, never overwrite.
- Plot-point ops naming an unknown ID, reopening a RESOLVED/DROPPED point, or adding a duplicate title.
- Chapter text containing a `---` line or an `## ` heading that would corrupt front matter or ledger parsing.

---

### Task 1: Mode loader and `mode` in `get_scene_context`

**Files:**
- Create: `server/src/mode.mjs`
- Modify: `server/src/scene.mjs` (`sceneContext`), `story.yaml`
- Test: `server/test/mode.test.mjs`

**Interfaces:**
- Produces:
  - `MODES = ['roleplay','guided']`
  - `loadMode(snapshot: Snapshot): Promise<{ mode: 'roleplay'|'guided', guided: Guided|null, warnings: string[] }>` where `Guided = { pov: string[], tense: 'past'|'present', person: 'first'|'third', passage_words: [number, number], chapter_dir: string }` (defaults `[]`, `'past'`, `'third'`, `[150,400]`, `'chapters'`). Reads `story.yaml` via `snapshot.optional` and `parseYaml` from `config-yaml.mjs`. A missing file, or a parse failure, yields `{mode:'roleplay', guided:null, warnings:[…]}` (warning only when unparseable). An invalid `mode` value or invalid `guided` field in a parseable file throws `fail('CONFIG_INVALID', …)`. `guided` is null when mode is `roleplay`.
  - `requireGuided(info, tool: string): void` throws `fail('WRONG_MODE', …)` when `info.mode !== 'guided'`.

- [ ] **Step 1: Write failing tests** in `mode.test.mjs` using `fakeGithub` and `Snapshot.open`: no `story.yaml` → roleplay; `mode: guided` with no block → guided with defaults; full block overrides each default; `mode: banana` → `CONFIG_INVALID`; `passage_words: [400,150]` → `CONFIG_INVALID`; `chapter_dir: ../x` → `CONFIG_INVALID`; garbage YAML (`a: [`) → roleplay with one warning; `requireGuided({mode:'roleplay'}, 'save_chapter')` throws code `WRONG_MODE`. Plus: `get_scene_context` on the fake MAIN canon returns `mode: 'roleplay'`, and with `story.yaml` `mode: guided` returns `mode: 'guided'` and a `guided` object.
- [ ] **Step 2: Run** `cd server && node --test test/mode.test.mjs` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement `mode.mjs`** per the interface. In `sceneContext` add `mode`, `guided` and `warnings` (omit `warnings` when empty) to the returned object, nothing else changed.
- [ ] **Step 4: Add to repo `story.yaml`** a commented example: `mode: roleplay   # roleplay | guided` and a commented `guided:` block with the defaults.
- [ ] **Step 5: Run** `cd server && npm test` — Expected: all pass (existing `get_scene_context` assertions still hold).
- [ ] **Step 6: Commit** `git add server story.yaml && git commit -m "feat(server): story mode loader and mode in scene context"`

### Task 2: Extract the atomic commit helper

**Files:**
- Create: `server/src/commit.mjs`
- Modify: `server/src/checkpoint.mjs` (`saveCheckpoint`, the blob/tree/commit/ref/re-read block)
- Test: `server/test/commit.test.mjs` (plus existing `checkpoint.test.mjs` must stay green)

**Interfaces:**
- Produces: `commitFiles(config, fetcher, snapshot: Snapshot, files: {path: string, text: string}[], message: string, codes?: {conflict: string, unverified: string}): Promise<{ commit_sha: string, parent_sha: string }>`. Creates blobs and a tree on `snapshot`'s commit, one commit, non-force `PATCH` of the branch ref; a `WRITE_CONFLICT` from the ref update becomes `fail(codes.conflict, …)`; after landing, re-reads each file at the new commit and `fail(codes.unverified, …)` on mismatch. Defaults: `COMMIT_CONFLICT`, `COMMIT_UNVERIFIED`.

- [ ] **Step 1: Write failing tests**: commits two files in one commit with the fake GitHub (`git.refUpdates[0].paths` has both, `force === false`, parent is the snapshot sha); a `git.advanceOnRef = true` fake yields `COMMIT_CONFLICT`; passing `codes` surfaces the custom code.
- [ ] **Step 2: Run** `cd server && node --test test/commit.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement `commitFiles`** by moving the logic out of `saveCheckpoint` unchanged. `saveCheckpoint` calls it with `{conflict:'CHECKPOINT_CONFLICT', unverified:'CHECKPOINT_UNVERIFIED'}` and keeps its message building and result shape.
- [ ] **Step 4: Run** `cd server && npm test` — Expected: all pass, including every existing checkpoint test.
- [ ] **Step 5: Commit** `git commit -am "refactor(server): share atomic commit helper"` (add the new files first).

### Task 3: Plot-point core, canon template and example data

**Files:**
- Create: `server/src/plotpoints.mjs`, `templates/canon/13_PLOT_POINTS.md`, `canons/EXAMPLE/13_PLOT_POINTS.md`
- Test: `server/test/plotpoints.test.mjs`

**Interfaces:**
- Produces (all pure):
  - `PP_TYPES`, `PP_STATUSES` (see Global Constraints).
  - `type PlotPoint = { id: string, title: string, type: string, status: string, target: number|null, involves: string[], note: string, added: string }`
  - `parsePlotPoints(text: string): PlotPoint[]` — entries are `## PP-NNN — <title>` followed by `- **Type:** …`, `- **Status:** …`, `- **Target:** <int>|unscheduled`, `- **Involves:** a, b`, `- **Note:** …`, `- **Added:** …` lines. Anything before the first `## PP-` is the preserved header. Unknown values, a duplicate ID or a missing Type/Status throw `fail('PLOTPOINTS_INVALID', …)`.
  - `applyPlotPointOps(text: string, ops: Op[], ctx: { chapter: number }): { text: string, points: PlotPoint[], changes: string[] }` where `Op = {op:'add', title, type, target?: number, involves?: string[], note?: string} | {op:'update', id, status?, type?, target?: number|null, note?: string}`. `add` allocates the next `PP-NNN` (max+1, zero-padded to 3) and sets `Added: chapter <ctx.chapter>`; `update` of an unknown ID throws `PLOTPOINT_UNKNOWN`; changing a point that is `RESOLVED` or `DROPPED` throws `PLOTPOINT_CLOSED`; a duplicate title (case-insensitive) on `add` throws `PLOTPOINT_DUPLICATE`.
  - `duePlotPoints(points: PlotPoint[], currentChapter: number): PlotPoint[]` — status `OPEN` or `DUE`, and (status `DUE`, or type `immediate`, or `target !== null && target <= currentChapter`).

- [ ] **Step 1: Write failing tests**: round-trip (`parse(apply(text, []).text)` equals `parse(text)` and the header survives); add allocates `PP-001` then `PP-002`; update resolves and re-parses; each error code above; `duePlotPoints` with points `{immediate,OPEN}`, `{upcoming,target 3,OPEN}`, `{long-term,unscheduled,OPEN}`, `{upcoming,target 2,RESOLVED}`, `{long-term,DUE}` at chapter 3 returns exactly the first, second and fifth; a note containing a line starting `## ` is rejected as `PLOTPOINTS_INVALID`.
- [ ] **Step 2: Run** `cd server && node --test test/plotpoints.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement `plotpoints.mjs`.** Rendering is deterministic (field order as above) so apply→parse→apply is stable.
- [ ] **Step 4: Add the template** `templates/canon/13_PLOT_POINTS.md` (BRANCH GUARD line in the same style as `05_Open_Threads…`, purpose paragraph, field legend, no entries) and `canons/EXAMPLE/13_PLOT_POINTS.md` with two entries (one `upcoming` target 2 about the cracked lens, one `long-term` unscheduled about who paid for the *Marigold* log). Check `scripts/init_canon.py` copies every template file (it renders the whole `templates/canon` tree); if it filters by name, add the new file.
- [ ] **Step 5: Run** `cd server && npm test` and `python3 -m unittest discover -s tests` — Expected: pass.
- [ ] **Step 6: Commit** `git add -A server templates canons && git commit -m "feat: plot point core and canon file"`

### Task 4: `list_plot_points` and guided scene context

**Files:**
- Create: `server/src/chapters.mjs` (read side only here)
- Modify: `server/src/plotpoints.mjs` (add `listPlotPoints`), `server/src/scene.mjs`, `server/src/tools.mjs`
- Test: `server/test/plotpoints-tools.test.mjs`

**Interfaces:**
- Consumes: `loadMode`, `requireGuided` (Task 1); `parsePlotPoints`, `duePlotPoints` (Task 3).
- Produces:
  - `chapters.mjs`: `chapterDirPath(canon, guided): string` (`${canon.path}/${guided.chapter_dir}`), `listChapters(snapshot, dir: string): Promise<{ number: number, path: string, revision: number }[]>` (from `NN_slug.md` and `NN_slug.rK.md`; non-matching files ignored), `currentChapter(chapters): number` = highest saved number + 1 (1 if none).
  - `listPlotPoints(config, fetcher, args: {canon?, pinned_sha?, status?, type?}): Promise<{ status:'OK', canon, grounding_sha, current_chapter, points, due }>`; `WRONG_MODE` in roleplay; a missing `13_PLOT_POINTS.md` returns empty lists.
  - `get_scene_context` in guided mode additionally returns `current_chapter`, `plot_points_due` (the due list) and `last_chapter` (`{number,path}|null`); in roleplay mode its output is byte-identical to before apart from `mode`.
  - Tool `list_plot_points` registered in `tools.mjs` (`READ_ONLY`).

- [ ] **Step 1: Write failing tests** with a guided `story.yaml` and the fake MAIN canon plus `canons/MAIN/13_PLOT_POINTS.md` and `canons/MAIN/chapters/01_arrival.md`, `02_storm.r2.md`, `02_storm.md`: `currentChapter` is 3; `list_plot_points` returns the due point for a target-3 entry and filters by `status`; roleplay story → `WRONG_MODE`; guided story without the plot file → empty; scene context has `plot_points_due`; all calls GET-only.
- [ ] **Step 2: Run** `cd server && node --test test/plotpoints-tools.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** the functions and register the tool (input schema: `canon`, `pinned_sha`, `status` enum, `type` enum; `additionalProperties: false`).
- [ ] **Step 4: Run** `cd server && npm test` — Expected: pass, and update the `tools/list` assertion in `server.test.mjs` to the new tool count if it asserts one.
- [ ] **Step 5: Commit** `git add -A server && git commit -m "feat(server): list_plot_points and guided scene context"`

### Task 5: `update_plot_points`

**Files:**
- Modify: `server/src/plotpoints.mjs` (add `updatePlotPoints`), `server/src/tools.mjs`
- Test: `server/test/plotpoints-tools.test.mjs` (extend)

**Interfaces:**
- Consumes: `applyPlotPointOps`, `listChapters`, `currentChapter`, `commitFiles`, `loadMode`, `requireGuided`.
- Produces: `updatePlotPoints(config, fetcher, args: {canon?, ops: Op[], apply?: boolean}): Promise<{status:'DRY_RUN'|'UPDATED', canon, grounding_sha, changes: string[], points: PlotPoint[], commit_sha?, verified?}>`. Creates `13_PLOT_POINTS.md` from the template header if absent. Commit message: `<CANON> plot points: <first change>`.

- [ ] **Step 1: Write failing tests**: dry run writes nothing (`gh.refUpdates` empty) and returns changes; `apply: true` with writes disabled → `WRITES_DISABLED`; apply with writes enabled commits one file, force false, and the result is verified; missing file is created; `ops` empty → `INVALID_ARGUMENT`-style `fail` (reuse the repo's existing code for bad input in `validate.mjs`); roleplay story → `WRONG_MODE`; branch advanced (`git.advanceOnRef`) → `COMMIT_CONFLICT`.
- [ ] **Step 2: Run** the file — Expected: FAIL.
- [ ] **Step 3: Implement** and register `update_plot_points` (write annotations as `capture_visible_tail`; `ops` as an array of objects with `op` enum, max 20).
- [ ] **Step 4: Run** `cd server && npm test` — Expected: pass.
- [ ] **Step 5: Commit** `git add -A server && git commit -m "feat(server): update_plot_points"`

### Task 6: `save_chapter`

**Files:**
- Modify: `server/src/chapters.mjs` (add `saveChapter`, `renderChapter`), `server/src/tools.mjs`
- Test: `server/test/chapters.test.mjs`

**Interfaces:**
- Consumes: Task 1–5 functions, `applyPlotPointOps`.
- Produces:
  - `renderChapter(meta: {chapter, title, pov, plot_points_advanced, plot_points_resolved, saved_at, revision}, text: string): string` — front matter between `---` lines, then `# Chapter N — Title` and the text.
  - `saveChapter(config, fetcher, args: {canon?, number?: number, title: string, text: string, pov?: string[], plot_points_advanced?: string[], plot_points_resolved?: string[], revise?: boolean, apply?: boolean}): Promise<{status:'DRY_RUN'|'SAVED', canon, chapter, path, files: string[], commit_sha?, verified?}>`.
  - Behaviour: `number` defaults to `currentChapter`; existing number without `revise` → `CHAPTER_EXISTS`; `revise: true` writes `NN_<slug>.rK.md` (K = highest existing revision + 1, min 2) with `revision: K` in front matter and never edits the earlier file. `pov` defaults to `guided.pov`. Slug is the title lower-cased, non-alphanumerics to `-`, max 40 chars. Unknown plot-point IDs → `PLOTPOINT_UNKNOWN`; `plot_points_resolved` set those points `RESOLVED` in the same commit. Appends to the ledger one entry `## <PREFIX>-CH-NN — <title>` / `**Status:** SAVED` / `- <path>` (never `PENDING`, so `pendingEntries` ignores it). One commit containing the chapter, the ledger and (if touched) the plot-point file.
  - A `text` line equal to `---` or starting with `## ` is rejected with `CHAPTER_INVALID` (it would break front matter or ledger parsing).

- [ ] **Step 1: Write failing tests**: dry run lists three files and writes nothing; apply creates `canons/MAIN/chapters/03_the-storm-breaks.md` with the expected front matter and one commit containing chapter + ledger + plot file; resolving `PP-001` flips it to `RESOLVED`; second save of the same number → `CHAPTER_EXISTS`; `revise` writes `…r2.md` and leaves the original byte-identical; first chapter on a canon with no chapters dir → number 1; invalid text and unknown plot-point ID rejected; ledger `pendingEntries` count unchanged after a save; roleplay story → `WRONG_MODE`.
- [ ] **Step 2: Run** `cd server && node --test test/chapters.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** and register `save_chapter` (write annotations; `text` max 200000 chars).
- [ ] **Step 4: Run** `cd server && npm test` — Expected: pass.
- [ ] **Step 5: Commit** `git add -A server && git commit -m "feat(server): save_chapter"`

### Task 7: Draft checks in guided mode

**Files:**
- Modify: `server/src/draft.mjs` (`evaluateDraft`, `validateDraft`, `CHECKS`)
- Test: `server/test/example-canon.test.mjs` (extend) or `server/test/draft-guided.test.mjs`

**Interfaces:**
- Consumes: `loadMode`.
- Produces: `evaluateDraft({..., mode = 'roleplay'})`; when `mode === 'guided'` no `PLAYER_AGENCY` issue is raised and `coverage.checks_run` omits `'player-character agency'`; `validateDraft` loads the mode from the snapshot and returns `mode` in its result. Voice, alias-leak and knowledge-leak checks are unchanged in both modes.

- [ ] **Step 1: Write failing tests** on the EXAMPLE canon with a guided `story.yaml` added to the fake repo: `Ada Vale: I will take the lamp room.` is `PASS_BOUNDED`/no `PLAYER_AGENCY` in guided but still `PLAYER_AGENCY` in roleplay; the existing `KNOWLEDGE_LEAK` case still blocks in guided; result includes `mode`.
- [ ] **Step 2: Run** `cd server && node --test` on the file — Expected: FAIL.
- [ ] **Step 3: Implement** the parameter and the load.
- [ ] **Step 4: Run** `cd server && npm test` — Expected: all pass (existing roleplay assertions unchanged).
- [ ] **Step 5: Commit** `git commit -am "feat(server): guided-mode draft checks"`

### Task 8: Python validator: mode, plot points, chapters

**Files:**
- Modify: `scripts/validate_storyweave.py`, `tests/test_validate_storyweave.py`

**Interfaces:**
- Consumes: the file formats from Tasks 3 and 6.
- Produces: in `validate(root)`: `story.yaml` `mode` must be `roleplay` or `guided` when present; if a `guided:` block exists its fields must satisfy the Task 1 rules; for each registered canon, a `13_PLOT_POINTS.md` (optional) must have unique `PP-NNN` IDs, valid type/status/target; each file in the canon's chapter directory matching `NN_*.md` must have front matter with integer `chapter` equal to its filename number, a `title`, and integer `revision`. Errors are appended in the existing `err(...)` style.

- [ ] **Step 1: Write failing tests** (`ValidateTests`, copying the repo to a temp dir as the existing ones do): `mode: banana` → error containing `mode`; duplicate `PP-001` → error; bad status → error; chapter whose front-matter `chapter` disagrees with its filename → error; a clean repo with the EXAMPLE plot points file still has no errors.
- [ ] **Step 2: Run** `python3 -m unittest tests.test_validate_storyweave -v` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** the checks in `validate`.
- [ ] **Step 4: Run** `python3 scripts/validate_storyweave.py && python3 -m unittest discover -s tests && python3 -m unittest discover -s control/tools -p "test_*.py"` — Expected: pass, exit 0.
- [ ] **Step 5: Commit** `git commit -am "feat(validate): mode, plot points and chapters"`

### Task 9: Skill router and guided guides

**Files:**
- Modify: `skills/storyweave/SKILL.md`
- Create: `skills/storyweave/guided/guided-turn.md`, `skills/storyweave/guided/plot-points.md`, `skills/storyweave/guided/chapters.md`
- Test: `tests/test_build_hosts.py` (extend)

**Interfaces:**
- Consumes: tool names and result fields from Tasks 1–7.
- Produces: `SKILL.md` keeps its roleplay text but opens with a short **Mode** section: read `mode` from `get_scene_context` (or the owner's `[[mode …]]` override); `roleplay` → existing guides unchanged; `guided` → read `guided/guided-turn.md` first. The skill description is widened to mention guided story writing.
- Guide contents (the spec's design is authoritative; the guides must state):
  - `guided-turn.md`: ground once; read `plot_points_due` and tell the owner what is due before writing; the owner directs any grain; write one passage of `guided.passage_words` in the configured POV/tense/person, then stop; no plot armour — characters outside the owner's direction act from their own goals and knowledge; on direction that breaks canon or knowledge, say so out of character in one sentence and offer the nearest consistent version; `((…))` stays out-of-character and `[[…]]` controls stay reserved; `validate_draft` before presenting passages with dialogue or secrets (no player-agency rule applies); `[[mode …]]` is a session override.
  - `plot-points.md`: when the owner says "remember this for later", call `update_plot_points` dry-run first, show the change, apply only after the owner agrees (or has a standing opt-in); how to choose type/target; when a due point should be woven in versus offered; resolving or dropping points; never invent a plot point the owner did not ask for.
  - `chapters.md`: `[[chapter]]` / "next chapter" flow — propose title and one-line summary, assemble the accepted passages verbatim, `save_chapter` dry-run then apply only on the owner's request, revisions via `revise`, suggest a checkpoint afterwards.

- [ ] **Step 1: Write a failing test** in `test_build_hosts.py`: after `build_hosts.py --host claude-code` and `--host chatgpt-codex` into a temp dir, each host's `skills/storyweave/guided/` contains the three guides, `SKILL.md` links to `guided/guided-turn.md`, and every relative `.md` link in `SKILL.md` and the guided guides resolves to a built file.
- [ ] **Step 2: Run** `python3 -m unittest tests.test_build_hosts -v` — Expected: FAIL.
- [ ] **Step 3: Write the guides and edit `SKILL.md`**. Confirm `copy_tree` in `scripts/build_hosts.py` copies subdirectories (it does for `skills/storyweave`); fix it only if the test shows otherwise.
- [ ] **Step 4: Run** the same test — Expected: PASS.
- [ ] **Step 5: Commit** `git add -A skills tests && git commit -m "feat(skill): guided mode router and guides"`

### Task 10: Claude Code commands, docs and end-to-end check

**Files:**
- Create: `hosts/claude-code/commands/plot.md`, `hosts/claude-code/commands/chapter.md`, `server/test/guided-e2e.test.mjs`
- Modify: `control/00c_Command_Reference.md`, `README.md`, `docs/POPULATING.md`, `tests/test_build_hosts.py`

**Interfaces:**
- Consumes: everything above.
- Produces: `/storyweave:plot` (no arguments: `list_plot_points`; with text: propose an add via `update_plot_points` dry-run) and `/storyweave:chapter` (the `chapters.md` close-and-save flow), both in the front-matter style of `commands/lookup.md`. `00c` gains `[[mode guided]]`, `[[mode roleplay]]` and `[[chapter]]`. README gains a short "Guided story mode" section and its status line mentions it; `POPULATING.md` notes `mode:`, the `guided:` block and `13_PLOT_POINTS.md`.

- [ ] **Step 1: Write failing tests**: `test_build_hosts.py` asserts the built Claude Code plugin contains `commands/plot.md` and `commands/chapter.md`. `guided-e2e.test.mjs`, on `repoFiles()` plus a guided `story.yaml` and the EXAMPLE canon with writes enabled: `get_scene_context` → guided, due list contains the target-2 lens point at chapter 2; `update_plot_points` adds a point; `save_chapter` saves chapter 1 resolving nothing, then chapter 2 resolving `PP-001`; `list_plot_points` afterwards shows `PP-001` RESOLVED and `current_chapter` 3; materialise the final repo to a temp dir (as the existing example-canon test does) and run `python3 scripts/validate_storyweave.py --root <dir>` expecting exit 0.
- [ ] **Step 2: Run** both — Expected: FAIL.
- [ ] **Step 3: Write the commands and docs.**
- [ ] **Step 4: Run the full suite**: `cd server && npm test && cd .. && python3 -m unittest discover -s tests && python3 -m unittest discover -s control/tools -p "test_*.py" && python3 scripts/validate_storyweave.py && python3 scripts/build_hosts.py --host all --out /tmp/claude-1000/s/623083945213/scratchpad/dist-check` — Expected: all pass; build prints the three host directories.
- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: guided mode commands, docs and end-to-end test"`

---

## Self-review notes

- Spec coverage: mode switch (T1, T9), passage loop and no-plot-armour (T9), config block (T1), plot points file and tools (T3–T5), `save_chapter` and ledger (T6), draft rules (T7), validators and example (T3, T8, T10), hosts and commands (T9, T10), roleplay unchanged (T1 asserts, T2 refactor guarded by existing tests, T7).
- Names used across tasks: `loadMode`, `requireGuided`, `commitFiles`, `parsePlotPoints`, `applyPlotPointOps`, `duePlotPoints`, `listChapters`, `currentChapter`, `chapterDirPath`, `renderChapter`, `saveChapter` are defined once in the task that produces them.
- Spec's "chapter front-matter field names beyond those above" and revision naming were left to the builder; this plan fixes `NN_slug.rK.md`.
