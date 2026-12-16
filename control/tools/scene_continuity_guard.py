#!/usr/bin/env python3
"""Bounded lexical *review cues* from trusted, caller-maintained scene snapshots.

NOT a narrative semantic validator. A clean report cannot establish continuity.
The script makes no network requests or canon writes.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys


SCHEMA = "storyweave-active-scene/v1"


def validate_scene(scene: dict) -> None:
    if not isinstance(scene, dict) or scene.get("schema") != SCHEMA:
        raise ValueError("expected storyweave-active-scene/v1 JSON object")
    for field in ("canon", "grounding_sha", "saved_endpoint", "scene", "activities", "protected_facts", "hotspots"):
        if field not in scene:
            raise ValueError("scene missing required field: " + field)
    if not re.fullmatch(r"[a-f0-9]{40}", str(scene["grounding_sha"])):
        raise ValueError("grounding_sha must contain an exact commit SHA")
    if not isinstance(scene["hotspots"], list):
        raise ValueError("hotspots must be an array")
    seen = set()
    for rule in scene["hotspots"]:
        if not isinstance(rule, dict) or not isinstance(rule.get("patterns"), list):
            raise ValueError("hotspot must have a patterns array")
        rid = rule.get("id")
        if not rid or rid in seen:
            raise ValueError("hotspot IDs must be unique and nonempty")
        seen.add(rid)
        if rule.get("severity") != "REVIEW_REQUIRED":
            raise ValueError("lexical hotspots cannot issue semantic PASS or BLOCK")
        if not rule.get("source") or not rule.get("message"):
            raise ValueError("hotspot must have source and message")
        for pattern in rule["patterns"]:
            if not isinstance(pattern, str) or len(pattern) > 600:
                raise ValueError("patterns must be bounded strings")
            re.compile(pattern, re.IGNORECASE)


def review(scene: dict, draft: str) -> list[dict]:
    """Report bounded lexical matches; no proof of correctness or incorrectness."""
    validate_scene(scene)
    if not isinstance(draft, str):
        raise ValueError("draft must be text")
    if len(draft) > 32_000:
        raise ValueError("draft is too long for this bounded review")
    findings = []
    for rule in scene["hotspots"]:
        first = None
        for pattern in rule["patterns"]:
            match = re.search(pattern, draft, re.IGNORECASE)
            if match and (first is None or match.start() < first.start()):
                first = match
        if first:
            start = first.start()
            findings.append({
                "id": rule["id"],
                "status": "REVIEW_REQUIRED",
                "source": rule["source"],
                "message": rule["message"],
                "excerpt": draft[max(0, start - 45):min(len(draft), first.end() + 55)],
            })
    return findings


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--scene", type=Path, required=True)
    p.add_argument("--draft-file", type=Path, required=True)
    args = p.parse_args()
    try:
        scene = json.loads(args.scene.read_text(encoding="utf-8"))
        draft = args.draft_file.read_text(encoding="utf-8")
        findings = review(scene, draft)
    except (ValueError, OSError, json.JSONDecodeError, re.error) as e:
        print(json.dumps({"status": "ERROR", "reason": str(e)}))
        return 1
    print(json.dumps({"status": "REVIEW_REQUIRED" if findings else "NO_LEXICAL_MATCH_NOT_SEMANTIC_APPROVAL",
                      "findings": findings}, ensure_ascii=False, indent=2))
    return 2 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
