#!/usr/bin/env python3
"""Self-test for scripts/quarantine.py (ov-1229): the lint, expiry (ov-1546), and real nextest runs of a scratch crate."""
import contextlib
import datetime as dt
import importlib.util
import io
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("quarantine", HERE / "quarantine.py")
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)

TODAY = dt.date(2026, 11, 15)
CRATE = """
mod inner {
    #[path = "case.rs"]
    mod custom;
}
#[cfg(test)]
mod tests {
    // Fails on its first run in a fresh state directory, passes after.
    #[test]
    fn fails_once() {
        let marker = std::path::Path::new(&std::env::var("QUARANTINE_STATE").unwrap()).join("once");
        if !marker.exists() {
            std::fs::write(&marker, "x").unwrap();
            panic!("first run");
        }
    }
    #[test]
    fn fails_always() { panic!("always"); }
    #[test]
    fn fails_unlisted() { panic!("unlisted"); }
}
"""


class Expiry(unittest.TestCase):
    """The deadline, with the clock passed in (ov-1546): a warning from 5 days out, then a block scoped to the change."""
    DAY = dt.date(2026, 12, 6)
    LINE = "farcooler-x tests::real ov-7 2026-12-06\n"

    def setUp(self):
        self.root = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        for name in ("x", "y"):
            (self.root / "crates" / name).mkdir(parents=True)
            (self.root / "crates" / name / "Cargo.toml").write_text(f'[package]\nname = "farcooler-{name}"\n')
        self.listing = self.root / "quarantine.txt"
        self.listing.write_text(self.LINE)

    def lint(self, today, changed=None):
        return q.lint(self.listing, self.root, today, changed=changed)

    def main(self, argv, today, changed=None):
        env = {k: v for k, v in os.environ.items() if k not in (q.SCOPE_ENV, "QUARANTINE_INVENTORY")}
        if changed is not None:
            scope = self.root / "changed.txt"
            scope.write_text("".join(f"{path}\n" for path in changed))
            env[q.SCOPE_ENV] = str(scope)
        out = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(q, "LIST", self.listing), \
                patch.object(q, "ROOT", self.root), contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
            rc = q.main(argv, today=today)
        return rc, out.getvalue()

    def test_a_warning_starts_five_days_before_and_names_test_ticket_and_date(self):
        for argv in (["--warn"], ["--lint"]):
            with self.subTest(argv=argv):
                self.assertNotIn("warning", self.main(argv, self.DAY - dt.timedelta(days=6))[1])
                for days in (5, 1):
                    rc, out = self.main(argv, self.DAY - dt.timedelta(days=days))
                    self.assertEqual(rc, 0, out)
                    for word in ("warning", "farcooler-x tests::real", "ov-7", "2026-12-06", f"in {days} day"):
                        self.assertIn(word, out)

    def test_the_heartbeat_keeps_warning_after_expiry_and_exits_clean(self):
        rc, out = self.main(["--warn"], self.DAY + dt.timedelta(days=2))
        self.assertEqual(rc, 0, out)
        for word in ("warning", "farcooler-x tests::real", "ov-7", "expired on 2026-12-06"):
            self.assertIn(word, out)

    def test_the_heartbeat_still_reports_a_malformed_list(self):
        self.listing.write_text("nonsense\n")
        rc, out = self.main(["--warn"], self.DAY)
        self.assertEqual(rc, 1)
        self.assertIn("field", out)

    def test_an_expired_entry_passes_a_change_that_leaves_its_crate_and_the_list_alone(self):
        for changed in ([], ["crates/y/src/lib.rs", "docs/a.md"], ["crates/xy/src/lib.rs"]):
            with self.subTest(changed=changed):
                self.assertEqual(self.lint(self.DAY, changed), [])
                rc, out = self.main(["--lint"], self.DAY, changed)
                self.assertEqual(rc, 0, out)
                self.assertIn("warning", out)
                self.assertIn("expired on 2026-12-06", out)

    def test_an_expired_entry_fails_a_change_to_its_crate_or_to_the_list(self):
        for changed in (["crates/x/src/lib.rs"], ["crates/x/tests/gone.rs", "docs/a.md"], [".config/quarantine.txt"]):
            with self.subTest(changed=changed):
                self.assertTrue(any("expired" in p for p in self.lint(self.DAY, changed)))
                self.assertEqual(self.main(["--lint"], self.DAY, changed)[0], 1)

    def test_a_crate_that_cannot_be_found_blocks(self):
        self.listing.write_text("farcooler-gone::bin/g tests::real ov-7 2026-12-06\n")
        self.assertTrue(any("expired" in p for p in self.lint(self.DAY, ["docs/a.md"])))

    def test_scoping_never_excuses_a_malformed_line(self):
        self.listing.write_text(self.LINE + "nonsense\n")
        self.assertTrue(any("field" in p for p in self.lint(self.DAY, [])))

    def test_ci_on_main_is_strict(self):
        # No scope, which is how CI runs it: expired is a failure whatever changed.
        self.assertTrue(any("expired" in p for p in self.lint(self.DAY)))
        self.assertEqual(self.main(["--lint"], self.DAY)[0], 1)
        for workflow in (q.ROOT / ".github/workflows").glob("*.yml"):
            self.assertNotIn(q.SCOPE_ENV, workflow.read_text(), workflow.name)

    def test_a_scope_file_that_cannot_be_read_fails(self):
        with patch.dict(os.environ, {q.SCOPE_ENV: str(self.root / "absent")}), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(q.main(["--lint"], today=self.DAY - dt.timedelta(days=30)), 1)

    def test_run_follows_the_same_scope(self):
        # `run` is the other place an expired entry stops a landing. A list it refuses never reaches the command.
        for changed, refused in ((None, True), (["crates/x/src/lib.rs"], True), (["crates/y/src/lib.rs"], False)):
            with self.subTest(changed=changed):
                try:
                    q.run(["true"], base="", path=self.listing, root=self.root, today=self.DAY, changed=changed)
                    error = ""
                except ValueError as caught:
                    error = str(caught)
                # Past the expiry check, "true" is refused only for not being a nextest command.
                self.assertEqual("expired" in error, refused, error)
                if not refused:
                    self.assertIn("expected cargo nextest run", error)


class Lint(unittest.TestCase):
    def check(self, text, today=TODAY, inventory=None):
        root = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        crate = root / "crates/x"
        (crate / "src/server").mkdir(parents=True)
        (crate / "tests").mkdir()
        (crate / "Cargo.toml").write_text('[package]\nname = "farcooler-x"\nversion = "0.0.0"\n')
        (crate / "src/lib.rs").write_text(
            '// #[test] fn in_a_comment() {}\nfn plain() {}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn real() {}\n'
            '    fn helper() {}\n    mod deep {\n        #[tokio::test]\n        async fn nested() {}\n    }\n}\n')
        (crate / "src/lib.rs").write_text((crate / "src/lib.rs").read_text() + "mod server;\n"
                                          '// the module is renamed, in a directory its name does not match\n'
                                          '#[path = "elsewhere/weird.rs"]\nmod renamed;\n')
        (crate / "src/elsewhere").mkdir()
        (crate / "src/elsewhere/weird.rs").write_text("mod inner;\n#[test]\nfn in_path_module() {}\n")
        (crate / "src/elsewhere/inner.rs").write_text("#[test]\nfn deeper() {}\n")
        (crate / "tests/common").mkdir()
        (crate / "tests/common/helpers.rs").write_text("#[test]\nfn in_path_helper() {}\n")
        (crate / "src/server/mod.rs").write_text("#[test]\nfn in_a_file_module() {}\n")
        (crate / "src/main.rs").write_text("mod cli;\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn in_main() {}\n}\n")
        (crate / "src/cli.rs").write_text("#[test]\nfn in_cli() {}\n")
        (crate / "src/orphan.rs").write_text("#[test]\nfn never_compiled() {}\n")
        (crate / "tests/a_bin.rs").write_text(
            '#[path = "common/helpers.rs"]\nmod helpers;\n#[test]\nfn integration() {}\n')
        entries, problems = q.parse(text, today)
        return problems + q.unknown(entries, root, inventory)

    def test_good_and_empty(self):
        self.assertEqual(self.check(""), [])
        self.assertEqual(self.check(
            "# c\n\nfarcooler-x tests::real ov-1 2026-11-16\nfarcooler-x tests::deep::nested ov-2 2026-12-01\n"
            "farcooler-x server::in_a_file_module ov-3 2026-12-01\nfarcooler-x::a_bin integration ov-4 2026-12-01\n"), [])

    def test_a_test_in_a_path_module_is_found(self):
        # ov-1237: `#[path = "..."] mod x;` names its file directly, so the scan must follow it.
        self.assertEqual(self.check(
            "farcooler-x renamed::in_path_module ov-1 2026-12-01\n"
            "farcooler-x renamed::inner::deeper ov-2 2026-12-01\n"       # a mod declared by a path-loaded file
            "farcooler-x::a_bin helpers::in_path_helper ov-3 2026-12-01\n"), [])  # integration test with #[path]
        for text in [
            "farcooler-x elsewhere::weird::in_path_module ov-1 2026-12-01\n",   # the directory is not a module
            "farcooler-x in_path_module ov-1 2026-12-01\n",
            "farcooler-x::common in_path_helper ov-1 2026-12-01\n",             # a helper file is not its own binary
            "farcooler-x::a_bin in_path_helper ov-1 2026-12-01\n",
        ]:
            with self.subTest(text=text):
                self.assertTrue(any("no test" in p for p in self.check(text)), self.check(text))

    def test_the_inventory_decides_when_there_is_one(self):
        inventory = q.inventory_tests('{"rust-suites": {"farcooler-x": {"testcases": {"made_by_a_macro::t": {}}},'
                                      ' "farcooler-x::custom": {"testcases": {"x": {}}}}}')
        self.assertEqual(self.check("farcooler-x made_by_a_macro::t ov-1 2026-12-01\nfarcooler-x::custom x ov-2 2026-12-01\n",
                                    inventory=inventory), [])
        # The source scan is not consulted: a name only the scan knows is unknown to the inventory.
        self.assertTrue(any("no test" in p for p in self.check("farcooler-x tests::real ov-1 2026-12-01\n", inventory=inventory)))
        # No inventory: the scan decides, and cannot see the macro's test.
        self.assertTrue(any("no test" in p for p in self.check("farcooler-x made_by_a_macro::t ov-1 2026-12-01\n")))

    def test_expired_malformed_fail(self):
        for text, word in [
            ("farcooler-x tests::real ov-1 2026-11-15\n", "expired"),
            ("farcooler-x tests::real ov-1 2026-01-01\n", "expired"),
            ("farcooler-x tests::real ov-1\n", "field"),
            ("farcooler-x tests::real ticket 2026-12-01\n", "ticket"),
            ("farcooler-x tests::real ov-1 soon\n", "date"),
            ("farcooler-x tests::real ov-1 2026-13-45\n", "date"),
            ("farcooler-x tests::real ov-1 2026-12-01\nfarcooler-x tests::real ov-1 2026-12-01\n", "twice"),
        ]:
            with self.subTest(text=text):
                self.assertTrue(any(word in p for p in self.check(text)), self.check(text))

    def test_a_name_matching_no_test_fails(self):
        for text in [
            "farcooler-x tests::gone ov-1 2026-12-01\n",                    # renamed or typo
            "invented tests::real ov-1 2099-01-01\n",                       # nonexistent package
            "invented::module main ov-1 2099-01-01\n",                      # nonexistent package and binary
            "farcooler-x invented::module::main ov-1 2099-01-01\n",         # nonexistent module
            "farcooler-x real ov-1 2026-12-01\n",                           # wrong module path
            "farcooler-x tests::helper ov-1 2026-12-01\n",                  # a fn, but not a test
            "farcooler-x tests::plain ov-1 2026-12-01\n",
            "farcooler-x in_a_comment ov-1 2026-12-01\n",                   # a #[test] inside a comment
            "farcooler-x::no_such_bin integration ov-1 2026-12-01\n",       # nonexistent test binary
            "farcooler-x::a_bin tests::real ov-1 2026-12-01\n",             # right test, wrong binary
            "farcooler-x integration ov-1 2026-12-01\n",                    # integration test under the lib binary
            "farcooler-x tests::in_main ov-1 2026-12-01\n",                 # a main.rs test under the library binary
            "farcooler-x::bin/farcooler-x tests::real ov-1 2026-12-01\n",   # a lib test under the binary
            "farcooler-x::bin/other tests::in_main ov-1 2026-12-01\n",      # wrong binary name
            "farcooler-x orphan::never_compiled ov-1 2026-12-01\n",         # a file no `mod` reaches
        ]:
            with self.subTest(text=text):
                self.assertTrue(any("no test" in p for p in self.check(text)), self.check(text))

    def test_without_an_inventory_the_lint_leaves_names_to_run(self):
        # ov-1237: the no-build lint must not reject an entry only the inventory can see.
        root = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        listing = root / "quarantine.txt"
        listing.write_text("farcooler-x made_by_a_macro::t ov-1 2026-12-01\n")
        self.assertEqual(q.lint(listing, root, TODAY), [])
        self.assertTrue(any("no test" in p for p in q.lint(listing, root, TODAY, source=True)))

    def test_the_checked_in_list_is_clean(self):
        # Whatever the list holds, it must be valid today. It may be empty or hold entries.
        self.assertEqual(q.lint(changed=q.changed_from_env()), [])

    def test_the_real_tree_is_read_like_nextest(self):
        real = q.real_tests(q.ROOT)
        self.assertIn(("farcooler-tmux::live_tmux", "resize_and_capture_target_the_exact_window"), real)
        self.assertTrue(any(b == "farcooler-tmux" and "::" in t for b, t in real))


@unittest.skipUnless(shutil.which("cargo-nextest") or (pathlib.Path.home() / ".cargo/bin/cargo-nextest").exists(), "needs cargo-nextest")
class Nextest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = pathlib.Path(tempfile.mkdtemp())
        (cls.dir / "src").mkdir()
        (cls.dir / "Cargo.toml").write_text('[package]\nname = "scratch"\nversion = "0.0.0"\nedition = "2021"\n')
        (cls.dir / "src/lib.rs").write_text(CRATE)
        (cls.dir / "src/inner").mkdir()
        (cls.dir / "src/inner/case.rs").write_text("#[test]\nfn real() {}\n")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir)

    def test_the_inventory_reads_real_nextest_output(self):
        listed = subprocess.run(["cargo", "nextest", "list", "--message-format", "json"], cwd=self.dir,
                                capture_output=True, text=True, check=True).stdout
        inventory = q.inventory_tests(listed)
        self.assertIn(("scratch", "tests::fails_once"), inventory)
        self.assertEqual({b for b, _ in inventory}, {"scratch"})

    def go(self, listed, only):
        state = pathlib.Path(tempfile.mkdtemp(dir=self.dir))
        os.environ["QUARANTINE_STATE"] = str(state)
        entries = [("scratch", t, "ov-1", "2026-12-01", 1) for t in listed]
        out = []
        listed_json = subprocess.run(["cargo", "nextest", "list", "--message-format", "json"], cwd=self.dir,
                                     capture_output=True, text=True, check=True).stdout
        cwd = os.getcwd()
        os.chdir(self.dir)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                rc = q.run(["cargo", "nextest", "run", "--profile", "ci", "-E", only],
                           base="[profile.ci]\nfail-fast = false\n", entries=entries, say=out.append,
                           inventory=q.inventory_tests(listed_json))
        finally:
            os.chdir(cwd)
        return rc, out

    def test_the_gate_path_accepts_a_test_only_the_inventory_sees(self):
        # ov-1237: `#[path]` inside an inline module is invisible to the source scan; `run` still takes it.
        rc, out = self.go(["inner::custom::real"], "test(real)")
        self.assertEqual(rc, 0)

    def test_the_gate_path_rejects_an_unknown_name(self):
        with self.assertRaises(ValueError) as caught:
            self.go(["tests::gone"], "test(real)")
        self.assertIn("no test `tests::gone`", str(caught.exception))

    def test_listed_flake_passes_and_is_reported(self):
        rc, out = self.go(["tests::fails_once"], "test(fails_once)")
        self.assertEqual(rc, 0)
        self.assertEqual(len(out), 1)
        self.assertIn("flaky (quarantined): scratch tests::fails_once", out[0])

    def test_an_expired_entry_that_does_not_block_still_gets_its_reruns(self):
        # ov-1546: a landing that passes with the warning must not then fail on the flake itself.
        root = pathlib.Path(tempfile.mkdtemp(dir=self.dir))
        (root / "crates/s").mkdir(parents=True)
        (root / "crates/s/Cargo.toml").write_text('[package]\nname = "scratch"\n')
        (root / "list").write_text("scratch tests::fails_once ov-1 2026-11-01\n")
        os.environ["QUARANTINE_STATE"] = str(root)
        listed = subprocess.run(["cargo", "nextest", "list", "--message-format", "json"], cwd=self.dir,
                                capture_output=True, text=True, check=True).stdout
        cwd, out = os.getcwd(), []
        os.chdir(self.dir)
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                rc = q.run(["cargo", "nextest", "run", "--profile", "ci", "-E", "test(fails_once)"],
                           base="[profile.ci]\nfail-fast = false\n", say=out.append, path=root / "list", root=root,
                           today=TODAY, changed=["docs/a.md"], inventory=q.inventory_tests(listed))
        finally:
            os.chdir(cwd)
        self.assertEqual((rc, len(out)), (0, 1))

    def test_listed_test_failing_every_rerun_still_fails(self):
        rc, out = self.go(["tests::fails_always"], "test(fails_always)")
        self.assertNotEqual(rc, 0)
        self.assertEqual(out, [])

    def test_unlisted_failure_gets_no_rerun_and_fails(self):
        # fails_once is not listed here, so its first failure is final.
        rc, out = self.go(["tests::fails_always"], "test(fails_once)")
        self.assertNotEqual(rc, 0)
        self.assertEqual(out, [])

    def test_listed_flake_beside_a_real_failure_still_fails(self):
        rc, out = self.go(["tests::fails_once"], "test(fails_once) or test(fails_unlisted)")
        self.assertNotEqual(rc, 0)
        self.assertEqual(len(out), 1)


if __name__ == "__main__":
    os.environ["PATH"] = str(pathlib.Path.home() / ".cargo/bin") + os.pathsep + os.environ["PATH"]
    unittest.main()
