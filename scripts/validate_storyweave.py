#!/usr/bin/env python3
"""Read-only structural validator for a Storyweave repository (generic; no story names).

Checks story.yaml and config/*.yaml, the canon registry (primary, paths, unique prefixes,
transcript routes), each registered canon's required files and branch guards, that the current
checkpoint is represented in the ledger, and the startup-core size budget.

  python3 scripts/validate_storyweave.py [--root DIR]      exit 1 and ::error:: lines on failure
"""
from __future__ import annotations

import argparse
import importlib.util
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    sys.exit("PyYAML is required (pip install pyyaml)")

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent / "control/tools"
CORE_FILES = ("00_CURRENT_STATE.md", "11_LIVE_SESSION_LEDGER.md", "07_Rules_and_System_Mechanics.md")
STARTUP_BUDGET = 150 * 1024


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, TOOLS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod  # dataclasses need the module registered
    spec.loader.exec_module(mod)
    return mod


def parse_registry(text: str) -> tuple[str | None, dict[str, dict]]:
    primary = re.search(r"^primary:\s*([A-Za-z0-9_-]+)\s*$", text, re.M)
    block = re.search(r"^branches:\s*\n(.*?)(?=^\S|\Z)", text, re.M | re.S)
    branches: dict[str, dict] = {}
    if block:
        starts = list(re.finditer(r"^  ([A-Z0-9_-]+):\s*$", block.group(1), re.M))
        for i, m in enumerate(starts):
            part = block.group(1)[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(block.group(1))]

            def one(pattern):
                f = re.search(pattern, part, re.M)
                return f.group(1) if f else None
            branches[m.group(1)] = {
                "path": one(r"^    path:\s*(\S+)\s*$"),
                "prefix": one(r"^    prefix:\s*([A-Z0-9_]+)(?:\s+#.*)?\s*$") or m.group(1),
                "status": one(r"^    status:\s*(\S+)\s*$"),
                "capture_root": one(r"^      capture_root:\s*(\S+)\s*$"),
                "capture_manifest": one(r"^      capture_manifest:\s*(\S+)\s*$"),
            }
    return (primary.group(1) if primary else None), branches


def validate(root: Path) -> list[str]:
    errors: list[str] = []
    err = errors.append

    def read_yaml(rel: str):
        path = root / rel
        if not path.is_file():
            err(f"missing {rel}")
            return None
        try:
            return yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as exc:
            err(f"{rel} is not valid YAML: {exc}")
            return None

    # story.yaml and config --------------------------------------------------
    story = read_yaml("story.yaml")
    startup_cfg = None
    if isinstance(story, dict):
        for key in ("story", "repo", "canons"):
            if not isinstance(story.get(key), dict):
                err(f"story.yaml needs a {key}: mapping")
        try:
            startup_cfg = _load("startup_check").load_config((root / "story.yaml").read_text(encoding="utf-8"))
        except Exception as exc:  # StartupError subclasses Exception
            err(f"story.yaml startup: {exc}")
    for name in ("calendar", "voice", "knowledge", "entities", "mechanics", "content_policy"):
        read_yaml(f"config/{name}.yaml")
    try:
        _load("calendar_tool").Calendar.load(root)
    except Exception as exc:
        err(f"config/calendar.yaml: {exc}")
    voice = read_yaml("config/voice.yaml")
    try:
        _load("transcript_voice_lint").parse_config(voice)
    except Exception as exc:
        err(f"config/voice.yaml: {exc}")

    # registry ---------------------------------------------------------------
    reg_path = root / "control/branch_registry.yaml"
    if not reg_path.is_file():
        err("missing control/branch_registry.yaml")
        return errors
    primary, branches = parse_registry(reg_path.read_text(encoding="utf-8"))
    if not branches:
        err("control/branch_registry.yaml registers no canons")
    if primary is None:
        err("control/branch_registry.yaml has no primary:")
    elif primary not in branches:
        err(f"registry primary {primary!r} is not a registered canon")
    elif branches[primary]["status"] == "legacy_frozen":
        err(f"registry primary {primary} must not be legacy_frozen")
    prefixes: dict[str, str] = {}
    paths: dict[str, str] = {}
    for canon, data in branches.items():
        path, prefix = data["path"], data["prefix"]
        if not path or not re.fullmatch(r"canons/[A-Za-z0-9_-]+", path):
            err(f"registry canon {canon} needs path: canons/<dir>")
            continue
        if not re.fullmatch(r"[A-Z0-9_]+", prefix):
            err(f"registry canon {canon} prefix {prefix!r} must match [A-Z0-9_]+")
        if prefix in prefixes:
            err(f"prefix {prefix} is used by both {prefixes[prefix]} and {canon}")
        prefixes[prefix] = canon
        if path in paths:
            err(f"canons {paths[path]} and {canon} share the path {path}")
        paths[path] = canon
        if bool(data["capture_root"]) != bool(data["capture_manifest"]):
            err(f"{canon} must register capture_manifest and capture_root together")
        for key in ("capture_root", "capture_manifest"):
            if data[key] and not data[key].startswith(path + "/"):
                err(f"{canon} {key} {data[key]} is outside {path}/")
        roots = [v for v in (data["capture_root"],) if v]
        for other, o in branches.items():
            if other != canon and roots and o["capture_root"] == data["capture_root"]:
                err(f"{canon} and {other} route to the same capture_root")

        cdir = root / path
        if not cdir.is_dir():
            err(f"{path} (canon {canon}) does not exist")
            continue
        required = list(CORE_FILES)
        if startup_cfg:
            required += startup_cfg["canon"] + startup_cfg["on_demand"]
        for filename in dict.fromkeys(required):
            if not (cdir / filename).is_file():
                err(f"{path}/{filename} is missing")
        state = (cdir / "00_CURRENT_STATE.md")
        ledger = (cdir / "11_LIVE_SESSION_LEDGER.md")
        if state.is_file() and ledger.is_file():
            s, l = state.read_text(encoding="utf-8"), ledger.read_text(encoding="utf-8")
            guard = f"{canon} persistent canon only"
            if guard not in s[:700]:
                err(f"{path}/00_CURRENT_STATE.md lacks the branch guard '{guard}'")
            if guard not in l[:900]:
                err(f"{path}/11_LIVE_SESSION_LEDGER.md lacks the branch guard '{guard}'")
            cp = re.search(r"^\*\*Current checkpoint:\*\*\s*`([^`]+)`", s, re.M)
            if not cp:
                err(f"{path}/00_CURRENT_STATE.md has no **Current checkpoint:** `ID` line")
            elif "YYYYMMDD" not in cp.group(1) and cp.group(1) not in l:
                err(f"{canon} current checkpoint {cp.group(1)} is not represented in its live ledger")
            sync = re.search(r"^\*\*Last complete safe-canon sync:\*\*\s*`([^`]+)`", s, re.M)
            if sync and sync.group(1) not in l:
                err(f"{canon} last sync {sync.group(1)} is not represented in its live ledger")
        if not (cdir / "transcripts/packages.yaml").is_file():
            err(f"{path}/transcripts/packages.yaml is missing")

    # startup-core budget ----------------------------------------------------
    if startup_cfg and primary in branches and branches[primary]["path"]:
        base = root / branches[primary]["path"]
        files = [root / p for p in startup_cfg["control"]] + [base / p for p in startup_cfg["canon"]]
        total = sum(f.stat().st_size for f in files if f.is_file())
        if total > STARTUP_BUDGET:
            err(f"startup core set is {total:,} bytes, over the {STARTUP_BUDGET:,} byte budget: rotate the ledger/state (00b §12)")
    return errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", type=Path, default=HERE.parent)
    a = ap.parse_args()
    errors = validate(a.root)
    for e in errors:
        print(f"::error::{e}")
    print("Storyweave validation passed." if not errors else f"Storyweave validation failed with {len(errors)} error(s).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
