#!/usr/bin/env python3
"""Does any npm package we use have a known advisory, high or above? (ov-2157, from ov-1953 D-1)

    scripts/ci-npm-audit.py              the lists, then `npm audit` on every audited lockfile
    scripts/ci-npm-audit.py --lists      the lists only, no network
    scripts/ci-npm-audit.py --self-test

Every npm lockfile git tracks is in AUDITED or in NOT_AUDITED. One in neither
fails, so a new project can't be missed, and so does an entry with no file.

`npm audit` reads the lockfile and installs nothing. It runs on a copy of
package.json and package-lock.json in an empty folder, because an .npmrc beside
them can silence it: with `offline=true` it reports 0 vulnerabilities.
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# SHIPPED leaves out dev dependencies: advisories in the test and build tools of
# the relay, site and web client are known and not judged here (ov-1951).
# WHOLE counts every package, for a tree whose dev dependencies do the job.
SHIPPED = ["--omit=dev"]
WHOLE = ["--include=dev"]
AUDITED = {
    "services/relay/package-lock.json": SHIPPED,
    "services/site/package-lock.json": SHIPPED,
    "services/web/package-lock.json": SHIPPED,
    # Builds the app that is signed for TestFlight and app updates.
    "services/native/package-lock.json": WHOLE,
    # Only dev dependencies: --omit=dev would check nothing. The wrangler in each
    # of these two runs with a Cloudflare token.
    "services/updates/package-lock.json": WHOLE,
    "tools/ci-wrangler/package-lock.json": WHOLE,
}
# Each with the reason no advisory in it can reach a user, a secret or CI.
NOT_AUDITED = {
    "reports/ov-1483/spike/package-lock.json": "a finished experiment kept as evidence; nothing installs, builds or ships it",
}
# npm-shrinkwrap.json wins over package-lock.json when both are there, and npm
# doesn't read the others, so one of these can't be audited by the lists above.
OTHER_LOCKS = {"npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"}


def tracked(root):
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], check=True, capture_output=True, text=True).stdout
    return [path for path in out.split("\0") if path]


def list_problems(paths, audited, not_audited):
    """What the lists get wrong about the tracked `paths`."""
    problems = []
    locks = {p for p in paths if p.rsplit("/", 1)[-1] == "package-lock.json"}
    for path in sorted(locks - set(audited) - set(not_audited)):
        problems.append(f"{path}: in no list; add it to AUDITED in scripts/ci-npm-audit.py, or to NOT_AUDITED with the reason")
    for path in sorted((set(audited) | set(not_audited)) - locks):
        problems.append(f"{path}: listed in scripts/ci-npm-audit.py, but git tracks no such file")
    for path in sorted(set(audited) & set(not_audited)):
        problems.append(f"{path}: in both AUDITED and NOT_AUDITED")
    for path in sorted(p for p in paths if p.rsplit("/", 1)[-1] in OTHER_LOCKS):
        problems.append(f"{path}: this audit reads only package-lock.json; use that instead")
    return problems


def audit_command(scope):
    # The level and offline are said here, so the machine's npm settings can't change them.
    return ["npm", "audit", "--audit-level=high", "--offline=false", *scope]


def audit(root, lock, scope, run=subprocess.run):
    """Whether `npm audit` passes for one lockfile. An audit that can't be made fails."""
    source = (root / lock).parent
    with tempfile.TemporaryDirectory() as folder:
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(source / name, Path(folder) / name)
        return run(audit_command(scope), cwd=folder).returncode == 0


def self_test():
    a, b = "a/package-lock.json", "b/package-lock.json"
    assert list_problems([a, b, "a/package.json"], {a: WHOLE}, {b: "why"}) == []
    for paths, audited, skipped, want in (
        ([a, b], {a: WHOLE}, {}, f"{b}: in no list"),
        (["package-lock.json"], {}, {}, "package-lock.json: in no list"),
        ([], {a: WHOLE}, {}, f"{a}: listed"),
        ([], {}, {a: "why"}, f"{a}: listed"),
        ([a], {a: WHOLE}, {a: "why"}, f"{a}: in both"),
        ([a, "a/npm-shrinkwrap.json"], {a: WHOLE}, {}, "a/npm-shrinkwrap.json: this audit"),
        (["c/yarn.lock"], {}, {}, "c/yarn.lock: this audit"),
    ):
        found = list_problems(paths, audited, skipped)
        assert len(found) == 1 and found[0].startswith(want), (want, found)

    # A tree with nothing but dev dependencies must be audited whole.
    for lock, scope in AUDITED.items():
        if scope is SHIPPED:
            continue
        assert "--include=dev" in audit_command(scope) and "--omit=dev" not in audit_command(scope), lock
    for lock in ("services/native", "services/updates", "tools/ci-wrangler"):
        assert AUDITED[f"{lock}/package-lock.json"] is WHOLE, lock

    # npm sees the two files and no .npmrc, and only its exit code 0 passes.
    with tempfile.TemporaryDirectory() as folder:
        project = Path(folder) / "a"
        project.mkdir()
        for name in ("package.json", "package-lock.json"):
            (project / name).write_text(json.dumps({"name": name}))
        (project / ".npmrc").write_text("offline=true\n")
        for code in (0, 1):
            seen = []

            def fake(command, cwd):
                seen.append((command, sorted(p.name for p in Path(cwd).iterdir())))
                return subprocess.CompletedProcess(command, code)
            assert audit(Path(folder), a, WHOLE, fake) is (code == 0)
            assert seen == [(audit_command(WHOLE), ["package-lock.json", "package.json"])], seen
    print("ci-npm-audit self-test ok")


def main():
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if sys.argv[1:] not in ([], ["--lists"]):
        sys.exit(__doc__)
    problems = list_problems(tracked(ROOT), AUDITED, NOT_AUDITED)
    for problem in problems:
        print(f"::error::{problem}", flush=True)
    if not sys.argv[1:]:
        # Every lockfile, whatever failed before it, so one run names them all.
        for lock, scope in AUDITED.items():
            if not (ROOT / lock).is_file():
                continue  # already a problem above
            print(f"::group::npm audit {lock} ({'whole tree' if scope is WHOLE else 'what ships'})", flush=True)
            passed = audit(ROOT, lock, scope)
            print("::endgroup::", flush=True)
            if not passed:
                problems.append(lock)
                print(f"::error::{lock}: npm audit found an advisory of high or above, or could not run", flush=True)
    if problems:
        sys.exit(1)
    print(f"npm lockfiles: {len(AUDITED)} audited, {len(NOT_AUDITED)} left out with a reason, none unlisted")


if __name__ == "__main__":
    main()
