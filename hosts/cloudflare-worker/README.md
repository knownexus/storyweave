# {{STORY_TITLE}} — Storyweave MCP on Cloudflare Workers

The public Worker entry is `src/worker.mjs`, not the unauthenticated transport adapter `src/http.mjs`. It uses Cloudflare's Workers OAuth provider 1.5.0 (DCR, CIMD, authorization code with S256 PKCE, refresh, resource-bound bearer tokens). Only the owner can approve access. The canon repository is `{{REPO_OR_TODO}}`.

## Deploy or upgrade an existing Worker

Build with `python3 scripts/build_hosts.py --host cloudflare-worker`, then merge the following settings into the existing deployment configuration rather than overwriting its canon repo, branch, write policy or secrets.

1. In `dist/worker`, run `npm install`, and authenticate Wrangler with `npx wrangler login`.
2. Create a dedicated KV namespace: `npx wrangler kv namespace create storyweave-oauth`. Uncomment the generated KV binding and set its ID to the returned namespace ID; use binding name `OAUTH_KV`. Reuse this namespace on future deployments.
3. Set `STORYWEAVE_MCP_RESOURCE` in `[vars]` to the exact public HTTPS MCP URL (including /mcp). Keep `global_fetch_strictly_public` in compatibility_flags to enable CIMD.
4. Set a new **random owner key**, 64 hex characters, generated locally with `openssl rand -hex 32`. Store it in your password manager; never commit it or paste it into ChatGPT. Run `npx wrangler secret put STORYWEAVE_OWNER_KEY` and paste it at the terminal prompt. Set `GITHUB_TOKEN` as a Worker secret if it isn't already configured.
5. Deploy to the existing Worker with `npx wrangler deploy`. Do not expose the old unauthenticated transport as another Worker.
6. If using Cloudflare Access/WAF, allow public access to discovery, registration, authorization, token and MCP routes so the Worker can perform OAuth itself; keep resource authorization enforced by the Worker. Do not blanket-disable security controls.

The default redirect URI is `https://chatgpt.com/connector_platform_oauth_redirect`. If the connection shows a different exact callback URL, set `STORYWEAVE_OAUTH_CALLBACK` to that value and redeploy. Never use wildcard callbacks.

## Verify and connect

After installing dependencies, run `npm run test:oauth` in the generated kit for the owner-auth unit tests and a local real-provider DCR/PKCE smoke test. It uses disposable emulator KV and a dummy key; no production secrets are needed.

Set BASE to your actual Worker origin and inspect:

```sh
curl -i "$BASE/.well-known/oauth-authorization-server"
curl -i "$BASE/.well-known/oauth-protected-resource/mcp"
curl -i -X POST "$BASE/mcp" -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Expect 200 JSON discovery with issuer, authorization/token/registration endpoints and S256; expect 401 with resource metadata challenge for the unauthorized MCP call, never canon or tool output. Then retry OAuth discovery in ChatGPT, select DCR, and choose **none** for public-client token authentication if prompted. On the authorization page verify the client/callback and enter the owner key. Test grounding in a fresh connected chat. The former public /status endpoint no longer exposes repository details.

## Writes and credentials

Preserve the existing `STORYWEAVE_CHECKPOINT_WRITES` policy. Writes default to disabled. If enabling intentionally, use a separate least-privilege `GITHUB_WRITE_TOKEN` and `STORYWEAVE_PLAN_SECRET` (long random secret, so outstanding signed checkpoint plans survive GitHub token rotation). OAuth registration is public but never grants canon access; explicit owner authentication and consent are required. Configure rate limits for /authorize and /oauth/register to limit abuse. Keep the owner key and all GitHub tokens in Worker secrets. Rotate a leaked owner key and revoke outstanding grants/tokens via the provider's documented mechanisms; key rotation alone does not revoke grants.
