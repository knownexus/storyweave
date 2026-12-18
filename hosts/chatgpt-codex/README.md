# ChatGPT / Codex plugin

`python3 scripts/build_hosts.py --host chatgpt-codex` writes `dist/chatgpt-codex/`:

- `plugin.json` (agent-plugins.org 1.0.0, with the `com.openai` extension) and `.codex-plugin/plugin.json`
- `skills/storyweave/` (the same host-neutral skill the Claude Code plugin uses)
- `.app.json`, only when `hosts.chatgpt_codex.app_id` is set in `story.yaml`

The plugin is only the instructions and the app association. The tools come from the hosted MCP server, which you deploy separately (`--host cloudflare-worker`, see `hosts/cloudflare-worker/README.md`).

## Steps

1. Build and deploy the Worker; check its `/status`.
2. Connect that server as an app in your ChatGPT/Codex environment (Sites or the developer portal, as your account offers) and note the app ID it gives you (`asdk_app_...`).
3. Put the ID in `story.yaml` under `hosts.chatgpt_codex.app_id`, rebuild, and upload `dist/chatgpt-codex/` with Plugin Creator.
4. Test in a fresh chat: grounding should call `get_scene_context`.

The app ID and publishing flow belong to your account; this repository cannot create them, and I have not tested the upload step.

## Adapting a franchise or book

Populating a canon from source material (`docs/ADAPTING-SOURCE-MATERIAL.md`) needs file access, so it works best from a checkout of the canon repo in an agent that can edit files and run commands, such as Codex CLI: tell it "Follow `skills/storyweave/source-adaptation.md` to adapt <source>". There is no slash command and no fetch-log hook on this host, so run `python3 control/tools/check_source_tags.py --canon <ID> --no-fetch-log` and use `control/tools/audit_sample.py` for an independent check.

The hosted ChatGPT app has only the MCP tools, which commit checkpoints to the current state and ledger and cannot write the other canon files. There the skill drafts file contents for you to commit and asks you to run the checks yourself. None of this host path has been tested.
