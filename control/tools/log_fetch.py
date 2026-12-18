#!/usr/bin/env python3
"""Claude Code PostToolUse hook: append each WebFetch URL to reference/FETCH_LOG.jsonl.

The log is the evidence `check_source_tags.py` compares against the source ledger: a ledger row
that claims a web page was fetched must have its URL here. It records only the URL, the time, the
tool and the session id, never the prompt or the page content. The hook is run by the Claude Code
harness, not by the model, so the assistant cannot skip or edit what it records (it can still
write to the file with its own file tools, so review the log in git history if it matters).

Fail-safe: it always exits 0 and never blocks a tool call. It does nothing outside a Storyweave
repo (a directory tree containing story.yaml).
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

LOG = "reference/FETCH_LOG.jsonl"


def find_root(start: str | None) -> Path | None:
    if not start:
        return None
    here = Path(start).resolve()
    for candidate in (here, *here.parents):
        if (candidate / "story.yaml").is_file():
            return candidate
    return None


def handle(payload: object, fallback_dir: str | None = None, now: datetime | None = None) -> bool:
    """Append one record for a WebFetch payload. Returns True if a line was written."""
    if not isinstance(payload, dict) or payload.get("tool_name") != "WebFetch":
        return False
    tool_input = payload.get("tool_input")
    url = tool_input.get("url") if isinstance(tool_input, dict) else None
    if not isinstance(url, str) or not url.lower().startswith(("http://", "https://")):
        return False
    root = find_root(payload.get("cwd") or fallback_dir)
    if root is None:
        return False
    when = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    record = {"ts": when, "tool": "WebFetch", "url": url, "session": str(payload.get("session_id") or "")}
    path = root / LOG
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    return True


def main() -> int:
    try:
        handle(json.load(sys.stdin), os.environ.get("CLAUDE_PROJECT_DIR"))
    except Exception:  # a logging hook must never break the session
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
