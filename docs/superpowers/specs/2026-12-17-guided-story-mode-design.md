# Guided story mode — design

Status: draft for owner approval. Date: 2026-12-17. Size: project.

## Intent and why

Storyweave today is built for persistent roleplay: the owner types `*actions*` and speech, the model replies as the world and its characters, and never decides for the owner's character. The owner wants a second way to use the same canon: a **guided story writer**. The owner directs at any grain they like (a line of dialogue, a story beat, an event, how someone reacts), and the model writes the story from the point of view of the main character or characters. The result reads as a **chaptered story**, not a log of player-controlled turns.

The story is "living": there is no player-agency contract and no bias toward things working out for the protagonist. Other characters pursue their own aims, plans fail, and consequences land. The owner keeps control of the story as it is written.

The owner also wants to park **plot points** (things to address later, long-term arcs) and have them come back at the right time.

## Goals

- A `guided` mode that writes prose passage by passage (a few paragraphs per round, owner steers between rounds).
- Chapters as the saved unit: finished passages assemble into a chapter file in the canon repo.
- Durable plot points with type, optional target chapter and status, surfaced automatically when due.
- ChatGPT/Codex is the primary host; Claude Code gets the same behaviour. One skill source, one host-neutral server.
- Roleplay mode keeps working unchanged. Both modes share the canon, grounding, lookup, knowledge and checkpoint machinery.

## Non-goals

- No automatic story advancement: nothing is written unless the owner prompts a round.
- No new storage backend; everything stays Markdown/YAML in the canon repo.
- No change to roleplay behaviour, existing tool names or the transcript format.
- No new editing UI.

## Anti-goals (failures even if it technically works)

- The model quietly steering outcomes in the protagonist's favour, or softening consequences.
- Prose that contradicts canon or has a character act on knowledge they do not have.
- Plot points that are saved but never come back, or that are silently dropped.
- Guided mode leaking roleplay rules (refusing to write the main character, `*asterisk*` parsing) or the reverse.

## Constraints

- Server is dependency-free ESM (Node 22+), host-neutral, also runs as a Cloudflare Worker.
- Writes are off unless `STORYWEAVE_CHECKPOINT_WRITES=enabled`; new write tools follow the same rule, dry-run by default, non-force commits, re-read after write.
- Skill text is a single source in `skills/storyweave/`, built into each host by `scripts/build_hosts.py`.
- Canon files and the `story.yaml` schema must keep validating (`scripts/validate_storyweave.py`, `control/tools` tests, `server` tests).

## Approaches considered

1. **Skill rewrite only.** Reuse the open-threads file via checkpoints. Cheap, but saving a plot point costs a full checkpoint, so it will not get used.
2. **Rewrite plus new server tools, replacing roleplay.** Durable plot points and chapter saves, but removes roleplay.
3. **Selectable mode with new tools (chosen by owner).** Mode switch in `story.yaml`; guided mode adds plot-point and chapter tools; roleplay is untouched. Costs two sets of guides to maintain, accepted because the owner wants both.

## Design

### Mode
- `story.yaml` gets `mode: roleplay | guided` (default `roleplay`, so existing stories behave as before). Added to the schema.
- `get_scene_context` returns `mode`. `SKILL.md` becomes a short router: it reads `mode` from the grounding result and sends the model to either the existing roleplay guides or the new guided guides. One skill, no per-mode build.
- The owner can say `[[mode guided]]` / `[[mode roleplay]]` to switch for the session; this changes how the model behaves but not `story.yaml`. Persisting it is an edit to `story.yaml`.

### Guided writing loop (new guides under `skills/storyweave/guided/`)
1. Ground once per session with `get_scene_context`; also read open plot points due soon (below).
2. The owner gives direction in plain prose. Anything can be directed: dialogue, beats, events, reactions, scene changes. `((double parentheses))` remains out-of-character; `[[controls]]` remain reserved.
3. The model writes one passage (about 150–400 words; my call, owner can ask for longer/shorter), in the configured POV and tense, then stops and waits.
4. The model follows the direction faithfully but does not add plot armour. Characters outside the owner's direction act from their own goals and knowledge. Where direction would break canon or knowledge boundaries, the model says so briefly out of character and offers the nearest consistent version.
5. Before presenting a passage with dialogue or secrets, `validate_draft` runs. In guided mode the "speaking for the owner's characters" rule is off and the knowledge and voice rules stay on.
6. Owner can say `next chapter` / `[[chapter]]`; the model proposes a chapter title and a one-line summary, then continues with a new chapter.

### Config
- `config/story.yaml` (or `story.yaml` `guided:` block): `pov` (character names), `tense`, `person`, `passage_words`, `chapter_dir`.
- `canons/<ID>/13_PLOT_POINTS.md`: new numbered canon file (template added), one entry per plot point:
  ```
  ## PP-001 — <title>
  - **Type:** immediate | upcoming | long-term
  - **Status:** OPEN | DUE | RESOLVED | DROPPED
  - **Target:** chapter number or "unscheduled"
  - **Involves:** <characters>
  - **Note:** <what to address, foreshadowing ideas>
  - **Added:** <chapter/date>
  ```
  This is separate from `05_Open_Threads`, which stays the record of what has happened in the story; plot points are the owner's intentions for what should happen.

### New server tools (all read-only except where marked)
- `list_plot_points` (read): returns points by status/type, plus a `due` list (target ≤ current chapter, or `immediate`). `get_scene_context` includes the due list in guided mode so the model sees them every session.
- `update_plot_points` (write, dry-run default): add, retarget, or change the status of points. Validates ids and status transitions; one commit, non-force, re-read.
- `save_chapter` (write, dry-run default): commits a chapter's final prose to `canons/<ID>/chapters/NN_<slug>.md` with front matter (number, title, POV, plot points advanced/resolved) and appends a ledger line. Immutable once saved; revisions are a new file version noted in front matter.
- `capture_visible_tail`, `prepare_checkpoint`, `save_checkpoint` are unchanged and still available for state and ledger updates; in guided mode the model suggests a checkpoint after each saved chapter.

### Validation
- Extend `scripts/validate_storyweave.py` with the plot-point file and chapter front-matter checks; add `canons/EXAMPLE` entries and a sample chapter.
- Tests: server unit tests for the three tools (including write-disabled and dry-run paths), and a test that roleplay output and tool list are unchanged when `mode: roleplay`.

### Hosts
- ChatGPT/Codex plugin and Worker: tools come from the same server; no host-specific code beyond the skill copy. Verified by running the build for both hosts.
- Claude Code: `build_hosts.py` output unchanged in shape; new commands `/storyweave:plot` (list/add points) and `/storyweave:chapter` (close and save a chapter).

## Left to the builder

- Exact wording of the guided guides and the passage-length default.
- Chapter front-matter field names beyond those above, and the revision-file naming.
- Where mode and guided config live in the `story.yaml` schema, provided roleplay stories validate unchanged.
- Test fixtures.

## Calls I made (owner can overrule)

- Default mode stays `roleplay`.
- One skill that routes on `mode`, instead of two skills.
- Plot points get their own canon file instead of overloading `05_Open_Threads`.
- Passage size 150–400 words.
- Chapters are Markdown files in the canon repo, saved only on the owner's request.
