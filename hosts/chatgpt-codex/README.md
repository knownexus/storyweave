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
