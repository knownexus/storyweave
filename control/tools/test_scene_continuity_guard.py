#!/usr/bin/env python3
"""Regression fixtures for the bounded scene hotspot guard (uses the fictional example scene)."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "control" / "tools"))
from scene_continuity_guard import review, validate_scene  # noqa: E402


class SceneGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = ROOT / "control/runtime/examples/example_scene.json"
        cls.scene = json.loads(path.read_text(encoding="utf-8"))

    def test_schema(self):
        validate_scene(self.scene)

    def test_rejects_wrong_schema(self):
        data = json.loads(json.dumps(self.scene))
        data["schema"] = "other/v1"
        with self.assertRaisesRegex(ValueError, "expected storyweave-active-scene/v1"):
            validate_scene(data)

    def test_rejects_fake_approval_severity(self):
        data = json.loads(json.dumps(self.scene))
        data["hotspots"][0]["severity"] = "PASS"
        with self.assertRaisesRegex(ValueError, "cannot issue"):
            validate_scene(data)

    def test_rejects_bad_sha_and_duplicate_ids(self):
        data = json.loads(json.dumps(self.scene))
        data["grounding_sha"] = "abc"
        with self.assertRaisesRegex(ValueError, "grounding_sha"):
            validate_scene(data)
        data = json.loads(json.dumps(self.scene))
        data["hotspots"][1]["id"] = data["hotspots"][0]["id"]
        with self.assertRaisesRegex(ValueError, "unique"):
            validate_scene(data)

    def test_knowledge_leak_is_flagged(self):
        bad = "Bram realised at last that Ada was the keeper's daughter."
        self.assertIn("bram-knowledge", {x["id"] for x in review(self.scene, bad)})

    def test_premature_event_is_flagged(self):
        self.assertIn("lamp-lit-early", {x["id"] for x in review(self.scene, "The lamp flared to life.")})

    def test_clean_text_has_no_findings(self):
        self.assertEqual([], review(self.scene, "Bram poured the tea and Ada kept working."))

    def test_no_semantic_guarantee(self):
        # A differently phrased leak evades lexical cues; the tool must never claim a semantic PASS.
        unseen_bad = "Bram suddenly understood whose child Ada really was."
        self.assertEqual([], review(self.scene, unseen_bad))

    def test_draft_length_is_bounded(self):
        with self.assertRaisesRegex(ValueError, "too long"):
            review(self.scene, "x" * 32_001)


if __name__ == "__main__":
    unittest.main(verbosity=2)
