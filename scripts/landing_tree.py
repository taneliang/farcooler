"""The checkout a landing check builds its Rust in, kept from one check to the next (ov-1892, docs/landing-check.md).

The engine gives each landing a fresh checkout, where every workspace crate compiles from nothing: over 100 s for a
daemon change, whatever it was. Here the check's source is copied over the last check's, so that only files whose
content differs are written, and Cargo and rustc's incremental cache recompile what those reach.

Why it is safe: a file that changes gets a new time, so Cargo can't take an old unit for it. One check uses the folder
at a time. CI builds from nothing on the landing's candidate and on every push to main. Delete it at any time.
"""
import contextlib
import fcntl
import os
from pathlib import Path
import re
import shutil
import subprocess

import landing_area

NAME, LOCK = "tree", "tree.lock"  # in landing_area's private folder, beside the engine's landing trees
MAX_GB = 30  # past this its target starts again from nothing
KEPT = {"target", ".git"}  # at its top, and no part of the source
# The families that compile and test the workspace. Everything else runs in the landing's own checkout.
JOBS = {"rust", "rust-lints", "rust-apple", "rust-features", "rust-engine-page"}
# Cargo turns incremental compilation off where CI is set, as the gate sets it: a one-line daemon change then took
# 65 s here, and 14 s with it. The stamp is what crates/protocol builds in: the commit's own would recompile every
# crate for each commit. It is seven hex digits because the CLI's tests read a commit out of it.
BUILD_ENV = {"CARGO_INCREMENTAL": "1", "FARCOOLER_BUILD_STAMP": "0000000"}
CRASH = "the compiler unexpectedly panicked"
WEB_BUILD = re.compile(r"\bcargo (?:build|check|test|run|nextest)\b|test-module\.sh")


def web_builds_rust(plans):
    """Whether a web step that runs compiles Rust. Those share the landing checkout's target with the Rust job."""
    return any(not step.skip and WEB_BUILD.search(step.run) for step in plans.get("web", ()))


def _source(repo):
    """Every file Git tracks or would: what a build in `repo` can read, less what is ignored."""
    out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=repo,
                         capture_output=True, check=True).stdout.decode()
    return {path for path in out.split("\0") if path and ((repo / path).is_file() or (repo / path).is_symlink())}


def _same(one, other):
    """Whether two paths hold the same file: kind, permission to run, and content. Times are not looked at."""
    if one.is_symlink() or other.is_symlink():
        return one.is_symlink() and other.is_symlink() and os.readlink(one) == os.readlink(other)
    if not (one.is_file() and other.is_file()):
        return False
    a, b = one.stat(), other.stat()
    return a.st_size == b.st_size and (a.st_mode ^ b.st_mode) & 0o111 == 0 and one.read_bytes() == other.read_bytes()


def _remove(path):
    shutil.rmtree(path) if path.is_dir() and not path.is_symlink() else path.unlink()


def sync(repo, tree):
    """Make `tree` hold exactly `repo`'s source, writing only what differs. Returns (written, removed)."""
    repo, tree = Path(repo), Path(tree)
    source = _source(repo)
    folders = {parent.as_posix() for path in source for parent in Path(path).parents}
    written = removed = 0
    queue = [tree]
    while queue:
        folder = queue.pop()
        for entry in list(os.scandir(folder)):
            path = Path(entry.path)
            name = path.relative_to(tree).as_posix()
            if folder == tree and name in KEPT:
                continue
            if entry.is_dir(follow_symlinks=False) and name in folders:
                queue.append(path)
            elif entry.is_dir(follow_symlinks=False) or name not in source:
                _remove(path)
                removed += 1
    for name in sorted(source):
        old, new = tree / name, repo / name
        if _same(new, old):
            continue
        if os.path.lexists(old):
            _remove(old)
        old.parent.mkdir(parents=True, exist_ok=True)
        # Not copy2: the old time of a file that changed would let Cargo keep the unit built from its last content.
        shutil.copy(new, old, follow_symlinks=False)
        written += 1
    return written, removed


def _allocated(folder):
    out = subprocess.run(["du", "-sk", str(folder)], capture_output=True, text=True).stdout
    return int(out.split()[0]) << 10 if out else 0


def drop_if_broken(tree, logs, say=print):
    """Drop the kept units when the compiler itself crashed: a damaged incremental cache would fail every check after."""
    for log in Path(logs).glob("rust*.log"):
        if CRASH in log.read_text(errors="replace"):
            shutil.rmtree(Path(tree) / "target", ignore_errors=True)
            return say("lane-gate: compiled dependencies: the compiler crashed, so the kept checkout's units are dropped")


@contextlib.contextmanager
def opened(repo, say=print, store=None):
    """The kept checkout holding `repo`'s source, or None when there is none to use and the check builds in `repo`."""
    try:
        repo = Path(repo).resolve()
        if not (repo / ".git").is_file():
            raise ValueError("this checkout is not a linked worktree")
        (repo / "target").mkdir(exist_ok=True)
        kept = landing_area._store(repo, repo / "target", store)
        lock = os.open(kept / LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    except (OSError, ValueError) as error:
        say(f"lane-gate: compiled dependencies: the kept checkout is not used ({error})")
        yield None
        return
    tree = kept / NAME
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            tree.mkdir(exist_ok=True)
            target, toolchain = tree / "target", landing_area._inputs(repo)
            if target.exists() and ((tree / "rust-toolchain").read_text().strip() != toolchain
                                    or _allocated(target) > MAX_GB << 30):
                shutil.rmtree(target)
            warm = target.is_dir()
            written, removed = sync(repo, tree)
            # Git works there as in the landing's checkout: same commit, same index.
            (tree / ".git").write_text((repo / ".git").read_text())
            target.mkdir(exist_ok=True)
            if not warm:
                landing_area.take(repo, target, say, kept)
            say(f"lane-gate: compiled dependencies: building in the kept checkout, {'warm' if warm else 'cold'}: "
                f"{written} file(s) written, {removed} removed (ov-1892)")
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            say(f"lane-gate: compiled dependencies: the kept checkout is not used ({error})")
            tree = None
        yield tree
    finally:
        if tree is not None:
            with contextlib.suppress(OSError):
                (tree / ".git").unlink()  # it names a checkout the engine is about to remove
        os.close(lock)
