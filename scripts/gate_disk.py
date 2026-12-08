"""Landing disk refusal and removal of the run's extracted nextest archive (ov-1327)."""
from pathlib import Path
import ctypes
import os
import shutil
import subprocess
import sys

RESOURCE_REFUSAL = 75


class ResourceRefusal(ValueError):
    """Admission refused because a resource is temporarily unavailable."""


GIB = 1024 ** 3
DAEMON_RESERVE = 25 * GIB
# Nov 17 full gates used about 35 GB: 57 -> 21 GB and 62 -> 27 GB free.
# The doctest tail is unmeasured; these are admission budgets, not reservations.
RUST_GATE_BUDGET = 36 * GIB
OTHER_GATE_BUDGET = 8 * GIB
# A gate writes here whatever its checkout's disk. One failed midway with "Disk quota exceeded" (ov-1738).
TMP = "/tmp"
TMP_NEEDED = 4 * GIB


class _Quota(ctypes.Structure):
    """`struct if_dqblk`; limits are in 1 KiB blocks, use is in bytes."""
    _fields_ = [(name, ctypes.c_uint64) for name in
                ("hard", "soft", "used", "inode_hard", "inode_soft", "inodes", "block_time", "inode_time")]
    _fields_ += [("valid", ctypes.c_uint32)]


def quota_left(path):
    """Bytes left in this user's quota on `path`'s filesystem, or None with no limit to read.

    A tmpfs mounted with `usrquota` (systemd's /tmp) runs out for one user while it still has room.
    """
    if not sys.platform.startswith("linux"):
        return None
    quota = _Quota()
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        # quotactl_fd(2), Q_GETQUOTA for users; 443 on every architecture.
        failed = ctypes.CDLL(None).syscall(443, fd, ctypes.c_uint(0x800007 << 8), os.getuid(), ctypes.byref(quota))
    finally:
        os.close(fd)
    limits = [limit * 1024 for limit in (quota.hard, quota.soft) if limit]
    if failed or not limits:
        return None
    return max(0, min(limits) - quota.used)


def admit_tmp(say=print):
    free = shutil.disk_usage(TMP).free
    left = quota_left(TMP)
    free = free if left is None else min(free, left)
    if free < TMP_NEEDED:
        raise ResourceRefusal(f"not enough room in {TMP}: {free / GIB:.2f} GB free; "
                              f"a landing gate needs {TMP_NEEDED / GIB:.0f} GB; free space there or retry later")
    say(f"lane-gate: disk admission: {TMP} has {free / GIB:.2f} GB free", flush=True)


def admit(repo, chosen, say=print):
    """Read capacity once; never delete anything or wait for a build lock."""
    budget = RUST_GATE_BUDGET if "rust" in chosen else OTHER_GATE_BUDGET
    needed = budget + DAEMON_RESERVE
    free = shutil.disk_usage(repo).free
    message = (f"free {free / GIB:.2f} GB; needed {needed / GIB:.2f} GB "
               f"({budget / GIB:.0f} GB gate budget + {DAEMON_RESERVE / GIB:.0f} GB daemon reserve)")
    say(f"lane-gate: disk admission: {message}", flush=True)
    if free < needed:
        raise ResourceRefusal(f"insufficient disk: {message}; free space manually or retry later")
    admit_tmp(say)


def extract_archive(repo, command, say=print):
    """Extract once into our target, then use metadata for the run and retries."""
    command = list(command)
    if '--archive-file' not in command:
        return command
    repo = Path(repo).resolve()
    index = command.index('--archive-file')
    archive = Path(command[index + 1])
    archive = archive if archive.is_absolute() else repo / archive
    if archive != repo / 'target/rust-tests.tar.zst' or archive.resolve() != archive:
        raise ValueError(f'disk cleanup refused archive: {archive}')
    destination = repo
    if (repo / 'target/nextest').resolve() != repo / 'target/nextest':
        raise ValueError(f'disk cleanup refused extraction: {repo / "target/nextest"}')
    subprocess.run(['cargo', 'nextest', 'list', '--archive-file', str(archive),
                    '--extract-to', str(destination), '--extract-overwrite',
                    '--workspace-remap', str(repo), '--list-type', 'binaries-only',
                    '--message-format', 'json'], cwd=repo, check=True, stdout=subprocess.DEVNULL)
    metadata = repo / 'target/nextest'
    for name in ('cargo-metadata.json', 'binaries-metadata.json'):
        if not (metadata / name).is_file():
            raise ValueError(f'nextest extraction missing {metadata / name}; keeping archive')
    archive.unlink()
    say(f'lane-gate: removed extracted archive {archive}', flush=True)
    # CI supplies extraction/remapping flags after the archive. They require
    # --archive-file, so replace them too; retain filters, profile and wrappers.
    tail, skip = [], False
    for arg in command[index + 2:]:
        if skip:
            skip = False
        elif arg in ('--extract-to', '--workspace-remap', '--archive-format'):
            skip = True
        elif arg not in ('--extract-overwrite', '--persist-extract-tempdir'):
            tail.append(arg)
    return command[:index] + ['--cargo-metadata', str(metadata / 'cargo-metadata.json'),
                             '--binaries-metadata', str(metadata / 'binaries-metadata.json'),
                             '--workspace-remap', str(repo), '--target-dir-remap', str(repo / 'target')] + tail
