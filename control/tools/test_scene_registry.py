#!/usr/bin/env python3
"""Self-tests for control/tools/scene_registry.py (skipped without PyYAML)."""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import scene_registry as sr

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = "primary: MAIN\nbranches:\n  MAIN:\n    path: canons/MAIN\n    prefix: MN\n"
LOCATIONS = """locations:
  - {id: LOC-lighthouse, name: The Lighthouse, aliases: [Old Light], parent: null, kind: building, status: established}
  - {id: LOC-kitchen, name: Lighthouse Kitchen, aliases: [], parent: LOC-lighthouse, kind: room, status: established}
"""
CHARACTERS = """characters:
  - {id: CHR-ada, name: Ada, aliases: [Ada Vale]}
  - {id: CHR-bram, name: Bram, aliases: []}
"""
STATE = """# MAIN — 00_CURRENT_STATE

**Current checkpoint:** `MN-CP-20260101-001` — the kitchen
**Saved endpoint:** `TX-MN-20260101-001` msg 0007

**Location:** Lighthouse Kitchen.

**Present:** Ada Vale and Bram.

**Unresolved continuity:** none.
"""


@unittest.skipIf(sr.yaml is None, "PyYAML missing")
class SceneRegistryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "control").mkdir()
        (self.tmp / "control/branch_registry.yaml").write_text(REGISTRY)
        reg = self.tmp / "canons/MAIN/registry"
        reg.mkdir(parents=True)
        (reg / "locations.yaml").write_text(LOCATIONS)
        (reg / "characters.yaml").write_text(CHARACTERS)
        (self.tmp / "canons/MAIN/00_CURRENT_STATE.md").write_text(STATE)
        self.canon = sr.Canon(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_norm(self):
        self.assertEqual(sr.norm("The Mirror Gallery."), "mirror gallery")
        self.assertEqual(sr.norm("Aeon’s study"), "aeon's study")

    def test_resolution(self):
        reg = sr.Registry(self.canon)
        self.assertEqual(reg.resolve_loc("Old Light (the tower)"), {"LOC-lighthouse"})
        self.assertEqual(reg.resolve_char("ada vale"), {"CHR-ada"})
        self.assertEqual(reg.resolve_loc("nowhere"), set())
        self.assertEqual(reg.loc_path("LOC-kitchen"), "The Lighthouse > Lighthouse Kitchen")

    def test_check_flags_missing_block_then_write_fixes_it(self):
        self.assertTrue(any("no Scene IDs block" in m for m in sr.check(self.canon)))
        sr.write(self.canon)
        self.assertEqual(sr.check(self.canon), [])
        text = self.canon.state.read_text()
        self.assertIn("location_id: LOC-kitchen", text)
        self.assertIn("present: [CHR-ada, CHR-bram]", text)
        self.assertIn("endpoint: TX-MN-20260101-001#0007", text)

    def test_write_is_idempotent(self):
        sr.write(self.canon)
        first = self.canon.state.read_text()
        sr.write(self.canon)
        self.assertEqual(first, self.canon.state.read_text())

    def test_drift_between_state_and_block_is_caught(self):
        sr.write(self.canon)
        self.canon.state.write_text(self.canon.state.read_text().replace("**Present:** Ada Vale and Bram.", "**Present:** Ada Vale."))
        self.assertTrue(any("Present line IDs" in m for m in sr.check(self.canon)))

    def test_unknown_place_and_name_are_caught(self):
        sr.write(self.canon)
        self.canon.state.write_text(self.canon.state.read_text().replace("Lighthouse Kitchen.", "The Moon.").replace("and Bram", "and Zed"))
        errors = sr.check(self.canon)
        self.assertTrue(any("resolves to nothing" in m for m in errors))
        self.assertTrue(any("'Zed'" in m for m in errors))

    def test_bad_ids_and_parent_loops_are_caught(self):
        (self.canon.reg / "locations.yaml").write_text(
            "locations:\n  - {id: LOC-a, name: A, parent: LOC-b, status: established}\n"
            "  - {id: LOC-b, name: B, parent: LOC-a, status: established}\n  - {id: bad, name: C, status: nope}\n")
        errors = sr.check(self.canon)
        self.assertTrue(any("parent chain loops" in m for m in errors))
        self.assertTrue(any("must look like LOC-" in m for m in errors))
        self.assertTrue(any("status must be one of" in m for m in errors))

    def test_fresh_template_canon_passes_after_write(self):
        fresh = Path(tempfile.mkdtemp())
        try:
            (fresh / "control").mkdir()
            (fresh / "control/branch_registry.yaml").write_text(REGISTRY)
            shutil.copytree(ROOT / "templates/canon", fresh / "templates/canon")
            import subprocess
            subprocess.run([sys.executable, str(ROOT / "scripts/init_canon.py"), "MAIN", "--prefix", "MN", "--root", str(fresh)],
                           check=True, capture_output=True)
            canon = sr.Canon(fresh)
            sr.write(canon)
            self.assertEqual(sr.check(canon), [])
        finally:
            shutil.rmtree(fresh)


if __name__ == "__main__":
    unittest.main()
