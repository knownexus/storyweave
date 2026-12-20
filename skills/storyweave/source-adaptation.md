# Adapting an existing franchise into canon

Use this when the owner wants a canon populated from existing source material (a franchise, book series, game). Full human guide: `docs/ADAPTING-SOURCE-MATERIAL.md`.

## What your host can do

Check which applies before promising anything.

- **Claude Code** (plugin loaded in the owner's repo checkout): `/storyweave:adapt <source> [--sources <dir>]` starts this workflow; you can read and edit files and run the scripts; a hook logs WebFetch URLs to `reference/FETCH_LOG.jsonl`.
- **An agent working in a checkout without that hook** (for example Codex CLI): there is no slash command, so the owner starts it with "Follow `skills/storyweave/source-adaptation.md` to adapt <source>". You can read and edit files and run the scripts. Nothing logs your fetches, so a "fetched" status is only your own word: run the checker with `--no-fetch-log`, say so to the owner, and rely on the independent audit.
- **Only the Storyweave MCP tools** (the hosted ChatGPT/Codex app): you cannot read the owner's files, write canon files or run scripts. The tools only read the canon repo and commit checkpoints to `00_CURRENT_STATE.md` and the ledger. Do not claim anything was saved. Draft each file's complete contents in the chat for the owner to commit, tell them which commands to run (`validate_storyweave.py`, `check_source_tags.py`, `audit_sample.py`) and ask them to paste the output, and keep the progress tracker as text they paste into `reference/ADAPTATION_PROGRESS.md`. For source text, ask them to paste passages or upload files; do not extract from memory.

## Before writing anything

1. Settle the **adaptation contract** with the owner, in this order: the era, characters and tone they want; the continuity edition that era requires (check each source's continuity label, such as Legends or Canon, instead of assuming); the ranked source tiers; one dated entry point just before the first scene; and the fidelity mode (Strict, Backwater or Divergent). Eras thousands of years apart, or incompatible continuities, are separate canons. For a series of works, ask whether the earlier ones are history (start after them) or run as written. Do not proceed on a guess, and do not state dates or labels as fact unless you fetched them.
2. **Owner's files.** If the owner points you at a directory of source files, if you can run commands, run `python3 control/tools/index_sources.py <dir>` to draft the ledger (`--write` to save it; it never edits existing rows). Tiers are left blank: ask the owner for tier, edition and trusted-for. Read plain text directly and PDFs in page ranges; ask before converting EPUB/DOCX, and never install tools unasked. Put a path to the file in the ledger's "Where" column so locations can be checked.
3. **Find sources.** If you have web search or fetch tools, search for the primary works for the franchise and the owner's chosen edition, and present a table in chat, one row per candidate: Title, Medium/edition, Continuity, Where, Suggested tier and why, Status. Status is `fetched` only if you read it this session, otherwise `remembered`; never mislabel. In the ledger's `Retrieved` column write an ISO date only for a web page you fetched this session (URL in `Where`), `manual <date>` for something the owner read or supplied, and `unverified` for remembered rows. On Claude Code a hook logs fetches to `reference/FETCH_LOG.jsonl` and the checker fails a dated URL row missing from the log. Never cite from an `unverified` source as if it were confirmed: confirm it first. Primary works rank highest. Treat fan wikis as finding aids only: follow their footnotes to the primary work and cite that, with the wiki at a low tier. Never fabricate a title, edition, chapter or URL; if you cannot confirm a source exists, say so. Do not fetch from unauthorised copies of copyrighted text. For exact extraction, ask the owner to paste passages or supply their own files.
4. Build or read the source ledger (`reference/SOURCES.md`). The ledger needs columns ID (`S-…`), title, medium/edition, tier (a whole number), trusted-for, where, retrieved date; get the owner's approval of it before extracting. Only extract from sources in the ledger that you can actually consult. Never extract from memory alone: if you must, mark the line `[UNVERIFIED]` and tell the owner.

## Resuming

Read `reference/ADAPTATION_PROGRESS.md` first if it exists: it holds the contract summary, the touch list, which layers are done and which sources are read through where. Update it at the end of every layer and before the session ends. If it does not exist, create it from the human guide's template once the contract is settled.

## Extraction order

Calendar (map the source's dating onto `config/calendar.yaml`: no months; for two-sided dating set `before_era` (BC, BBY) so earlier years count down, plus `year_zero: true` for Star Wars' 0 BBY; write the mapping in the glossary contract and test it with `calendar_tool.py`) and locations, then world rules, then registry, then character entries *as of the entry point*, then relationships and timeline, then knowledge records, then glossary and current state, then config. For `config/voice.yaml` extract only mechanical rules (banned phrases, `swears: false`, aliases and leak terms for hidden identities), each backed by a cited line; how a character talks goes in their Bible Voice field. Set `knowledge.yaml` `player_characters` to the characters the owner plays. After each layer, run `python3 scripts/validate_storyweave.py` if you can run commands (otherwise ask the owner to) and fix failures before continuing.

## Scale

Keep a touch list (cast, places, factions the story concerns) and extract only what concerns it, one chapter or episode at a time. Read history before the entry point lightly and the entry-point period closely. You may skim *later* material to learn what must not be contradicted, but never write post-entry facts into an entry. Use primary text for anything load-bearing; use summaries and wikis only to find where to look.

## Your own characters

The owner's invented characters are `[STORY]` and registered like any other. Every tie to a source character must hold at the entry date (check where that character was and what they had done, and cite it). Do not give an invented character a secret a source character would have noticed; change it or ask. Load-bearing links to source events go to `09_Open_Questions.md`.

## Tagging

Tag every canon line `[SRC <id> <location>]` (borrowed, cited) or `[STORY]` (invented). A `[STORY]` line must never contradict an `[SRC]` line. Put each fact in one file only and refer to it by ID elsewhere. Add "as of <date>" to anything that can change. Mark claims that are only what a character, legend or narrator asserts with `; in-universe` after the location (`[SRC S-id Bk1 Ch9; in-universe]`), outside-the-work statements with `; author`, and unresolved same-tier disagreements with `; disputed`. Do not state an `in-universe` claim as fact in a character's entry unless that character believes it.

## Gaps and conflicts

- Source silent and harmless: invent it and tag `[STORY]`.
- Source silent but load-bearing (limits of powers, faction goals, who controls what): do not invent. Add it to `09_Open_Questions.md` and ask the owner.
- Source contradicts the request: say so briefly and offer the nearest consistent version. The source wins unless the owner records a divergence.
- Two sources conflict: resolve by the ledger's tier order and log the loser in `08_Retcons_and_Corrections.md` as "source conflict, not used".

## Never

- Write a character's end-of-franchise state or let them know post-entry-point events.
- Blend editions, or merge two aliases into one ID unless they are the same person.
- Quote long passages; paraphrase and cite.
- Edit canon files directly without the owner's approval; use the checkpoint flow ([checkpoint saving](checkpoint-save.md)).

## Finish

If you can run commands, run `python3 control/tools/check_source_tags.py --canon <ID>` and fix every error; if not, ask the owner to run it and paste the output, and apply the same checks by hand. Fix every error (it checks that tags exist and resolve to the ledger, not that they are true). Treat each "not found in the source file" warning as a possible wrong citation and verify it against the file. Then run the cohesion pass from the human guide (start-date entries, unique aliases, no future knowledge, divergences with knock-on notes) and spot-check 10 random lines against their citations. Do not mark your own work as audited: if you can run commands, produce an audit packet with `python3 control/tools/audit_sample.py --canon <ID> --n 10`, and tell the owner to give it to a fresh session or person who can open the sources. Report anything unresolved instead of smoothing it over.

## After setup

New facts from play are PENDING checkpoint entries tagged `[STORY]`; check them against `[SRC]` lines before promoting them, and the source wins unless the owner logs a divergence. A new episode, edition or errata is a new ledger row: re-run the checker and ask the owner whether to update affected lines or log divergences. Never edit silently.
