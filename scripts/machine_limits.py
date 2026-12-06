#!/usr/bin/env python3
"""The machine limits the gate scripts run under (ov-1662).

The engine sets each limit the workflow names in the environment of every step it runs (`machine` in the workflow
definition): CARGO_BUILD_JOBS, HEAVY_LOAD_LIMIT and FARCOOLER_TARGET_MAX_GB. A limit the workflow leaves out takes
this machine's default, worked out from its cores, memory and disk by the same rules as the engine's
(crates/workflow/src/machine.rs), so a bigger box gets more without anyone editing code:

    build jobs   two of every five cores, but no more than one per 6 GiB of memory
    load limit   twice the cores
    target cap   a 45th of the disk, between 10 and 40 GB

On the 10-core, 24 GiB, 926 GiB Mac these are 4, 20 and 20, the values that were constants here before.

    scripts/machine_limits.py            # each limit, its value and where it came from
    scripts/machine_limits.py --self-test
"""
import os
import pathlib
import shutil
import sys

GIB = 1024 ** 3
BUILD_JOBS_ENV = "CARGO_BUILD_JOBS"
LOAD_LIMIT_ENV = "HEAVY_LOAD_LIMIT"
TARGET_MAX_ENV = "FARCOOLER_TARGET_MAX_GB"


def machine_size(path=None):
    """(cores, memory GiB, disk GiB) of this machine; the disk is the volume `path` (this checkout) is on."""
    cores = os.cpu_count() or 1
    try:
        memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (ValueError, OSError, AttributeError):
        memory = 0
    try:
        # A test may stand in for disk_usage with only the fields it needs: no total is no disk known.
        disk = int(getattr(shutil.disk_usage(path or pathlib.Path(__file__).resolve().parent), "total", 0))
    except (OSError, TypeError, ValueError):
        disk = 0
    return cores, memory // GIB, disk // GIB


def defaults(cores, memory_gib, disk_gib):
    """The engine's defaults for a machine this size (`MachineSize::defaults`)."""
    share = max(1, min(cores * 2 // 5, memory_gib // 6))
    return {"build_jobs": share, "load_limit": max(2, cores * 2),
            "target_cap_gb": min(40, max(10, disk_gib // 45))}


def limit(env, key, kind, environ=None, size=None):
    environ = os.environ if environ is None else environ
    default = defaults(*(size or machine_size()))[key]
    raw = environ.get(env, "").strip()
    if raw:
        try:
            value = kind(raw)
            if value > 0 or (kind is float and value == 0):
                return value, f"{env}={raw}"
        except ValueError:
            pass
    return kind(default), "machine default"


def build_jobs(environ=None, size=None):
    return limit(BUILD_JOBS_ENV, "build_jobs", int, environ, size)[0]


def load_limit(environ=None, size=None):
    return limit(LOAD_LIMIT_ENV, "load_limit", float, environ, size)[0]


def target_cap_gb(environ=None, size=None):
    return limit(TARGET_MAX_ENV, "target_cap_gb", float, environ, size)[0]


def self_test():
    mac, big = (10, 24, 926), (16, 64, 1863)
    assert defaults(*mac) == {"build_jobs": 4, "load_limit": 20, "target_cap_gb": 20}, defaults(*mac)
    assert defaults(*big) == {"build_jobs": 6, "load_limit": 32, "target_cap_gb": 40}, defaults(*big)
    assert defaults(1, 2, 50) == {"build_jobs": 1, "load_limit": 2, "target_cap_gb": 10}
    assert build_jobs({}, mac) == 4 and load_limit({}, mac) == 20.0 and target_cap_gb({}, mac) == 20.0
    assert build_jobs({BUILD_JOBS_ENV: "9"}, mac) == 9 and build_jobs({BUILD_JOBS_ENV: "0"}, mac) == 4
    assert load_limit({LOAD_LIMIT_ENV: "100000"}, mac) == 100000.0
    assert load_limit({LOAD_LIMIT_ENV: "0"}, mac) == 0.0, "0 means always busy, as the light-slot test uses"
    assert target_cap_gb({TARGET_MAX_ENV: "0.001"}, mac) == 0.001
    # Not a number: the machine's default, never a crash.
    assert build_jobs({BUILD_JOBS_ENV: "lots"}, big) == 6 and target_cap_gb({TARGET_MAX_ENV: "lots"}, big) == 40.0
    cores, memory, disk = machine_size()
    assert cores >= 1 and memory >= 1 and disk >= 1, (cores, memory, disk)
    print("machine_limits self-test: ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    size = machine_size()
    print(f"this machine: {size[0]} cores, {size[1]} GiB memory, {size[2]} GiB disk")
    for env, key, kind in ((BUILD_JOBS_ENV, "build_jobs", int), (LOAD_LIMIT_ENV, "load_limit", float),
                           (TARGET_MAX_ENV, "target_cap_gb", float)):
        value, source = limit(env, key, kind, size=size)
        print(f"{key}: {value:g} ({source})")


if __name__ == "__main__":
    main()
