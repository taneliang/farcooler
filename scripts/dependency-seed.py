#!/usr/bin/env python3
"""Build landed main's third-party crates for builders to start from (ov-1516).

The engine runs this in a private checkout of each landed commit, with `FARCOOLER_SEED` set to an
empty folder under its own root. Each Build step's `$FARCOOLER_BUILD_DIR` then starts as an APFS clone
of what this leaves there, so `CARGO_TARGET_DIR="$FARCOOLER_BUILD_DIR/target"` already holds every
third-party unit and a cold build compiles only the workspace.

Use the builders' Cargo profiles and compiler flags so the seed's registry units have the same
metadata hashes builders ask for. Disable incremental compilation for the seed because its local
build state is stripped anyway.

Only third-party units stay. Cargo decides whether a workspace crate is fresh by file modification
time, so a seeded workspace unit newer than a builder's checkout could stand in for changed source.
A registry crate's freshness is its version and flags, which a seed can't get wrong.
"""
from pathlib import Path
from itertools import chain
import json
import os
import re
import shutil
import subprocess
import sys

# The invocations builders run most: every test binary, and the binaries native tests launch.
# Resolver 2 unifies features over the packages a command selects, so a builder's `-p` subset can
# still need a few third-party units built with fewer features; those it compiles itself.
BUILDS = (
    ["cargo", "test", "--workspace", "--no-run", "--locked"],
    ["cargo", "build", "--workspace", "--bins", "--locked"],
)
# The unit hash in the flat layout's names: `libserde-0123456789abcdef.rlib`, `serde-….d`,
# `.fingerprint/serde-…/`, `build/serde-…/`.
UNIT = re.compile(r"^(?P<name>.+)-(?P<hash>[0-9a-f]{16})(?:\..*)?$")
HASH = re.compile(r"^[0-9a-f]{16}$")
# The folders of target/debug that hold units, by layout.
KEPT = {"flat": ("deps", "build", ".fingerprint"), "per-package": ("build",)}


def cargo_environment(target: Path) -> dict:
    """Use builder flags and skip the local incremental cache."""
    # The engine's job count stays (ov-1843): it changes no unit's hash, and without it cargo uses every core.
    environment = {key: value for key, value in os.environ.items()
                   if key == "CARGO_BUILD_JOBS"
                   or not key.startswith(("CARGO_", "RUSTFLAGS", "RUSTDOCFLAGS", "RUSTC_"))}
    environment.pop("FARCOOLER_SEED", None)
    environment["CARGO_TARGET_DIR"] = str(target)
    # Cargo's incremental cache is for local crates. It is stripped from the seed.
    environment["CARGO_INCREMENTAL"] = "0"
    return environment


def workspace_packages(environment: dict) -> set:
    output = subprocess.run(["cargo", "metadata", "--no-deps", "--format-version", "1", "--locked"],
                            env=environment, check=True, capture_output=True, text=True).stdout
    return {package["name"] for package in json.loads(output)["packages"]}


def unit(name: str):
    match = UNIT.match(name)
    return (match["name"], match["hash"]) if match else None


def layout(profile: Path) -> str:
    """Which way Cargo laid out `profile` (target/debug). Stops the seed on anything else: stripping a layout
    this script misreads would leave workspace units behind.

    "flat" names each unit `<name>-<hash>` under deps/, build/ and .fingerprint/. "per-package" (Cargo 1.100)
    keeps everything of a unit in build/<package>/<hash>/."""
    build = profile / "build"
    builds = sorted(build.iterdir()) if build.is_dir() else []
    nested = [entry for entry in builds if entry.is_dir() and (units := list(entry.iterdir()))
              and all(HASH.match(u.name) and u.is_dir() for u in units)]
    if (profile / ".fingerprint").is_dir():
        if not nested and all(unit(entry.name) for entry in builds):
            return "flat"
    elif builds and nested == builds and not (profile / "deps").exists():
        return "per-package"
    found = sorted(entry.name for entry in profile.iterdir()) if profile.is_dir() else []
    under = [str(p.relative_to(profile)) for entry in builds[:3]
             for p in (sorted(entry.iterdir())[:3] if entry.is_dir() else [entry])]
    raise SystemExit(f"unrecognised Cargo target layout in {profile}: it holds {found}, with {under} under build/")


def strip_workspace(profile: Path, workspace: set) -> dict:
    """Leave only third-party units in `profile` (target/debug). Returns what was removed and kept."""
    found = layout(profile)
    kept = KEPT[found]
    counts = {"workspace_units": 0, "removed": 0, "kept": 0}

    def drop(path: Path) -> None:
        remove(path)
        counts["removed"] += 1

    # Exports, examples, incremental state and lock files: none of them is a third-party unit.
    for entry in profile.iterdir():
        if entry.name not in kept:
            drop(entry)
    if found == "per-package":
        for package in (profile / "build").iterdir():
            units = len(list(package.iterdir()))
            if package.name in workspace:
                counts["workspace_units"] += units
                drop(package)
            else:
                counts["kept"] += units
    else:
        ours = {parsed[1] for entry in (profile / ".fingerprint").iterdir()
                if (parsed := unit(entry.name)) and parsed[0] in workspace}
        counts["workspace_units"] = len(ours)
        for folder in kept:
            for entry in (profile / folder).iterdir():
                parsed = unit(entry.name)
                # Anything not named for a unit is dropped: the seed holds only what it can vouch for.
                if parsed is None or parsed[1] in ours:
                    drop(entry)
                else:
                    counts["kept"] += 1
    # Every build here compiles workspace crates, so finding none means their names weren't understood.
    if not counts["workspace_units"]:
        raise SystemExit(f"the {found} Cargo layout in {profile} shows no workspace unit, so none can be stripped")
    return counts


def allocated(path: Path) -> int:
    """Bytes on disk under `path`, as du counts them."""
    total = 0
    seen = set()
    for entry in chain((path,), path.rglob("*")):
        info = entry.lstat()
        identity = (info.st_dev, info.st_ino)
        if identity not in seen:
            total += info.st_blocks * 512
            seen.add(identity)
    return total


def remove(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink()


def self_test() -> int:
    """Only third-party units survive, in both layouts, and a layout of neither kind stops the seed."""
    import tempfile
    from unittest.mock import patch
    with patch.dict(os.environ, {"CARGO_BUILD_JOBS": "4", "CARGO_PROFILE_DEV_DEBUG": "2", "RUSTFLAGS": "-g"}):
        environment = cargo_environment(Path("target"))
        assert environment["CARGO_BUILD_JOBS"] == "4", "the engine's job count reaches cargo"
        assert "CARGO_PROFILE_DEV_DEBUG" not in environment and "RUSTFLAGS" not in environment, environment

    with tempfile.TemporaryDirectory() as scratch:
        profile = Path(scratch) / "debug"
        ours, theirs, script = "0123456789abcdef", "fedcba9876543210", "00112233445566aa"
        files = [
            f".fingerprint/farcooler-store-{ours}/lib-farcooler_store",
            f".fingerprint/farcooler-store-{script}/run-build-script",
            f".fingerprint/serde-{theirs}/lib-serde",
            f"deps/libfarcooler_store-{ours}.rlib", f"deps/farcooler_store-{ours}.d", f"deps/farcooler_store-{ours}",
            f"build/farcooler-store-{script}/output",
            f"deps/libserde-{theirs}.rlib", f"deps/libserde-{theirs}.rmeta", f"deps/serde-{theirs}.d",
            f"build/serde-{theirs}/output",
            "deps/unnamed.rlib", "incremental/farcooler_store-1/s-x", "farcooler", ".cargo-lock",
        ]
        for name in files:
            (profile / name).parent.mkdir(parents=True, exist_ok=True)
            (profile / name).write_text(name)
        counts = strip_workspace(profile, {"farcooler-store"})
        left = sorted(str(p.relative_to(profile)) for p in profile.rglob("*") if p.is_file())
        expected = sorted([f".fingerprint/serde-{theirs}/lib-serde", f"deps/libserde-{theirs}.rlib",
                           f"deps/libserde-{theirs}.rmeta", f"deps/serde-{theirs}.d", f"build/serde-{theirs}/output"])
        assert left == expected, left
        assert counts["workspace_units"] == 2 and counts["kept"] == 5, counts
        # A dangling link still occupies its own blocks. Sizing must never stat its target.
        link = profile / "deps" / "dangling"
        link.symlink_to("missing")
        hardlink = profile / "deps" / "hardlink"
        os.link(profile / f"deps/libserde-{theirs}.rlib", hardlink)
        expected_bytes = sum(entry.lstat().st_blocks for entry in profile.rglob("*") if entry != hardlink)
        assert allocated(profile) == (expected_bytes + profile.lstat().st_blocks) * 512

    def tree(root: Path, files: list) -> Path:
        for name in files:
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(name)
        return root

    with tempfile.TemporaryDirectory() as scratch:
        profile = tree(Path(scratch) / "per-package", [
            f"build/farcooler-store/{ours}/out/libfarcooler_store-{ours}.rlib",
            f"build/farcooler-store/{script}/fingerprint/run-build-script-build-script-build",
            f"build/serde/{theirs}/fingerprint/lib-serde", f"build/serde/{theirs}/out/libserde-{theirs}.rlib",
            "incremental/farcooler_store-1/s-x", "examples/show", "farcooler", ".cargo-build-lock",
        ])
        counts = strip_workspace(profile, {"farcooler-store"})
        left = sorted(str(p.relative_to(profile)) for p in profile.rglob("*") if p.is_file())
        assert left == [f"build/serde/{theirs}/fingerprint/lib-serde",
                        f"build/serde/{theirs}/out/libserde-{theirs}.rlib"], left
        assert counts["workspace_units"] == 2 and counts["kept"] == 1, counts
        unknown = {
            "neither": ["units/serde/lib-serde"],
            "a third way under build": [f"build/se/serde/{theirs}/out/x"],
            "both at once": [f".fingerprint/serde-{theirs}/lib-serde", f"build/serde/{theirs}/out/x"],
            "names it cannot match": [f"build/serde-1.0/{theirs}/out/x"],
        }
        for case, files in unknown.items():
            profile = tree(Path(scratch) / case, files)
            try:
                strip_workspace(profile, {"farcooler-store"})
            except SystemExit as error:
                assert "layout" in str(error) and str(profile) in str(error), error
            else:
                raise AssertionError(f"{case}: stripped a layout it cannot read")
    real_cargo_test()
    print("dependency-seed self-test passed")
    return 0


def real_cargo_test() -> None:
    """The pinned Cargo builds a workspace with one path crate on two vendored ones, the script seeds it,
    and a second checkout started from the seed compiles its own crate and reuses the vendored ones."""
    import tempfile
    pinned = (Path(__file__).resolve().parent.parent / "rust-toolchain").read_text().strip()
    with tempfile.TemporaryDirectory() as temporary:
        scratch = Path(temporary).resolve()

        def write(name: str, text: str) -> None:
            (scratch / name).parent.mkdir(parents=True, exist_ok=True)
            (scratch / name).write_text(text)

        def manifest(name: str, dependencies: str = "") -> str:
            return f'[package]\nname = "{name}"\nversion = "1.0.0"\nedition = "2021"\n[dependencies]\n{dependencies}'

        # A directory source stands in for crates.io: Cargo judges its crates fresh the same way.
        write("vendor/seed-base/Cargo.toml", manifest("seed-base"))
        write("vendor/seed-base/src/lib.rs", "pub fn base() -> u32 { 1 }\n")
        write("vendor/seed-base/build.rs", 'fn main() { println!("cargo::rerun-if-changed=build.rs"); }\n')
        write("vendor/seed-middle/Cargo.toml", manifest("seed-middle", 'seed-base = "1"\n'))
        write("vendor/seed-middle/src/lib.rs", "pub fn middle() -> u32 { seed_base::base() }\n")
        for name in ("seed-base", "seed-middle"):
            write(f"vendor/{name}/.cargo-checksum.json", '{"files":{}}')

        def source(checkout: str, answer: int) -> None:
            write(f"{checkout}/Cargo.toml", manifest("seed-app", 'seed-middle = "1"\n'))
            write(f"{checkout}/.cargo/config.toml", '[source.crates-io]\nreplace-with = "vendored"\n'
                  f'[source.vendored]\ndirectory = "{scratch}/vendor"\n[net]\noffline = true\n')
            write(f"{checkout}/build.rs", 'fn main() { println!("cargo::rerun-if-changed=build.rs"); }\n')
            write(f"{checkout}/src/lib.rs", f"pub fn answer() -> u32 {{ {answer} * seed_middle::middle() }}\n")
            write(f"{checkout}/src/main.rs", 'fn main() { println!("{}", seed_app::answer()); }\n')
            write(f"{checkout}/examples/show.rs", "fn main() {}\n")

        os.environ["RUSTUP_TOOLCHAIN"] = pinned
        source("first", 1)
        environment = cargo_environment(scratch / "unused")
        version = subprocess.run(["cargo", "--version"], cwd=scratch, env=environment, check=True,
                                 capture_output=True, text=True).stdout
        assert version.startswith(f"cargo {pinned} "), version
        subprocess.run(["cargo", "generate-lockfile"], cwd=scratch / "first", env=environment, check=True,
                       capture_output=True)
        seed = scratch / "seed"
        seeded = subprocess.run([sys.executable, str(Path(__file__).resolve())], cwd=scratch / "first",
                                env={**os.environ, "FARCOOLER_SEED": str(seed)}, capture_output=True, text=True)
        assert seeded.returncode == 0, seeded.stderr
        left = [str(p.relative_to(seed / "target" / "debug")) for p in (seed / "target" / "debug").rglob("*")]
        assert left and not [name for name in left if "seed_app" in name or "seed-app" in name], left

        # A second checkout with other source, dated before the seed: a unit of ours left in it would pass for
        # fresh and give the first checkout's answer. Copies keep their times, as the engine's clones do.
        source("second", 7)
        for path in (scratch / "second").rglob("*"):
            os.utime(path, (1_000_000_000, 1_000_000_000))
        shutil.copy(scratch / "first" / "Cargo.lock", scratch / "second" / "Cargo.lock")
        shutil.copytree(seed / "target", scratch / "scratch", symlinks=True)
        environment = cargo_environment(scratch / "scratch")
        built = subprocess.run(["cargo", "build", "--locked", "--message-format=json"], cwd=scratch / "second",
                               env=environment, capture_output=True, text=True)
        assert built.returncode == 0, built.stderr
        fresh = {}
        for message in map(json.loads, built.stdout.splitlines()):
            if message["reason"] == "compiler-artifact":
                name = Path(message["manifest_path"]).parent.name
                fresh.setdefault(name, set()).add(message["fresh"])
        assert fresh == {"seed-base": {True}, "seed-middle": {True}, "second": {False}}, fresh
        answer = subprocess.run([str(scratch / "scratch" / "debug" / "seed-app")], check=True,
                                capture_output=True, text=True).stdout
        assert answer == "7\n", answer


def main() -> int:
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    seed = Path(os.environ["FARCOOLER_SEED"])
    target = seed / "target"
    environment = cargo_environment(target)
    workspace = workspace_packages(environment)
    peak = 0
    for argv in BUILDS:
        subprocess.run(argv, env=environment, check=True)
        peak = max(peak, allocated(target))
        # Free test binaries and workspace incremental state before the next build.
        counts = strip_workspace(target / "debug", workspace)
    counts.update(built_bytes=peak, seed_bytes=allocated(target))
    for name in (target / "debug").iterdir():
        if name.name not in KEPT[layout(target / "debug")]:
            raise SystemExit(f"unexpected seed entry left behind: {name}")
    print(json.dumps(counts))
    return 0


if __name__ == "__main__":
    sys.exit(main())
