import importlib.util
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).with_name('import_transcripts.py')
spec = importlib.util.spec_from_file_location('import_transcripts', MODULE)
importer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(importer)

REGISTRY = """project: Storyweave
primary: MAIN
branches:
  MAIN:
    path: canons/MAIN
    prefix: MN
    transcript:
      active: canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART3.md
      archive:
        - canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART1.md
        - canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART2.md
      legacy_source_root: canons/MAIN/transcript_archive/source_imports
transcripts:
  noncanon: transcripts/12b_NONCANON_RAW_TRANSCRIPT.md
"""
PACKAGES = """schema: storyweave-transcript-package-index/v1
canon: MAIN
packages:
active_spool:
  id: TX-MN-LIVE-001
  path: canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART3.md
  status: active
"""
INDEX = """# Index

## Imported MAIN packages

| Order | Package ID | Date | Source | Coverage / note |
|---:|---|---|---|---|

## Live spool chain
"""


def export(pairs, repeat_every=0):
    out = ['# Test Scene\n\nExported: Sun Oct 18 2026 01:00:00 GMT+0100\n\n---\n\n']
    for i in range(pairs):
        block = [f'**You**:\n\nuser line {i}\n\n---\n\n', f'**ChatGPT**:\n\nassistant line {i}\n\n---\n\n']
        out += block
        if repeat_every and i % repeat_every == 0:
            out.append(block[1])
    return ''.join(out).encode()


def spool(pairs):
    body = ''.join(f'### USER\n\nu{i}\n\n### ASSISTANT\n\na{i}\n\n' for i in range(pairs))
    return ('# Spool\n\n## GAP / source receipt\n\nprovenance only\n\n' + body).encode()


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        canon = self.root / 'canons/MAIN'
        (self.root / 'control').mkdir(parents=True)
        (self.root / 'control/branch_registry.yaml').write_text(REGISTRY)
        (canon / 'transcripts/sessions').mkdir(parents=True)
        (canon / 'transcripts/inbox').mkdir()
        (canon / 'transcripts/packages.yaml').write_text(PACKAGES)
        (canon / '12_TRANSCRIPT_INDEX.md').write_text(INDEX)
        (canon / '12_LIVE_RAW_TRANSCRIPT_PART1.md').write_text('# receipts only\n')
        (canon / '12_LIVE_RAW_TRANSCRIPT_PART2.md').write_bytes(spool(80))
        (canon / '12_LIVE_RAW_TRANSCRIPT_PART3.md').write_bytes(spool(5))
        self.canon = canon

    def tearDown(self):
        self.tmp.cleanup()

    def manifests(self):
        return sorted((self.canon / 'transcripts/sessions').glob('*/*/manifest.yaml'))

    def test_shards_rebuild_source_and_start_on_user(self):
        data = export(160)
        msgs = importer.messages(data, importer.EXPORT_ROLE)
        shards = importer.plan_shards(data, msgs)
        self.assertEqual(b''.join(data[s['start']:s['end']] for s in shards), data)
        for s in shards:
            self.assertLessEqual(s['last'] - s['first'] + 1, importer.HARD_MAX)
            self.assertTrue(msgs[s['first'] - 1][1] or s['first'] == 1)

    def test_dedupe_removes_only_immediate_repeats(self):
        clean, removed = importer.dedupe(export(10, repeat_every=3))
        self.assertEqual(removed, 4)
        self.assertEqual(clean, export(10))
        self.assertEqual(importer.dedupe(export(10)), (export(10), 0))

    def test_import_inbox_and_seal_archived_spool(self):
        (self.canon / 'transcripts/inbox/Test_Scene.md').write_bytes(export(70, repeat_every=10))
        report = importer.run(self.root, apply=True, today='2026-10-19')
        self.assertEqual(len(report), 3, report)  # export, spool, receipt-only spool as one unit
        self.assertFalse((self.canon / 'transcripts/inbox/Test_Scene.md').exists())
        source = self.canon / 'transcript_archive/source_imports/2026-10-18'
        self.assertEqual((source / 'Test_Scene.md').read_bytes(), export(70, repeat_every=10))
        self.assertEqual((source / 'Test_Scene_deduplicated.md').read_bytes(), export(70))
        packages = (self.canon / 'transcripts/packages.yaml').read_text()
        self.assertIn('id: TX-MN-20261018-001', packages)
        self.assertIn('semantic_index: pending', packages)
        self.assertLess(packages.index('TX-MN-20261018-001'), packages.index('active_spool:'))
        self.assertIn('12_LIVE_RAW_TRANSCRIPT_PART2.md', ''.join(m.read_text() for m in self.manifests()))
        self.assertNotIn('PART3', ''.join(m.read_text() for m in self.manifests()))  # active spool untouched
        self.assertEqual((self.canon / '12_TRANSCRIPT_INDEX.md').read_text().count('| `TX-MN-'), 3)
        unstructured = next(m.read_text() for m in self.manifests() if 'PART1.md' in m.read_text())
        self.assertIn('message_count: 1\n', unstructured)
        self.assertIn('one unstructured unit', unstructured)

    def test_seal_legacy_headings_and_frozen_active(self):
        legacy = '# Old spool\n\nUSER:\nhi\n\nASSISTANT:  \nhello\n\n\\#\\#\\# User  \nagain\n\n**Assistant**\nyes\n'
        (self.canon / '12_LIVE_RAW_TRANSCRIPT_PART1.md').write_text(legacy)
        registry = self.root / 'control/branch_registry.yaml'
        registry.write_text(REGISTRY.replace('      archive:', '      active_status: legacy_frozen\n      archive:').replace(
            '_PART2.md\n', '_PART2.md\n        - canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART3.md\n'))
        report = importer.run(self.root, apply=True, today='2026-10-19')
        self.assertEqual(len(report), 3, report)  # PART1, PART2 and the frozen active PART3
        part1 = next(m.read_text() for m in self.manifests() if 'PART1.md' in m.read_text())
        self.assertIn('message_count: 4\n', part1)
        self.assertIn('PART3.md', ''.join(m.read_text() for m in self.manifests()))

    def test_spool_dir_spools_are_sealed(self):
        spools = self.canon / 'transcript_archive/live_spools'
        spools.mkdir(parents=True)
        (spools / 'README.md').write_text('# not a spool\n')
        (spools / '12_LIVE_RAW_TRANSCRIPT_PART9.md').write_bytes(spool(3))
        registry = self.root / 'control/branch_registry.yaml'
        registry.write_text(REGISTRY.replace('      archive:', '      spool_dir: canons/MAIN/transcript_archive/live_spools\n      archive:'))
        report = importer.run(self.root, apply=True, today='2026-10-19')
        self.assertEqual(len(report), 3, report)  # PART1, PART2 and the spool_dir spool, not README
        self.assertIn('live_spools/12_LIVE_RAW_TRANSCRIPT_PART9.md', ''.join(m.read_text() for m in self.manifests()))

    def test_rerun_and_duplicate_upload_are_noops(self):
        upload = export(20)
        (self.canon / 'transcripts/inbox/Scene.md').write_bytes(upload)
        importer.run(self.root, apply=True, today='2026-10-19')
        (self.canon / 'transcripts/inbox/Scene_again.md').write_bytes(upload)
        report = importer.run(self.root, apply=True, today='2026-10-19')
        self.assertEqual(report, ['Scene_again.md: already imported; removed from inbox'])
        self.assertEqual(len(self.manifests()), 3)
        self.assertEqual(importer.run(self.root, apply=True, today='2026-10-19'), [])

    def test_index_order_continues_past_999(self):
        idx = self.canon / '12_TRANSCRIPT_INDEX.md'
        idx.write_text('# Index\n\n## Imported packages\n\n| Order | Package ID | Date | Source | Coverage / note |\n'
                       '|---:|---|---|---|---|\n| 998 | `TX-MN-20261001-001` | 2026-10-01 | a | b |\n'
                       '| 1000 | `TX-MN-20261002-001` | 2026-10-02 | a | b |\n')
        importer.index_row(self.root, 'canons/MAIN', 'TX-MN-20261003-001', '2026-10-03', 't', 'n')
        importer.index_row(self.root, 'canons/MAIN', 'TX-MN-20261003-002', '2026-10-03', 't', 'n')
        text = idx.read_text()
        self.assertIn('| 1001 | `TX-MN-20261003-001`', text)
        self.assertIn('| 1002 | `TX-MN-20261003-002`', text)

    def test_register_handles_fresh_and_spool_less_indexes(self):
        for initial, expect_first in (
            ('schema: x\ncanon: MAIN\npackage_root: transcripts/sessions\npackages: []\n', True),
            ('schema: x\ncanon: MAIN\npackages:\n  - order: 001\n    id: TX-MN-20260101-001\n'
             '    date: 2026-01-01\n    manifest: m1\n    semantic_index: done\ngaps: []\n', False),
        ):
            (self.canon / 'transcripts/packages.yaml').write_text(initial)
            importer.register(self.canon, 'TX-MN-20260102-001', '2026-01-02', 'transcripts/sessions/2026-01-02/TX-MN-20260102-001/manifest.yaml')
            text = (self.canon / 'transcripts/packages.yaml').read_text()
            self.assertIn('order: 001\n    id: TX-MN-20260102-001' if expect_first else 'order: 002\n    id: TX-MN-20260102-001', text)
            self.assertNotIn('packages: []', text)
            self.assertTrue(text.index('TX-MN-20260102-001') < text.index('gaps:') if 'gaps:' in text else True)

    def test_id_skips_unregistered_candidate(self):
        legacy = self.canon / 'transcripts/sessions/20261018-001'
        legacy.mkdir(parents=True)
        (legacy / 'manifest.yaml').write_text('transcript_id: TX-MN-20261018-001\n')
        importer.load_registry(self.root)  # populates PREFIXES from the registry's prefix: key
        self.assertEqual(importer.next_id('MAIN', self.canon, '2026-10-18'), 'TX-MN-20261018-002')

    def test_non_export_upload_fails_closed(self):
        (self.canon / 'transcripts/inbox/notes.md').write_text('just notes\n')
        with self.assertRaises(importer.ImportError_):
            importer.run(self.root, apply=True)
        self.assertTrue((self.canon / 'transcripts/inbox/notes.md').exists())


if __name__ == '__main__':
    unittest.main()
