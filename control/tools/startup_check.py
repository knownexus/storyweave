#!/usr/bin/env python3
"""Fetch the story repository's live branch into an isolated temporary Git repository.

This is a structural startup gate, not a substitute for reading the returned
canon and assessing pending entries, scene relevance, or character knowledge.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

try:
    import yaml
except ImportError:  # story.yaml is YAML; PyYAML is required to read the startup lists.
    yaml = None

CHECKER_PATH = 'control/tools/startup_check.py'
# Defaults; story.yaml's `startup:` section (read at the pinned SHA) overrides any key.
# Paths in `canon` and `on_demand` are relative to the canon directory; `control` paths to the repo root.
DEFAULTS = {
    'control': ['control/branch_registry.yaml'],
    # Verified present but read only when capturing, checkpointing, syncing or handing off.
    'control_on_demand': [],
    'canon': ['00_CURRENT_STATE.md', '11_LIVE_SESSION_LEDGER.md', '07_Rules_and_System_Mechanics.md',
              '07a_Communication_and_Knowledge_Invariants.md'],
    # Verified present at the pinned SHA but loaded only when the scene needs them.
    'on_demand': ['01_Character_Bible.md', '02_Stat_Sheet.md', '03_Relationship_Map.md',
                  '05_Open_Threads_and_Unfinished_Business.md'],
    # Optional: per-character voice blocks ('## VOICE: Name'), loaded for everyone on the **Present:** line.
    'voice_blocks': None,
    # Optional operating manual check: {path: ..., sections: N} requires '## 1.' .. '## N.' headings.
    'manual': None,
}

class StartupError(Exception):
    pass

def load_config(story_text):
    """Merge story.yaml's `startup:` section over DEFAULTS."""
    if yaml is None:
        raise StartupError('PyYAML is required to read story.yaml (pip install pyyaml)')
    try:
        data = yaml.safe_load(story_text) or {}
    except yaml.YAMLError as exc:
        raise StartupError('story.yaml is not valid YAML') from exc
    section = data.get('startup') or {}
    if not isinstance(section, dict):
        raise StartupError('story.yaml startup: must be a mapping')
    cfg = dict(DEFAULTS, **section)
    for key in ('control', 'control_on_demand', 'canon', 'on_demand'):
        if not isinstance(cfg[key], list) or not all(isinstance(p, str) for p in cfg[key]):
            raise StartupError('story.yaml startup.' + key + ' must be a list of paths')
    for p in cfg['control'] + cfg['control_on_demand'] + cfg['canon'] + cfg['on_demand'] + [cfg['voice_blocks'] or '']:
        if p.startswith('/') or '..' in Path(p).parts:
            raise StartupError('Unsafe path in story.yaml startup: ' + p)
    return cfg

def required_paths(canon, path, cfg=DEFAULTS):
    return list(cfg['control']) + [path + '/' + name for name in cfg['canon']]

def on_demand_paths(canon, path, cfg=DEFAULTS):
    result = list(cfg['control_on_demand']) + [path + '/' + name for name in cfg['on_demand']]
    if cfg['voice_blocks']:
        result.append(path + '/' + cfg['voice_blocks'])
    return result

def present_cast(state):
    """Names present in the active scene: the first `## Resume instruction` section that is not
    labelled earlier/historical, falling back to the first **Present…:** line in the file."""
    present = re.compile(r'^\*\*Present\b[^*\n]*:\*\*\s*(.+?)\s*$', re.M)
    m = None
    for sec in re.finditer(r'^## (?!Earlier)Resume instruction\b[^\n]*\n(.*?)(?=^## |\Z)', state, re.M | re.S):
        if 'historical' in sec.group(0).split('\n', 1)[0].lower():
            continue
        m = present.search(sec.group(1))
        if m: break
    m = m or present.search(state)
    if not m: return []
    text = re.sub(r'\s*\([^)]*\)', '', m.group(1))
    text = re.split(r'\.(?:\s|$)', text, maxsplit=1)[0]  # the roster ends at its sentence
    names = re.split(r',\s*|\s+and\s+', text)
    return [n.strip() for n in names if n.strip()]

def voice_blocks(text):
    """Map each '## VOICE: Name' heading to its block, up to the next heading or rule."""
    blocks = {}
    for m in re.finditer(r'^## VOICE: (.+?)\s*$(.*?)(?=^#{1,2} |^---\s*$|\Z)', text, re.M | re.S):
        blocks[m.group(1).strip()] = ('## VOICE: ' + m.group(1).strip() + m.group(2)).rstrip() + '\n'
    return blocks

def present_voices(cfg, path, files, on_demand):
    if not cfg['voice_blocks']: return None
    present = present_cast(files[path + '/00_CURRENT_STATE.md'])
    blocks = voice_blocks(on_demand[path + '/' + cfg['voice_blocks']])
    def block_name(name):  # "Clara Thayne" -> "Clara" when only the first name has a block
        return name if name in blocks else name.split()[0] if name.split()[0] in blocks else None
    found = {n: block_name(n) for n in present}
    return {'present': present,
            'loaded': [n for n in present if found[n]],
            'missing': [n for n in present if not found[n]],
            'blocks': {n: blocks[found[n]] for n in present if found[n]}}

def inspect_snapshot(read, requested):
    cfg = load_config(read('story.yaml'))
    registry = read('control/branch_registry.yaml')
    primaries = re.findall(r'^primary:\s*([A-Za-z0-9_-]+)\s*$', registry, re.M)
    if len(primaries) != 1: raise StartupError('Invalid or ambiguous registry primary')
    block = re.search(r'^branches:\s*\n(.*?)(?=^\S|\Z)', registry, re.M | re.S)
    if not block: raise StartupError('Missing registry branches')
    starts = list(re.finditer(r'^  ([A-Z0-9_-]+):\s*$', block.group(1), re.M))
    branches = {}
    frozen = {}
    for i, m in enumerate(starts):
        part = block.group(1)[m.end():starts[i+1].start() if i+1 < len(starts) else len(block.group(1))]
        paths = re.findall(r'^    path:\s*(\S+)\s*$', part, re.M)
        if len(paths) != 1 or not re.fullmatch(r'canons/[A-Za-z0-9_-]+', paths[0]):
            raise StartupError('Invalid registry path for ' + m.group(1))
        if m.group(1) in branches: raise StartupError('Duplicate registry branch ' + m.group(1))
        branches[m.group(1)] = paths[0]
        frozen[m.group(1)] = bool(re.search(r'^    status:\s*legacy_frozen\s*$', part, re.M))
    canon = (requested or primaries[0]).upper()
    if not requested and frozen.get(canon): raise StartupError('Registry primary is legacy_frozen: ' + canon)
    if canon not in branches: raise StartupError('Unknown registry branch: ' + canon)
    contents = {}
    for path in required_paths(canon, branches[canon], cfg):
        content = registry if path == 'control/branch_registry.yaml' else read(path)
        if not content.strip(): raise StartupError('Empty required file: ' + path)
        contents[path] = content
    on_demand = {}
    for path in on_demand_paths(canon, branches[canon], cfg):
        content = read(path)
        if not content.strip(): raise StartupError('Empty required file: ' + path)
        on_demand[path] = content
    if cfg['manual']:
        manual_path, sections = cfg['manual']['path'], int(cfg['manual']['sections'])
        manual = contents.get(manual_path) or read(manual_path)
        if any(not re.search(r'^## ' + str(i) + r'\.', manual, re.M) for i in range(1, sections + 1)):
            raise StartupError('Operating manual is incomplete: expected sections 1–' + str(sections))
    voices = present_voices(cfg, branches[canon], contents, on_demand)
    return {'canon': canon, 'canon_path': branches[canon], 'status': 'legacy_frozen' if frozen[canon] else 'active', 'files': contents, 'on_demand': on_demand, 'voices': voices}

def git(repo, *args):
    env = os.environ.copy()
    env['GIT_TERMINAL_PROMPT'] = '0'
    try:
        result = subprocess.run(['git', *args], cwd=repo, env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=90, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise StartupError('Git unavailable or timed out: ' + str(exc)) from exc
    if result.returncode:
        raise StartupError('Git operation failed: ' + ' '.join(args[:2]))
    return result.stdout

def local_remote():
    """(https remote URL, 'owner/name', branch) from the checkout's own story.yaml `repo:` section."""
    if yaml is None:
        raise StartupError('PyYAML is required to read story.yaml (pip install pyyaml)')
    path = Path(__file__).resolve().parents[2] / 'story.yaml'
    try:
        repo = (yaml.safe_load(path.read_text(encoding='utf-8')) or {}).get('repo') or {}
    except (OSError, yaml.YAMLError) as exc:
        raise StartupError('Cannot read story.yaml next to this checkout: ' + str(exc)) from exc
    owner, name, branch = repo.get('owner'), repo.get('name'), repo.get('branch', 'main')
    ok = lambda v: isinstance(v, str) and re.fullmatch(r'[A-Za-z0-9._-]+', v) and v != 'TODO'
    if not (ok(owner) and ok(name) and ok(branch)):
        raise StartupError('story.yaml repo.owner / repo.name / repo.branch must be set (or pass --remote OWNER/NAME)')
    return f'https://github.com/{owner}/{name}.git', f'{owner}/{name}', branch

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--remote', help='OWNER/NAME on GitHub; default: repo: in story.yaml')
    parser.add_argument('--canon', help='Explicit registered canon; otherwise use live primary')
    parser.add_argument('--emit-content', action='store_true', help='Include exact UTF-8 file contents in JSON')
    parser.add_argument('--full', action='store_true', help='With --emit-content, also include on-demand authority files')
    args = parser.parse_args()
    try:
        remote, slug, branch = ('', '', 'main') if args.remote else local_remote()
        if args.remote:
            if not re.fullmatch(r'[A-Za-z0-9._-]+/[A-Za-z0-9._-]+', args.remote):
                raise StartupError('--remote must look like OWNER/NAME')
            remote, slug = f'https://github.com/{args.remote}.git', args.remote
        ref = 'refs/heads/' + branch
        with tempfile.TemporaryDirectory(prefix='storyweave-start-') as directory:
            git(directory, 'init', '--quiet', '--bare')
            git(directory, 'fetch', '--quiet', '--depth=1', remote, ref)
            sha = git(directory, 'rev-parse', 'FETCH_HEAD^{commit}').decode('ascii').strip()
            if not re.fullmatch(r'[0-9a-f]{40}', sha): raise StartupError('Invalid fetched commit SHA')
            head = git(directory, 'ls-remote', remote, ref).decode('ascii').strip().split()
            if len(head) != 2 or head[0] != sha or head[1] != ref:
                raise StartupError('GitHub ' + branch + ' changed during startup; retry from the new head')
            def read(path):
                try: raw = git(directory, 'show', sha + ':' + path)
                except StartupError as exc: raise StartupError('Missing or unreadable required file: ' + path) from exc
                try: return raw.decode('utf-8')
                except UnicodeDecodeError as exc: raise StartupError('Invalid UTF-8 in ' + path) from exc
            read('story.yaml')
            live_checker = read(CHECKER_PATH)
            if Path(__file__).read_text(encoding='utf-8') != live_checker.replace('\r\n', '\n'):
                raise StartupError('Local checker differs from GitHub at the pinned commit; update it before retrying')
            data = inspect_snapshot(read, args.canon)
            receipt = {'status': 'PASS', 'repository': slug, 'ref': branch,
                       'grounding_sha': sha, 'canon': data['canon'], 'canon_path': data['canon_path'],
                       'files': [{'path': p, 'sha256': hashlib.sha256(c.encode('utf-8')).hexdigest()} for p,c in data['files'].items()],
                       'on_demand': [{'path': p, 'sha256': hashlib.sha256(c.encode('utf-8')).hexdigest()} for p,c in data['on_demand'].items()],
                       'scope': 'Structural check only; read and interpret the pinned files, then load on_demand files at the same SHA when the scene needs them.'}
            if data['voices'] is not None:
                receipt['voices'] = {k: data['voices'][k] for k in ('present', 'loaded', 'missing')}
                receipt['voices']['rule'] = ('read the voice block of everyone in voices.loaded before writing their dialogue, '
                                             'and again whenever a character joins the scene. voices.missing have no block: use their sheet.')
            if args.emit_content:
                receipt['contents'] = dict(data['files'], **data['on_demand']) if args.full else data['files']
                if data['voices'] is not None:
                    receipt['voice_blocks'] = data['voices']['blocks']
            print(json.dumps(receipt, ensure_ascii=True))
            return 0
    except StartupError as exc:
        print(json.dumps({'status': 'FAIL', 'error': str(exc)}), file=sys.stderr)
        return 1

if __name__ == '__main__': sys.exit(main())
