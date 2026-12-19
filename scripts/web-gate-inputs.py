#!/usr/bin/env python3
"""Refuse a web check the local gate would run but can't feed (ov-1625).

CI builds the wasm module (WEB_WASM_DIR) and dist/ with a Linux toolchain the
local gate doesn't have. A new browser check that needs either one ran for the
first time at landing, after review, and failed there (ov-1600, ov-1621). This
reads lane-gate's own web plan, with and without the browser walks, and reads
each script a running step starts. It builds nothing, so it is one of the
pre-review checks.

    scripts/web-gate-inputs.py
    scripts/web-gate-inputs.py --self-test

A check passes when the plan builds what it reads before it runs, or when the
plan leaves it to CI: its name in lane-gate's WEB_LINUX_ONLY, or another skip
the plan prints with its reason.
"""

import argparse
import importlib.util
import pathlib
import re
import sys
import tempfile

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import landing_reach  # noqa: E402

# One changed path that runs the browser walks, and one that reaches the web job without them.
VARIANTS = (("with the browser walks", "services/web/x"), ("without the browser walks", "services/relay/x"))
# A script, and the stage a journey's walk runs (services/web/test/browser/journey.mjs).
SCRIPT = re.compile(r"(?<![\w/.-])((?:test|scripts)/[\w/.-]+\.mjs)(?: ([a-z]+)\b)?")
NEEDS = {
    "wasm": re.compile(r"""process\.env(?:\.WEB_WASM_DIR\b|\[['"]WEB_WASM_DIR['"]\])|\{[^{}]*\bWEB_WASM_DIR\b[^{}]*\}\s*=\s*process\.env\b"""),
    # A path under dist, or 'dist' itself as the default a script resolves and hands on (ov-1642).
    "dist": re.compile(r"""\b(?:join|resolve)\(dist,|\$\{dist\}/|(?:\?\?|:|\bresolve\()\s*['"]dist['"]"""),
}
IMPORT = re.compile(r"""\bfrom '(\./[\w-]+\.mjs)'""")
# services/web/build.sh, which writes dist/; crates/web/build.sh builds only the module.
DIST_BUILD = re.compile(r"(?<![\w/.])\./build\.sh --channel ")


def needs(source):
    """What a check's script reads that only a build writes."""
    return {need for need, pattern in NEEDS.items() if pattern.search(source)}


def check_needs(path, stage):
    """What a check reads: of a walk's stage, what its parts and the .mjs files they import read."""
    source = path.read_text()
    found, seen = needs(source), set()
    queue = [path.parent / part for part in landing_reach.stage_parts(source, stage)]
    while queue:
        file = queue.pop().resolve()
        if file in seen or not file.is_file():
            continue
        seen.add(file)
        text = file.read_text()
        found |= needs(text)
        queue += [file.parent / name for name in IMPORT.findall(text)]
    return found


def plan_problems(steps, root):
    """(script, what it lacks) for each running step, in the plan's order."""
    modules, dist = set(), False
    for step in steps:
        if step.skip:
            continue
        if "test-module.sh" in step.run:
            modules.add(step.env.get("MODULE_DIR"))
        for name, stage in SCRIPT.findall(step.run):
            path = root / (step.cwd or ".") / name
            if not path.is_file():
                continue
            need = check_needs(path, stage)
            # Only the step's env: counts: lane-gate builds a module for those directories and no others.
            if "wasm" in need and step.env.get("WEB_WASM_DIR") not in modules - {None}:
                yield name, ("reads WEB_WASM_DIR, and nothing in the local gate builds one for it; "
                             "hand it WEB_WASM_DIR in the step's env: in ci.yml")
            if "dist" in need and not dist:
                yield name, "reads a built dist/, and nothing in the local gate builds one before it; move it after the dist build"
        dist = dist or bool(DIST_BUILD.search(step.run))


def problems(ci_text, root, lane):
    """One line for each check the local gate would run without what it reads."""
    policy = lane.load_module("landing_policy", ROOT / "scripts/landing_policy.py")
    ctx = lane.make_ctx(ROOT, pathlib.Path(tempfile.gettempdir()) / "web-gate-inputs", "HEAD")
    found = []
    for variant, changed in VARIANTS:
        plan = {"wire": [], "web": lane.steps_for("web", {"ci": ci_text}, ctx)}
        policy.workflow_checks(plan, [changed], lane.Step)
        found += [f"{name} ({variant}) {why}, or leave it to CI by name in WEB_LINUX_ONLY (scripts/lane-gate.py)"
                  for name, why in plan_problems(plan["web"], root)]
    return found


def load_lane(root):
    sys.path.insert(0, str(root / "scripts"))
    spec = importlib.util.spec_from_file_location("lane_gate", root / "scripts/lane-gate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def self_test():
    lane = load_lane(ROOT)
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    after = "        run: node test/browser/walk-chat.mjs page\n"
    assert ci.count(after) == 1, "the fixture's anchor step left ci.yml"
    wasm = "const dir = process.env.WEB_WASM_DIR\n"
    dist = "const built = readFileSync(join(dist, 'version.json'), 'utf8')\n"
    plain = "console.log('needs nothing')\n"
    handed = "        env:\n          WEB_WASM_DIR: ${{ runner.temp }}/wasm-canary\n"
    failures = []
    # The tree's own findings are the scan's to report, not a self-test failure.
    standing = set(problems(ci, ROOT, lane))

    def run(label, source, wanted, extra="", command="node test/browser/self-test-fixture.mjs", part=""):
        with tempfile.TemporaryDirectory() as t:
            root = pathlib.Path(t)
            browser = root / "services/web/test/browser"
            browser.mkdir(parents=True)
            # The real scripts ci.yml runs, and the fixture beside them.
            for real in (ROOT / "services/web/test/browser").glob("*.mjs"):
                (browser / real.name).write_text(real.read_text())
            (browser / "self-test-fixture.mjs").write_text(source)
            (browser / "planted-part.mjs").write_text(part)
            planted = ci.replace(after, f"{after}      - run: {command}\n{extra}")
            got = [line for line in problems(planted, root, lane) if line not in standing]
        named = [line for line in got if "self-test-fixture.mjs" in line]
        found = [(variant, any(variant in line and needle in line for line in named))
                 for variant, needle in wanted]
        if len(named) != len(wanted) or len(got) != len(named) or not all(ok for _, ok in found):
            failures.append(f"{label}: wanted {wanted}, got {got}")

    walks, no_walks = (name for name, _path in VARIANTS)
    run("a check reading WEB_WASM_DIR that isn't handed it", wasm,
        [(walks, "WEB_WASM_DIR"), (no_walks, "WEB_WASM_DIR")])
    run("... and one handed it, which the gate builds first", wasm, [], handed)
    run("a directory set inside the command, which nothing builds", wasm,
        [(walks, "WEB_WASM_DIR"), (no_walks, "WEB_WASM_DIR")],
        command='WEB_WASM_DIR="$RUNNER_TEMP/elsewhere" node test/browser/self-test-fixture.mjs')
    run("... or taking it out of process.env by name", "const { HOME, WEB_WASM_DIR: dir } = process.env\n",
        [(walks, "WEB_WASM_DIR"), (no_walks, "WEB_WASM_DIR")])
    run("a check resolving a file under dist/", "readFileSync(resolve(dist, 'version.json'))\n", [(no_walks, "dist/")])
    run("... or spelling it in a template", "readFileSync(`${dist}/version.json`)\n", [(no_walks, "dist/")])
    # With the walks, their canary build has written dist/ before this step.
    run("a check reading dist/ where no walk builds it", dist, [(no_walks, "dist/")])
    # The local core's walk only hands the directory to farcooler web, and slipped past (ov-1642).
    run("... or defaulting a flag to it and handing it on", "const dist = resolve(flag('--dist') ?? 'dist')\n", [(no_walks, "dist/")])
    run("... or resolving it outright", "serve(resolve('dist'))\n", [(no_walks, "dist/")])
    run("... or choosing it when no flag is given", "const dist = resolve(at >= 0 ? args[at + 1] : 'dist')\n", [(no_walks, "dist/")])
    run("a walk whose stage has a part that reads it", "await journey({\n  page: ['./planted-part.mjs'],\n}, part => import(part))\n",
        [(walks, "WEB_WASM_DIR"), (no_walks, "WEB_WASM_DIR")], command="node test/browser/self-test-fixture.mjs page", part=wasm)
    run("... and one that reads it in another stage", "await journey({\n  page: ['./none-part.mjs'],\n  other: ['./planted-part.mjs'],\n})\n",
        [], command="node test/browser/self-test-fixture.mjs page", part=wasm)
    run("a check that needs neither", plain, [])
    # Left to CI by name: the same dist reader, listed in WEB_LINUX_ONLY.
    kept = lane.WEB_LINUX_ONLY
    lane.WEB_LINUX_ONLY = re.compile(kept.pattern + r"|self-test-fixture\.mjs")
    try:
        run("a check left to CI by name", dist, [])
    finally:
        lane.WEB_LINUX_ONLY = kept
    # Reading nothing would pass every plan: the real readers must be seen.
    for walk, stage, need in (("walk-ticket", "page", "wasm"), ("walk-device", "dist", "dist"), ("walk-ticket", "runner", "dist")):
        seen = check_needs(ROOT / f"services/web/test/browser/{walk}.mjs", stage)
        if need not in seen:
            failures.append(f"{walk} {stage} was not seen to need {need}: {seen}")
    for line in failures:
        print(f"FAIL: {line}")
    print("web-gate-inputs self-test: " + ("FAILED" if failures else "ok"))
    return 1 if failures else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--self-test", action="store_true")
    if ap.parse_args().self_test:
        return self_test()
    found = problems((ROOT / ".github/workflows/ci.yml").read_text(), ROOT, load_lane(ROOT))
    for line in found:
        print(f"web-gate-inputs: {line}")
    if not found:
        print("web-gate-inputs: ok")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
