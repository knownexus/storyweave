# Storyweave

Generic story-canon framework derived from Pathweave: a Markdown/YAML canon repo,
validators, a host-neutral MCP server, and ChatGPT/Codex + Claude Code plugin wrappers.
Story-specific logic lives in `config/`, not in code. See `docs/PLAN.md`.

Status: framework tooling ported (transcripts, scene registry, startup check, calendar, voice lint, validator, CI), plus the MCP server and Claude Code, ChatGPT/Codex and Worker hosts. Stories run as roleplay or in guided story mode (prose chapters with plot points). Check everything with `python3 scripts/validate_storyweave.py` and `python3 -m unittest discover -s control/tools -p "test_*.py"`.

## Start a story and keep it updated

For a personal MCP server, [enable private story creation and registration](hosts/cloudflare-worker/README.md#private-story-repositories).
Preview a new story with `create_story`, confirm the destination, then use
`list_stories` and `open_story` to verify it.

Choose **Use this template → Create a new repository** on GitHub. Choose **Private**
for personal stories. Follow the [story setup guide](docs/POPULATING.md), then
[enable framework update pull requests](docs/UPDATES.md). Each story tracks
its installed framework version in `storyweave.lock.json`.

## MCP server (`server/`)

`get_scene_context` also returns a bounded briefing: the last saved messages, the present characters' bible and relationship lines, open threads, upcoming appointments and the text of unsynced ledger entries.

Host-neutral, dependency-free ESM (Node 22+). Tools: `get_scene_context`, `continuity_lookup` and `read_transcript` (read-only; the last returns the exact saved text of a `CAP-*` capture or `TX-*` package by message number, paged), and `capture_visible_tail` (write: dry run by default, and refused unless the server sets `STORYWEAVE_CHECKPOINT_WRITES=enabled`; uses `GITHUB_WRITE_TOKEN` if set).
Run over stdio: `STORYWEAVE_REPO=owner/name GITHUB_TOKEN=... node server/src/stdio.mjs`.
As a Cloudflare Worker: build the OAuth-protected deployment with `python3 scripts/build_hosts.py --host cloudflare-worker`; never expose the raw `server/src/http.mjs` transport directly. See `hosts/cloudflare-worker/README.md`. Test with `cd server && npm test`.

## Claude Code plugin

`python3 scripts/build_hosts.py` assembles `dist/claude-code/` (skill from `skills/storyweave/`, commands and manifests from `hosts/claude-code/`, a copy of the server) and fills in `story.yaml`. Try it with `claude --plugin-dir dist/claude-code`, after exporting `STORYWEAVE_REPO` (or setting `repo:` in `story.yaml`) and a read-only `GITHUB_TOKEN`. Commands: `/storyweave:start`, `/storyweave:lookup`, `/storyweave:read`, `/storyweave:transcript`, `/storyweave:checkpoint`, for guided stories `/storyweave:plot` and `/storyweave:chapter`, `/storyweave:adapt <franchise> [--sources <dir>]` (indexes your source files or finds sources, builds a cited ledger; helpers `control/tools/index_sources.py <dir> --write` and `control/tools/check_source_tags.py --canon <ID>`, `control/tools/audit_sample.py --canon <ID>` (random audit packet for an independent check); a plugin hook logs fetched pages to `reference/FETCH_LOG.jsonl` so the checker can verify "fetched" claims). Writes stay off unless you also export `STORYWEAVE_CHECKPOINT_WRITES=enabled` (and, ideally, a separate `GITHUB_WRITE_TOKEN` and a random `STORYWEAVE_PLAN_SECRET`, e.g. `openssl rand -hex 32`; without the latter, checkpoint plans are signed with the write token).

## ChatGPT / Codex plugin and Cloudflare Worker

`python3 scripts/build_hosts.py --host all` also writes `dist/chatgpt-codex/` (manifests and the same skill) and `dist/worker/` (a `wrangler.toml` plus the server, deploy notes in its README). The plugin only carries instructions and the app association; deploy the Worker, connect it as an app, then put the app ID in `story.yaml` under `hosts.chatgpt_codex.app_id`. See `hosts/chatgpt-codex/README.md`.

## Checkpoints

`prepare_checkpoint` (read-only) validates exact edits to a canon's `00_CURRENT_STATE.md` and one PENDING ledger entry and returns an HMAC-signed plan (signed with `STORYWEAVE_PLAN_SECRET`, default the write token; expires in an hour). `save_checkpoint` commits state, ledger and, when the state has a Scene IDs block, the block (regenerated from the Location/Present lines and the registry files, as `scene_registry.py --write` does) and the generated `registry/registry.json` as one commit with a non-force branch update, then re-reads every file. Both need writes enabled.

`get_sync_status` (read-only) reports what is waiting to reach canon: open ledger entries oldest first, captures after the saved endpoint, packages without a scene index and search-index freshness; `get_scene_context` carries a short `backlog` of the same. `prepare_sync` (read-only) plans a sync of whole open entries, oldest first: exact edits to numbered canon files and `character_sheets/`, each tied to the entries it carries out, with every target of a MERGED entry edited or confirmed present. `save_sync` commits the edits, the relabelled entries (MERGED or PARTIAL), the sync record and the state's sync lines as one verified commit. Both need writes enabled, and the skill uses them only on the owner's request.

## Scene index

`save_scene_index` (write) saves one file per transcript package, `transcripts/scenes/<TX-ID>.md`: each scene's story time, place, people, topics, a short summary and its message numbers. The search index picks it up, so `continuity_lookup` can find a moment by what happened, marked `scene_index`, and `read_transcript` opens the exact words. Scenes must cover every message in order; the same commit changes the package's `semantic_index` from `pending` to `done`. `check_transcript_packages.py` checks both in CI. It is a finding aid, never canon, and nothing depends on it.

## Knowledge and draft checks

`get_knowledge_context` reads explicit statements (`X knows / does not know S.`, `X witnessed / was told / remembers S.`, `Only A and B witnessed S.`) from the files listed in `config/knowledge.yaml` and returns them with citations and conflicts. `validate_draft` runs bounded, rule-based checks on a reply before it is shown: `config/voice.yaml` marker, banned-phrase, profanity and alias-leak rules, speaking for `knowledge.player_characters`, and repeats of statements a present character is recorded as not knowing. It returns `BLOCK`, `REVIEW` or `PASS_BOUNDED` and never claims to have read prose for meaning. Both read the registry's `characters.yaml` to know the cast.

## Guided story mode

Set `mode: guided` in `story.yaml` (default `roleplay`) and the owner directs while the assistant writes the story as prose, one passage at a time, in the POV, tense, person and passage length set under `guided:`. There is no player character and no plot armour. The owner's intentions for later live as plot points in the canon's `13_PLOT_POINTS.md` (`list_plot_points`, `update_plot_points`); `get_scene_context` reports which are due for the current chapter. `save_chapter` commits a finished chapter verbatim under `guided.chapter_dir` with front matter, a SAVED ledger entry and any resolved plot points in one commit; saved chapters are immutable and revisions are new files. Plot point and chapter writes are dry runs by default and need writes enabled, like checkpoints. In chat, `[[mode guided]]` and `[[mode roleplay]]` switch for one session and `[[chapter]]` closes a chapter. See `skills/storyweave/guided/`.

## Getting started

Coming from Pathweave? See `docs/MIGRATING-FROM-PATHWEAVE.md`. See `docs/POPULATING.md` for the order to fill a canon in, `docs/ADAPTING-SOURCE-MATERIAL.md` for basing it on an existing franchise, and `canons/EXAMPLE/` for a small worked example that passes every check. `advance_transcript` (optional per-reply gate for automatic capture) is described in `skills/storyweave/auto-transcript.md`.
