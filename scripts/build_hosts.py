#!/usr/bin/env python3
"""Assemble the host plugins from their sources into dist/<host>/.

  python3 scripts/build_hosts.py [--host claude-code] [--out DIR] [--root DIR]

chatgpt-codex: dist/chatgpt-codex/ with plugin.json, .codex-plugin/plugin.json, skills/ and (when story.yaml
  hosts.chatgpt_codex.app_id is set) .app.json. The tools come from the hosted server below.
cloudflare-worker: dist/worker/ with wrangler.toml, src/ (the MCP server) and a deploy README.
all: every host above.

claude-code: a Claude Code plugin directory (load it with `claude --plugin-dir dist/claude-code`):
  .claude-plugin/plugin.json   from hosts/claude-code, filled from story.yaml
  .mcp.json                    stdio server; writes are disabled unless the environment enables them
  skills/storyweave/           from skills/storyweave (single source of skill text)
  commands/                    from hosts/claude-code/commands
  server/src, server/package.json   a copy of the host-neutral MCP server
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    sys.exit("PyYAML is required (pip install pyyaml)")

HERE = Path(__file__).resolve().parent
HOSTS = ("claude-code", "chatgpt-codex", "cloudflare-worker", "all")


def story_values(root: Path) -> dict[str, str]:
    data = yaml.safe_load((root / "story.yaml").read_text(encoding="utf-8")) or {}
    story, repo = data.get("story") or {}, data.get("repo") or {}
    title = str(story.get("title") or "TODO")
    slug = str(story.get("slug") or "todo")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
        sys.exit(f"story.slug {slug!r} must be lower-case letters, digits and hyphens")
    if '"' in title or "\\" in title or "{{" in title or "\n" in title:
        sys.exit("story.title must not contain quotes, backslashes, braces or newlines")
    owner, name = str(repo.get("owner") or "TODO"), str(repo.get("name") or "TODO")
    hosts = data.get("hosts") or {}
    gpt, cf = hosts.get("chatgpt_codex") or {}, hosts.get("cloudflare_worker") or {}
    for label, value, pattern in (("hosts.chatgpt_codex.app_id", gpt.get("app_id"), r"[A-Za-z0-9_-]+"),
                                  ("hosts.cloudflare_worker.name", cf.get("name"), r"[a-z0-9][a-z0-9-]*"),
                                  ("hosts.cloudflare_worker.compatibility_date", cf.get("compatibility_date") or "2026-12-01", r"\d{4}-\d{2}-\d{2}")):
        if value is not None and not re.fullmatch(pattern, str(value)):
            sys.exit(f"{label} {value!r} is not valid")
    for label, value in (("hosts.chatgpt_codex.website_url", gpt.get("website_url")), ("hosts.chatgpt_codex.developer_name", gpt.get("developer_name"))):
        if value is not None and (not isinstance(value, str) or "\n" in value or "{{" in value or (label.endswith("url") and not re.fullmatch(r"https://[^\s\"\\]+", value))):
            sys.exit(f"{label} is not valid")
    pkg = json.loads((root / "server/package.json").read_text(encoding="utf-8"))
    return {
        "STORY_TITLE": title,
        "PLUGIN_NAME": slug if slug != "todo" else "storyweave",
        "VERSION": pkg["version"],
        "REPO": "" if "TODO" in (owner, name) else f"{owner}/{name}",
        "BRANCH": str(repo.get("branch") or "main"),
        "COMMAND_HINT": "",
        "SYNC_HINT": "",
        "INDEX_HINT": "",
        "REPO_OR_TODO": f"{owner}/{name}",
        "_app_id": gpt.get("app_id"),
        "_website_url": gpt.get("website_url"),
        "_developer_name": gpt.get("developer_name") or "Story owner",
        "_worker_name": str(cf.get("name") or (f"{slug}-mcp" if slug != "todo" else "storyweave-mcp")),
        "_compat_date": str(cf.get("compatibility_date") or "2026-12-01"),
        "_branch": str(repo.get("branch") or "main"),
    }


def render(text: str, values: dict[str, str]) -> str:
    return re.sub(r"\{\{([A-Z_]+)\}\}", lambda m: values[m.group(1)], text)


def copy_tree(src: Path, dst: Path, values: dict[str, str]) -> None:
    for f in sorted(p for p in src.rglob("*") if p.is_file() and p.name != ".gitkeep"):
        out = dst / f.relative_to(src)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(render(f.read_text(encoding="utf-8"), values), encoding="utf-8")


def build_claude_code(root: Path, out: Path, values: dict[str, str]) -> Path:
    values = {**values, "COMMAND_HINT": ", `/storyweave:transcript`", "SYNC_HINT": ", `/storyweave:sync`", "INDEX_HINT": ", `/storyweave:index`"}
    dest = out / "claude-code"
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    host = root / "hosts/claude-code"
    copy_tree(host / ".claude-plugin", dest / ".claude-plugin", values)
    shutil.copyfile(host / ".mcp.json", dest / ".mcp.json")
    (dest / ".mcp.json").write_text(render((host / ".mcp.json").read_text(encoding="utf-8"), values), encoding="utf-8")
    copy_tree(host / "commands", dest / "commands", values)
    if (host / "hooks").is_dir():
        copy_tree(host / "hooks", dest / "hooks", values)
    copy_tree(root / "skills/storyweave", dest / "skills/storyweave", values)
    shutil.copytree(root / "server/src", dest / "server/src")
    shutil.copyfile(root / "server/package.json", dest / "server/package.json")
    # Both JSON files must parse after substitution.
    for rel in (".claude-plugin/plugin.json", ".mcp.json", "hooks/hooks.json"):
        if not (dest / rel).exists():
            continue
        json.loads((dest / rel).read_text(encoding="utf-8"))
    leftover = [str(p.relative_to(dest)) for p in dest.rglob("*") if p.is_file() and "{{" in p.read_text(encoding="utf-8", errors="ignore")]
    if leftover:
        sys.exit(f"unfilled placeholders in: {leftover}")
    return dest


def fresh(dest: Path) -> Path:
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    return dest


def check_no_placeholders(dest: Path) -> None:
    leftover = [str(p.relative_to(dest)) for p in dest.rglob("*") if p.is_file() and "{{" in p.read_text(encoding="utf-8", errors="ignore")]
    if leftover:
        sys.exit(f"unfilled placeholders in: {leftover}")


def build_chatgpt_codex(root: Path, out: Path, values: dict) -> Path:
    dest = fresh(out / "chatgpt-codex")
    if values["STORY_TITLE"] == "TODO":
        values = {**values, "STORY_TITLE": "Storyweave"}
    title, name, app_id = values["STORY_TITLE"], values["PLUGIN_NAME"], values["_app_id"]
    description = f'Continuity tools and instructions for the persistent story "{title}": ground the scene from the canon repository, look up cited canon, and save exact transcript captures.'
    if not values["REPO"]:
        description = "List and switch between private stories, check continuity, and save approved changes to the selected repository."
    interface = {
        "capabilities": [],
        "category": "Other",
        "defaultPrompt": None,
        "developerName": values["_developer_name"],
        "displayName": title,
        "longDescription": description,
        "shortDescription": f'Continuity tools for the story "{title}".' if values["REPO"] else 'Manage your private stories.',
    }
    if values["_website_url"]:
        interface["websiteURL"] = values["_website_url"]
    author = {"name": values["_developer_name"]}
    ext = {"interface": interface}
    codex = {"name": name, "version": values["VERSION"], "description": description, "author": author, "keywords": [], "interface": interface, "skills": "./skills"}
    if app_id:
        ext["apps"] = "./.app.json"
        codex["apps"] = "./.app.json"
        (dest / ".app.json").write_text(json.dumps({"apps": {name: {"id": app_id}}}, indent=2) + "\n", encoding="utf-8")
    plugin = {"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "author": author, "description": description,
              "extensions": {"com.openai": ext}, "name": name, "version": values["VERSION"]}
    (dest / ".codex-plugin").mkdir()
    (dest / "plugin.json").write_text(json.dumps(plugin, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (dest / ".codex-plugin/plugin.json").write_text(json.dumps(codex, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    copy_tree(root / "skills/storyweave", dest / "skills/storyweave", values)
    check_no_placeholders(dest)
    return dest


def build_worker(root: Path, out: Path, values: dict) -> Path:
    dest = fresh(out / "worker")
    if not re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", values["REPO_OR_TODO"]) or "TODO" in values["REPO_OR_TODO"]:
        repo_line = '""  # set to "owner/name" of the canon repository'
    else:
        repo_line = json.dumps(values["REPO_OR_TODO"])
    toml = (
        f'name = {json.dumps(values["_worker_name"])}\n'
        'main = "src/worker.mjs"\n'
        'compatibility_flags = ["global_fetch_strictly_public"]\n'
        f'compatibility_date = {json.dumps(values["_compat_date"])}\n\n'
        '# Secrets (never put these here): wrangler secret put GITHUB_TOKEN\n'
        '# (optionally also GITHUB_WRITE_TOKEN, and STORYWEAVE_PLAN_SECRET to sign checkpoint plans)\n'
        '# Create a dedicated KV namespace and bind it as OAUTH_KV before deployment.\n'
        '# [[kv_namespaces]]\n# binding = "OAUTH_KV"\n# id = "<namespace id>"\n\n'
        '[vars]\n'
        'STORYWEAVE_MCP_RESOURCE = "" # canonical https://<worker>.workers.dev/mcp\n'
        f'STORYWEAVE_REPO = {repo_line}\n'
        f'STORYWEAVE_BRANCH = {json.dumps(values["_branch"])}\n'
        '# Writes are off. Set to "enabled" only after reviewing the write tools.\n'
        'STORYWEAVE_CHECKPOINT_WRITES = "disabled"\n'
    )
    if not values["REPO"]:
        toml += "STORYWEAVE_STORIES = '{}'\n"
    (dest / "wrangler.toml").write_text(toml, encoding="utf-8")
    shutil.copytree(root / "server/src", dest / "src", ignore=shutil.ignore_patterns("stdio.mjs"))
    pkg = json.loads((root / "server/package.json").read_text(encoding="utf-8"))
    pkg["dependencies"] = {**pkg.get("dependencies", {}), "@cloudflare/workers-oauth-provider": "1.5.0"}
    pkg["devDependencies"] = {"miniflare": "4.20260730.0", "esbuild": "0.28.2"}
    pkg["scripts"]["test:oauth"] = "node --test src/owner-auth.test.mjs && node oauth-integration.mjs"
    (dest / "package.json").write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
    shutil.copyfile(root / "hosts/cloudflare-worker/stories.sql", dest / "stories.sql")
    shutil.copyfile(root / "hosts/cloudflare-worker/actions-smoke.mjs", dest / "actions-smoke.mjs")
    shutil.copyfile(root / "hosts/cloudflare-worker/oauth-integration.mjs", dest / "oauth-integration.mjs")
    shutil.copyfile(root / "hosts/cloudflare-worker/owner-auth.test.mjs", dest / "src/owner-auth.test.mjs")
    for name in ("worker.mjs", "owner-auth.mjs"):
        shutil.copyfile(root / "hosts/cloudflare-worker" / name, dest / "src" / name)
    (dest / "README.md").write_text(render((root / "hosts/cloudflare-worker/README.md").read_text(encoding="utf-8"), values), encoding="utf-8")
    check_no_placeholders(dest)
    return dest


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", choices=HOSTS, default="claude-code")
    ap.add_argument("--root", type=Path, default=HERE.parent)
    ap.add_argument("--out", type=Path, help="default: <root>/dist")
    a = ap.parse_args()
    values = story_values(a.root)
    if "TODO" in values["STORY_TITLE"] or not values["REPO"]:
        print("warning: story.yaml still has TODO for the title or repo; the plugin will not point at a repository yet", file=sys.stderr)
    out = a.out or a.root / "dist"
    builders = {"claude-code": build_claude_code, "chatgpt-codex": build_chatgpt_codex, "cloudflare-worker": build_worker}
    for host in (builders if a.host == "all" else [a.host]):
        if host == "chatgpt-codex" and not values["_app_id"]:
            print("warning: hosts.chatgpt_codex.app_id is not set; dist/chatgpt-codex has no .app.json and cannot reach tools until you connect the hosted server and set it", file=sys.stderr)
        print(f"built {builders[host](a.root, out, values)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
