# Populating Storyweave for your story

Storyweave starts empty on purpose. `canons/EXAMPLE/` is a small fictional canon ("Grey Point lighthouse") that passes every check; open it beside this guide. Fill your own canon in this order. Each step says what a check will tell you.

## 0. One-time setup

1. Use this repository as a template (or clone it) and make it **private** if the story is.
2. Edit `story.yaml`: `story.title`, `story.slug` (lower-case, hyphens), `repo.owner`, `repo.name`, `repo.branch`.
   Choose the story's `mode:` (`roleplay`, the default, or `guided`, where the owner directs and the assistant writes prose chapters). For guided, uncomment the `guided:` block and set `pov` (POV character names), `tense`, `person`, `passage_words` and `chapter_dir` (where saved chapters go inside each canon, default `chapters`).
3. Pick the canon IDs. `MAIN` is registered already; add more with `python3 scripts/init_canon.py <ID> --prefix <XX>` (each canon gets its own prefix for `TX-<XX>-…` and `CAP-<XX>-…` IDs). Delete `canons/EXAMPLE` and its `control/branch_registry.yaml` entry when you no longer need it.
4. Run `python3 scripts/validate_storyweave.py`. It should pass on the empty scaffold, and you will re-run it after every step.

## 1. Fill the canon, in this order

Basing the story on an existing franchise or book? Read `docs/ADAPTING-SOURCE-MATERIAL.md` first: it covers choosing a continuity edition, citing sources and keeping invented lore consistent with them.

Everything lives under `canons/<ID>/`. Write **only what the source material or the owner has established**. Leave unknowns unknown (see step 5).

| Order | File | What to put in it |
|---|---|---|
| 1 | `registry/characters.yaml`, `registry/locations.yaml` | Every named character and place with a stable ID (`CHR-ada`, `LOC-kitchen`), names and aliases. Scene lookups and the Scene IDs block resolve through these names, so each alias must belong to one ID only. |
| 2 | `01_Character_Bible.md` | One `##` section per character, ID in the heading: role, appearance, motives, voice, limits, secrets and who knows them, source. |
| 3 | `03_Relationship_Map.md`, `04_Timeline.md` | Who stands where with whom, and what happened when, in your calendar (`config/calendar.yaml`). |
| 4 | `07_Rules_and_System_Mechanics.md`, `02_Stat_Sheet.md` | How the world works; numbers only if your story has them. |
| 5 | `07a_Communication_and_Knowledge_Invariants.md` | Special channels (letters, telepathy, system messages) and the **knowledge records** below. |
| 6 | `10_World_Glossary.md`, `05`/`06` threads, `09_Open_Questions.md` | Terms, open plot threads, and the questions canon deliberately leaves open. |
| 7 | `00_CURRENT_STATE.md`, `11_LIVE_SESSION_LEDGER.md` | The scene you start from: location, time, who is present, one checkpoint entry. |

For a guided story, also seed `13_PLOT_POINTS.md` with any beats the owner already wants: one `## PP-NNN — Title` section each, as in `canons/EXAMPLE/13_PLOT_POINTS.md`. Canons made by `init_canon.py` already have the file; for `MAIN`, copy `templates/canon/13_PLOT_POINTS.md` with your canon ID in the branch guard, or let the first `update_plot_points` create it. Leave the chapter directory alone; `save_chapter` writes it. The validator checks both.

After step 7 run `python3 control/tools/scene_registry.py --write --canon <ID>` (it regenerates the Scene IDs block and `registry/registry.json`), then `--check`.

### Knowledge records

`get_knowledge_context` and `validate_draft` only understand these sentences, one per line, in the files listed under `knowledge.sources`:

```
<Name> knows|now knows|does not know <something>.
<Name> witnessed|was told|remembers|cannot remember|does not remember <something>.
Only <A>, <B> and <C> witnessed <something>.
```

Use the character's registry name. A character with no record is simply unrecorded, not ignorant.

## 2. Configure

All config is optional and read at the pinned commit.

- `config/calendar.yaml`: era (plus `before_era` such as BC or BBY if dates run before Year 1), year and day words, `days_per_year`, and a `zone` if your Time lines carry a clock time. Check with `python3 control/tools/calendar_tool.py --check`.
- `config/voice.yaml`: per-character `marker`, `no_marker`, `swears`, `banned_phrases`; `aliases` and `leak_terms` for cover identities. See `docs/examples/voice.yaml`.
- `config/knowledge.yaml`: `sources` files, `player_characters` (the characters the owner plays: drafts must never speak for them), `skip_headings`. See `docs/examples/knowledge.yaml`.
- `control/00b_Project_Instructions_and_Session_Rules.md`: the session rules. Adjust the wording to your story, keep the numbered sections.

## 3. Bring in existing transcripts

Drop exported chats into `canons/<ID>/transcripts/inbox/` and push: the **Import transcripts** workflow packages them as immutable `TX-` packages (or run `control/tools/import_transcripts.py` locally). Live captures made by the server (`CAP-` files) are packaged the same way. Never edit a package or capture by hand.

## 4. Connect an assistant

```sh
python3 scripts/build_hosts.py --host all
```

- **Claude Code:** `claude --plugin-dir dist/claude-code`, with `STORYWEAVE_REPO=owner/name` and a read-only `GITHUB_TOKEN` exported. Try `/storyweave:start`.
- **ChatGPT / Codex:** deploy `dist/worker/` (see its README), connect it as an app, put the app ID in `story.yaml`, rebuild, upload `dist/chatgpt-codex/`.
- **Writes** (captures, checkpoints, automatic capture) stay off until you set `STORYWEAVE_CHECKPOINT_WRITES=enabled`. Use a separate write token and a random `STORYWEAVE_PLAN_SECRET`.

## 5. Habits that keep canon healthy

- Source first: if you are unsure a fact is established, record it in `09_Open_Questions.md`, not in a sheet.
- Corrections go in `08_Retcons_and_Corrections.md` with the facts they override. Do not silently edit history.
- Checkpoints record the scene as PENDING; promoting PENDING entries into the numbered files is a deliberate maintenance step.
- Keep canons isolated. A second timeline is a new canon (`init_canon.py`), never extra sections in the first.
