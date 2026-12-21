# Recovery: failed startup, retries and stale endpoints

Read this when `get_scene_context` or another call did not complete, when the owner says "do it", "retry", "check why" or "trust the repo", or when an answer about the current scene may be out of date.

## A call must actually be attempted

- Never say "I cannot execute the call" or "grounding is incomplete" without a tool call made in this turn. If none was made, make it now. Guessing a platform cause is not a result.
- An earlier successful call does not satisfy a new start request.
- On failure, look at `retryable`. If it is `true`, send the same call once more (after `retry_after_s` seconds if given); the server has already retried GitHub itself. If it is `false`, or the retry fails too, report the `code`, `message` and `request_id` once, name the tool, and stop. If the tool is not present in this chat, say that and use the fallback below.

## Common codes

| Code | Meaning | What to do |
|---|---|---|
| `CONFIG_REPO`, `GITHUB_NOT_CONFIGURED` | The server has no repository or token | The owner must set `STORYWEAVE_REPO` / `GITHUB_TOKEN`. Do not retry. |
| `GITHUB_AUTH_FAILED`, `GITHUB_ACCESS_OR_RATE_LIMIT` | Bad token, or no access to the repository | Report; the owner fixes the token. |
| `GITHUB_UNAVAILABLE`, `GITHUB_TIMEOUT`, `GITHUB_RATE_LIMITED` (`retryable: true`) | GitHub was down, slow or rate-limited after the server's own retries | Retry once, after `retry_after_s` if given; then report. |
| `WRITE_OUTCOME_UNKNOWN` | GitHub's answer to a write was lost and the branch could not be re-read | Nothing is known to be saved. Re-ground and check for the capture or checkpoint before writing again. |
| `CANON_UNKNOWN` | Not a registered canon | Use one of `details.registered`. |
| `SHA_NOT_ON_BRANCH` | Pin is not on the branch | Drop `pinned_sha` and re-ground. |
| `WRITES_DISABLED` | The server has writes off | Say so; the owner enables `STORYWEAVE_CHECKPOINT_WRITES`. |
| `CHECKPOINT_CONFLICT` | State, ledger, a newer capture or the registry changed after prepare (`details.changed_paths` names them) | Nothing was written. Re-read, then prepare again. Commits to other files (transcript imports, index builds) never cause this: the server saves over them. With `retryable: true` the branch was just busy: retry once. |
| `COMMIT_CONFLICT` | A file a guided-mode save (`save_chapter`, `update_plot_points`) depends on changed first (`details.changed_paths`) | Nothing was written. Re-ground, then dry-run again. With `retryable: true`, retry once. |
| `SYNC_CONFLICT`, `SYNC_ORDER`, `SYNC_TARGET_UNMET` | See [sync](sync.md) | Nothing was written. Fix the plan and prepare again. |
| `COMMIT_UNVERIFIED` | A commit landed (`details.commit_sha`) but did not re-read as sent | Do not report success. Re-ground, check the files and tell the owner. |
| `CONFIG_INVALID` | `story.yaml` is invalid (bad `mode` or `guided` field) | Nothing was written. Report the message; the owner fixes `story.yaml`, then re-ground and dry-run again. |
| `SCENE_UNRESOLVED` | A Location or Present name is not in the registry (or is ambiguous) | Use a registry name/alias; if the place or person is new, prepare again with `registry_additions`. |
| `REGISTRY_NAME_TAKEN` / `REGISTRY_ID_TAKEN` | A registry addition reuses an existing name, alias or ID | Use the existing entry, or choose a distinct name or `id`. |
| `REGISTRY_ADDITION_INVALID` | A registry addition is malformed (unknown parent, missing sheet, bad status or kind) | Fix the addition and prepare again. |
| `REGISTRY_STALE` | The generated `registry.json` or `LOCATION_LOOKUP.md` no longer matches the registry YAML | Ask the owner to run `control/tools/scene_registry.py --write` and commit; then prepare again. Do not edit generated files. |
| `REGISTRY_UNSUPPORTED` | A registry YAML file uses syntax the server will not guess at | Report the file and line; the owner fixes it or runs `scene_registry.py --write`. |
| `PLAN_INVALID`, `PLAN_EXPIRED` | Plan token rejected or older than an hour | Prepare again. |
| `RETRIEVAL_BUDGET` | Too many reads | Narrow the question. |

## Fallback: read the repository directly

If the tools are missing or erroring, or a tool returns only part of what you need (search excerpts when you need a whole transcript, say) and `read_transcript` cannot fill the gap, read the repository with whatever GitHub access you have. Do this without asking first and pin the commit SHA you read. Order: `control/branch_registry.yaml`, then `canons/<CANON>/00_CURRENT_STATE.md` (saved endpoint and active resume instruction), `11_LIVE_SESSION_LEDGER.md`, `transcripts/packages.yaml`, then the newest `CAP-*` files. Say that you used the fallback and which commit you pinned.

## Is the saved scene current?

Before answering "what is the current scene" or "is this up to date", compare the saved endpoint with the newest capture:

1. Note the endpoint (`TX-…`/`CAP-…` ID and message) in `00_CURRENT_STATE.md`.
2. List the newest `CAP-*` files. Any capture newer than the endpoint is unsynced.
3. Say so with the IDs. Never present the saved endpoint as the latest scene when newer captures exist.
4. Newer captures are exact source, not canon. Read them with `read_transcript` to describe what happened, labelled unsynced. Promoting them needs an explicit sync or checkpoint, which this plugin does not provide yet: a checkpoint (see [checkpoint saving](checkpoint-save.md)) records the scene as PENDING, and the repository's own maintenance procedure promotes it. Offer that. Never reconstruct missing wording.
