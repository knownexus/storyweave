import importlib.util
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).with_name('live_transcript_capture.py')
spec = importlib.util.spec_from_file_location('live_capture', MODULE)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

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

def tail(*pairs):
    out=[]
    for u,a in pairs:
        out.append(f'### USER\n\n{u}\n\n### ASSISTANT\n\n{a}\n')
    return '\n'.join(out).encode()

class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name)
        (self.root/'control').mkdir()
        (self.root/'control/branch_registry.yaml').write_text(REGISTRY)
        (self.root/'canons/MAIN/transcripts/live/captures').mkdir(parents=True)
    def tearDown(self): self.tmp.cleanup()

    def write(self, r):
        (self.root/r['capture_path']).write_bytes(r['capture_bytes'])

    def test_first_capture_is_v2_without_hashes(self):
        r=mod.plan(self.root,'MAIN',tail(('u1','a1'),('u2','a2')),'2026-10-19T12:00:00Z')
        self.assertFalse(r['noop'])
        self.assertEqual(r['message_count'],4)
        self.assertEqual(r['capture_id'],'CAP-MN-20261019-000001')
        self.assertIn(b'schema: storyweave-live-capture/v2\n',r['capture_bytes'])
        self.assertIn(b'### USER\n\nu1',r['capture_bytes'])
        self.assertNotIn(b'sha256',r['capture_bytes'])
        self.assertNotIn('manifest_text',r)

    def test_overlap_only_drops_proven_prefix(self):
        self.write(mod.plan(self.root,'MAIN',tail(('u1','a1'),('u2','a2')),'2026-10-19T12:00:00Z'))
        second=mod.plan(self.root,'MAIN',tail(('u2','a2'),('u3','a3')),'2026-10-19T12:10:00Z')
        self.assertEqual(second['overlap'],2)
        self.assertEqual(second['message_count'],2)
        self.assertEqual(second['capture_id'],'CAP-MN-20261019-000002')
        self.assertNotIn(b'u2',second['capture_bytes'].split(b'## Exact visible messages\n\n',1)[1])
        self.assertIn(b'u3',second['capture_bytes'])

    def test_exact_repeat_is_noop(self):
        self.write(mod.plan(self.root,'MAIN',tail(('u1','a1')),'2026-10-19T12:00:00Z'))
        second=mod.plan(self.root,'MAIN',tail(('u1','a1')),'2026-10-19T12:10:00Z')
        self.assertTrue(second['noop'])
        self.assertEqual(second['overlap'],2)

    def test_unproven_noncontiguous_repeat_is_not_dropped(self):
        self.write(mod.plan(self.root,'MAIN',tail(('u1','a1'),('u2','a2')),'2026-10-19T12:00:00Z'))
        second=mod.plan(self.root,'MAIN',tail(('u1','a1'),('u3','a3')),'2026-10-19T12:10:00Z')
        self.assertEqual(second['overlap'],0)
        self.assertEqual(second['message_count'],4)

    def test_v2_header_is_lenient_but_identity_is_strict(self):
        rel='canons/MAIN/transcripts/live/captures/CAP-MN-20261019-000001.md'
        loose=(b'schema: storyweave-live-capture/v2\ncanon: MAIN\ncapture_id: CAP-MN-20261019-000001\n\n'
               b'### USER  \n\nhi\n\n\n### ASSISTANT\nyo')
        cap=mod.parse_capture(loose,rel,'MAIN',{})
        self.assertEqual(cap['sequence'],1)
        self.assertEqual(cap['messages'],[('USER',b'hi'),('ASSISTANT',b'yo')])
        with self.assertRaises(mod.CaptureError):
            mod.parse_capture(loose.replace(b'000001',b'000002'),rel,'MAIN',{})
        with self.assertRaises(mod.CaptureError):
            mod.parse_capture(loose.replace(b'canon: MAIN',b'canon: ALT'),rel,'MAIN',{})

    def test_manifest_records_boundary_excerpt(self):
        self.write(mod.plan(self.root,'MAIN',tail(('u1','a1 '+'x'*400+' end')),'2026-10-19T12:00:00Z'))
        info=mod.load_routes(self.root)['MAIN']
        text=mod.render_manifest('MAIN',info,mod.load_captures(self.root,'MAIN',info))
        self.assertIn('next_sequence: 2\n',text)
        self.assertIn('total_messages: 2\n',text)
        self.assertIn('  role: ASSISTANT\n  starts: "a1 xxx',text)
        self.assertIn('xxx end"\n',text)
        self.assertNotIn('recent_message_hashes',text)

if __name__=='__main__': unittest.main()
