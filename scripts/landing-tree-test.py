#!/usr/bin/env python3
"""Tests of the checkout a landing check builds in (ov-1892). Run by lane-gate.py --self-test."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import landing_tree


def quiet(*_args):
    pass


class LandingTreeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.store, self.main = self.root / "store", self.root / "main"
        self.main.mkdir()
        self.git("init", "-q")
        for name, text in {"rust-toolchain": "1.0\n", "a/lib.rs": "one", "a/run.sh": "#!/bin/sh\n", "gone/x.rs": "x",
                           ".gitignore": "target\n"}.items():
            self.put(self.main, name, text)
        os.chmod(self.main / "a/run.sh", 0o755)
        os.symlink("a/lib.rs", self.main / "link")
        self.commit()

    def git(self, *args, cwd=None):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", *args],
                       cwd=cwd or self.main, check=True, capture_output=True)

    def put(self, root, name, text):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "x")

    def landing(self, name):
        """A checkout as the engine makes one: fresh, and a linked worktree."""
        tree = self.root / name
        self.git("worktree", "add", "-q", "--detach", str(tree))
        return tree

    def test_only_what_changed_is_written_and_the_target_stays(self):
        first = self.landing("one")
        with landing_tree.opened(first, quiet, self.store) as kept:
            self.assertEqual((kept / "a/lib.rs").read_text(), "one")
            self.assertTrue(os.access(kept / "a/run.sh", os.X_OK))
            self.assertEqual(os.readlink(kept / "link"), "a/lib.rs")
            head = subprocess.run(["git", "status", "--porcelain"], cwd=kept, capture_output=True, text=True)
            self.assertEqual((head.returncode, head.stdout), (0, ""), "git sees the landing's commit there, clean")
            self.put(kept, "target/debug/unit", "built")
        self.assertFalse((self.store / "tree/.git").exists())
        for path in (self.store / "tree").rglob("*"):
            os.utime(path, (1000, 1000), follow_symlinks=False)
        self.put(self.store / "tree", "a/lib.rs", "a test wrote here")
        os.utime(self.store / "tree/a/lib.rs", (1000, 1000))
        self.put(self.store / "tree", "a/stray.rs", "left behind")
        self.put(self.main, "new/dir/y.rs", "y")
        (self.main / "gone/x.rs").unlink()
        self.commit()
        second, said = self.landing("two"), []
        self.put(second, "untracked.rs", "u")
        with landing_tree.opened(second, said.append, self.store) as kept:
            self.assertEqual((kept / "a/lib.rs").read_text(), "one")
            self.assertGreater((kept / "a/lib.rs").stat().st_mtime, 1000, "a rewritten file is newer than any unit built from it")
            self.assertEqual((kept / "a/run.sh").stat().st_mtime, 1000, "an unchanged file keeps its time, so its units stay")
            self.assertFalse((kept / "a/stray.rs").exists() or (kept / "gone").exists())
            self.assertEqual((kept / "new/dir/y.rs").read_text() + (kept / "untracked.rs").read_text(), "yu")
            self.assertEqual((kept / "target/debug/unit").read_text(), "built")
        self.assertIn("warm: 3 file(s) written, 2 removed", said[-1])

    def test_a_file_becomes_a_folder_and_back(self):
        repo, tree = self.landing("one"), self.root / "tree"
        tree.mkdir()
        landing_tree.sync(repo, tree)
        (repo / "a/lib.rs").unlink()
        self.put(repo, "a/lib.rs/mod.rs", "now a folder")
        landing_tree.sync(repo, tree)
        self.assertEqual((tree / "a/lib.rs/mod.rs").read_text(), "now a folder")
        (repo / "a/lib.rs/mod.rs").unlink()
        (repo / "a/lib.rs").rmdir()
        self.put(repo, "a/lib.rs", "a file again")
        landing_tree.sync(repo, tree)
        self.assertEqual((tree / "a/lib.rs").read_text(), "a file again")
        self.assertEqual(landing_tree.sync(repo, tree), (0, 0))

    def test_one_check_at_a_time_and_only_for_a_linked_worktree(self):
        repo = self.landing("one")
        with landing_tree.opened(repo, quiet, self.store) as first, landing_tree.opened(repo, quiet, self.store) as second:
            self.assertTrue(first)
            self.assertIsNone(second, "a second check builds in its own checkout")
            self.assertTrue((first / ".git").exists(), "and takes nothing from the first")
        with landing_tree.opened(self.main, quiet, self.store) as kept:
            self.assertIsNone(kept)

    def test_another_toolchain_starts_the_target_again(self):
        repo = self.landing("one")
        with landing_tree.opened(repo, quiet, self.store) as kept:
            self.put(kept, "target/debug/unit", "built")
        self.put(repo, "rust-toolchain", "2.0\n")
        with landing_tree.opened(repo, quiet, self.store) as kept:
            self.assertEqual(list((kept / "target").iterdir()), [])

    def test_a_compiler_crash_drops_the_units_and_a_failing_test_does_not(self):
        tree, logs = self.root / "tree", self.root / "logs"
        self.put(tree, "target/debug/unit", "built")
        self.put(logs, "rust-1.log", "error[E0308]: mismatched types\n")
        landing_tree.drop_if_broken(tree, logs, quiet)
        self.assertTrue((tree / "target").exists())
        self.put(logs, "rust-lints-2.log", "error: the compiler unexpectedly panicked. this is a bug.\n")
        landing_tree.drop_if_broken(tree, logs, quiet)
        self.assertFalse((tree / "target").exists())

    def test_a_web_step_that_compiles_rust_keeps_the_check_in_its_own_checkout(self):
        def step(run, skip=None):
            return types.SimpleNamespace(run=run, skip=skip)
        cargo = "fixture=1\ncargo test --locked -p farcooler-daemon"
        self.assertTrue(landing_tree.web_builds_rust({"web": [step("npm test"), step(cargo)]}))
        self.assertFalse(landing_tree.web_builds_rust({"web": [step("npm test"), step(cargo, "skipped")]}))
        self.assertFalse(landing_tree.web_builds_rust({}))


if __name__ == "__main__":
    unittest.main()
