import importlib.util
from pathlib import Path
import unittest

MODULE = Path(__file__).with_name('startup_check.py')
spec = importlib.util.spec_from_file_location('startup_check', MODULE)
startup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(startup)

REGISTRY = 'primary: MAIN\nbranches:\n  ALT:\n    path: canons/ALT\n  MAIN:\n    path: canons/MAIN\n'
STORY = ('repo:\n  owner: o\n  name: n\n  branch: main\n'
         'startup:\n  voice_blocks: character_sheets/00_VOICE_BLOCKS.md\n'
         '  manual: {path: control/00b_Rules.md, sections: 3}\n')
CFG = startup.load_config(STORY)


class StartupCheckTests(unittest.TestCase):
    def setUp(self):
        self.files = {path: '# populated\n' for path in startup.required_paths('MAIN', 'canons/MAIN', CFG)
                      + startup.on_demand_paths('MAIN', 'canons/MAIN', CFG)}
        self.files['control/branch_registry.yaml'] = REGISTRY
        self.files['story.yaml'] = STORY
        self.files['control/00b_Rules.md'] = '\n'.join(f'## {i}. section' for i in range(1, 4))
        self.files['canons/MAIN/00_CURRENT_STATE.md'] = '# State\n**Present:** Ada, Bram.\n'
        self.files['canons/MAIN/character_sheets/00_VOICE_BLOCKS.md'] = '## VOICE: Ada\n- terse\n'

    def read(self, path):
        if path not in self.files:
            raise startup.StartupError('Missing required file: ' + path)
        return self.files[path]

    def test_resolves_primary_and_reads_mandatory_files(self):
        result = startup.inspect_snapshot(self.read, None)
        self.assertEqual(result['canon'], 'MAIN')
        self.assertIn('canons/MAIN/07a_Communication_and_Knowledge_Invariants.md', result['files'])

    def test_on_demand_files_are_verified_but_not_loaded(self):
        result = startup.inspect_snapshot(self.read, None)
        self.assertNotIn('canons/MAIN/01_Character_Bible.md', result['files'])
        self.assertIn('canons/MAIN/01_Character_Bible.md', result['on_demand'])
        del self.files['canons/MAIN/03_Relationship_Map.md']
        with self.assertRaisesRegex(startup.StartupError, '03_Relationship_Map'):
            startup.inspect_snapshot(self.read, None)

    def test_missing_file_fails_closed(self):
        del self.files['canons/MAIN/11_LIVE_SESSION_LEDGER.md']
        with self.assertRaisesRegex(startup.StartupError, '11_LIVE_SESSION_LEDGER'):
            startup.inspect_snapshot(self.read, None)

    def test_missing_story_yaml_fails_closed(self):
        del self.files['story.yaml']
        with self.assertRaisesRegex(startup.StartupError, 'story.yaml'):
            startup.inspect_snapshot(self.read, None)

    def test_truncated_manual_fails_closed(self):
        self.files['control/00b_Rules.md'] = '## 1. section\n## 2. section'
        with self.assertRaisesRegex(startup.StartupError, 'manual'):
            startup.inspect_snapshot(self.read, None)

    def test_manual_check_is_optional(self):
        self.files['story.yaml'] = 'startup: {voice_blocks: character_sheets/00_VOICE_BLOCKS.md}\n'
        self.files['control/00b_Rules.md'] = 'no headings'
        self.assertEqual(startup.inspect_snapshot(self.read, None)['canon'], 'MAIN')

    def test_unsafe_config_path_is_rejected(self):
        self.files['story.yaml'] = 'startup: {canon: ["../escape.md"]}\n'
        with self.assertRaisesRegex(startup.StartupError, 'Unsafe'):
            startup.inspect_snapshot(self.read, None)

    def test_explicit_branch_is_case_insensitive(self):
        for path in startup.required_paths('ALT', 'canons/ALT', CFG) + startup.on_demand_paths('ALT', 'canons/ALT', CFG):
            self.files.setdefault(path, '# populated\n')
        self.assertEqual(startup.inspect_snapshot(self.read, 'alt')['canon'], 'ALT')

    def test_frozen_canon_is_explicit_only(self):
        frozen = ('primary: ALT\nbranches:\n  ALT:\n    path: canons/ALT\n    status: legacy_frozen\n'
                  '  MAIN:\n    path: canons/MAIN\n    status: active\n')
        for path in startup.required_paths('ALT', 'canons/ALT', CFG) + startup.on_demand_paths('ALT', 'canons/ALT', CFG):
            self.files.setdefault(path, '# populated\n')
        self.files['control/branch_registry.yaml'] = frozen
        with self.assertRaises(startup.StartupError):
            startup.inspect_snapshot(self.read, None)
        self.assertEqual(startup.inspect_snapshot(self.read, 'ALT')['status'], 'legacy_frozen')
        self.files['control/branch_registry.yaml'] = frozen.replace('primary: ALT', 'primary: MAIN')
        self.assertEqual(startup.inspect_snapshot(self.read, None)['status'], 'active')

    def test_bad_registry_or_unknown_branch_fails_closed(self):
        with self.assertRaises(startup.StartupError):
            startup.inspect_snapshot(self.read, 'UNKNOWN')
        self.files['control/branch_registry.yaml'] = 'primary: MAIN\nbranches:\n  MAIN:\n    path: ../escape\n'
        with self.assertRaises(startup.StartupError):
            startup.inspect_snapshot(self.read, None)

    def test_voice_blocks_for_present_cast(self):
        self.files['canons/MAIN/00_CURRENT_STATE.md'] = '# State\n**Present:** Ada, Bram and Cleo.\n'
        self.files['canons/MAIN/character_sheets/00_VOICE_BLOCKS.md'] = (
            '# Voice blocks\n\n## VOICE: Ada\n- terse\n\n---\n\n## VOICE: Dov\n- x\n\n'
            '# Added later\n\n## VOICE: Cleo\n- formal\n')
        voices = startup.inspect_snapshot(self.read, None)['voices']
        self.assertEqual(voices['present'], ['Ada', 'Bram', 'Cleo'])
        self.assertEqual(voices['loaded'], ['Ada', 'Cleo'])
        self.assertEqual(voices['missing'], ['Bram'])
        self.assertNotIn('Dov', voices['blocks']['Ada'])
        self.assertTrue(voices['blocks']['Cleo'].startswith('## VOICE: Cleo'))

    def test_no_voice_config_means_no_voices(self):
        self.files['story.yaml'] = 'startup: {}\n'
        self.assertIsNone(startup.inspect_snapshot(self.read, None)['voices'])

    def test_present_cast_uses_active_resume_section(self):
        state = ('# State\n**Current checkpoint:** `CP-2`\n\n## Resume instruction — CP-2\n\n'
                 '**Present in the exchange:** Ada (disguised), Cleo Marsh, Bram. Others are not assumed present.\n\n'
                 '## Earlier resume instruction — CP-1 (historical)\n\n**Present:** Dov, Eli.\n')
        self.assertEqual(startup.present_cast(state), ['Ada', 'Cleo Marsh', 'Bram'])
        self.files['canons/MAIN/00_CURRENT_STATE.md'] = state
        self.files['canons/MAIN/character_sheets/00_VOICE_BLOCKS.md'] = '## VOICE: Cleo\n- x\n\n## VOICE: Bram\n- y\n'
        voices = startup.inspect_snapshot(self.read, None)['voices']
        self.assertEqual(voices['loaded'], ['Cleo Marsh', 'Bram'])
        self.assertTrue(voices['blocks']['Cleo Marsh'].startswith('## VOICE: Cleo'))


if __name__ == '__main__':
    unittest.main()
