#!/usr/bin/env python3
"""Scene, location and character registry for one canon.

Files (all in canons/<CANON>/registry/):
  locations.yaml      editable lookup of every known place (ID, name, aliases, parent, kind, status)
  characters.yaml     character IDs, names, aliases and sheets
  LOCATION_LOOKUP.md  human-readable table generated from the two files (never edit by hand)
  registry.json       the same data as one JSON bundle for plugins (never edit by hand)

The "Scene IDs" block in 00_CURRENT_STATE.md pins the active scene to registry IDs:
  scene: {checkpoint, location_id, present: [CHR-...], endpoint}
It is generated from the state's own lines (Current checkpoint, Saved endpoint, Location, Present),
so edit those lines and the registry, then run --write.

Commands (default canon: `primary:` in control/branch_registry.yaml; override with --canon):
  scene_registry.py --check            validate registry and state against each other (exit 1 on errors)
  scene_registry.py --write            regenerate the Scene IDs block, LOCATION_LOOKUP.md and registry.json
  scene_registry.py --lookup "Name"    resolve a place or character name to its ID
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:  # CI installs PyYAML; locally the check is skipped with a notice.
    yaml = None

BLOCK_LABEL = "**Scene IDs**"
STATUSES = {"established", "design", "inferred", "unstated"}
PLACEHOLDERS = {"", "todo", "none", "none yet", "-", "—"}
DEFAULT_ROOT = Path(__file__).resolve().parents[2]


def norm(text: str) -> str:
    text = text.replace("’", "'").replace("`", "").strip().lower()
    text = re.sub(r"\s+", " ", text).rstrip(".").strip()
    return re.sub(r"^(the|a|an) ", "", text)


class Canon:
    """Paths for one canon, resolved from the registry file."""

    def __init__(self, root: Path = DEFAULT_ROOT, canon: str | None = None):
        self.root = Path(root)
        text = (self.root / "control/branch_registry.yaml").read_text(encoding="utf-8")
        primary = re.search(r"^primary:\s*([A-Za-z0-9_-]+)\s*$", text, re.M)
        self.id = (canon or (primary.group(1) if primary else "")).upper()
        block = re.search(r"^branches:\s*\n(.*?)(?=^\S|\Z)", text, re.M | re.S)
        path = None
        if block:
            starts = list(re.finditer(r"^  ([A-Z0-9_-]+):\s*$", block.group(1), re.M))
            for i, m in enumerate(starts):
                if m.group(1) == self.id:
                    part = block.group(1)[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(block.group(1))]
                    found = re.search(r"^    path:\s*(canons/[A-Za-z0-9_-]+)\s*$", part, re.M)
                    path = found.group(1) if found else None
        if not path:
            sys.exit(f"canon {self.id or '(none)'!r} is not registered in control/branch_registry.yaml")
        self.dir = self.root / path
        self.reg = self.dir / "registry"
        self.state = self.dir / "00_CURRENT_STATE.md"
        self.lookup = self.reg / "LOCATION_LOOKUP.md"
        self.bundle = self.reg / "registry.json"

    def load(self, name: str) -> dict:
        path = self.reg / name
        return (yaml.safe_load(path.read_text(encoding="utf-8")) or {}) if path.exists() else {}


class Registry:
    def __init__(self, canon: Canon):
        self.locs = {l["id"]: l for l in canon.load("locations.yaml").get("locations", [])}
        self.chars = {c["id"]: c for c in canon.load("characters.yaml").get("characters", [])}
        self.loc_names, self.char_names = {}, {}
        for table, names in ((self.locs, self.loc_names), (self.chars, self.char_names)):
            for item in table.values():
                for n in [item["name"], *item.get("aliases", [])]:
                    names.setdefault(norm(n), set()).add(item["id"])

    def resolve_loc(self, text: str):
        """Return the set of location IDs a text could mean (tries the text, then without a bracketed note)."""
        for candidate in (text, re.sub(r"\s*\(.*?\)", "", text)):
            hit = self.loc_names.get(norm(candidate))
            if hit:
                return hit
        return set()

    def resolve_char(self, text: str):
        return self.char_names.get(norm(text), set())

    def loc_path(self, loc_id: str) -> str:
        parts, seen = [], set()
        while loc_id and loc_id not in seen and loc_id in self.locs:
            seen.add(loc_id)
            parts.append(self.locs[loc_id]["name"])
            loc_id = self.locs[loc_id].get("parent")
        return " > ".join(reversed(parts))


def parse_state(canon: Canon):
    text = canon.state.read_text(encoding="utf-8")

    def g(pat):
        m = re.search(pat, text, re.M)
        return m.group(1) if m else None

    endpoint = re.search(r"^\*\*Saved endpoint:\*\* `([^`]+)` msg (\d+)", text, re.M)
    info = {
        "checkpoint": g(r"^\*\*Current checkpoint:\*\* `([^`]+)`"),
        "saved_endpoint": "%s#%s" % endpoint.groups() if endpoint else None,
        "location": g(r"^\*\*Location:\*\* (.+)$"),
        "present": g(r"^\*\*Present:\*\* (.+)$"),
        "block": None,
    }
    if info["location"]:
        info["location"] = re.split(r"\.\s|\.$", info["location"])[0].strip()
    if info["present"]:
        info["present"] = info["present"].rstrip(".")
    m = re.search(re.escape(BLOCK_LABEL) + r"[^\n]*\n\n```yaml\n(.*?)```", text, re.S)
    if m:
        info["block"] = (yaml.safe_load(m.group(1)) or {}).get("scene", {})
    return info, text


def present_names(present: str | None) -> list[str]:
    if present is None or norm(present) in PLACEHOLDERS:
        return []
    text = re.sub(r"\s*\([^)]*\)", "", present)
    return [n.strip() for n in re.split(r",\s*|\s+and\s+", text) if n.strip()]


def check(canon: Canon) -> list[str]:
    errors: list[str] = []
    e = errors.append
    reg = Registry(canon)

    for kind, table, pre in (("location", reg.locs, "LOC-"), ("character", reg.chars, "CHR-")):
        for i in table:
            if not re.fullmatch(pre + r"[a-z0-9][a-z0-9-]*", i):
                e(f"{kind} ID {i!r} must look like {pre}lower-case-words")
    for label, names in (("location", reg.loc_names), ("character", reg.char_names)):
        for n, ids in names.items():
            if len(ids) > 1:
                e(f"{label} name/alias {n!r} is used by more than one ID: {', '.join(sorted(ids))}")
    for lid, loc in reg.locs.items():
        if loc.get("status") not in STATUSES:
            e(f"{lid}: status must be one of {sorted(STATUSES)}")
        parent = loc.get("parent")
        if parent and parent not in reg.locs:
            e(f"{lid}: parent {parent} is not a known location")
        seen, cur = set(), lid
        while cur:
            if cur in seen:
                e(f"{lid}: parent chain loops")
                break
            seen.add(cur)
            cur = reg.locs.get(cur, {}).get("parent")
    for cid, ch in reg.chars.items():
        sheet = ch.get("sheet")
        if sheet and not (canon.dir / sheet).exists():
            e(f"{cid}: sheet {sheet} does not exist")

    info, _ = parse_state(canon)
    block = info["block"]
    if not block:
        e("00_CURRENT_STATE.md has no Scene IDs block (run control/tools/scene_registry.py --write)")
        return errors
    scene_loc = block.get("location_id")
    if scene_loc not in reg.locs:
        e(f"scene block location_id {scene_loc!r} is not a known location")
    if block.get("checkpoint") != info["checkpoint"]:
        e(f"scene block checkpoint {block.get('checkpoint')} differs from the state's current checkpoint {info['checkpoint']}")
    if block.get("endpoint") != info["saved_endpoint"]:
        e(f"scene block endpoint {block.get('endpoint')} differs from the Saved endpoint {info['saved_endpoint']}")
    if not info["location"]:
        e("state Location place is missing or unparsable")
    else:
        ids = reg.resolve_loc(info["location"])
        if ids != {scene_loc}:
            e(f"state Location {info['location']!r} resolves to {sorted(ids) or 'nothing'}, not {scene_loc} "
              "(use the registry name or add an alias)")
    present_ids = set()
    for n in present_names(info["present"]):
        ids = reg.resolve_char(n)
        if len(ids) != 1:
            e(f"Present name {n!r} does not resolve to exactly one character ID")
        present_ids |= ids
    if present_ids != set(block.get("present") or []):
        e(f"Present line IDs {sorted(present_ids)} differ from scene block present {sorted(block.get('present') or [])}")
    for cid in block.get("present") or []:
        if cid not in reg.chars:
            e(f"scene block present {cid} is not in characters.yaml")

    if not canon.lookup.exists() or canon.lookup.read_text(encoding="utf-8") != render_lookup(reg):
        e("registry/LOCATION_LOOKUP.md is stale (run control/tools/scene_registry.py --write)")
    if not canon.bundle.exists() or canon.bundle.read_text(encoding="utf-8") != render_bundle(canon, reg, info):
        e("registry/registry.json is stale (run control/tools/scene_registry.py --write)")
    return errors


def render_lookup(reg: Registry) -> str:
    out = ["# Location lookup (generated)", "",
           "**Generated** by `control/tools/scene_registry.py --write` from `locations.yaml` and `characters.yaml`. "
           "Do not edit this file; edit the YAML and regenerate.", "",
           "## All known locations", "",
           "| ID | Name | Aliases | Path | Kind | Status | Source / note |", "|---|---|---|---|---|---|---|"]
    for lid in sorted(reg.locs, key=lambda i: reg.loc_path(i).lower()):
        l = reg.locs[lid]
        alias = "; ".join(l.get("aliases", [])) or "—"
        note = "; ".join(x for x in (l.get("source"), l.get("note")) if x) or "—"
        out.append(f"| `{lid}` | {l['name']} | {alias} | {reg.loc_path(lid)} | {l.get('kind', '')} | {l.get('status', '')} | {note} |")
    return "\n".join(out) + "\n"


def render_bundle(canon: Canon, reg: Registry, info) -> str:
    """One JSON file for plugins: every ID with its names and the current scene."""
    data = {
        "schema": "storyweave-scene-registry/v1",
        "canon": canon.id,
        "scene": info["block"],
        "locations": [{**l, "path": reg.loc_path(l["id"])} for l in reg.locs.values()],
        "characters": [{k: c.get(k) for k in ("id", "name", "aliases", "sheet")} for c in reg.chars.values()],
    }
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def render_block(reg: Registry, info) -> str:
    ids = sorted({i for n in present_names(info["present"]) for i in reg.resolve_char(n)})
    loc = sorted(reg.resolve_loc(info["location"] or ""))
    lines = ["scene:", f"  checkpoint: {info['checkpoint']}", f"  location_id: {loc[0] if len(loc) == 1 else 'UNRESOLVED'}",
             f"  present: [{', '.join(ids)}]", f"  endpoint: {info['saved_endpoint']}"]
    return "\n".join(lines) + "\n"


def write(canon: Canon):
    reg = Registry(canon)
    info, text = parse_state(canon)
    block = render_block(reg, info)
    new = (f"{BLOCK_LABEL} (generated from `registry/` by `control/tools/scene_registry.py --write`; "
           f"edit the registry and the state lines, not this block):\n\n```yaml\n{block}```\n")
    pat = re.compile(re.escape(BLOCK_LABEL) + r"[^\n]*\n\n```yaml\n.*?```\n", re.S)
    if pat.search(text):
        text = pat.sub(lambda m: new, text, count=1)
    else:
        marker = next((m for m in ("**Exact endpoint**", "**Unresolved continuity:**") if m in text), None)
        if not marker:
            sys.exit("cannot find a line to place the Scene IDs block before (**Exact endpoint** or **Unresolved continuity:**)")
        text = text.replace(marker, new + "\n" + marker, 1)
    canon.state.write_text(text, encoding="utf-8")
    info, _ = parse_state(canon)
    canon.lookup.write_text(render_lookup(reg), encoding="utf-8")
    canon.bundle.write_text(render_bundle(canon, reg, info), encoding="utf-8")
    print("wrote the Scene IDs block, registry/LOCATION_LOOKUP.md and registry/registry.json")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--lookup")
    ap.add_argument("--canon", help="canon id (default: primary)")
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    a = ap.parse_args()
    if yaml is None:
        print("PyYAML is not installed; scene registry check skipped (pip install pyyaml)")
        return 0
    canon = Canon(a.root, a.canon)
    if a.write:
        write(canon)
    if a.lookup:
        reg = Registry(canon)
        for label, ids, table in (("location", reg.resolve_loc(a.lookup), reg.locs), ("character", reg.resolve_char(a.lookup), reg.chars)):
            for i in sorted(ids):
                print(f"{label}: {i} — {table[i]['name']}" + (f" ({reg.loc_path(i)})" if label == "location" else ""))
    if a.check:
        errs = check(canon)
        for m in errs:
            print("ERROR:", m)
        print(f"scene registry check: {len(errs)} error(s)")
        return 1 if errs else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
