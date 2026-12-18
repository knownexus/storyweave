import hashlib
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

MODULE = Path(__file__).with_name('rotate_ledger.py')
spec = importlib.util.spec_from_file_location('rotate_ledger', MODULE)
rot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rot)

REGISTRY = ('primary: TEST\nbranches:\n  TEST:\n    path: canons/TEST\n    status: active\n'
            '  OLD:\n    path: canons/OLD\n    status: legacy_frozen\n')

STATE = """# TEST — 00_CURRENT_STATE

**BRANCH GUARD:** TEST persistent canon only.

**Current checkpoint:** `T-CP-20261217-003` — somewhere.
**Latest sync attempt:** `T-SYNC-20261218-005`, PARTIAL.
**Last complete safe-canon sync:** `T-SYNC-20261001-001`.
**Rotation note:** before this see `state_archive/00_CURRENT_STATE_THROUGH_T-SYNC-20261216-002.md` (Git blob `aa`); earlier `state_archive/00_CURRENT_STATE_THROUGH_T-SYNC-20261210-001.md` (Git blob `bb`).

## Resume instruction — T-CP-20261217-003
Body.
"""

LEDGER = """# TEST — 11_LIVE_SESSION_LEDGER

**BRANCH GUARD:** TEST persistent canon only. Never write elsewhere.

**Ledger rotation note (latest, 16 Dec):** archived at `ledger_archive/11_LIVE_SESSION_LEDGER_THROUGH_T-SYNC-20261216-002.md`.

## Ledger Metadata
- Last complete sync: `T-SYNC-20261001-001`

## Durable prior boundary
- **Verbatim ledger through T-SYNC-20261216-002:** `ledger_archive/11_LIVE_SESSION_LEDGER_THROUGH_T-SYNC-20261216-002.md`.
- **Verbatim state through T-CP-20261210-001:** `state_archive/00_CURRENT_STATE_THROUGH_T-CP-20261210-001.md`.
- `T-SYNC-20261001-001` remains the last fully merged sync.

---

## Coverage repairs still open

### T-COVERAGE-REPAIR-20261018-010 — a gap
**Status:** `PENDING`.

---

## T-CP-20261214-001 — the kitchen
**Status:** MERGED (scene-save; every fact merged by `T-SYNC-20261214-003`).
""" + 'Old checkpoint detail. ' * 60 + """

## T-SYNC-20261214-003 — the 14 Dec export
**Status:** `MERGED` (all promoted).
""" + 'Old sync detail. ' * 60 + """

## T-CP-20261216-002 — the terrace
**Status:** PENDING (a fact is still unmerged).

## T-SYNC-20261216-004 — the 16 Dec export
**Status:** PARTIAL (two deltas left).

## T-CP-20261217-003 — the consultation space
**Status:** MERGED (every fact merged).

## T-SYNC-20261218-005 — corrected re-exports
**Status:** MERGED (all promoted).
"""


def blob(data: bytes) -> str:
    return hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest()


class RotateLedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        files = {'control/branch_registry.yaml': REGISTRY,
                 'canons/TEST/00_CURRENT_STATE.md': STATE,
                 'canons/TEST/11_LIVE_SESSION_LEDGER.md': LEDGER,
                 'canons/TEST/07_Rules_and_System_Mechanics.md': 'x' * 10}
        for rel in rot.startup_check.DEFAULTS['control']:
            files.setdefault(rel, 'c')
        for rel, text in files.items():
            (self.root / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.root / rel).write_text(text, encoding='utf-8')

    def tearDown(self):
        self.tmp.cleanup()

    def run_rotation(self, apply=True, force=True):
        return rot.rotate(self.root, 'TEST', 'canons/TEST', apply, force=force, today='18 Dec')

    def read(self, rel):
        return (self.root / rel).read_text(encoding='utf-8')

    def test_below_threshold_does_nothing_without_force(self):
        report = self.run_rotation(force=False)
        self.assertEqual(len(report), 1)
        self.assertEqual(self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md'), LEDGER)

    def test_dry_run_writes_nothing(self):
        report = self.run_rotation(apply=False)
        self.assertIn('would move', '\n'.join(report))
        self.assertFalse((self.root / 'canons/TEST/ledger_archive').exists())
        self.assertEqual(self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md'), LEDGER)

    def test_archives_whole_ledger_verbatim(self):
        self.run_rotation()
        archive = self.root / 'canons/TEST/ledger_archive/11_LIVE_SESSION_LEDGER_THROUGH_T-SYNC-20261218-005.md'
        self.assertEqual(archive.read_bytes(), LEDGER.encode('utf-8'))
        live = self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md')
        self.assertIn(blob(LEDGER.encode('utf-8')), live)
        if subprocess.run(['git', '--version'], capture_output=True).returncode == 0:
            out = subprocess.run(['git', 'hash-object', str(archive)], capture_output=True, text=True).stdout.strip()
            self.assertEqual(out, blob(LEDGER.encode('utf-8')))

    def test_drops_only_closed_entries_and_keeps_current_ones(self):
        self.run_rotation()
        live = self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md')
        self.assertNotIn('## T-CP-20261214-001', live)
        self.assertNotIn('## T-SYNC-20261214-003', live)
        for kept in ('## T-CP-20261216-002', '## T-SYNC-20261216-004', '## T-CP-20261217-003',
                     '## T-SYNC-20261218-005', '### T-COVERAGE-REPAIR-20261018-010', '## Ledger Metadata'):
            self.assertIn(kept, live)
        self.assertIn('TEST persistent canon only', live[:900])

    def test_boundary_and_note_collapse_to_one_pointer(self):
        self.run_rotation()
        live = self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md')
        boundary = live.split('## Durable prior boundary', 1)[1].split('\n## ', 1)[0]
        self.assertEqual(boundary.count('ledger_archive/'), 1)
        self.assertNotIn('state_archive/', boundary)
        self.assertIn('remains the last fully merged sync', boundary)
        self.assertEqual(live.count('**Ledger rotation note'), 1)
        self.assertIn('through `T-SYNC-20261218-005`', live)

    def test_state_note_collapses_and_state_is_archived_verbatim(self):
        self.run_rotation()
        archive = self.root / 'canons/TEST/state_archive/00_CURRENT_STATE_THROUGH_T-SYNC-20261218-005.md'
        self.assertEqual(archive.read_bytes(), STATE.encode('utf-8'))
        state = self.read('canons/TEST/00_CURRENT_STATE.md')
        note = [l for l in state.splitlines() if l.startswith('**Rotation note:**')][0]
        self.assertEqual(note.count('state_archive/'), 1)
        old_note = [l for l in STATE.splitlines() if l.startswith('**Rotation note:**')][0]
        self.assertEqual(state.replace(note, ''), STATE.replace(old_note, ''))

    def test_second_run_finds_nothing_more(self):
        self.run_rotation()
        report = self.run_rotation()
        self.assertIn('nothing to rotate', '\n'.join(report))

    def test_nothing_closed_writes_nothing(self):
        open_ledger = LEDGER.replace('MERGED', 'PENDING')
        (self.root / 'canons/TEST/11_LIVE_SESSION_LEDGER.md').write_text(open_ledger, encoding='utf-8')
        (self.root / 'canons/TEST/00_CURRENT_STATE.md').write_text(
            STATE.replace('; earlier `state_archive/00_CURRENT_STATE_THROUGH_T-SYNC-20261210-001.md` (Git blob `bb`)', ''),
            encoding='utf-8')
        report = self.run_rotation()
        self.assertIn('Label fully merged entries MERGED', '\n'.join(report))
        self.assertEqual(self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md'), open_ledger)

    def test_different_existing_archive_is_never_overwritten(self):
        target = self.root / 'canons/TEST/ledger_archive/11_LIVE_SESSION_LEDGER_THROUGH_T-SYNC-20261218-005.md'
        target.parent.mkdir(parents=True)
        target.write_text('older bytes', encoding='utf-8')
        self.run_rotation()
        self.assertEqual(target.read_text(encoding='utf-8'), 'older bytes')
        second = target.with_name(target.stem + '_r2.md')
        self.assertEqual(second.read_bytes(), LEDGER.encode('utf-8'))

    def test_keeps_state_ids_even_when_closed(self):
        state = STATE.replace('T-CP-20261217-003', 'T-CP-20261214-001')
        (self.root / 'canons/TEST/00_CURRENT_STATE.md').write_text(state, encoding='utf-8')
        self.run_rotation()
        self.assertIn('## T-CP-20261214-001', self.read('canons/TEST/11_LIVE_SESSION_LEDGER.md'))

    def test_frozen_canons_are_skipped(self):
        self.assertEqual(rot.load_canons(self.root)['OLD']['status'], 'legacy_frozen')


if __name__ == '__main__':
    unittest.main()
