"""Record a release from the index or stage a verified framework update."""
import argparse
import json
from pathlib import Path
import re
import subprocess

LOCK = "storyweave.lock.json"
ROOTS = ("control/tools", "hosts", "schemas", "scripts", "server", "skills", "tests")


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def version(tag):
    if not re.fullmatch(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", tag, re.ASCII):
        raise SystemExit(f"Expected vMAJOR.MINOR.PATCH, got {tag!r}")
    return tuple(map(int, tag[1:].split(".")))


def inventory(commit=None):
    rows = (git("ls-tree", "-rz", commit, "--", *ROOTS) if commit
            else git("ls-files", "-sz", "--", *ROOTS))
    files = {}
    for row in rows.split("\0"):
        if not row:
            continue
        info, path = row.split("\t", 1)
        mode, kind, oid = info.split()
        if mode not in ("100644", "100755") or (not commit and oid != "0"):
            raise SystemExit(f"Unsupported or unmerged file: {path}")
        files[path] = mode + " " + (oid if commit else kind)
    return files


def manifest(tag, files):
    version(tag)
    return json.dumps({"version": tag, "files": files}, indent=2, sort_keys=True) + "\n"


def update(tag):
    installed = json.loads(Path(LOCK).read_text())
    if version(tag) <= version(installed["version"]):
        print("Already current or newer")
        return
    if git("status", "--porcelain", "--untracked-files=no"):
        raise SystemExit("Commit tracked changes first")
    commit = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip()
    target = inventory(commit)
    if git("show", f"{commit}:{LOCK}") != manifest(tag, target):
        raise SystemExit("Release manifest disagrees with the tagged files")
    current = inventory()
    old = installed["files"]
    # Only consider paths inside the allowlist, including for removals.
    changes = []
    conflicts = []
    for path in sorted(current.keys() | target.keys()):
        before, after = old.get(path), target.get(path)
        if before == after or current.get(path) == after:
            continue
        dest = Path(path)
        if (current.get(path) != before
                or (path not in current and dest.exists())
                or any(p.is_symlink() for p in (dest, *dest.parents))):
            conflicts.append(path)
        changes.append(path)
    if conflicts:
        raise SystemExit("Resolve local framework changes first:\n" + "\n".join(conflicts))
    git("--literal-pathspecs", "restore", "--source", commit, "--staged",
        "--worktree", "--", LOCK, *changes)
    print(f"Staged {tag} with {len(changes)} framework changes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--record", action="store_true", help="maintainers only")
    args = parser.parse_args()
    if git("rev-parse", "--show-prefix").strip():
        raise SystemExit("Run from the repository root")
    if args.record:
        Path(LOCK).write_text(manifest(args.tag, inventory()))
    else:
        update(args.tag)


if __name__ == "__main__":
    main()
