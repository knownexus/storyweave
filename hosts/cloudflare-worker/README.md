# Personal Storyweave Worker

This Worker uses OAuth with PKCE and one owner key. The key gives access to
every configured story. Keep it private. The default build of the blank
template starts with an empty catalog and writes disabled. The single-story
fallback from story.yaml is `{{REPO_OR_TODO}}` and only applies when
`STORYWEAVE_STORIES` is absent.

## First deployment

Use Node 22+ on your own computer. From a checkout with Python 3 and PyYAML,
run `python3 scripts/build_hosts.py --host cloudflare-worker` and enter
`dist/worker`. If you downloaded the packaged Worker, start inside its folder.
Keep a private copy of your deployment configuration outside dist because
rebuilding replaces generated files.

```sh
npm ci
npx wrangler@4 login
npx wrangler@4 deploy
```

Choose your Cloudflare account and a workers.dev subdomain if prompted.
Wrangler provisions a KV namespace for OAuth. Keep its binding for future
deployments. The Worker refuses requests until all three settings below exist.
In the Cloudflare dashboard open **Workers & Pages → storyweave-mcp →
Settings → Variables and Secrets**. Add these as **secrets** to preserve them
across CLI deployments.

| Name | Value |
| --- | --- |
| STORYWEAVE_ORIGIN | The HTTPS origin Wrangler printed, with no path or trailing slash |
| STORYWEAVE_CALLBACK | Exact HTTPS callback URL shown by your ChatGPT OAuth app setup on chatgpt.com |
| STORYWEAVE_OWNER_KEY | Generate 64 lowercase hex characters with `openssl rand -hex 32`. Save this key in a password manager. |

## Connect ChatGPT

Use your Worker's origin followed by `/mcp` as the remote MCP URL. Choose OAuth
with dynamic client registration. The Worker supports S256 PKCE and advertises
its authorization and token endpoints. Only authorize a connection you started,
on your own Worker origin. Enter the owner key there, never in chat. If the
account lacks custom MCP apps or uses a different callback domain, stop and
review the account requirements before changing the allowlist.

Before signing in, `curl -i https://YOUR-WORKER/mcp` should return 401 with a
Bearer challenge. A 403 indicates incomplete configuration or an origin mismatch.
After connecting, ask ChatGPT to list stories. An empty list is expected on
first setup. No GitHub token is required for discovery. OAuth grants can last
beyond key rotation. Revoke existing grants separately when retiring access.

## Add private repositories later

Create a private story from the template. Give a fine-grained GitHub token
**Contents read-only** on just those story repositories. Add it as the Worker
secret `GITHUB_TOKEN`. Replace the empty catalog in the private wrangler.toml
under [vars] and deploy again. Example:

```toml
STORYWEAVE_STORIES = '{"fantasy":"owner/story-fantasy","space":"owner/story-space"}'
```

Keep repository names outside the public template. All entries use the
configured branch, normally main. Call list_stories, open_story and
get_story_status to verify access. Authenticated GET /mcp/status?story_id=fantasy
checks GitHub connectivity. Single-story deployments can omit the query.

For optional saves, exclude the framework template from token access. Set a
separate `GITHUB_WRITE_TOKEN` with Contents read/write on selected stories,
set a separate random `STORYWEAVE_PLAN_SECRET`, then set
`STORYWEAVE_CHECKPOINT_WRITES` to enabled and redeploy. Existing authorized
clients can then write. The confirm_story argument checks the destination.
Human approval depends on the client, so keep tool approval prompts enabled.

## Local OAuth smoke test

Use only these disposable fixture values on localhost. Run the following from
the generated Worker directory after npm ci, then run `node smoke.mjs` in a
second terminal there. The test never follows the callback or contacts GitHub.

```sh
npx wrangler@4 dev --local --port 8799 \
  --var STORYWEAVE_ORIGIN:http://localhost:8799 \
  --var STORYWEAVE_OWNER_KEY:$(printf 'a%.0s' {1..64}) \
  --var STORYWEAVE_CALLBACK:https://chatgpt.com/connector/oauth/test \
  --var 'STORYWEAVE_STORIES:{"alpha":"o/a","beta":"o/b"}'
```
