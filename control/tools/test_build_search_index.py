import gzip
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).with_name('build_search_index.py')
spec = importlib.util.spec_from_file_location('build_search_index', MODULE)
idx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(idx)


def load(path: Path):
    return json.loads(gzip.decompress(path.read_bytes()))


def write(root: Path, files: dict) -> None:
    for rel, text in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding='utf-8')


FILES = {
    'canons/T/00_CURRENT_STATE.md': '# State\n\nAda waits in the kitchen.\n',
    'canons/T/01_Character_Bible.md': '# Ada\n\nAda mends lamps with brass wire.\n\n# Bram\n\nBram keeps bees.\n',
    'canons/T/13_PLOT_POINTS.md': '# Plans\n\nSecret future twist.\n',
    'canons/T/ledger_archive/11_OLD.md': '# Old\n\nArchived ledger words.\n',
    'canons/T/transcripts/inbox/raw.md': 'Unpackaged export words.\n',
    'canons/T/transcripts/sessions/a/shard-001.md': '**You**:\n\nWhere is the green lantern?\n',
    'canons/T/registry/characters.yaml': 'characters:\n  - id: CHR-ada\n    name: Ada Vale\n    aliases: [Ada]\n',
}


class Tokenizer(unittest.TestCase):
    def test_fixture_matches_the_server(self):
        # Same fixture as server/test/searchindex.test.mjs.
        s = 'Umbra’s brass-wire LAMP, the Keeper\'s 3rd “Ünïcode” café; it\'s don\'t A1 ok'
        words = idx.tokenize(s)
        self.assertEqual(words, ['umbra', 'brass', 'wire', 'lamp', 'keeper', '3rd', 'ünïcode', 'café', "don't"])
        self.assertEqual([idx.bucket(w) for w in words], [226, 234, 152, 59, 191, 28, 43, 73, 109])


class Chunks(unittest.TestCase):
    def test_chunks_cover_the_file_and_split_long_text(self):
        text = '\n'.join(f'line {i} ' + 'word ' * 20 for i in range(200))
        starts = idx.chunks(text)
        self.assertEqual(starts[0], 0)
        self.assertEqual(starts, sorted(set(starts)))
        self.assertGreater(len(starts), 5)
        self.assertTrue(all(b - a <= idx.MAX_LINES for a, b in zip(starts, starts[1:])))

    def test_headings_start_chunks_once_there_is_enough_text(self):
        text = '# A\n' + 'x ' * 200 + '\n# B\nshort\n# C\nmore\n'
        self.assertEqual(idx.chunks(text), [0, 2])


class Build(unittest.TestCase):
    def build(self, files=FILES, **kw):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root, out = Path(tmp.name) / 'repo', Path(tmp.name) / 'out'
        write(root, files)
        self.assertEqual(idx.main(['--root', str(root), '--out', str(out), *kw.get('args', [])]), 0)
        return root, out

    def test_skips_archives_inbox_and_plot_points_and_labels_kinds(self):
        root, out = self.build()
        m = load(out / 'T' / 'manifest.json.gz')
        paths = {f[0]: f[2] for f in m['files']}
        self.assertEqual(paths, {
            'canons/T/00_CURRENT_STATE.md': 'canon',
            'canons/T/01_Character_Bible.md': 'canon',
            'canons/T/transcripts/sessions/a/shard-001.md': 'transcript',
        })
        self.assertEqual(m['schema'], idx.SCHEMA)
        self.assertEqual(len(m['starts']), len(m['lengths']))
        self.assertIn(['Ada Vale', 'Ada'], m['aliases'])

    def test_blob_shas_match_git_and_postings_point_at_the_right_file(self):
        root, out = self.build()
        m = load(out / 'T' / 'manifest.json.gz')
        bible = next(f for f in m['files'] if f[0].endswith('01_Character_Bible.md'))
        data = (root / bible[0]).read_bytes()
        self.assertEqual(bible[1], idx.git_blob(data))
        postings = load(out / 'T' / 'p' / f'{idx.bucket("brass"):03d}.json.gz')['brass']
        chunk = postings[0]
        firsts = [f[3] for f in m['files']]
        owner = max(i for i, first in enumerate(firsts) if first <= chunk)
        self.assertEqual(m['files'][owner][0], bible[0])

    def test_output_is_deterministic(self):
        _, a = self.build()
        _, b = self.build()
        files = sorted(p.relative_to(a) for p in a.rglob('*.gz'))
        self.assertEqual(files, sorted(p.relative_to(b) for p in b.rglob('*.gz')))
        for rel in files:
            self.assertEqual((a / rel).read_bytes(), (b / rel).read_bytes(), rel)

    def test_common_words_are_dropped_but_registered_names_never(self):
        files = dict(FILES)
        for n in range(idx.COMMON_MIN_CHUNKS + 10):
            files[f'canons/T/reference/n{n:05d}.md'] = f'Ada said something ordinary {n}.\n'
        _, out = self.build(files)
        m = load(out / 'T' / 'manifest.json.gz')
        self.assertIn('ordinary', m['common'])
        self.assertNotIn('ada', m['common'])
        self.assertIn('ada', load(out / 'T' / 'p' / f'{idx.bucket("ada"):03d}.json.gz'))


if __name__ == '__main__':
    unittest.main()
