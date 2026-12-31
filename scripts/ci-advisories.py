#!/usr/bin/env python3
"""Do the packages we lock have an advisory? (ov-2157, ov-2281)

    scripts/ci-advisories.py --push        CI: fails only for a package this change added or updated
    scripts/ci-advisories.py --scheduled   advisories.yml: fails for any, and keeps one GitHub issue of them
    scripts/ci-advisories.py --lists       the npm lockfile lists only, no network
    scripts/ci-advisories.py --self-test

A new advisory on a version already locked turns nothing of a push red (ov-2281,
the owner's choice on Dec 30, knowing that goes for a serious one on something
shipped too). It is warned about in the run, and advisories.yml files it in the
issue labeled `dependency-advisory`, for the manager's watcher to read.

"Added or updated" means a (lockfile, package, version) that the base commit,
BASE (the last green main commit, from ci-changes.py), didn't lock. For npm, an
advisory counts at high and above. For Cargo, `cargo deny check advisories`
judges every kind it denies, at any severity, as it did before. A yanked crate
is not an advisory and fails wherever it is, as before.

Exit 0: passed. 1: an advisory (or a yanked crate) that fails. 2: the audit
could not run, or with no base could not tell what is new. 2 is never a pass.

Every npm lockfile git tracks is in AUDITED or in NOT_AUDITED. One in neither
fails, so a new project can't be missed, and so does an entry with no file.
`npm audit` reads the lockfile and installs nothing. It runs on a copy of
package.json and package-lock.json in an empty folder, because an .npmrc beside
them can silence it: with `offline=true` it reports 0 vulnerabilities.

SHIPS OR TOOL. npm's lockfile marks dev dependencies. The app's lockfile doesn't
mark the build tools that Expo and React Native list as ordinary dependencies,
so in it a package reached only through APP_TOOLS is a development tool. Cargo:
a crate reached from our crates by normal dependencies ships.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# SHIPPED leaves out dev dependencies: advisories in the test and build tools of
# the relay, site and web client are known and not judged here (ov-1951).
# WHOLE counts every package, for a tree whose dev dependencies do the job.
SHIPPED = ["--omit=dev"]
WHOLE = ["--include=dev"]
APP = "services/native/package-lock.json"
AUDITED = {
    "services/relay/package-lock.json": SHIPPED,
    "services/site/package-lock.json": SHIPPED,
    "services/web/package-lock.json": SHIPPED,
    # Builds the app that is signed for TestFlight and app updates.
    APP: WHOLE,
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
# Packages of the app's tree that run on the builder's machine, and what only
# they pull in. "a>b" cuts one edge. A package missing here reads as shipping.
APP_TOOLS = {
    "@expo/cli", "@expo/config", "@expo/config-plugins", "@expo/fingerprint", "@expo/metro-config",
    "@expo/prebuild-config", "@react-native/codegen", "@react-native/community-cli-plugin",
    "@react-native/dev-middleware", "babel-preset-expo", "metro", "metro-config", "react-devtools-core",
    "react-native>ws",  # its Node-side ws; the app uses the platform's WebSocket
}
# Cargo's workspaces, each with its own lockfile.
CARGO = {"Cargo.lock": "Cargo.toml", "crates/web/Cargo.lock": "crates/web/Cargo.toml"}
LABEL = "dependency-advisory"
PREAMBLE = ("Advisories on versions our lock files hold on main. None of these advisories stops a landing; "
            "a yanked crate does.")
SHORT = "Part of the audit could not run, so this may be short."


class CouldNotRun(Exception):
    pass


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def tracked(root):
    out = git(root, "ls-files", "-z")
    out.check_returncode()
    return [path for path in out.stdout.split("\0") if path]


def list_problems(paths, audited, not_audited):
    """What the lists get wrong about the tracked `paths`."""
    problems = []
    locks = {p for p in paths if p.rsplit("/", 1)[-1] == "package-lock.json"}
    for path in sorted(locks - set(audited) - set(not_audited)):
        problems.append(f"{path}: in no list; add it to AUDITED in scripts/ci-advisories.py, or to NOT_AUDITED with the reason")
    for path in sorted((set(audited) | set(not_audited)) - locks):
        problems.append(f"{path}: listed in scripts/ci-advisories.py, but git tracks no such file")
    for path in sorted(set(audited) & set(not_audited)):
        problems.append(f"{path}: in both AUDITED and NOT_AUDITED")
    for path in sorted(p for p in paths if p.rsplit("/", 1)[-1] in OTHER_LOCKS):
        problems.append(f"{path}: this audit reads only package-lock.json; use that instead")
    return problems


# ---------------------------------------------------------------- npm


def audit_command(scope):
    # The level and offline are said here, so the machine's npm settings can't change them.
    return ["npm", "audit", "--json", "--audit-level=high", "--offline=false", *scope]


def version_key(text):
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?", text)
    if not match:
        raise ValueError(text)
    pre = match[4]
    ids = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre.split(".")) if pre else ()
    return (int(match[1]), int(match[2]), int(match[3]), 0 if pre else 1, ids)


def satisfies(version, wanted):
    """Whether `version` is in npm's advisory range. Anything unreadable is in it.

    The range is the advisory publisher's text, so only bounds with all three
    numbers are read. semver's `<=1.2` takes in 1.2.5, and `1.0.0 - 1.4.0` is
    one range rather than three bounds: both count as unreadable.
    """
    try:
        have = version_key(version)
        for alternative in wanted.split("||"):
            parts = re.findall(r"(<=|>=|<|>|=)?\s*([^\s<>=]+)", alternative)
            if not parts:
                return True
            # Read every bound before comparing any: all() would stop short of the "-".
            bounds = [(op, None if text == "*" else version_key(text)) for op, text in parts]
            if all(bound is None or {"<": have < bound, "<=": have <= bound, ">": have > bound,
                                     ">=": have >= bound}.get(op, have == bound) for op, bound in bounds):
                return True
        return False
    except ValueError:
        return True


def package_name(path, entry):
    return entry.get("name") or path.rsplit("node_modules/", 1)[-1]


def locked_npm(lock, judged):
    """{(name, version)} of the lockfile's packages that `judged` counts."""
    return {(package_name(path, entry), entry["version"]) for path, entry in lock.get("packages", {}).items()
            if path and "version" in entry and judged(entry)}


def judged_by(scope):
    return (lambda entry: not entry.get("dev")) if scope is SHIPPED else (lambda entry: True)


def app_paths(lock):
    """The paths in the app's tree reached without going through a build tool."""
    packages = lock.get("packages", {})

    def resolve(start, name):
        while True:
            path = f"{start}/node_modules/{name}" if start else f"node_modules/{name}"
            if path in packages:
                return path
            if not start:
                return None
            start = start.rsplit("/node_modules/", 1)[0] if "/node_modules/" in start else ""

    seen, todo = set(), [""]
    while todo:
        at = todo.pop()
        entry = packages.get(at, {})
        parent = package_name(at, entry) if at else ""
        for field in ("dependencies", "optionalDependencies", "peerDependencies"):
            for name in entry.get(field, {}):
                found = resolve(at, name)
                if found and found not in seen and name not in APP_TOOLS and f"{parent}>{name}" not in APP_TOOLS:
                    seen.add(found)
                    todo.append(found)
    return seen


def npm_findings(path, lock, report):
    """The advisories, high and above, on packages of one lockfile that its scope judges."""
    packages, judged = lock.get("packages", {}), judged_by(AUDITED[path])
    shipped = app_paths(lock) if path == APP else None
    found, high = {}, 0
    for entry in report["vulnerabilities"].values():
        advisories = [v for v in entry["via"] if isinstance(v, dict) and v.get("severity") in ("high", "critical")]
        if not advisories:
            continue
        high += 1
        for node in entry["nodes"]:
            locked = packages.get(node)
            if not locked or "version" not in locked:
                raise CouldNotRun(f"{path}: npm named {node!r}, which the lockfile doesn't hold")
            if not judged(locked):
                continue
            name, version = package_name(node, locked), locked["version"]
            ships = not locked.get("dev") and (shipped is None or node in shipped)
            # npm says this version is vulnerable. If nothing but its own advisories
            # says why and we read none as covering it, we read a range wrongly.
            if all(isinstance(v, dict) for v in entry["via"]) and not any(
                    satisfies(version, v.get("range", "*")) for v in entry["via"]):
                raise CouldNotRun(f"{path}: npm named {name}@{version}, which no advisory range it gave takes in")
            for advisory in advisories:
                if not satisfies(version, advisory.get("range", "*")):
                    continue
                key = (name, version, advisory.get("url", ""))
                old = found.get(key)
                found[key] = {"lock": path, "name": name, "version": version, "severity": advisory["severity"],
                              "id": advisory.get("url", "").rsplit("/", 1)[-1], "url": advisory.get("url", ""),
                              "title": advisory.get("title", ""), "kind": "advisory",
                              "ships": ships or bool(old and old["ships"])}
    counts = report["metadata"]["vulnerabilities"]
    if not high and counts.get("high", 0) + counts.get("critical", 0):
        raise CouldNotRun(f"{path}: npm counted a high advisory and named none; its report has changed shape")
    return list(found.values())


def npm_audit(root, path, scope, run=subprocess.run):
    """npm's report on one lockfile. Raises CouldNotRun for anything but a report."""
    source = (root / path).parent
    with tempfile.TemporaryDirectory() as folder:
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(source / name, Path(folder) / name)
        try:
            out = run(audit_command(scope), cwd=folder, capture_output=True, text=True, timeout=300)
            report = json.loads(out.stdout)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            raise CouldNotRun(f"{path}: npm audit gave no report ({error})") from None
    if out.returncode not in (0, 1) or not isinstance(report, dict) or not isinstance(report.get("vulnerabilities"), dict) \
            or "error" in report or "vulnerabilities" not in report.get("metadata", {}):
        why = report.get("message") if isinstance(report, dict) else ""
        raise CouldNotRun(f"{path}: npm audit could not run ({why or 'exit ' + str(out.returncode)})")
    return report


# ---------------------------------------------------------------- cargo


def locked_cargo(text):
    return {(p["name"], p["version"]) for p in tomllib.loads(text).get("package", [])}


def shipped_crates(metadata):
    """{(name, version)} reached from the workspace's own crates by normal dependencies."""
    nodes = {n["id"]: n for n in metadata["resolve"]["nodes"]}
    seen = set(metadata["workspace_members"])
    todo = list(seen)
    while todo:
        for dep in nodes[todo.pop()]["deps"]:
            if dep["pkg"] not in seen and any(k.get("kind") is None for k in dep["dep_kinds"]):
                seen.add(dep["pkg"])
                todo.append(dep["pkg"])
    return {(p["name"], p["version"]) for p in metadata["packages"] if p["id"] in seen}


def cargo_report(path, output, code):
    """The findings in `cargo deny --format json check advisories`'s stderr."""
    found, errors, summary = [], [], None
    for line in output.splitlines():
        try:
            message = json.loads(line)
            kind, fields = message["type"], message["fields"]
        except (ValueError, KeyError, TypeError):
            continue
        if kind == "summary":
            summary = fields.get("advisories")
        elif kind == "log" and fields.get("level") == "ERROR":
            errors.append(fields.get("message", ""))
        elif kind == "diagnostic":
            what = fields.get("code")
            if what == "index-failure":
                errors.append(fields.get("message", "the crates.io index could not be read"))
            elif fields.get("severity") == "error":
                try:
                    crate = fields["graphs"][0]["Krate"]
                    advisory = fields.get("advisory") or {}
                    found.append({"lock": path, "name": crate["name"], "version": crate["version"], "severity": what,
                                  "id": advisory.get("id", what), "title": advisory.get("title") or fields.get("message", ""),
                                  "url": f"https://rustsec.org/advisories/{advisory['id']}" if advisory.get("id") else "",
                                  "kind": "yanked" if what == "yanked" else "advisory", "ships": True})
                except (KeyError, IndexError, TypeError):
                    errors.append(fields.get("message", "an error naming no crate"))
    # A run that finished says so, and its exit code agrees with what it listed.
    if errors or summary is None or (code == 0) != (not found) or (summary.get("errors", 0) > 0) != bool(found):
        why = errors[0].splitlines()[0] if errors and errors[0] else f"exit {code}, no finished report"
        raise CouldNotRun(f"{path}: cargo deny could not run ({why[:300]})")
    return found


def cargo_findings(root, path, run=subprocess.run):
    manifest = str(root / CARGO[path])
    try:
        out = run(["cargo", "deny", "--manifest-path", manifest, "--config", str(root / "deny.toml"), "--workspace",
                   "--format", "json", "check", "advisories"], capture_output=True, text=True, timeout=600)
        found = cargo_report(path, out.stderr, out.returncode)
        if found:
            meta = run(["cargo", "metadata", "--format-version", "1", "--manifest-path", manifest],
                       capture_output=True, text=True, timeout=600, cwd=root)
            shipped = shipped_crates(json.loads(meta.stdout))
            for finding in found:
                finding["ships"] = (finding["name"], finding["version"]) in shipped
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        raise CouldNotRun(f"{path}: cargo could not run ({error})") from None
    return found


# ---------------------------------------------------------------- what is new


def at_base(root, base, path):
    """The file at `base`, or None when `base` has no such file."""
    if git(root, "cat-file", "-e", f"{base}:{path}").returncode != 0:
        return None
    out = git(root, "show", f"{base}:{path}")
    if out.returncode != 0:
        raise CouldNotRun(f"{path}: could not read it at {base[:9]}")
    return out.stdout


def audit_all(root, run=subprocess.run):
    """(findings, why each audit that couldn't run). Every lockfile, whatever failed before it."""
    findings, broken = [], []
    for path, scope in AUDITED.items():
        if not (root / path).is_file():
            continue  # list_problems names it
        try:
            lock = json.loads((root / path).read_text())
            findings += npm_findings(path, lock, npm_audit(root, path, scope, run))
        except CouldNotRun as error:
            broken.append(str(error))
        except (ValueError, KeyError, TypeError) as error:
            broken.append(f"{path}: could not read the audit ({error!r})")
    for path in CARGO:
        if not (root / path).is_file():
            continue
        try:
            findings += cargo_findings(root, path, run)
        except CouldNotRun as error:
            broken.append(str(error))
    return findings, broken


def split_new(root, base, findings):
    """(new, old, why the rest can't be told apart). `new` is on a version `base` didn't lock."""
    if not findings:
        return [], [], []
    if not base or git(root, "cat-file", "-e", f"{base}^{{commit}}").returncode != 0:
        return [], findings, ["no green base commit to compare with, so these can't be told apart from new ones"]
    before, new, old = {}, [], []
    for finding in findings:
        path = finding["lock"]
        if path not in before:
            text = at_base(root, base, path)
            if text is None:
                before[path] = set()
            elif path in CARGO:
                before[path] = locked_cargo(text)
            else:
                before[path] = locked_npm(json.loads(text), judged_by(AUDITED[path]))
        known = (finding["name"], finding["version"]) in before[path]
        (old if known else new).append(finding)
    return new, old, []


def line(finding):
    where = "ships in the app" if finding["ships"] else "development tool"
    link = f" {finding['url']}" if finding["url"] else ""
    return (f"`{finding['name']}@{finding['version']}` in `{finding['lock']}` ({where}), "
            f"{finding['severity']}: {finding['id']} {finding['title']}{link}")


def say(level, title, text):
    print(f"::{level} title={title}::{text.replace('`', '')}", flush=True)


def summarize(sections):
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if target:
        with open(target, "a") as out:
            for title, lines in sections:
                if lines:
                    out.write(f"## {title}\n\n" + "".join(f"- {text}\n" for text in lines) + "\n")


def push(root, base, run=subprocess.run):
    findings, broken = audit_all(root, run)
    yanked = [f for f in findings if f["kind"] == "yanked"]
    new, old, unknown = split_new(root, base, [f for f in findings if f["kind"] != "yanked"])
    for finding in new:
        say("error", "Added or updated to a version with an advisory", line(finding))
    for finding in yanked:
        say("error", "Yanked crate", line(finding))
    for finding in old:
        say("warning", "Advisory on a version already locked", line(finding))
    for why in broken + unknown:
        say("error", "Advisory audit could not run", why)
    summarize([("Added or updated by this change", [line(f) for f in new]), ("Yanked", [line(f) for f in yanked]),
               ("Already locked before this change (not failing)" if not unknown else "Locked, age unknown",
                [line(f) for f in old]),
               ("Could not run", broken + unknown)])
    if new or yanked:
        return 1
    if broken or unknown:
        return 2
    print(f"advisories: nothing added or updated has one ({len(old)} on versions already locked)")
    return 0


# ---------------------------------------------------------------- the scheduled run


def gh(*args):
    out = subprocess.run(["gh", *args], capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"gh {' '.join(args[:2])}: {out.stderr.strip()[:300]}")
    return out.stdout


def issue_steps(repo, findings, complete, issue, run_url):
    """The gh calls that keep the one issue true. `issue` is {number, body} or None."""
    entries = sorted({f"- {line(f)}" for f in findings})
    if issue is None:
        if not entries:
            return []
        body = "\n".join([PREAMBLE, "",
                          *entries, "", "" if complete else SHORT,
                          f"Last changed by {run_url}"])
        return [("label", "create", LABEL, "-R", repo, "--color", "D93F0B", "--force",
                 "--description", "A locked package has an advisory"),
                ("issue", "create", "-R", repo, "--label", LABEL, "--title",
                 f"Dependency advisories: {len(entries)} on main", "--body", body)]
    number, old = str(issue["number"]), issue["body"].splitlines()
    had = [e for e in old if e.startswith("- ")]
    fresh = [e for e in entries if e not in had]
    told = [("issue", "comment", number, "-R", repo, "--body", "\n".join(["New:", "", *fresh]))] if fresh else []
    if not complete:
        if not fresh:
            return []
        # What couldn't be audited is neither fixed nor removed. The new ones go
        # into the body, so the next run doesn't comment them again.
        entries = sorted({*had, *entries})
    elif not entries:
        return [("issue", "close", number, "-R", repo, "--comment", f"None left: {run_url}")]
    elif not fresh and entries == sorted(had) and SHORT not in old:
        return []
    body = "\n".join([PREAMBLE, "",
                      *entries, "", *([] if complete else [SHORT]), f"Last changed by {run_url}"])
    return [("issue", "edit", number, "-R", repo, "--title", f"Dependency advisories: {len(entries)} on main",
             "--body", body), *told]


def scheduled(root, run=subprocess.run, call=gh):
    findings, broken = audit_all(root, run)
    for finding in findings:
        say("error", "Advisory", line(finding))
    for why in broken:
        say("error", "Advisory audit could not run", why)
    summarize([("Advisories", [line(f) for f in findings]), ("Could not run", broken)])
    repo = os.environ["GITHUB_REPOSITORY"]
    url = f"https://github.com/{repo}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
    open_issues = json.loads(call("issue", "list", "-R", repo, "--label", LABEL, "--state", "open",
                                  "--json", "number,body"))
    for step in issue_steps(repo, findings, not broken, open_issues[0] if open_issues else None, url):
        call(*step)
    return 1 if findings else 2 if broken else 0


# ---------------------------------------------------------------- self-test


def self_test_lists():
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


def fake_npm(packages):
    """A report as npm writes it: ws below 8.0.1 is high, and `parent` depends on it."""
    nodes = [p for p, e in packages.items() if p.endswith("node_modules/ws") and satisfies(e["version"], "<8.0.1")]
    vulnerabilities = {} if not nodes else {
        "ws": {"name": "ws", "severity": "high", "nodes": nodes, "via": [
            {"severity": "high", "range": "<8.0.1", "title": "bad", "url": "https://github.com/advisories/GHSA-x"}]},
        "parent": {"name": "parent", "severity": "high", "nodes": ["node_modules/parent"], "via": ["ws"]}}
    return {"vulnerabilities": vulnerabilities, "metadata": {"vulnerabilities": {"high": len(vulnerabilities), "critical": 0}}}


def fake_deny(versions, bad="1.0.0", code="vulnerability"):
    """`cargo deny`'s stderr for a lockfile holding crate `c` at `versions`."""
    hits = [v for v in versions if v == bad]
    lines = [{"type": "diagnostic", "fields": {
        "code": code, "severity": "error", "message": "bad", "graphs": [{"Krate": {"name": "c", "version": v}}],
        "advisory": {"id": "RUSTSEC-1", "title": "bad"} if code != "yanked" else None}} for v in hits]
    lines.append({"type": "summary", "fields": {"advisories": {"errors": len(hits)}}})
    return "\n".join(json.dumps(x) for x in lines), 1 if hits else 0


def self_test_rule():
    """The push rule, on a scratch repository with stand-ins for npm and cargo."""
    web, out_of = "services/web/package-lock.json", "Cargo.lock"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        def ok(*args):
            result = git(root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args)
            assert result.returncode == 0, result.stderr
            return result.stdout.strip()

        def write(ws=None, dev=False, crate=None):
            """ws: {path: version}."""
            packages = {"": {"dependencies": {"parent": "1"}}, "node_modules/parent": {"version": "1.0.0"}}
            for path, version in (ws or {}).items():
                packages[path] = {"version": version, **({"dev": True} if dev else {})}
            (root / "services/web").mkdir(parents=True, exist_ok=True)
            (root / web).write_text(json.dumps({"packages": packages}))
            (root / "services/web/package.json").write_text("{}")
            (root / out_of).write_text(f'[[package]]\nname = "c"\nversion = "{crate or "2.0.0"}"\n')

        def commit(**kwargs):
            write(**kwargs)
            ok("add", "-A")
            ok("commit", "-qm", "x", "--allow-empty")
            return ok("rev-parse", "HEAD")

        ok("init", "-q", "-b", "main")
        deny_code = ["vulnerability"]

        def run(command, cwd=None, **kwargs):
            if command[0] == "npm":
                assert sorted(p.name for p in Path(cwd).iterdir()) == ["package-lock.json", "package.json"]
                report = fake_npm(json.loads((Path(cwd) / "package-lock.json").read_text())["packages"])
                return subprocess.CompletedProcess(command, int(bool(report["vulnerabilities"])), json.dumps(report), "")
            if command[1] == "deny":
                stderr, code = fake_deny([v for _, v in locked_cargo((root / out_of).read_text())], code=deny_code[0])
                return subprocess.CompletedProcess(command, code, "", stderr)
            members = [{"id": "me", "name": "me", "version": "0"}, {"id": "c", "name": "c", "version": "1.0.0"}]
            meta = {"packages": members, "workspace_members": ["me"], "resolve": {"nodes": [
                {"id": "me", "deps": [{"pkg": "c", "dep_kinds": [{"kind": "dev"}]}]}, {"id": "c", "deps": []}]}}
            return subprocess.CompletedProcess(command, 0, json.dumps(meta), "")

        def judged(base, **head):
            write(**head)
            return push(root, base, run)

        here = {"node_modules/ws": "8.0.0"}
        clean = commit(ws={"node_modules/ws": "8.0.1"})
        assert judged(clean, ws={"node_modules/ws": "8.0.1"}) == 0
        # Added: a package that wasn't there, and a second copy of one that was.
        assert judged(clean, ws={"node_modules/ws": "8.0.1", "node_modules/x/node_modules/ws": "8.0.0"}) == 1
        none = commit()
        assert judged(none, ws=here) == 1, "added bad version"
        assert judged(clean, ws=here) == 1, "updated to bad version"
        old = commit(ws=here)
        assert judged(old, ws=here) == 0, "unchanged bad version"
        assert judged(old, ws={"node_modules/y/node_modules/ws": "8.0.0"}) == 0, "the same version, moved"
        assert judged(old, ws={"node_modules/ws": "7.0.0"}) == 1, "one bad version to another"
        # What a shipped-only tree doesn't judge stays unjudged, and is new once it ships.
        assert judged(none, ws=here, dev=True) == 0
        dev_only = commit(ws=here, dev=True)
        assert judged(dev_only, ws=here) == 1
        # No base: not called new, and not passed either.
        assert judged("", ws=here) == 2
        assert judged("1" * 40, ws=here) == 2
        assert judged("", ws={"node_modules/ws": "8.0.1"}) == 0
        # Cargo: the same rule, and a yanked crate fails wherever it is.
        fine, bad = commit(crate="0.9.0"), None
        assert judged(fine, crate="1.0.0") == 1, "cargo: updated to bad version"
        bad = commit(crate="1.0.0")
        assert judged(bad, crate="1.0.0") == 0, "cargo: unchanged bad version"
        (root / out_of).write_text("version = 4\n")
        ok("add", "-A")
        ok("commit", "-qm", "empty")
        assert judged(ok("rev-parse", "HEAD"), crate="1.0.0") == 1, "cargo: added bad version"
        deny_code[0] = "yanked"
        assert judged(bad, crate="1.0.0") == 1
        deny_code[0] = "vulnerability"
        write(crate="1.0.0")
        assert cargo_findings(root, out_of, run)[0]["ships"] is False

        # An audit that couldn't run is 2, and hides nothing that was found.
        unreachable = json.dumps({"message": "request failed, reason: ECONNREFUSED", "error": {}})

        def no_npm(command, **kwargs):
            if command[0] == "npm":
                return subprocess.CompletedProcess(command, 1, unreachable, "")
            return run(command, **kwargs)

        def no_cargo(command, **kwargs):
            if command[:2] == ["cargo", "deny"]:
                log = {"type": "log", "fields": {"level": "ERROR", "message": "failed to fetch advisory database"}}
                return subprocess.CompletedProcess(command, 1, "", json.dumps(log))
            return run(command, **kwargs)

        write(ws={"node_modules/ws": "8.0.1"})
        assert push(root, clean, no_npm) == 2 and push(root, clean, no_cargo) == 2, "audit unreachable"
        write(ws=here)
        assert push(root, old, no_cargo) == 2
        assert push(root, clean, no_cargo) == 1
        for output, code in (("", 0), ("", 1), (fake_deny([])[0], 1)):
            try:
                cargo_report(out_of, output, code)
                raise AssertionError(("passed", output, code))
            except CouldNotRun:
                pass

        # The scheduled run fails on an old one too, and says which kind of failure.
        calls = []

        def call(*args):
            calls.append(args[:2])
            return "[]"

        os.environ.setdefault("GITHUB_REPOSITORY", "o/r")
        assert scheduled(root, run, call) == 1 and ("issue", "create") in calls
        write(ws={"node_modules/ws": "8.0.1"})
        assert scheduled(root, run, call) == 0
        assert scheduled(root, no_npm, call) == 2


def self_test_app_and_issue():
    lock = {"packages": {
        "": {"dependencies": {"expo": "1", "react-native": "1"}},
        "node_modules/expo": {"version": "1", "dependencies": {"@expo/cli": "1", "lib": "1"}},
        "node_modules/@expo/cli": {"version": "1", "dependencies": {"ws": "8"}},
        "node_modules/react-native": {"version": "1", "dependencies": {"ws": "7"}},
        "node_modules/react-native/node_modules/ws": {"version": "7.0.0"},
        "node_modules/ws": {"version": "8.0.0"},
        "node_modules/lib": {"version": "1.0.0"}}}
    assert app_paths(lock) == {"node_modules/expo", "node_modules/react-native", "node_modules/lib"}
    found = npm_findings(APP, lock, fake_npm(lock["packages"]))
    assert {(f["version"], f["ships"]) for f in found} == {("8.0.0", False), ("7.0.0", False)}, found
    assert line(found[0]).count("development tool") == 1
    assert satisfies("7.5.15", ">=7.0.0 <7.5.16") and not satisfies("7.5.16", ">=7.0.0 <7.5.16")
    assert satisfies("8.0.0", "<1.0.0 || >=8.0.0 <8.23.4") and satisfies("1.0.0-rc.1", "<1.0.0") and satisfies("odd", "<1")
    # Ranges semver reads wider than their text: partial bounds and hyphens.
    for version, wanted in (("1.2.5", "<=1.2"), ("1.2.5", "1.2"), ("1.2.5", "=1"), ("1.2.0", "1.0.0 - 1.4.0"),
                            ("1.2.5", "<1.0.0 || <=1.2")):
        assert satisfies(version, wanted), (version, wanted)

    def named(version, *via):
        held = {"packages": {"node_modules/ws": {"version": version}}}
        report = {"vulnerabilities": {"ws": {"nodes": ["node_modules/ws"], "via": list(via)}},
                  "metadata": {"vulnerabilities": {"high": 1, "critical": 0}}}
        return npm_findings("services/web/package-lock.json", held, report)

    high = {"severity": "high", "range": "<=1.2", "url": "u/GHSA-y"}
    assert [f["version"] for f in named("1.2.5", high)] == ["1.2.5"]
    # Named by a lower advisory, or through another package: nothing high to report.
    assert named("2.0.0", dict(high, range="<1.0.0"), dict(high, severity="low", range=">=2.0.0")) == []
    assert named("2.0.0", dict(high, range="<1.0.0"), "other") == []
    try:
        named("2.0.0", dict(high, range="<1.0.0"))
        raise AssertionError("a node npm named was skipped")
    except CouldNotRun:
        pass

    one = dict(found[0], version="1")
    two = dict(found[0], version="2")
    body = "intro\n\n- " + line(one)
    have = {"number": 4, "body": body}
    verbs = lambda steps: [s[1] for s in steps]
    assert verbs(issue_steps("o/r", [one], True, None, "u")) == ["create", "create"]
    assert issue_steps("o/r", [], True, None, "u") == [] and issue_steps("o/r", [one], True, have, "u") == []
    assert verbs(issue_steps("o/r", [one, two], True, have, "u")) == ["edit", "comment"]
    assert verbs(issue_steps("o/r", [], True, have, "u")) == ["close"]
    assert issue_steps("o/r", [], False, have, "u") == []
    # One audit stays broken: a new one is said once, and nothing is dropped.
    steps = issue_steps("o/r", [two], False, have, "u")
    assert verbs(steps) == ["edit", "comment"]
    grown = {"number": 4, "body": steps[0][-1]}
    assert line(one) in grown["body"] and line(two) in grown["body"]
    assert issue_steps("o/r", [two], False, grown, "u") == []
    assert verbs(issue_steps("o/r", [one, two], True, grown, "u")) == ["edit"]


def self_test():
    self_test_lists()
    self_test_app_and_issue()
    saved = os.environ.pop("GITHUB_STEP_SUMMARY", None)
    out, sys.stdout = sys.stdout, open(os.devnull, "w")  # its ::error:: lines are not this run's
    try:
        self_test_rule()
    finally:
        sys.stdout.close()
        sys.stdout = out
        if saved:
            os.environ["GITHUB_STEP_SUMMARY"] = saved
    print("ci-advisories self-test ok")


def main():
    args = sys.argv[1:]
    if args == ["--self-test"]:
        return self_test()
    if args not in (["--lists"], ["--push"], ["--scheduled"]):
        sys.exit(__doc__)
    problems = list_problems(tracked(ROOT), AUDITED, NOT_AUDITED)
    for problem in problems:
        say("error", "Unlisted lockfile", problem)
    code = 0
    if args == ["--push"]:
        code = push(ROOT, os.environ.get("BASE", "").strip())
    elif args == ["--scheduled"]:
        code = scheduled(ROOT)
    elif not problems:
        print(f"npm lockfiles: {len(AUDITED)} audited, {len(NOT_AUDITED)} left out with a reason, none unlisted")
    sys.exit(1 if problems else code)


if __name__ == "__main__":
    main()
