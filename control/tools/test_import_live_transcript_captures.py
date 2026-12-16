import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest

HERE = Path(__file__).parent
def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
mod = load('import_live_transcript_captures', 'import_live_transcript_captures.py')
check = load('check_live_transcript_captures', 'check_live_transcript_captures.py')

REGISTRY = '''project: Storyweave
primary: MAIN
branches:
  MAIN:
    path: canons/MAIN
    prefix: MN
    transcript:
      capture_manifest: canons/MAIN/transcripts/live/manifest.yaml
      capture_root: canons/MAIN/transcripts/live/captures
'''
PACKAGES = '''schema: storyweave-transcript-package-index/v1
canon: MAIN
package_root: transcripts/sessions
packages:
active_spool:
  id: TX-MN-LIVE-001
  path: canons/MAIN/legacy.md
  status: legacy_frozen
'''
INDEX = '''# Index

## Imported MAIN packages

| Order | Package ID | Date | Source | Coverage / note |
|---:|---|---|---|---|

## Legacy live spool chain
'''
CAPTURES = 'canons/MAIN/transcripts/live/captures'

def v1_capture(declared=None):
    payload = b'### USER\n\nhello\n\n### ASSISTANT\n\nworld\n'
    declared = declared or hashlib.sha256(payload).hexdigest()
    return (b'# Storyweave Live Transcript Capture\n\n'
            b'schema: storyweave-live-capture/v1\ncanon: MAIN\n'
            b'capture_id: CAP-MN-20261019-000001\nsequence: 1\n'
            b'captured_at: 2026-10-19T12:00:00Z\nsource: exact-visible-chat-tail\n'
            b'previous_capture_id: none\noverlap_messages_dropped: 0\nmessage_count: 2\n'
            + f'message_payload_sha256: {declared}\n\n'.encode()
            + b'## Exact visible messages\n\n' + payload)

def v2_capture(seq, *messages):
    body = '\n'.join(f'### {role}\n\n{text}\n' for role, text in messages)
    return (f'# Storyweave Live Transcript Capture\n\nschema: storyweave-live-capture/v2\ncanon: MAIN\n'
            f'capture_id: CAP-MN-20261019-{seq:06d}\ncaptured_at: 2026-10-19T13:00:00Z\n'
            f'source: exact-visible-chat-tail\n\n## Exact visible messages\n\n{body}').encode()

class ImportLiveCaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        canon = self.root / 'canons/MAIN'
        (self.root / 'control').mkdir(parents=True)
        (self.root / 'control/branch_registry.yaml').write_text(REGISTRY)
        (self.root / CAPTURES).mkdir(parents=True)
        (canon / 'transcripts/sessions').mkdir(parents=True)
        (canon / 'transcripts/packages.yaml').write_text(PACKAGES)
        (canon / '12_TRANSCRIPT_INDEX.md').write_text(INDEX)
        self.add(1, v1_capture())
        self.canon = canon
        check.ERRORS.clear()
    def tearDown(self): self.tmp.cleanup()
    def add(self, seq, data):
        (self.root / CAPTURES / f'CAP-MN-20261019-{seq:06d}.md').write_bytes(data)
    def manifest(self):
        return (self.root / 'canons/MAIN/transcripts/live/manifest.yaml').read_text()
    def errors(self, strict):
        check.ERRORS.clear()
        check.validate(self.root, strict)
        return list(check.ERRORS)

    def test_packages_capture_without_rewriting_it(self):
        path = self.root / CAPTURES / 'CAP-MN-20261019-000001.md'
        before = path.read_bytes()
        report = mod.run(self.root, apply=True)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(len(report), 2)
        self.assertIn('semantic_index: pending', (self.canon / 'transcripts/packages.yaml').read_text())
        manifests = list((self.canon / 'transcripts/sessions').glob('*/*/manifest.yaml'))
        self.assertEqual(len(manifests), 1)
        self.assertTrue(manifests[0].parent.name.startswith('TX-MN-'), manifests[0].parent.name)  # registry prefix, not the canon id
        self.assertIn('classification: live_capture_chunk', manifests[0].read_text())
        self.assertIn('next_sequence: 2\n', self.manifest())

    def test_rerun_is_noop(self):
        mod.run(self.root, apply=True)
        self.assertEqual(mod.run(self.root, apply=True), [])

    def test_v2_overlap_is_recorded_not_rewritten(self):
        self.add(2, v2_capture(2, ('ASSISTANT', 'world'), ('USER', 'again'), ('ASSISTANT', 'reply')))
        mod.run(self.root, apply=True)
        notes = [m.read_text() for m in (self.canon / 'transcripts/sessions').glob('*/*/manifest.yaml')]
        self.assertTrue(any('overlap_with_previous: 1 ' in n and '000002' in n for n in notes))
        text = self.manifest()
        self.assertIn('total_messages: 4\n', text)
        self.assertIn('  overlap_with_previous: 1\n', text)
        self.assertIn('  starts: "reply"\n', text)
        self.assertEqual(self.errors(strict=True), [])

    def test_lagging_manifest_passes_default_but_not_strict(self):
        mod.run(self.root, apply=True)
        self.add(2, v2_capture(2, ('USER', 'next'), ('ASSISTANT', 'turn')))
        self.assertEqual(self.errors(strict=False), [])
        self.assertEqual(len(self.errors(strict=True)), 1)
        mod.run(self.root, apply=True)
        self.assertEqual(self.errors(strict=True), [])

    def test_duplicate_sequence_fails(self):
        mod.run(self.root, apply=True)
        (self.root / CAPTURES / 'CAP-MN-20261020-000001.md').write_bytes(
            v2_capture(1, ('USER', 'x')).replace(b'20261019', b'20261020'))
        self.assertTrue(any('reuses sequence 1' in e for e in self.errors(strict=False)))

    def test_v1_hash_mismatch_needs_exact_errata(self):
        wrong = 'f' * 64
        self.add(1, v1_capture(declared=wrong))
        with self.assertRaises(mod.live.CaptureError):
            mod.run(self.root, apply=True)
        actual = hashlib.sha256(b'### USER\n\nhello\n\n### ASSISTANT\n\nworld\n').hexdigest()
        errata = self.root / 'canons/MAIN/transcripts/live/errata.yaml'
        errata.write_text('entries:\n  - capture_id: CAP-MN-20261019-000001\n    field: message_payload_sha256\n'
                          f'    declared: {wrong}\n    actual: {"0" * 64}\n')
        with self.assertRaises(mod.live.CaptureError):
            mod.run(self.root, apply=True)
        errata.write_text(errata.read_text().replace('0' * 64, actual))
        self.assertEqual(len(mod.run(self.root, apply=True)), 2)
        self.assertEqual(self.errors(strict=True), [])

class CommitTitleTests(unittest.TestCase):
    CAP = 'TX-MN-20261019-0{n}: 2 messages in 1 shards from canons/MAIN/transcripts/live/captures/CAP-MN-20261019-0000{n}.md'
    MANIFEST = 'canons/MAIN/transcripts/live/manifest.yaml: rebuilt (14 capture(s))'
    def test_single_capture(self):
        self.assertEqual(mod.commit_title(['Nothing to import.', self.CAP.format(n=14), self.MANIFEST]),
                         'MAIN transcript: package CAP 000014')
    def test_range_is_sorted(self):
        lines = [self.CAP.format(n=n) for n in (13, 11, 12)] + [self.MANIFEST]
        self.assertEqual(mod.commit_title(lines), 'MAIN transcript: package CAP 000011-000013')
    def test_manifest_only(self):
        self.assertEqual(mod.commit_title(['No unregistered live captures.', self.MANIFEST]),
                         'MAIN transcript: rebuild live capture manifest')
    def test_two_canons_fall_back(self):
        root = 'TX-ALT-20261019-001: 2 messages in 1 shards from canons/ALT/transcripts/live/captures/CAP-ALT-20261019-000001.md'
        self.assertEqual(mod.commit_title([self.CAP.format(n=14), root]), mod.FALLBACK_TITLE)
    def test_spools_and_exports_fall_back(self):
        spool = 'TX-MN-20261018-005: 29 messages in 1 shards from canons/MAIN/12_LIVE_RAW_TRANSCRIPT_PART9.md'
        self.assertEqual(mod.commit_title([spool, self.CAP.format(n=14)]), mod.FALLBACK_TITLE)
    def test_titles_follow_convention(self):
        for lines in ([self.CAP.format(n=14)], [self.MANIFEST], ['Nothing to import.']):
            title = mod.commit_title(lines)
            self.assertRegex(title, r'^(MAIN|ALT|repo) (checkpoint|sync|transcript|canon|reference|rules|tooling|migration)( [A-Z][A-Z0-9-]*)?: \S')

if __name__ == '__main__': unittest.main()
