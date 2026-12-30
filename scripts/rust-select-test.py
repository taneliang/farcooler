#!/usr/bin/env python3
"""Offline planner tests, including real Cargo metadata and planted consumers."""
import contextlib
import glob
import importlib.util
import io
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("rust_select", Path(__file__).with_name("rust-select.py"))
shadow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shadow)


class SelectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name).resolve()
        self.names = ["leaf", "dev", "build", "target", "optional", "transitive", "farcooler-cli", "farcooler-daemon", "unrelated"]
        self.write("Cargo.toml", '[workspace]\nresolver="2"\nmembers=' + json.dumps(self.names))
        for name in self.names:
            dep = {
                "dev": '[dev-dependencies]\nleaf={path="../leaf"}',
                "build": '[build-dependencies]\nleaf={path="../leaf"}',
                "target": '[target.\'cfg(target_os="windows")\'.dependencies]\nleaf={path="../leaf"}',
                "optional": '[dependencies]\nleaf={path="../leaf",optional=true}',
                "transitive": '[dependencies]\ndev={path="../dev"}',
            }.get(name, "")
            self.write(f"{name}/Cargo.toml", f'[package]\nname="{name}"\nversion="0.1.0"\nedition="2021"\n{dep}\n')
            self.write(f"{name}/src/lib.rs", "// good\n")
        self.metadata = json.loads(self.cargo("metadata", "--offline", "--all-features", "--format-version", "1").stdout)

    def write(self, path, text):
        p = self.repo / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def cargo(self, *args):
        return subprocess.run(["cargo", *args], cwd=self.repo, capture_output=True, text=True)

    def choose(self, *changes):
        return shadow.select(self.repo, self.metadata, changes)

    def test_reverse_all_dependency_kinds_and_transitive(self):
        names, _, full = self.choose(("M", "leaf/src/lib.rs"))
        self.assertEqual(set(names), {"leaf", "dev", "build", "target", "optional", "transitive"})
        self.assertFalse(full)

    def test_cli_daemon_and_mac_consumer(self):
        names, _, _ = self.choose(("M", "farcooler-cli/src/lib.rs"))
        self.assertEqual(names, ["farcooler-cli", "farcooler-daemon"])
        # Plant a contract break in the CLI. Its own suite stays green; the
        # out-of-graph daemon and Mac-style consumer see the broken input.
        self.write("farcooler-cli/src/lib.rs", "// broken CLI contract\n")
        self.write("farcooler-daemon/src/lib.rs", '''#[test] fn cli_contract() {
            assert!(include_str!("../../farcooler-cli/src/lib.rs").contains("// good"));
        }''')
        selected_rc = self.cargo("test", "--offline", "-p", "farcooler-cli").returncode
        full_rc = self.cargo("test", "--offline", "--workspace").returncode
        self.assertEqual(selected_rc, 0)
        self.assertNotEqual(full_rc, 0)
        mac = subprocess.run(["sh", "-c", "grep -q '// good' farcooler-cli/src/lib.rs"], cwd=self.repo)
        self.assertNotEqual(mac.returncode, 0)
        # The shipping workflow must retain its native Mac shards and doctests.
        workflow = (shadow.ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("cargo test --workspace --doc", workflow)
        self.assertIn("macOS native Rust tests", (shadow.ROOT / ".github/workflows/macos.yml").read_text())

    def test_cross_crate_include(self):
        self.write("unrelated/src/lib.rs", 'const INPUT: &str = include_str!("../../leaf/src/lib.rs");')
        self.assertIn("unrelated", self.choose(("M", "leaf/src/lib.rs"))[0])

    def test_global_unknown_deleted_renamed_inputs(self):
        for status, path in [("D", "leaf/src/lib.rs"), ("R100", "leaf/src/lib.rs"),
                             ("M", "leaf/build.rs"), ("M", "leaf/Cargo.toml"),
                             ("M", "leaf/fixtures/input.json"), ("M", "proto/farcooler.proto"),
                             ("M", "test/fixtures/input.json"), ("M", "rust-toolchain.toml"),
                             ("M", ".cargo/config.toml"), ("M", "unknown.rs"),
                             ("M", "Cargo.lock"), ("M", "services/relay/test/fixtures/input.json")]:
            with self.subTest(path=path, status=status):
                self.assertTrue(self.choose((status, path))[2])
        self.assertTrue(self.choose()[2])

    def test_verified_base_not_previous_commit(self):
        def git(*args):
            return shadow.capture(self.repo, "git", *args).strip()
        git("init", "-q")
        git("config", "user.email", "test@example.com")
        git("config", "user.name", "Test")
        commits = []
        for i in range(3):
            self.write("leaf/src/lib.rs", f"// {i}\n")
            git("add", ".")
            git("-c", "commit.gpgsign=false", "commit", "-qm", str(i))
            commits.append(git("rev-parse", "HEAD"))
        self.assertEqual(shadow.green_base(self.repo, commits[2], [commits[0]]), commits[0])
        self.assertIsNone(shadow.green_base(self.repo, commits[2], [commits[2], "1" * 40]))

    def test_binaries_split_by_selection(self):
        run, skipped = shadow.test_binaries(self.metadata, {"leaf", "dev"})
        self.assertEqual(run, ["dev", "leaf"])
        self.assertIn("unrelated", skipped)
        self.assertIn("farcooler-cli", skipped)
        self.assertEqual(sorted(run + skipped), sorted(set(run + skipped)))
        self.assertEqual(len(run + skipped), len(self.names))
        # Integration tests and binaries get Nextest-style ids.
        self.write("leaf/tests/api.rs", "")
        self.write("leaf/src/main.rs", "fn main() {}")
        meta = json.loads(self.cargo("metadata", "--offline", "--all-features", "--format-version", "1").stdout)
        run, _ = shadow.test_binaries(meta, {"leaf"})
        self.assertEqual(run, ["leaf", "leaf::api", "leaf::bin/leaf"])

class DocsAndWorkflowTests(unittest.TestCase):
    """ov-1293: docs select nothing, ci.yml is judged by what changed, every reason is printed."""
    @classmethod
    def setUpClass(cls):
        cls.metadata = json.loads(subprocess.run(
            ["cargo", "metadata", "--offline", "--locked", "--format-version", "1", "--all-features", "--no-deps"],
            cwd=shadow.ROOT, capture_output=True, text=True, check=True).stdout)

    def choose(self, *changes, texts=None):
        return shadow.select(shadow.ROOT, self.metadata, list(changes), texts)

    def test_docs_select_nothing(self):
        for path in ["reports/ov-1/README.md", "docs/x/y.md", "README.md", "crates/cli/README.md", "reports/ov-1/shot.png",
                     ".claude/agent/reports/ov-1/shot.png", ".claude/agent/reports/ov-1/src/markup.py"]:
            with self.subTest(path=path):
                names, reasons, full = self.choose(("A", path))
                self.assertEqual((names, full), ([], False))
                self.assertIn(path, reasons[0])

    def test_included_markdown_still_selects_its_reader(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve()
            (repo / "leaf/src").mkdir(parents=True)
            (repo / "leaf/Cargo.toml").write_text('[package]\nname="leaf"\nversion="0.1.0"\nedition="2021"\n')
            (repo / "leaf/src/lib.rs").write_text('const D: &str = include_str!("../DOC.md");')
            (repo / "Cargo.toml").write_text('[workspace]\nmembers=["leaf"]\n')
            meta = json.loads(subprocess.run(["cargo", "metadata", "--offline", "--format-version", "1", "--no-deps"],
                                             cwd=repo, capture_output=True, text=True, check=True).stdout)
            self.assertEqual(shadow.select(repo, meta, [("M", "leaf/DOC.md")])[0], ["leaf"])

    def test_everything_still_selects_everything(self):
        for path in ["Cargo.lock", "Cargo.toml", "crates/cli/build.rs", "rust-toolchain", ".config/nextest.toml",
                     "test/fixtures/a.json", "crates/cli/fixtures/a.json", "unmapped/thing.bin", "crates/protocol/src/lib.rs"]:
            with self.subTest(path=path):
                names, reasons, full = self.choose(("M", path), ("A", "reports/ov-1/README.md"))
                self.assertTrue(full)
                self.assertEqual(len(names), len(self.metadata["workspace_members"]))
                self.assertEqual(reasons, [f"full: M {path}"])

    def test_every_reason_is_listed(self):
        _, reasons, full = self.choose(("M", "Cargo.lock"), ("M", "rust-toolchain"), ("D", "crates/cli/src/lib.rs"),
                                       ("A", "reports/ov-1/README.md"), ("M", "Cargo.lock"))
        self.assertTrue(full)
        self.assertEqual(reasons, ["full: M Cargo.lock", "full: M rust-toolchain", "full: D crates/cli/src/lib.rs"])

    WORKFLOW = "name: CI\non:\n  push:\nenv:\n  A: 1\njobs:\n  rust:\n    steps:\n      - run: cargo test\n  web:\n    steps:\n      - run: npm test\n  relay:\n    steps:\n      - run: vitest\n"

    def workflow(self, old, new):
        return self.choose(("M", shadow.CI_WORKFLOW), texts=lambda path: (old, new))

    def test_workflow_by_what_changed(self):
        base = self.WORKFLOW
        self.assertEqual(self.workflow(base, base.replace("npm test", "npm test -- --run"))[::2], ([], False))
        self.assertEqual(self.workflow(base, base.replace("vitest", "vitest run"))[::2], ([], False))
        for old, new in [("cargo test", "cargo nextest run"), ("A: 1", "A: 2"), ("push:", "push:\n    branches: [main]")]:
            with self.subTest(change=new):
                names, reasons, full = self.workflow(base, base.replace(old, new))
                self.assertTrue(full)
                self.assertIn(shadow.CI_WORKFLOW, reasons[0])
        added = base + "  newjob:\n    steps:\n      - run: echo\n"
        self.assertTrue(self.workflow(base, added)[2])
        removed_rust = base.replace("  rust:\n    steps:\n      - run: cargo test\n", "")
        self.assertTrue(self.workflow(base, removed_rust)[2])
        self.assertTrue(self.choose(("M", shadow.CI_WORKFLOW))[2])  # no way to read the diff: everything

    def test_last_ten_landings(self):
        """Replay the changed-file lists of the 10 newest landings on main when ov-1293 was written (no git read)."""
        landings = json.loads(Path(shadow.ROOT, "scripts/rust-select-landings.json").read_text())
        self.assertEqual(len(landings), 10)
        rows = []
        for landing in landings:
            changes = [tuple(c) for c in landing["changes"]]
            def texts(path, jobs=landing["ci_jobs_touched"]):
                old = "name: CI\non:\njobs:\n" + "".join(f"  {j}:\n    a\n" for j in jobs if j) 
                new = old.replace("    a\n", "    b\n")
                if "" in jobs:
                    old, new = "env: 1\n" + old, "env: 2\n" + new
                return old, new
            before_full = any(st not in ("A", "M") or not re.fullmatch(r"crates/(?!protocol/)[^/]+/(?:src|tests|examples)/.+\.rs", p)
                              for st, p in changes)
            names, reasons, full = shadow.select(shadow.ROOT, self.metadata, changes, texts)
            rows.append((landing["commit"], "full" if before_full else "narrow", "full" if full else f"{len(names)} crates", reasons))
            if all(p.startswith(("reports/", "docs/")) or p.endswith(".md") for _, p in changes):
                self.assertEqual((names, full), ([], False), landing["subject"])
        for row in rows:
            print("replay", *row[:3], "|", "; ".join(row[3])[:110])
        self.assertTrue(any(r[1] == "full" and r[2] != "full" for r in rows), "at least one landing narrows that was full before")


# A folder this broad says nothing about which files are read, so READERS cannot answer for it.
# Each source here was read: what it takes from the folder is listed in READERS, or is .rs.
REVIEWED_WALKS = {
    "crates/daemon/src/yielding/tests.rs": {"scripts/"},  # heavy, heavy_lock.py, machine_budget.py, machine_limits.py
}


def rust_inputs(repo, roots):
    """Every repository file or folder a crate's sources name: {(repo path, crate folder, source)}.

    Reads string literals the way a build or test would resolve them: from the source's folder
    (include_str!) or the crate's (CARGO_MANIFEST_DIR, a build script, a test's working
    directory), with a `{name}` placeholder matching any file. A path built from separate pieces
    is only seen by its literal pieces, which is why a folder counts too.
    """
    found = set()
    for root in roots:
        crate = repo / root
        for source in crate.rglob("*.rs"):
            text = "\n".join(l for l in source.read_text().split("\n") if not l.lstrip().startswith("//"))
            for match in re.finditer(r'"((?:[^"\\\n]|\\.)*)"', text):
                literal = match[1].removeprefix("cargo:rerun-if-changed=")
                bases = [source.parent, crate]
                literal = re.sub(r"^\{[^}]*\}/", "/", literal)
                if literal.startswith("/"):
                    if "CARGO_MANIFEST_DIR" not in text[max(0, match.start() - 200):match.end() + 100]:
                        continue
                    literal, bases = literal[1:], [crate]
                included = re.search(r"include(_str|_bytes)?!\s*\(\s*$", text[:match.start()][-40:])
                if source == crate / "build.rs":
                    bases = [crate]
                elif not included and "/" not in literal and literal != "..":
                    continue
                if not literal or any(c in literal for c in " \\*?["):
                    continue
                pattern = re.sub(r"\{[^}]*\}", "*", literal)
                if "*" in pattern and not re.search(r"[A-Za-z0-9_]", pattern):
                    continue  # all placeholders, such as "{sha}{}": a message, not a path
                for base in bases:
                    full = os.path.normpath(base / pattern)
                    for hit in map(Path, glob.glob(full) if "*" in full else [full]):
                        if not hit.exists() or repo not in (hit, *hit.parents) or hit.suffix == ".rs":
                            continue
                        path = hit.relative_to(repo).as_posix() + ("/" if hit.is_dir() else "")
                        if path.startswith("target/") or (hit.is_dir() and (hit == crate or crate in hit.parents
                                                                          or path.startswith(("crates/", "./")))):
                            continue
                        found.add((path, crate.name, source.relative_to(repo).as_posix()))
    return found


def unmapped_inputs(repo, roots):
    """The inputs READERS does not answer for: a change to one would not reach the crate that reads it."""
    included = {(p, Path(roots_of).name) for p, crates in shadow.includes(repo, {r: r for r in roots}).items()
                for roots_of in crates}
    missing = []
    for path, crate, source in sorted(rust_inputs(repo, roots)):
        if path in REVIEWED_WALKS.get(source, ()):
            continue
        entries = shadow.listed(path, shadow.READERS)
        wanted = [shadow.READERS[e] for e in entries]
        if entries and (shadow.EVERY in wanted or any(crate in w.split() for w in wanted)):
            continue
        # select() already follows a literal include of a document.
        if shadow.is_docs(path) and ((repo / path).resolve(), crate) in included:
            continue
        missing.append(f"{path} is read by {source} (crates/{crate})")
    return missing


def stale_entries(repo, roots):
    """READERS entries that name a path or a crate the tree no longer has, such as after a move."""
    names = {Path(r).name for r in roots}
    stale = [f"{e} is listed in READERS and is gone" for e in shadow.READERS if not (repo / e).exists()]
    return stale + [f"{e} is listed in READERS for a crate that doesn't exist" for e, readers in shadow.READERS.items()
                    if not set((readers or "").split()) <= names]


def crate_roots(repo):
    metadata = json.loads(subprocess.run(
        ["cargo", "metadata", "--offline", "--locked", "--format-version", "1", "--all-features", "--no-deps"],
        cwd=repo, capture_output=True, text=True, check=True).stdout)
    return [Path(p["manifest_path"]).parent.relative_to(repo).as_posix() + "/" for p in metadata["packages"]]


def map_problems(repo):
    """What is wrong with `repo`'s own READERS map: {what, without the source that reads it: the line to print}."""
    own = importlib.util.spec_from_file_location("rust_select_of_tree", repo / "scripts/rust-select.py")
    selector = importlib.util.module_from_spec(own)
    own.loader.exec_module(selector)
    roots = crate_roots(repo)
    with patch.dict(shadow.READERS, selector.READERS, clear=True):
        found = unmapped_inputs(repo, roots) + stale_entries(repo, roots)
    return {re.sub(r" is read by \S+", "", line): line for line in found}


def check_map(repo, base):
    """The quick check (ov-2248): fail, naming each file, on what the change broke in the map. What `base` has
    too passes here: it is not the change's, and the full test's failure then holds the landing group."""
    found = map_problems(repo)
    if not found:
        return 0
    with tempfile.TemporaryDirectory() as tmp:
        before = Path(tmp).resolve()
        archive = subprocess.run(["git", "-C", str(repo), "archive", base], capture_output=True, check=True).stdout
        subprocess.run(["tar", "-x", "-C", str(before)], input=archive, check=True)
        old = map_problems(before)
    new = [line for what, line in found.items() if what not in old]
    # The gate sends back every ticket whose files a failed step's last 15 lines name (ov-2248): a failure
    # names the change's own files and their readers, and nothing else.
    if not new:
        for line in sorted(found.values()):
            print(f"already so on the base, not this change's: {line}")
        return 0
    for line in new[:12]:
        print(line)
    more = f" ({len(new) - 12} more not shown)" if len(new) > 12 else ""
    print(f"add these to, or fix them in, READERS in the Rust test selector{more}")
    return 1


class CheckMapTests(unittest.TestCase):
    """ov-2248: the change's own unlisted file fails the quick check by name; the base's doesn't."""
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name).resolve()
        self.write("Cargo.toml", '[workspace]\nresolver="2"\nmembers=["crates/leaf"]\n')
        self.write("crates/leaf/Cargo.toml", '[package]\nname="leaf"\nversion="0.1.0"\nedition="2021"\n')
        self.write("crates/leaf/src/lib.rs", "")
        self.write("scripts/rust-select.py", "READERS = {}\n")
        subprocess.run(["cargo", "generate-lockfile", "--offline"], cwd=self.repo, capture_output=True, check=True)
        self.git("init", "-q")

    def write(self, path, text):
        (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / path).write_text(text)

    def git(self, *args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
                              cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "c", "--allow-empty")
        return self.git("rev-parse", "HEAD")

    def read(self, *names):
        for name in names:
            self.write(f"data/{name}", "")
        self.write("crates/leaf/src/lib.rs", "".join(
            f'const {n[0].upper()}: &str = include_str!("../../../data/{n}");\n' for n in names))

    def check(self, base):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = check_map(self.repo, base)
        return code, out.getvalue()

    def test_the_changes_own_file_fails_by_name(self):
        base = self.commit()
        self.read("new.json")
        self.commit()
        code, said = self.check(base)
        self.assertEqual(code, 1)
        self.assertIn("data/new.json is read by crates/leaf/src/lib.rs", said)
        self.write("scripts/rust-select.py", 'READERS = {"data/new.json": "leaf"}\n')
        self.assertEqual(self.check(base), (0, ""))
        # Moved, the entry it left behind is named.
        (self.repo / "data/new.json").rename(self.repo / "data/moved.json")
        self.assertIn("data/new.json is listed in READERS and is gone", self.check(base)[1])

    def test_what_the_base_has_too_is_not_the_changes(self):
        self.read("old.json")
        base = self.commit()
        code, said = self.check(base)
        self.assertEqual(code, 0)
        self.assertIn("already so on the base", said)
        self.read("old.json", "new.json")
        code, said = self.check(base)
        self.assertEqual(code, 1)
        # Neither the base's file and its reader's line, nor the selector, is named: each would blame a
        # ticket that only edited it.
        self.assertEqual(said, "data/new.json is read by crates/leaf/src/lib.rs (crates/leaf)\n"
                               "add these to, or fix them in, READERS in the Rust test selector\n")

    def test_a_failure_names_only_the_changes_files_and_their_readers(self):
        self.read("old.json")
        self.write("scripts/rust-select.py", 'READERS = {"data/gone-before.json": "leaf"}\n')
        base = self.commit()
        self.read("old.json", "new.json")
        self.write("scripts/rust-select.py",
                   'READERS = {"data/gone-before.json": "leaf", "data/gone-now.json": "leaf"}\n')
        code, said = self.check(base)
        self.assertEqual(code, 1)
        self.assertEqual(sorted(re.findall(r"[\w.-]+(?:/[\w.-]+)+\.\w+", said)),
                         ["crates/leaf/src/lib.rs", "data/gone-now.json", "data/new.json"])


class ReaderMapTests(unittest.TestCase):
    """ov-1722: non-Rust files select the crates that read them, and nothing unlisted is skipped."""
    @classmethod
    def setUpClass(cls):
        cls.metadata = json.loads(subprocess.run(
            ["cargo", "metadata", "--offline", "--locked", "--format-version", "1", "--all-features", "--no-deps"],
            cwd=shadow.ROOT, capture_output=True, text=True, check=True).stdout)
        cls.roots = [Path(p["manifest_path"]).parent.relative_to(shadow.ROOT).as_posix() + "/"
                     for p in cls.metadata["packages"]]

    def choose(self, *changes):
        return shadow.select(shadow.ROOT, self.metadata, list(changes))

    def test_every_input_is_mapped(self):
        self.assertEqual(unmapped_inputs(shadow.ROOT, self.roots), [],
                         "add these to READERS in scripts/rust-select.py")

    def test_map_is_current(self):
        self.assertEqual(stale_entries(shadow.ROOT, self.roots), [])
        for path, crate, source in rust_inputs(shadow.ROOT, self.roots):
            if shadow.no_reader(path) and path not in REVIEWED_WALKS.get(source, ()):
                self.assertTrue(shadow.listed(path, shadow.READERS), f"NO_READER names {path}, read by {source}")

    def test_what_runs_the_tests_is_never_quiet(self):
        """The gate runs nextest under these scripts, so they and what they import are everything."""
        pending = ["test-leak-check.py", "tmux-leak-check.py", "gate-flaky.py", "quarantine.py",
                   "rust-archive.sh", "rust-shards.py", "ci-install-tmux.sh"]
        seen = set()
        while pending:
            name = pending.pop()
            if name in seen:
                continue
            seen.add(name)
            path = "scripts/" + name
            with self.subTest(path=path):
                self.assertFalse(shadow.no_reader(path))
            for module in re.findall(r"^\s*(?:import|from) (\w+)", Path(shadow.ROOT, path).read_text(), re.M):
                if Path(shadow.ROOT, "scripts", module + ".py").exists():
                    pending.append(module + ".py")
        self.assertLessEqual({"process_guard.py", "gate_disk.py"}, seen)

    def test_a_fixture_selects_its_readers(self):
        for path, crate in [("test/fixtures/plan.json", "farcooler-client"),
                            ("test/fixtures/pr-body/anything.md", "farcooler-cli"),
                            ("crates/core/captures/claude-working.txt", "farcooler-daemon"),
                            ("services/relay/test/fixtures/ceremony-reply.json", "farcooler-ceremony"),
                            ("scripts/daemon-layers.json", "farcooler-daemon"),
                            ("scripts/install-linux-runner.sh", "farcooler-cli")]:
            for status in ("M", "D"):
                with self.subTest(path=path, status=status):
                    names, _, full = self.choose((status, path))
                    self.assertIn(crate, names)
        names, _, full = self.choose(("M", "scripts/install-linux-runner.sh"))
        self.assertEqual((names, full), (["farcooler-cli", "farcooler-client", "farcooler-daemon"], False))

    def test_no_reader_selects_nothing(self):
        for path in ["scripts/lane-gate.py", ".github/workflows/canary.yml", "services/relay/src/turn.ts",
                     "services/web/package.json", "services/relay/test/fixtures/passkey-proof.json"]:
            with self.subTest(path=path):
                self.assertEqual(self.choose(("M", path))[::2], ([], False))

    def test_unmapped_is_everything(self):
        for path in ["scripts/brand-new.py", "scripts/test-leak-check.py", "scripts/quarantine.py",
                     ".config/quarantine.txt", "services/relay/test/fixtures/new.json", "test/fixtures/new.json",
                     "services/new-service/a.ts", "proto/farcooler.proto", "scripts/version.sh",
                     ".github/workflows/ci.yml", "crates/web/build.sh"]:
            with self.subTest(path=path):
                self.assertTrue(self.choose(("M", path))[2])
        self.assertTrue(self.choose(("T", "scripts/lane-gate.py"))[2])
        # Beside quiet files, the unmapped one still decides.
        self.assertTrue(self.choose(("M", "scripts/lane-gate.py"), ("A", "scripts/brand-new.py"))[2])

    def test_scan_goes_red_on_an_unmapped_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve()
            for path, text in {
                "crates/leaf/src/lib.rs": 'const A: &str = include_str!("../../../data/included.txt");\n'
                                          'fn f() { let _ = concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/joined.json"); }\n'
                                          'const B: &[u8] = include_bytes!("sibling.bin");\n',
                "crates/leaf/src/sibling.bin": "",
                "crates/leaf/build.rs": 'fn main() { println!("cargo:rerun-if-changed=../../data/watched");\n'
                                        'std::process::Command::new("../../data/run.sh"); }\n',
                "data/included.txt": "", "data/joined.json": "", "data/watched": "", "data/run.sh": "",
            }.items():
                (repo / path).parent.mkdir(parents=True, exist_ok=True)
                (repo / path).write_text(text)
            missing = unmapped_inputs(repo, ["crates/leaf/"])
            for name in ("included.txt", "joined.json", "watched", "run.sh"):
                self.assertTrue(any(f"data/{name} " in m for m in missing), (name, missing))
            self.assertTrue(any(m.startswith("crates/leaf/src/sibling.bin ") for m in missing), missing)
            with patch.dict(shadow.READERS, {"data/": "leaf", "crates/leaf/src/sibling.bin": "leaf"}):
                self.assertEqual(unmapped_inputs(repo, ["crates/leaf/"]), [])
        # And on this tree: drop one include_str! entry and one build.rs entry.
        for entry in ("test/fixtures/fleet-composition.json", "scripts/version.sh"):
            with self.subTest(entry=entry), patch.dict(shadow.READERS):
                del shadow.READERS[entry]
                self.assertTrue(any(m.startswith(entry) for m in unmapped_inputs(shadow.ROOT, self.roots)))

    def test_replay_gates_that_changed_no_rust(self):
        """ov-1720's finding, replayed: the 50 latest full-Rust gates on the landing runner, when this was
        written, whose full reasons name no .rs or Cargo file (the report counted 48 of its last 119).
        A gate may stay full only for a path listed here, each with why."""
        still_full = {
            "proto/farcooler.proto",  # protocol compiles it
            ".config/quarantine.txt", "scripts/quarantine.py", "scripts/test-leak-check.py",  # the test step runs them
            "scripts/process_guard.py",  # the test step's leak checks import it
            "scripts/quarantine-test.py",  # the rust job runs it
            "scripts/ov-1572-rehearsal.log", "probe.txt",  # unlisted
            ".github/workflows/ci.yml",  # only when a Rust job changed
        }
        counts = {"none": 0, "narrow": 0, "full": 0}
        for gate in json.loads(Path(shadow.ROOT, "scripts/rust-select-gates.json").read_text()):
            jobs = gate.get("ci_jobs_touched")
            def texts(path):
                old = "name: CI\non:\njobs:\n" + "".join(f"  {j}:\n    a\n" for j in jobs if j)
                new = old.replace("    a\n", "    b\n")
                return ("env: 1\n" + old, "env: 2\n" + new) if "" in jobs else (old, new)
            changes = [tuple(c) for c in gate["changes"]]
            names, reasons, full = shadow.select(shadow.ROOT, self.metadata, changes, texts if jobs else None)
            counts["full" if full else "narrow" if names else "none"] += 1
            read = [p for _, p in changes if shadow.listed(p, shadow.READERS)]
            if full:
                for reason in reasons:
                    self.assertIn(reason.split()[2], still_full, gate["gate"])
                    if shadow.CI_WORKFLOW in reason:
                        self.assertRegex(reason, "rust")
            elif not read:
                self.assertEqual(names, [], gate)
            else:
                self.assertTrue(names, gate)
        print("replay of gates with no Rust change:", counts)
        self.assertEqual(counts, {"none": 18, "narrow": 11, "full": 21})


if __name__ == "__main__":
    if sys.argv[1:2] == ["--check-map"]:
        sys.exit(check_map(shadow.ROOT, sys.argv[2]))
    unittest.main()
