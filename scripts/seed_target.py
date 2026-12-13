#!/usr/bin/env python3
"""Start a cold Cargo target from a built one by cloning its units (ov-1744).

    python3 scripts/seed_target.py FROM TO

The landing gate's browser walks build a canary farcoolerd and farcooler in a target of their own
(target/web-walks), so they cannot replace the binaries the Rust tests spawn. Built cold, that target
compiled every dependency the archive build had just compiled. This clones FROM/debug's compiled units
(Cargo's build folder, and deps and .fingerprint in the older layout) into TO/debug, so only the crates
the canary channel changes are compiled again.

A clone only: copy-on-write (reflink on Linux XFS and Btrfs, clonefile on APFS) takes seconds and almost
no disk. Where the disk cannot clone (ext4, tmpfs) nothing is copied and the build starts cold, as before.
Nothing is seeded into a TO/debug that exists: a build there has started. FROM's Cargo locks are held
while cloning, so no build writes to it mid-copy. Always exits 0 unless used wrongly: the build after it
is correct either way.
"""
import contextlib
import fcntl
import os
import pathlib
import shutil
import subprocess
import sys
import time

UNITS = ("build", "deps", ".fingerprint")  # what Cargo reuses; not incremental/, examples/ or the binaries
LOCKS = (".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock")
LOCK_WAIT = 600  # seconds; past this the walks build cold rather than hold up the gate


def clone_command(src, dst):
    if sys.platform == "darwin":
        return ["cp", "-cRp", str(src), str(dst)]
    return ["cp", "-a", "--reflink=always", str(src), str(dst)]


@contextlib.contextmanager
def cargo_locks(profile_dir, wait=LOCK_WAIT, poll=1.0):
    """Hold every Cargo lock in `profile_dir` (all or none, so no order can deadlock with Cargo). Yields False on timeout."""
    deadline = time.monotonic() + wait
    while True:
        held = []
        try:
            for name in LOCKS:
                path = profile_dir / name
                if not path.exists():
                    continue
                f = open(path, "a+")
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    f.close()
                    raise
                held.append(f)
        except BlockingIOError:
            for f in held:
                f.close()
            if time.monotonic() >= deadline:
                yield False
                return
            time.sleep(poll)
            continue
        try:
            yield True
        finally:
            for f in held:
                f.close()
        return


def seed(src_target, dst_target, say=print, clone=clone_command, wait=LOCK_WAIT):
    """Clone src_target/debug's units into dst_target/debug. Returns what it did, in words."""
    src, dst = pathlib.Path(src_target) / "debug", pathlib.Path(dst_target) / "debug"
    if dst.exists():
        return f"not seeded: {dst} exists (a build there has started)"
    parts = [name for name in UNITS if (src / name).is_dir()]
    if not parts:
        return f"not seeded: nothing built in {src}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.parent / f".seed-{os.getpid()}"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir()
    try:
        started = time.monotonic()
        with cargo_locks(src, wait=wait) as locked:
            if not locked:
                return f"not seeded: a build held {src}'s Cargo lock for {wait} s"
            for name in parts:
                done = subprocess.run(clone(src / name, tmp / name), capture_output=True, text=True)
                if done.returncode:
                    why = (done.stderr.strip().splitlines() or ["no reason given"])[-1]
                    return f"not seeded: this disk cannot clone ({why}); building cold"
        if dst.exists():
            return f"not seeded: {dst} appeared while cloning (a build there has started)"
        os.rename(tmp, dst)
        return f"seeded {dst} from {src} ({', '.join(parts)}) in {time.monotonic() - started:.1f} s"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip().splitlines()[2].strip(), file=sys.stderr)
        return 2
    print(f"seed_target: {seed(argv[0], argv[1])}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
