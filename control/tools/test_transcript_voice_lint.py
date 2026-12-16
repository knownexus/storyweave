import importlib.util
import sys
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).with_name('transcript_voice_lint.py')
spec = importlib.util.spec_from_file_location('transcript_voice_lint', MODULE)
vl = importlib.util.module_from_spec(spec)
sys.modules['transcript_voice_lint'] = vl  # dataclasses need the module registered
spec.loader.exec_module(vl)

CONFIG = {'voice': {
    'characters': {
        'Ada': {'marker': '🦋', 'swears': False, 'banned_phrases': ['whatever']},
        'Bram': {'no_marker': True},
        'Cleo': {},
    },
    'aliases': {'Captain Grey': 'Bram'},
    'leak_terms': ['Bram Vale', 'the Duke'],
    'alias_scene_window': 2,
}}


def msgs(*bodies):
    """Alternate owner / assistant messages starting with the owner."""
    return [(i + 1, i % 2 == 0, b) for i, b in enumerate(bodies)]


class VoiceLintTests(unittest.TestCase):
    def setUp(self):
        self.cfg = vl.parse_config(CONFIG)

    def kinds(self, *bodies):
        findings, _ = vl.lint(msgs(*bodies), self.cfg)
        return [(f['check'], f['speaker']) for f in findings]

    def test_marker_wrong_missing_and_unexpected(self):
        self.assertEqual(self.kinds('hi', '> 🦋 **Ada:** fine'), [])
        self.assertIn(('marker', 'Ada'), self.kinds('hi', '> 🐝 **Ada:** wrong icon'))
        self.assertIn(('marker', 'Ada'), self.kinds('hi', '> **Ada:** no icon'))
        self.assertIn(('marker', 'Bram'), self.kinds('hi', '> 🦋 **Bram:** invented icon'))
        self.assertEqual(self.kinds('hi', '> 🦋 **Cleo:** no rule'), [])

    def test_banned_phrase_and_profanity(self):
        self.assertIn(('lexicon', 'Ada'), self.kinds('hi', 'Ada: Whatever you say.'))
        self.assertIn(('profanity', 'Ada'), self.kinds('hi', 'Ada: Well damn it all.'))
        self.assertNotIn(('profanity', 'Cleo'), self.kinds('hi', 'Cleo: Well damn it all.'))
        self.assertEqual(self.kinds('hi', 'Ada: Whatevers is not the phrase.'), [])

    def test_alias_resolves_to_real_speaker_and_leaks_are_scene_scoped(self):
        self.assertIn(('alias_leak', 'Bram'), self.kinds('hi', 'Captain Grey: I am Bram Vale, actually.'))
        far = ['hi', 'Captain Grey: Aye.', 'ok', 'Bram: fine.', 'ok', 'Bram: I am the Duke.']
        self.assertNotIn('alias_leak', [k for k, _ in self.kinds(*far)])

    def test_repeat_and_ooc(self):
        line = 'Cleo: This is the very same long line again.'
        self.assertIn(('repeat', 'Cleo'), self.kinds('a', line, 'b', line))
        self.assertIn(('ooc', 'owner'), self.kinds('((Please stay in character.))', 'Cleo: ok'))

    def test_empty_config_is_valid_and_quiet(self):
        cfg = vl.parse_config({'voice': {'characters': {}}})
        findings, _ = vl.lint(msgs('hi', 'Ada: whatever damn thing'), cfg)
        self.assertEqual(findings, [])
        vl.parse_config(None)

    def test_bad_config_rejected(self):
        for bad in ({'voice': {'bogus': 1}}, {'voice': {'characters': {'A': {'oops': 1}}}},
                    {'voice': {'characters': {'A': {'marker': 'x', 'no_marker': True}}}},
                    {'voice': {'aliases': {'a': 1}}}, {'voice': {'leak_terms': ['']}},
                    {'voice': {'alias_scene_window': -1}}):
            with self.assertRaises(vl.VoiceConfigError, msg=bad):
                vl.parse_config(bad)

    def test_reads_exports_and_shards_and_runs_cli(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'config').mkdir()
            (root / 'config/voice.yaml').write_text(
                'voice:\n  characters:\n    Ada: {swears: false}\n')
            chat = root / 'chat.md'
            chat.write_text('**You**:\n\nhello\n\n**Assistant**:\n\nAda: damn it.\n')
            shard = root / 'shard-001.md'
            shard.write_text('# #1–#2 of 2\n\n### USER\n\nhello\n\n### ASSISTANT\n\nAda: damn it.\n')
            for f in (chat, shard):
                msgs_ = vl.read_messages([f])
                self.assertEqual([(m[1]) for m in msgs_], [True, False])
            self.assertEqual(vl.main([str(chat), '--root', str(root)]), 0)
            self.assertEqual(vl.main([str(chat), '--root', str(root), '--strict']), 1)
            self.assertEqual(vl.main([str(chat), '--root', str(root / 'nowhere')]), 2)


if __name__ == '__main__':
    unittest.main()
