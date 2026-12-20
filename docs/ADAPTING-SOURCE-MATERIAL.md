# Adapting existing source material (Star Wars, Lord of the Rings, …)

`docs/POPULATING.md` tells you *which file to fill and in what order*. This guide tells you *how to extract facts from a large existing universe* so the canon stays cohesive. Use both: this guide decides what goes in, POPULATING.md says where it goes.

The core idea: a franchise is a pile of overlapping, sometimes contradictory sources. A cohesive canon is one that (1) picks a single authority order, (2) starts at one dated moment, (3) cites every borrowed fact, and (4) never lets invented material contradict borrowed material.

## 0. Decide the adaptation contract first

Write these decisions under an `## Adaptation contract` heading in `10_World_Glossary.md` **before** extracting anything (and repeat the one-line summary at the top of `reference/SOURCES.md`). Do not put it in `00_CURRENT_STATE.md`: that file is edited by checkpoints with exact-match plans. Every later choice is checked against the contract.

1. **Continuity edition.** Pick one authority order and never blend.
   - Star Wars: "films + Disney-era Canon" *or* "Legends". Not both.
   - Lord of the Rings: "the books, Appendices over everything" with the films listed as *non-canon where they differ* (or the reverse, if you prefer the films). Say which.
   - Record the order as a ranked list of source IDs (section 1) and why you chose it.
2. **Entry point.** A dated in-world moment where your story starts (e.g. "3 ABY, just after Hoth"; "TA 3018, Bree, September"). Everything before it is source-fixed history; everything after is yours.
3. **Fidelity mode.**
   - *Strict*: source events happen as written; your characters live around them.
   - *Backwater*: original characters in gaps; source events only at the edges. **Recommended default.**
   - *Divergent*: history departs at a named point (log it, section 3).

### Choosing your era and edition

Large franchises span many eras and several overlapping continuities, so "adapt Star Wars" is not yet a decision. Work through these in order.

1. **Pick the era from the story you want.** Which characters, technology, politics and tone do you want around you? That fixes a stretch of in-world time. Some "eras" are really thousands of years (the Old Republic), so you still need a single entry point inside it.
2. **Let the era choose the edition.** Material that exists in only one continuity forces that continuity. For Star Wars, the pre-2014 Expanded Universe is now labelled *Legends* and the Disney-era material is *Canon*; the films belong to both. Wanting a Legends-only game or novel means your edition is Legends. Check each candidate source's continuity label in the ledger rather than assuming it.
3. **Rank sources inside that edition.** Typically: films or the central works (tier 1), then novels, games and comics (tier 2), then wikis as finding aids (tier 3). Where two same-tier sources disagree, decide the order once, here, and log it.
4. **One canon per era.** Stories set thousands of years apart cannot share a canon. Make a separate canon for each (`scripts/init_canon.py <ID> --prefix <XX>`, see POPULATING.md), each with its own contract and entry point. Do not bridge eras unless you are deliberately writing that story.
5. **Set the entry point just before your first scene.** Everything before it is cited history; everything after is yours. Prefer a quiet gap in the source timeline for Backwater stories, and a point right after a major event if you want its consequences in play.
6. **When the source is a series of works, decide how much of the series is history.** With two linked games (for example *Jedi Knight II: Jedi Outcast* and *Jedi Knight: Jedi Academy*, set several years apart in the Legends timeline; confirm the dates against your own sources):
   - *Start after the first*: it becomes cited history and the second is a future you may follow or diverge from. You must then decide whether the second game's events will happen (Strict) or may change (Divergent).
   - *Start at the beginning of the first and run both as written*: Strict fidelity, with the most extraction work.

Write the result into the contract. Example (illustrative; verify every date and label against your ledger):

```
Edition: Legends. Tiers: films (1), Legends novels and games (2), wikis (3, finding aid only).
Entry point: just after the events of the first game; second game's events not yet occurred.
Fidelity: Divergent. The second game's plot is open to change.
Separate canon: an Old Republic story would be a different canon.
```

## 1. Find sources and build the ledger

### Finding sources

Let the assistant search (`/storyweave:adapt <franchise>` does this once you have settled the contract), but you approve the result. It should present a table in chat, one row per candidate, with these columns:

| Title | Medium / edition | Continuity | Where | Suggested tier and why | Status |
|---|---|---|---|---|---|

*Continuity* is the label for that source (for example Legends or Canon). *Status* is **fetched** (the assistant read the page or file this session) or **remembered** (it is going from memory and has not confirmed it exists). Treat every *remembered* row as unconfirmed until you or the assistant checks it. Rows you approve go into `reference/SOURCES.md` (see "The ledger" below for the exact format).

- **Primary works rank highest:** the novels, films, episodes, game scripts, official appendices and guidebooks. These are what you cite.
- **Fan wikis are finding aids, not authorities.** Wookieepedia, Tolkien Gateway and similar are useful for locating where something is established. Follow their footnotes to the primary work and cite *that*; record the wiki as tier 3 or lower, only for orientation.
- **Pin the edition.** Revised editions, extended cuts, director's cuts and reboots differ. The ledger says which one you used.
- **Point it at your own files.** If you have the books, scripts or transcripts as files, run `/storyweave:adapt <franchise> --sources ~/books/lotr` (or run `python3 control/tools/index_sources.py ~/books/lotr --write` yourself). It drafts `reference/SOURCES.md` with one row per file and the tier left blank; you fill in tier, edition and what each source is trusted for. Re-running adds rows only for new files and never touches existing ones. Plain text, Markdown and HTML are read directly; PDFs are read in page ranges; EPUB, DOCX and MOBI need converting to text first (for example `pandoc book.epub -t plain -o book.txt`); scanned PDFs need OCR. Use legitimate copies, keep them out of the public repo (add the folder to `.gitignore` if it sits inside the repo), and remember a private repo is still a copy of someone else's text if you commit the files.
- **You supply the text.** The assistant can find and summarise what exists, but it cannot read a book you own. Paste the passages or give it your own files for anything it must extract exactly. Use legitimate copies only.
- **Record where and when.** Each ledger row gets a "Where" and a "Retrieved" value, because web pages change. Use a URL for web pages, and a file path (relative to the repo, or absolute) for files you want the location check to read; anything else (ISBN, disc) is free text and is not checked.
- **Approve the ledger before extraction starts.** Nothing is extracted from a source that is not in the ledger.

### The ledger

Create `reference/SOURCES.md` (or let `index_sources.py` draft it). The checker reads column 1 (ID, starting `S-`), 4 (Tier), 6 (Where) and 7 (Retrieved), so keep those positions; columns 2, 3 and 5 are for you.

| ID | Title | Medium / edition | Tier | Trusted for | Where | Retrieved |
|---|---|---|---|---|---|---|
| `S-LOTR-book` | The Lord of the Rings | Novel, revised ed. | 1 | Events, geography, rules | own copy | 2026-12-17 |
| `S-LOTR-app` | Appendices A–F | Novel appendix | 1 | Dates, genealogy, languages | own copy | 2026-12-17 |
| `S-LOTR-film` | Film trilogy | Film | 3 | Appearance only; never events | disc | 2026-12-17 |

Rules:
- Tier is a whole number; lower beats higher. IDs start with `S-`.
- Every borrowed line in the canon cites `[SRC <id> <location>]` (chapter, episode, page, scene). **No citation means not extracted yet.**
- Only extract from sources you can actually consult. A *source* you have not confirmed is `unverified` in the ledger's `Retrieved` column; a *line* you could not confirm against a source is tagged `[UNVERIFIED]`. Resolve both before the canon is relied on.
- Keep paraphrase plus citation. Do not paste long passages. Keep the repository private.

The `Retrieved` column takes exactly one of:

| Value | Meaning | Checked |
|---|---|---|
| `2026-12-17` (a date) | A web page the assistant fetched that day (its URL is in `Where`), or a local file indexed that day | URL rows must appear in `reference/FETCH_LOG.jsonl` |
| `manual 2026-12-17` | A page or file you read or supplied yourself | Not checked |
| `unverified` | Remembered, not confirmed to exist | Warns whenever the canon cites it |

**The fetch log.** On Claude Code the plugin installs a hook (`hosts/claude-code/hooks/hooks.json`, run by the harness, not the model) that appends every WebFetch URL to `reference/FETCH_LOG.jsonl` with a time and session id; it never records your prompt or the page content. `check_source_tags.py` fails any dated URL row whose URL is not in that log, so a false "fetched" claim is caught. The hook needs `control/tools/log_fetch.py` in your repo (it is, since you cloned the template) and does nothing outside a repo containing `story.yaml`. Commit the log with the ledger. Limits: it proves a URL was fetched, not that the page says what the canon claims; it cannot see fetches made outside Claude Code (use `manual <date>`, or `--no-fetch-log`); the assistant could still edit the file with its own tools, so look at the log in git history if it matters; and a search result is not a fetch, so only pages actually opened count.

## 2. Extract in layers, bottom-up

Finish and validate each layer before starting the next. Later layers depend on earlier ones.

1. **Calendar and geography.** `config/calendar.yaml` and `registry/locations.yaml`. Time and place are what everything else hangs on. Use the source's own calendar (Third Age years, BBY/ABY) and name places exactly as your chosen edition spells them.
2. **Rules of the world.** `07_Rules_and_System_Mechanics.md` and `02_Stat_Sheet.md`. State magic, the Force, technology and travel limits as *source claims with citations*. What the source never explains goes to `09_Open_Questions.md`, not into a guess.
3. **Registry.** `registry/characters.yaml`. Include only entities your story will touch: the cast, locations on your route, factions in play. Do not mirror the wiki. Each alias belongs to exactly one ID. Characters with multiple identities are *one ID* with aliases (Strider / Aragorn / Elessar; Anakin / Vader), and who knows the link is a knowledge record.
4. **Character Bible at the entry date.** `01_Character_Bible.md`. Write each character as they are *at the entry point*: rank, location, allegiance, what they know. Never write the franchise's end state. Things they cannot yet know become "does not know" records.
5. **Relationships and timeline up to the entry point.** `03`, `04`. Compress older history into a few cited lines; detail only what the story needs.
6. **Knowledge records.** `07a_Communication_and_Knowledge_Invariants.md`. This is the single best cohesion tool: record secrets and who-knows-what as of the entry point (Luke and Leia's kinship; what Frodo knows about the Ring). See POPULATING.md for the exact sentence forms.
7. **Glossary, threads, current state.** `10`, `05`/`06`, `00`, `11`.

Run `python3 scripts/validate_storyweave.py` after each layer.

### Reading a large source

A franchise can be thousands of pages. You do not need all of it.

- **Keep a touch list.** Before reading, list the cast, places and factions the story will touch (start with a handful; it grows). Extract only what concerns the touch list. Everything else stays in the source.
- **Read in layers of time.** Take history before the entry point lightly: a few cited lines per era. Read the entry-point period closely.
- **Look ahead only to avoid contradiction.** For Strict and Backwater stories, skim what happens *after* the entry point to learn what must not be contradicted (who survives, what is revealed), but never write post-entry facts into a character's entry. Record look-ahead constraints in `09_Open_Questions.md` or the divergence log, tagged as constraints.
- **One chunk at a time.** Work a chapter, episode or mission at a time. For each chunk, list the candidate facts that concern the touch list, add them with citations, then move on. Do not summarise a whole book from one read.
- **Prefer primary text for anything load-bearing.** Use summaries, wikis and memory only to find where to look.

### Calendar mapping

`config/calendar.yaml` counts from `Year 1, Day 1` with a fixed `days_per_year` and has **no months**. By default it cannot go before Year 1; set `before_era` to count years down before it. Source dating rarely fits exactly, so map it once and record the mapping in the glossary's adaptation contract.

- **Forward-counting eras** (Tolkien's Third Age) map directly: `era: Third Age`, `days_per_year: 365`, and `Third Age, Year 3018, Day 270` works as written. Month names stay in prose; keep a month-to-day table in the glossary.
- **Two-sided eras** (BC/AD, Star Wars BBY/ABY) map directly: `era: AD`, `before_era: BC`. Years before the epoch count down, so `BC, Year 44, Day 74` is followed a year later by `BC, Year 43, Day 74`, and the day after `BC, Year 1, Day 365` is `AD, Year 1, Day 1`. Days still count up within a year. BC/AD has no year 0. Star Wars dating does: 0 BBY and 0 ABY are the same year (the Battle of Yavin), so also set `year_zero: true`. That year is written `BBY, Year 0`, and `ABY, Year 0` is read as the same year. A `**Time:**` line must then name one of the two eras.
- **Year-only sources** give no day-of-year. Use a convention (for example Day 1 means "date known only to the year") and say so in the contract. Do not invent day numbers for source events.
- **Check it.** After setting the config, run `python3 control/tools/calendar_tool.py --date "Year 13, Day 100"` (two-sided: `--date "BBY, Year 19, Day 1" --add 400`) and `--check --canon <ID>`.

### Voice and knowledge config

`config/voice.yaml` holds **mechanical rules**, not a model of how someone speaks: `banned_phrases` (whole words), `swears: false`, `marker`/`no_marker` for message-channel icons, plus `aliases` and `leak_terms` for cover identities. From the source, extract:
- `banned_phrases` for words a character would never say in the source's register (modern idioms in a medieval setting, for instance), each backed by a cited line or an owner decision.
- `swears: false` for characters who demonstrably never swear.
- `aliases` and `leak_terms` for identities that must stay hidden at the entry point (Strider and Aragorn; a Sith's civilian name).

How someone *talks* (cadence, vocabulary, habits) goes in the **Voice** field of their Character Bible entry, cited to scenes you can name.

`config/knowledge.yaml`: set `player_characters` to the characters you play (full registry names), and keep `sources` pointing at the files where your knowledge records live. Each `07a` record is untagged, so justify it where a reader will look: put the `[SRC …]` basis in the character's Secrets line in the Bible.

### Your own characters

Characters you invent are `[STORY]` and are registered like any other (an ID in `registry/characters.yaml`, an entry in the Bible).
- **Every tie to a source character must hold at the entry date**: where that character was, what they had and had not done, whether they could have met yours. Check the source's timeline for that date, and cite it.
- **Do not give an invented character a secret that a source character would have to know or have reacted to.** If the source would have noticed, either change the invention or log a divergence.
- **Invented history stays small and local** (the three-way gap rule): a hometown, a trade, a grudge. Load-bearing links to source events go to `09_Open_Questions.md` for the owner to rule on.
- Add the characters you play to `knowledge.yaml` `player_characters`.

### Tracking progress across sessions

An adaptation takes many sessions, and a fresh session cannot see what the last one read. Keep `reference/ADAPTATION_PROGRESS.md`, update it at the end of every layer and every session, and have the assistant read it first:

```
# Adaptation progress

Contract: Legends; entry 3 ABY; Backwater. (Full text: 10_World_Glossary.md)
Touch list: CHR-luke, CHR-leia, LOC-hoth, FAC-rebel-alliance

| Layer | Status | Last updated | Open items |
|---|---|---|---|
| 1 Calendar and places | done | 2026-12-18 | month table pending |
| 2 World rules | in progress | 2026-12-18 | Force limits: see 09 Q3 |
| 3 Registry | not started | | |

| Source | Read through | Notes |
|---|---|---|
| S-film-ep5 | whole film | |
| S-novel-x | ch. 1-6 | resume at ch. 7 |

Waiting on owner: edition for the second game; Q3 in 09.
Next action: finish layer 2, then layer 3 for the touch list.
```

## 3. Cohesion rules

**Tag every line.** `[SRC S-id location]` for borrowed facts, `[STORY]` for anything you invented. A `[STORY]` line may never contradict an `[SRC]` line in your chosen edition.

**One fact, one home.** Store each fact in the file that owns it and refer to it by ID elsewhere. Duplicated facts are where contradictions breed.

**Time-stamp anything mutable.** Rank, location, allegiance, alive or dead, and who knows what all take an "as of <date>". An undated mutable fact is a latent contradiction.

**Resolve source conflicts by tier, then log the loser.** Higher tier wins. Record the discarded version in `08_Retcons_and_Corrections.md` as "source conflict, not used". Never average two sources.

**The three-way gap rule.** When the source does not answer a question:
- *Silent and harmless* (a tavern's name, a minor NPC's age): invent it, tag `[STORY]`.
- *Silent but load-bearing* (limits of a power, who controls a region, what a faction wants): do **not** invent. Put it in `09_Open_Questions.md` and let the owner rule.
- *Source answers it*: the source wins, even if your story would be nicer otherwise.

**Claim reliability.** Not every statement in a source is a fact about the world. Add a qualifier after a semicolon in the citation: `[SRC S-book Bk1 Ch9; in-universe]` for something a character, legend or biased narrator asserts (it records what is *believed*, not what is true); `author` for statements made outside the work (interviews, notes, developer comments); `disputed` when sources of the same tier disagree and you have not ruled. Do not state an `in-universe` claim as established fact in a character's entry unless that character believes it. The checker accepts these three qualifiers and warns on others.

**Spelling and naming.** Use the chosen edition's exact names, ranks and ship/place spellings. The glossary lists the preferred form; rejected forms are aliases only when they resolve to the same ID.

**Divergence log.** Each deliberate departure gets an entry in `08` stating what changed, from when, and the knock-on effects (who now lives, who never met, which later events no longer happen). Facts after the divergence point are story canon; facts before stay source.

## 4. Verify

1. Mechanical: `python3 scripts/validate_storyweave.py`, `python3 control/tools/scene_registry.py --check --canon <ID>`, `python3 control/tools/calendar_tool.py --check`, and `python3 control/tools/check_source_tags.py --canon <ID>`. The last one reads `reference/SOURCES.md` and the Character Bible, Relationship Map, Timeline, Rules and Glossary:
   - **Errors (exit 1):** a bullet with no `[SRC <id> <location>]` or `[STORY]`; a source ID missing from the ledger; a citation with no location; a bad tier; a bad `Retrieved` value; a dated URL row missing from the fetch log.
   - **Warnings:** `[UNVERIFIED]` lines; ledger sources never cited; cited sources still `unverified`; and cited locations (`Ch9`, `Book 2`, a heading) not found in the source file named in "Where".
   - **Location check limits:** it only works when "Where" is a plain-text file. It cannot check PDFs, EPUBs, page numbers, URLs or folders, and `Ch9` matches `Chapter 9`, `Chapter IX` and similar but not a chapter that has only a title. Skip it with `--no-locations`. Read these warnings: a missing location is often a wrong citation.
   - **What it cannot prove:** that a citation is *true*. The spot-check below still matters.
2. Cohesion pass (manual checklist):
   - Every character in the starting scene has an entry dated at the entry point.
   - No character knows anything that happens after the entry point.
   - Every alias belongs to one ID.
   - Every `[STORY]` line passes the three-way gap rule.
   - Every divergence has knock-on notes.
   - Every `[SRC]` line has a ledger ID and a location.
3. Spot-check: pick 10 random lines and trace each to its citation. If any fails, audit that whole file.
4. **Independent audit.** The session that wrote a line is a poor judge of it. Run `python3 control/tools/audit_sample.py --canon <ID> --n 10 --seed 1` to produce an audit packet (random cited lines with their source, location and file), then give it to a **fresh** session or person who can open the sources. They mark each line SUPPORTED, UNSUPPORTED, CONTRADICTED or NOT FOUND, quoting the passage they relied on, and change nothing. Any failure means auditing the whole file; repeat with a new seed until a clean round. Re-run after large extractions.

## 5. Worked mini-example (Backwater, paraphrased)

Illustrative only: the format is real, but the facts below are written from memory and have not been checked against the books. Verify any you reuse.

Source ledger row:

```
| S-LOTR-book | The Lord of the Rings | Novel | 1 | Events, geography | own copy | 2026-12-17 |
```

Registry entry (`registry/characters.yaml`):

```yaml
  - id: CHR-strider
    name: Strider
    aliases: [the Ranger]
    sheet: 01_Character_Bible.md
```

Character Bible entry:

```
## CHR-strider — Strider

- **Role / affiliation:** Ranger of the North, travelling in Bree as of TA 3018. [SRC S-LOTR-book Bk1 Ch9]
- **Secrets and who knows them:** Heir of Isildur. Gandalf knows; the innkeeper does not. [SRC S-LOTR-book App A]
- **Appearance:** Weathered, hooded, travel-stained. [STORY]
```

(The `Source:` field in `canons/EXAMPLE` is replaced by per-line tags in an adapted canon. Knowledge records in `07a` stay untagged because their sentence syntax is strict.)

Knowledge records (`07a`):

```
Strider knows the Ring is in the Shire.
Barliman does not know Strider is Isildur's heir.
```

Divergence entry (`08`):

```
- Divergence D-1, TA 3018 Sep: the hobbits never reach Bree. Overrides: Bk1 Ch9 meeting. Knock-on: Strider is not met by the hobbits; Gandalf's delay is unexplained [STORY, see 09].
```

## 6. Pitfalls

- **Wiki dumping.** Hundreds of unused entities make contradictions likelier and lookups noisier. Extract on demand.
- **Spoiler leakage.** Writing a character's end-state lets later scenes use knowledge they should not have.
- **Blending editions** (Legends with Canon, book with film).
- **Silently fixing source inconsistencies.** Pick by tier and log it.
- **Inventing load-bearing lore** instead of asking.
- **Unversioned changes.** Every change of mind goes through `08`.

## 7. After setup: keeping it cohesive

- **New facts from play.** Play invents things. They enter canon through checkpoints as PENDING entries (see POPULATING.md), tagged `[STORY]`. When you promote them into the numbered files, run the checker again and make sure none contradicts an `[SRC]` line; if one does, the source wins unless you log a divergence.
- **The source changes.** A new episode, a revised edition or an errata sheet is a new ledger row (or a new edition of an existing one). Re-run the checker, search the canon for lines citing the old edition, and decide for each: update, or log it as a divergence. Never edit silently.
- **Re-audit periodically.** Run the independent audit after any large batch of edits and before sharing the canon.
- **Keep the contract current.** If you change edition, entry point or fidelity mode, that is a new canon or a logged retcon, not an edit in place.

## 8. Which assistant to use

| Host | Start it with | What works |
|---|---|---|
| Claude Code (plugin loaded) | `/storyweave:adapt <source> [--sources <dir>]` | Everything: file edits, the scripts, web fetching with the verified fetch log. |
| Codex CLI or another agent in your checkout | "Follow `skills/storyweave/source-adaptation.md` to adapt <source>" | File edits and scripts. No fetch log: run the checker with `--no-fetch-log` and rely on the independent audit for web sources. |
| ChatGPT app with only the Storyweave tools | Ask it to adapt the source; it reads the skill | Drafting only. It cannot read your files, write canon files or run scripts, so it gives you complete file contents to commit and commands to run. Prefer one of the two rows above for the extraction itself. |

Only the first row has been designed around the fetch log; the other two are untested.
