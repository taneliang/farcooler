#!/usr/bin/env python3
"""Remove what old runs left in this runner's temp folder, never anything in use (ov-1913).

  ./scripts/tmp-sweep.py [--dry-run] [FOLDER]   sweep FOLDER (~/.cache/fc-tmp)
  ./scripts/tmp-sweep.py --self-test

An entry of FOLDER goes only when all of these hold:
  owner  it is this user's;
  old    nothing in it was written or changed in the last 24 hours;
  idle   no process has it, or anything in it, as its working folder, root,
         program, open or mapped file, bound Unix socket or mount, or names it
         on its command line or in its environment; and the process whose PID
         an `fc-t<pid>-…` name carries is gone.
It signals no process. Linux only: it reads /proc. From inside a sandbox, which
cannot see what other processes hold, it only counts (`--dry-run`).
farcoolerd runs it daily when its own TMPDIR is an `fc-tmp` folder
(crates/daemon/src/tmp_sweep.rs).
"""

import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

OLDER_THAN = 24 * 60 * 60
# How stale the list of what is in use may be while entries are being removed.
RESCAN = 5.0
# `farcooler_core::scratch::root`: fc-t<pid>-<nanos>.
OWNED = re.compile(r"^fc-t(\d+)-[0-9a-f]+$")
# /proc/self/uid_map outside every user namespace.
EVERY_USER = ["0", "0", "4294967295"]


def read(path):
    try:
        with open(path, "rb") as f:
            return f.read().decode(errors="surrogateescape")
    except OSError:
        return ""


def link(path):
    try:
        return os.readlink(path)
    except OSError:
        return ""


def references():
    """Every string through which a live process may name a path."""
    seen_namespaces = set()
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == os.getpid():
            continue
        at = f"/proc/{pid}/"
        for name in ("cwd", "root", "exe"):
            yield link(at + name)
        try:
            for fd in os.listdir(at + "fd"):
                yield link(at + "fd/" + fd)
        except OSError:
            pass  # gone, or not ours to read; its command line still is
        yield from read(at + "cmdline").split("\0")
        yield from read(at + "environ").split("\0")
        for name in ("maps", "mountinfo"):
            yield from read(at + name).split("\n")
        # A bound socket shows only in its own network namespace's table.
        namespace = link(at + "ns/net")
        if namespace not in seen_namespaces:
            table = read(at + "net/unix")
            if table:
                seen_namespaces.add(namespace)
            yield from table.split("\n")


def other_paths(path, mountinfo):
    """The other paths `path` has through the mounts of its disk (a bind mount, or the disk's own)."""
    mounts = []  # (disk, path within it that is mounted, mount point)
    for line in mountinfo.split("\n"):
        fields = line.split(" ")
        if len(fields) > 4:
            root, point = (re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), f) for f in fields[3:5])
            mounts.append((fields[2], root, point))

    def below(inner, outer):
        return inner == outer or inner.startswith(outer.rstrip("/") + "/")

    holding = [m for m in mounts if below(path, m[2])]
    if not holding:
        return set()
    # The longest mount point holds it; of two on one point, the later.
    disk, root, point = max(reversed(holding), key=lambda m: len(m[2]))
    within = os.path.normpath(os.path.join(root, os.path.relpath(path, point)))
    return {os.path.normpath(os.path.join(at, os.path.relpath(within, top)))
            for d, top, at in mounts if d == disk and below(within, top)}


def in_use(folder, strings):
    """The names of `folder`'s entries that any of `strings` points into."""
    real = os.path.realpath(folder)
    forms = {folder, real} | other_paths(real, read("/proc/self/mountinfo"))
    # A name ends at a slash; in a list or a sentence, also at a space, colon,
    # quote or comma. Both readings are kept: keeping too much costs only disk.
    after = re.compile("(?:" + "|".join(re.escape(f) for f in forms) + r")/+([^/\n]+)")
    names = set()
    for text in strings:
        for found in after.findall(text):
            names.add(found)
            names.add(re.split(r"""[\s:;,"'=]""", found, maxsplit=1)[0])
            names.add(found.removesuffix(" (deleted)"))
    return names


def owner_alive(name):
    match = OWNED.match(name)
    return bool(match) and os.path.exists(f"/proc/{match[1]}")


def measure(path, cutoff, device):
    """The bytes under `path`, or None when anything in it is newer than `cutoff` or on another disk."""
    total, stack = 0, [path]
    while stack:
        here = stack.pop()
        try:
            info = os.lstat(here)
            if max(info.st_mtime, info.st_ctime) > cutoff or info.st_dev != device:
                return None
            if stat.S_ISDIR(info.st_mode):
                stack += [os.path.join(here, n) for n in os.listdir(here)]
        except FileNotFoundError:
            continue
        except PermissionError:
            return None  # what cannot be read cannot be judged
        # A file also linked from elsewhere frees nothing.
        if stat.S_ISDIR(info.st_mode) or info.st_nlink == 1:
            total += info.st_blocks * 512
    return total


def remove(path):
    def writable(function, at, _error):
        try:
            os.chmod(os.path.dirname(at), stat.S_IRWXU)
            function(at)
        except OSError:
            pass

    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path, onerror=writable)
    else:
        try:
            os.unlink(path)
        except OSError:
            pass


def sweep(folder, older_than=OLDER_THAN, dry_run=False):
    """(removed, bytes freed, kept as recent, kept as in use, not removable)."""
    folder = os.path.abspath(folder)
    real = os.path.realpath(folder)
    if real in ("/", "/tmp", "/var/tmp", os.path.realpath(os.path.expanduser("~"))):
        sys.exit(f"tmp-sweep: {folder} is not a folder of test leftovers")
    device = os.stat(real).st_dev
    cutoff = time.time() - older_than
    removed = freed = recent = busy = stuck = 0
    held, scanned = set(), None
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        try:
            if os.lstat(path).st_uid != os.getuid():
                busy += 1
                continue
        except FileNotFoundError:
            continue
        size = measure(path, cutoff, device)
        if size is None:
            recent += 1
            continue
        if scanned is None or time.monotonic() - scanned > RESCAN:
            held, scanned = in_use(folder, references()), time.monotonic()
        if name in held or owner_alive(name):
            busy += 1
            continue
        if not dry_run:
            remove(path)
            if os.path.lexists(path):
                stuck += 1
                continue
        removed, freed = removed + 1, freed + size
    return removed, freed, recent, busy, stuck


def self_test():
    if not os.path.isdir("/proc/self"):
        print("tmp-sweep: self-test skipped, no /proc")
        return 0
    failures = []
    with tempfile.TemporaryDirectory(prefix="fc-sweep-") as folder:
        def make(name):
            os.makedirs(os.path.join(folder, name, "sub"))
            with open(os.path.join(folder, name, "sub", "f"), "w") as f:
                f.write("x")
            return os.path.join(folder, name)

        old = ["left", "cwd", "open", "argv", "environ", "socket", f"fc-t{os.getpid()}-1a", "fc-t999999999-1a"]
        for name in old:
            make(name)
        sleep = [sys.executable, "-c", "import time; time.sleep(60)"]
        holder = ("import socket, sys, time; f = open(sys.argv[1] + '/open/sub/f'); "
                  "s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1] + '/socket/s'); "
                  "sys.argv[1] = None; print(flush=True); time.sleep(60)")
        users = [
            subprocess.Popen(sleep, cwd=os.path.join(folder, "cwd", "sub")),
            subprocess.Popen([*sleep, os.path.join(folder, "argv", "x")]),
            subprocess.Popen(sleep, env={**os.environ, "HERE": "a:" + os.path.join(folder, "environ") + ":b"}),
            subprocess.Popen([sys.executable, "-c", holder, folder], stdout=subprocess.PIPE),
        ]
        try:
            users[-1].stdout.readline()
            time.sleep(1.5)
            # Something new deep inside an old folder keeps it.
            make("touched")
            later = os.path.join(folder, "touched")
            removed, _, recent, busy, _ = sweep(folder, older_than=1.0)
            kept = set(os.listdir(folder))
            want = set(old) - {"left", "fc-t999999999-1a"} | {"touched"}
            if kept != want:
                failures.append(f"kept {sorted(kept)}, wanted {sorted(want)}")
            if (removed, recent, busy) != (2, 1, 6):
                failures.append(f"counted {(removed, recent, busy)} removed, recent, in use")
            if not os.path.exists(os.path.join(later, "sub", "f")):
                failures.append("a recent folder was emptied")
            if any(user.poll() is not None for user in users):
                failures.append("a process was ended")
        finally:
            for user in users:
                user.kill()
                user.wait()
    # A disk mounted at /disk, and its /fc-tmp bound under a home: one folder, two names.
    table = ("1 0 8:1 / / rw - xfs a rw\n2 1 9:1 / /disk rw - xfs b rw\n"
             "3 1 9:1 /fc-tmp /home/u/.cache/fc\\040tmp rw - xfs b rw\n")
    if other_paths("/home/u/.cache/fc tmp", table) != {"/home/u/.cache/fc tmp", "/disk/fc-tmp"}:
        failures.append(f"a bind mount's other path: {other_paths('/home/u/.cache/fc tmp', table)}")
    for failure in failures:
        print(f"tmp-sweep: self-test FAILED, {failure}", file=sys.stderr)
    if not failures:
        print("tmp-sweep: self-test ok")
    return 1 if failures else 0


def main(argv):
    if argv == ["--self-test"]:
        return self_test()
    if not os.path.isdir("/proc/self"):
        sys.exit("tmp-sweep: needs /proc to tell what is in use")
    dry_run = "--dry-run" in argv
    rest = [a for a in argv if a != "--dry-run"]
    if len(rest) > 1 or any(a.startswith("-") for a in rest):
        sys.exit(__doc__)
    folder = rest[0] if rest else os.path.expanduser("~/.cache/fc-tmp")
    if not os.path.isdir(folder):
        print(f"tmp-sweep: no {folder}")
        return 0
    if not dry_run and read("/proc/self/uid_map").split() != EVERY_USER:
        print("tmp-sweep: removed nothing: in a sandbox, which cannot see what other processes hold")
        return 0
    started = time.monotonic()
    removed, freed, recent, busy, stuck = sweep(folder, dry_run=dry_run)
    print(f"tmp-sweep: {'would remove' if dry_run else 'removed'} {removed} entries of {folder}, "
          f"{freed / 1e9:.2f} GB; kept {recent} written in the last day, {busy} in use, {stuck} it could not remove "
          f"({time.monotonic() - started:.0f}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
