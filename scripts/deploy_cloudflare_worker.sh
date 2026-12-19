#!/usr/bin/env bash
# Cloudflare Workers Builds helper. Run from anywhere in this checkout.
# Build: bash scripts/deploy_cloudflare_worker.sh build
# Deploy: bash scripts/deploy_cloudflare_worker.sh deploy <oauth-kv-id> <story-db-id>
# Configure the IDs in the deployment environment, not in the story template.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  build)
    venv="$(mktemp -d)"
    trap 'rm -rf "$venv"' EXIT
    python3 -m venv "$venv"
    "$venv/bin/python" -m pip install PyYAML
    "$venv/bin/python" scripts/build_hosts.py --host cloudflare-worker
    npm --prefix dist/worker install
    npm --prefix dist/worker run test:oauth
    ;;
  deploy)
    if [[ $# -ne 3 || ! "$2" =~ ^[0-9a-f]{32}$ || ! "$3" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
      echo "Usage: $0 deploy <oauth-kv-id> <story-db-id>" >&2
      exit 2
    fi
    cd dist/worker
    test -f src/worker.mjs
    # Do not overwrite dashboard variables or secret values. Explicitly reuse
    # the existing OAuth KV and story registry rather than creating resources.
    cat > wrangler.production.toml <<EOF
name = "storyweave-mcp"
main = "src/worker.mjs"
compatibility_date = "2026-12-01"
compatibility_flags = ["global_fetch_strictly_public"]
workers_dev = true
preview_urls = false
keep_vars = true

[[kv_namespaces]]
binding = "OAUTH_KV"
id = "$2"

[[d1_databases]]
binding = "STORYWEAVE_DB"
database_name = "storyweave-stories"
database_id = "$3"
EOF
    npx --yes wrangler@4 deploy --config wrangler.production.toml --keep-vars
    ;;
  *)
    echo "Usage: $0 build | deploy <oauth-kv-id> <story-db-id>" >&2
    exit 2
    ;;
esac
