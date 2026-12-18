import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/update_framework.py"


class FrameworkUpdate(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True)

    def updater(self, *args, success=True):
        result = subprocess.run([sys.executable, SCRIPT, *args], cwd=self.root,
                                text=True, capture_output=True)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result.stderr

    def write(self, path, value):
        file = self.root / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(value)

    def release(self, tag):
        self.git("add", ".")
        self.updater("--record", tag)
        self.git("add", ".")
        self.git("commit", "-qm", tag)
        self.git("tag", tag)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.org")
        self.protected = ["story.yaml", "control/branch_registry.yaml", "config/voice.yaml",
                          "canons/MAIN/chapters/one.md", "reference/notes.md",
                          ".github/workflows/local.yml"]
        self.write("server/main", "original")
        self.write("scripts/obsolete", "old")
        self.release("v0.1.0")
        self.write("server/main", "updated")
        self.write("skills/new", "added")
        (self.root / "scripts/obsolete").unlink()
        for path in self.protected:
            self.write(path, "upstream")
        self.release("v0.10.0")
        self.git("switch", "-qc", "story", "v0.1.0")
        for path in self.protected:
            self.write(path, "private")
        self.git("add", ".")
        self.git("commit", "-qm", "story")

    def test_upgrade_and_repeat(self):
        self.updater("v0.10.0")
        self.assertEqual(self.git("diff", "--cached", "--name-only").splitlines(),
                         ["scripts/obsolete", "server/main", "skills/new", "storyweave.lock.json"])
        for path in self.protected:
            self.assertEqual((self.root / path).read_text(), "private")
        self.git("commit", "-qm", "upgrade")
        self.updater("v0.10.0")
        self.updater("v0.1.0")
        self.assertFalse(self.git("status", "--porcelain"))

    def test_committed_edit_blocks_entire_update(self):
        self.write("server/main", "local")
        self.git("commit", "-qam", "personal")
        self.assertIn("server/main", self.updater("v0.10.0", success=False))
        self.assertFalse(self.git("status", "--porcelain"))

    def test_untracked_collision(self):
        self.write("skills/new", "private")
        self.assertIn("skills/new", self.updater("v0.10.0", success=False))
        self.assertEqual((self.root / "skills/new").read_text(), "private")

    def test_wrong_release_version(self):
        self.git("tag", "v1.0.0", "v0.10.0")
        self.assertIn("manifest", self.updater("v1.0.0", success=False))
