# {{STORY_TITLE}} — Storyweave MCP server (Cloudflare Worker)

A stateless, read-mostly MCP server for the canon repository `{{REPO_OR_TODO}}`. It serves `POST /mcp` (JSON-RPC) and `GET /status` (checks GitHub access; never returns canon text).

## Deploy

```sh
npm install -g wrangler        # or use npx wrangler
wrangler login
wrangler secret put GITHUB_TOKEN        # fine-grained, only the canon repo, Contents: read
wrangler deploy
```

Then open `https://<worker>.workers.dev/status`: it should report `"github": "connected"`.

## Writes (transcript capture)

Writes are **off**. To enable `capture_visible_tail`, set `STORYWEAVE_CHECKPOINT_WRITES = "enabled"` under `[vars]` in `wrangler.toml`, and preferably add a separate token with Contents read/write so the read token stays read-only:

```sh
wrangler secret put GITHUB_WRITE_TOKEN
wrangler secret put STORYWEAVE_PLAN_SECRET   # any long random string, e.g. `openssl rand -hex 32`
```

`STORYWEAVE_PLAN_SECRET` signs the checkpoint plans that `prepare_checkpoint` hands out. Without it the write token is used, which works but ties plan validity to token rotation: set it once and keep it. Plans expire after an hour; changing the secret invalidates any outstanding plan.

## Notes

- No tokens are stored in this directory. Keep them as Worker secrets.
- The endpoint is not authenticated by itself. Anyone who can reach `/mcp` can read the canon through your token. Put it behind your host's private connector (the ChatGPT/Codex plugin) or add access control (for example Cloudflare Access) before sharing the URL.
- `GET /status` reveals only the repository name, canon IDs and the pinned commit.
