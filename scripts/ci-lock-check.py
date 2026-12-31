#!/usr/bin/env python3
"""Workflow hygiene for the release path (ov-1949, from ov-1927 H-2, M-2, L-2).

  1. Every external action is pinned by a full 40-hex commit SHA. A tag moves;
     a SHA does not. Local `./` reusable workflows are exempt.
  2. No `run:` script interpolates an input or event field with `${{ }}`. That
     text is pasted into the shell before it runs, so a value with a quote in
     it is code. Pass it through `env:` and read "$NAME".
  3. No step fetches a tool unlocked beside whatever else the job holds:
     `npx --yes`, `npx <pkg>@<version>`, or `npm install -g`. Tools come from a
     lockfile (`npm ci`), never from the registry's newest.

  4. A tree that is installed with scripts, or that ran tests, is never handed to
     a job that holds a secret: a job that tars `node_modules` must install it
     with `--ignore-scripts` and run nothing from the project; a job holding a
     Cloudflare token or signing key must not install anything. The tree a
     token-holding job executes comes from a job that only locks and installs.
  5. A step that holds a signing secret runs in a shell that drops the loader and
     startup-file variables and does not import functions (`bash -p`).

`--self-test` runs the rules against small bad and good workflows.
"""
import re
import sys
from pathlib import Path

import yaml

SHA = re.compile(r"^[0-9a-f]{40}$")
# What an attacker can type. steps/needs outputs and matrix values derive from
# the workflow's own files, but an output can carry an input, so those are held
# to the same rule when they are used in a script.
UNTRUSTED = re.compile(
    r"\$\{\{[^}]*\b(inputs\.|github\.event\.|github\.head_ref|steps\.[\w-]+\.outputs\.|needs\.[\w-]+\.outputs\.)[^}]*\}\}"
)
UNLOCKED = [
    (re.compile(r"\bnpx\s+(--yes|-y)\b"), "npx --yes fetches an unlocked package"),
    (re.compile(r"\bnpx\s+(?:--?\w[\w-]*\s+)*@?[\w./-]+@[\w^~.*-]+"), "npx <package>@<version> fetches an unlocked package"),
    (re.compile(r"\bnpm\s+(install|i)\s+(-g|--global)\s+(?!\S*@\d+\.\d+\.\d+\b)"), "npm install -g without an exact version fetches the newest"),
]


def check_doc(name, doc):
    problems = []
    jobs = (doc or {}).get("jobs") or {}
    problems += handoff_problems(name, jobs)
    for job_id, job in jobs.items():
        if not isinstance(job, dict):
            continue
        problems += tree_problems(name, job_id, job)
        uses = job.get("uses")
        if isinstance(uses, str):
            problems += pin_problem(name, job_id, uses)
        for i, step in enumerate(job.get("steps") or []):
            where = f"{name}: job {job_id}, step {i + 1}"
            if isinstance(step.get("uses"), str):
                problems += pin_problem(name, f"{job_id}, step {i + 1}", step["uses"])
            run = step.get("run")
            if isinstance(run, str):
                for m in UNTRUSTED.finditer(run):
                    problems.append(f"{where}: `{m.group(0)}` is interpolated into the shell; pass it through env:")
                for rx, why in UNLOCKED:
                    if rx.search(run):
                        problems.append(f"{where}: {why}")
    return problems


SECRET = re.compile(r"secrets\.((?:UPDATES_)?CLOUDFLARE_API_TOKEN|CANARY_SPARKLE_KEY|MACOS_CERTIFICATE\w*|APPLE_APP_PASSWORD)")
SIGNING = re.compile(r"secrets\.(CANARY_SPARKLE_KEY|MACOS_CERTIFICATE\w*|APPLE_APP_PASSWORD|IOS_CERTIFICATE\w*|APP_STORE_KEY_P8|APP_UPDATE_\w+)")
INSTALL = re.compile(r"\bnpm\s+(ci|install|i)\b|\bnpx\b|\byarn\b|\bpnpm\b")
SCRIPTY = re.compile(r"\bnpm\s+(test|run|exec)\b|\bnpx\b|\./build\.sh|\bcargo\b")


def shell_runs_problems(name, job_id, n, sh):
    """Run the step's shell string on a trivial script: bash takes long options
    only before single-letter ones, so a misordered string dies at once."""
    import os
    import shlex
    import subprocess
    import tempfile
    where = f"{name}: job {job_id}, step {n}"
    if "{0}" not in sh or not os.path.exists("/bin/bash") or not os.path.exists("/usr/bin/env"):
        return []
    with tempfile.TemporaryDirectory() as d:
        script = os.path.join(d, "t.sh")
        with open(script, "w") as f:
            f.write('echo "flags=$-"\nset -o | grep "^pipefail[[:space:]]*on" >/dev/null && echo pipefail=on\n')
        try:
            r = subprocess.run(shlex.split(sh.replace("{0}", script)), capture_output=True, text=True, timeout=20)
        except OSError as e:
            return [f"{where}: shell string does not run: {e}"]
    m = re.search(r"flags=(\S*)", r.stdout)
    if r.returncode != 0 or not m:
        return [f"{where}: shell string fails on a trivial script (rc {r.returncode}): {r.stderr.strip()[:200]}"]
    out = []
    for flag, why in (("e", "errexit"), ("p", "privileged")):
        if flag not in m.group(1):
            out.append(f"{where}: shell string runs without {why}")
    if "pipefail=on" not in r.stdout:
        out.append(f"{where}: shell string runs without pipefail")
    return out


def tree_problems(name, job_id, job):
    out = []
    steps = [s for s in (job.get("steps") or []) if isinstance(s, dict)]
    runs = [(s.get("run") or "") for s in steps]
    holds = (SECRET.search(str(job)) or SIGNING.search(str(job))) is not None
    if holds:
        for r in runs:
            if INSTALL.search(r):
                out.append(f"{name}: job {job_id} holds a secret and installs or fetches packages; install in a job without one and hand the tree over")
    tars = any(re.search(r"\btar\b[^\n]*node_modules", r) for r in runs)
    if tars:
        for r in runs:
            for line in r.splitlines():
                if re.search(r"\bnpm\s+(ci|install|i)\b", line) and "--ignore-scripts" not in line:
                    out.append(f"{name}: job {job_id} hands over node_modules but installs with scripts on")
            if SCRIPTY.search(r):
                out.append(f"{name}: job {job_id} hands over node_modules but also runs project code (`{SCRIPTY.search(r).group(0)}`)")
    for i, step in enumerate(steps):
        if SIGNING.search(str(step.get("env"))):
            sh = str(step.get("shell") or "")
            if not re.search(r"-u\s+BASH_ENV\b.*-u\s+LD_PRELOAD\b.*\bbash\s+(--[\w-]+\s+)*-p\b", sh):
                out.append(f"{name}: job {job_id}, step {i + 1}: a signing secret needs the scrubbed shell (env -u BASH_ENV -u LD_PRELOAD ... bash -p)")
            else:
                out.extend(shell_runs_problems(name, job_id, i + 1, sh))
    return out


ATOM = re.compile(r"github\.event_name\s*==\s*'\w+'|inputs\.\w+\s*[!=]=\s*''")


def handoff_problems(name, jobs):
    """A job holding a secret that downloads an artifact another job of this
    workflow uploads must not run in a case where the uploader is skipped: the
    uploader's `if:` must carry every event/input condition the downloader's
    does, and both must check out the same SHA."""
    out = []
    ups = {}
    for jid, job in jobs.items():
        for st in (job.get("steps") or []) if isinstance(job, dict) else []:
            if str(st.get("uses", "")).startswith("actions/upload-artifact@"):
                ups[str((st.get("with") or {}).get("name", ""))] = jid
    for jid, job in jobs.items():
        if not isinstance(job, dict) or not SECRET.search(str(job)):
            continue
        for st in job.get("steps") or []:
            w = st.get("with") or {}
            if not str(st.get("uses", "")).startswith("actions/download-artifact@") or w.get("run-id"):
                continue
            src = ups.get(str(w.get("name", "")))
            if src is None or src == jid:
                continue
            need = set(ATOM.findall(str(job.get("if", ""))))
            have = set(ATOM.findall(str(jobs[src].get("if", ""))))
            if need - have:
                out.append(f"{name}: job {jid} downloads from {src}, which is skipped when {sorted(need - have)} holds; give {src} the same `if:` conditions")
            out += upload_order_problems(name, src, jobs[src], str(w.get("name", "")), jid)
            a, b = (job.get("env") or {}).get("SHA"), (jobs[src].get("env") or {}).get("SHA")
            if a != b:
                out.append(f"{name}: job {jid} and {src} (which it downloads from) check out different SHA expressions: {a!r} vs {b!r}")
    return out


# An app built from npm's packages can only be handed over after they have run. These
# are the ones a job signs and never runs: (workflow, uploader, artifact, downloader).
# mac-sign.sh checks the Mac app and gives it to Apple's tools alone (ov-2264), as
# testflight.yml's `sign` does the iPhone's.
SIGNED_NOT_RUN = {("mac-app.yml", "build", "mac-app-unsigned", "sign")}

RUNS_CODE = re.compile(r"\bnpx\b|\bnpm\s+(test|run|exec|start)\b|\./build\.sh|\bcargo\b|\bmake\b|\byarn\b|\bpnpm\b")


def runs_project_code(step):
    """A step after which the workspace or $RUNNER_TEMP can't be trusted."""
    r = step.get("run")
    if not isinstance(r, str):
        return False
    for line in r.splitlines():
        if re.search(r"\bnpm\s+(ci|install|i)\b", line) and "--ignore-scripts" not in line:
            return True
    return RUNS_CODE.search(r) is not None


def upload_order_problems(name, src, job, art, downloader):
    """The artifact a secret-holding job downloads must be uploaded before any
    step of the uploader that runs scripts or project code, or that code can
    rewrite what is handed over."""
    if (name, src, art, downloader) in SIGNED_NOT_RUN:
        return []
    for st in job.get("steps") or []:
        if str(st.get("uses", "")).startswith("actions/upload-artifact@") and str((st.get("with") or {}).get("name", "")) == art:
            return []
        if runs_project_code(st):
            return [f"{name}: job {src} uploads {art!r} (downloaded by secret-holding {downloader}) after a step that runs scripts or project code; upload it first"]
    return []


def pin_problem(name, where, uses):
    if uses.startswith("./") or uses.startswith("docker://"):
        return []
    ref = uses.rpartition("@")[2] if "@" in uses else ""
    if not SHA.match(ref):
        return [f"{name}: {where}: `{uses}` is not pinned by a full commit SHA"]
    return []


def check_dir(root):
    problems = []
    for path in sorted(Path(root).glob("*.y*ml")):
        problems += check_doc(path.name, yaml.safe_load(path.read_text()))
    return problems


BAD = """
jobs:
  a:
    runs-on: x
    steps:
      - uses: actions/checkout@v4
      - run: echo "${{ inputs.confirm }}"
      - run: npx --yes wrangler@4 r2 object get x
      - run: npx wrangler@4 deploy
      - run: npm install -g thing
      - run: npm install -g thing@1.2.3
      - run: echo "${{ steps.pick.outputs.tag }}"
  b:
    uses: owner/repo/.github/workflows/w.yml@main
  c:
    runs-on: x
    steps:
      - run: npm ci
      - run: npm test
      - run: tar -cf n.tar node_modules
  d:
    runs-on: x
    steps:
      - run: npm ci --ignore-scripts
        env:
          T: ${{ secrets.CLOUDFLARE_API_TOKEN }}
      - run: ./sign.sh
        shell: env -u BASH_ENV bash {0}
        env:
          K: ${{ secrets.CANARY_SPARKLE_KEY }}
"""
GOOD = """
jobs:
  a:
    runs-on: x
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
      - run: echo "$CONFIRM"
        env:
          CONFIRM: ${{ inputs.confirm }}
      - run: npx tsc --noEmit
      - run: node tools/wrangler.js deploy
  b:
    uses: ./.github/workflows/w.yml
  c:
    runs-on: x
    steps:
      - run: npm ci --ignore-scripts
      - run: tar -cf n.tar node_modules
  d:
    runs-on: x
    steps:
      - run: ./sign.sh
        shell: /usr/bin/env -u BASH_ENV -u ENV -u LD_PRELOAD /bin/bash --noprofile --norc -p -eo pipefail {0}
        env:
          K: ${{ secrets.CANARY_SPARKLE_KEY }}
"""


HANDOFF_BAD = """
jobs:
  up:
    if: github.event_name == 'workflow_run'
    env: {SHA: "${{ github.sha }}"}
    steps:
      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
        with: {name: "nm-${{ github.run_id }}"}
  dep:
    needs: up
    if: github.event_name == 'workflow_run' || (github.event_name == 'workflow_dispatch' && inputs.ci_commit != '')
    env: {SHA: "${{ inputs.ci_commit || github.sha }}"}
    steps:
      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
        with: {name: "nm-${{ github.run_id }}"}
      - run: ./deploy
        env: {T: "${{ secrets.CLOUDFLARE_API_TOKEN }}"}
"""


LATE_BAD = """
jobs:
  up:
    steps:
      - run: npm ci
      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02
        with: {name: h}
  dep:
    needs: up
    steps:
      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093
        with: {name: h}
      - run: ./deploy
        env: {T: "${{ secrets.CLOUDFLARE_API_TOKEN }}"}
"""


def self_test():
    late = check_doc("late", yaml.safe_load(LATE_BAD))
    assert len(late) == 1 and "after a step" in late[0], late
    # The exception is of one artifact between two jobs, and nothing wider.
    app = LATE_BAD.replace("name: h", "name: mac-app-unsigned").replace("  up:", "  build:").replace("needs: up", "needs: build").replace("  dep:", "  sign:")
    assert check_doc("mac-app.yml", yaml.safe_load(app)) == [], app
    for file, text in (("other.yml", app), ("mac-app.yml", app.replace("  sign:", "  dep:")), ("mac-app.yml", app.replace("mac-app-unsigned", "h"))):
        assert len(check_doc(file, yaml.safe_load(text))) == 1, text
    early = LATE_BAD.replace("      - run: npm ci\n", "").replace("with: {name: h}\n  dep", "with: {name: h}\n      - run: npm ci\n  dep", 1)
    assert check_doc("early", yaml.safe_load(early)) == [], check_doc("early", yaml.safe_load(early))
    hb = check_doc("hb", yaml.safe_load(HANDOFF_BAD))
    assert len(hb) == 2, hb
    fixed = HANDOFF_BAD.replace("if: github.event_name == 'workflow_run'\n    env: {SHA: \"${{ github.sha }}\"}", "if: github.event_name == 'workflow_run' || (github.event_name == 'workflow_dispatch' && inputs.ci_commit != '')\n    env: {SHA: \"${{ inputs.ci_commit || github.sha }}\"}")
    assert check_doc("hf", yaml.safe_load(fixed)) == [], check_doc("hf", yaml.safe_load(fixed))
    bad = check_doc("bad", yaml.safe_load(BAD))
    assert len(bad) == 8 + 4, bad
    assert check_doc("good", yaml.safe_load(GOOD)) == [], check_doc("good", yaml.safe_load(GOOD))
    # The app's update key (ov-2159): no package, and the scrubbed shell.
    update = yaml.safe_load(BAD.replace("CLOUDFLARE_API_TOKEN", "APP_UPDATE_KEY").replace("CANARY_SPARKLE_KEY", "APP_UPDATE_KEY"))
    found = check_doc("update", {"jobs": {"d": update["jobs"]["d"]}})
    assert len(found) == 3 and "installs or fetches packages" in found[0] and all("scrubbed shell" in f for f in found[1:]), found
    swapped = GOOD.replace("--noprofile --norc -p -eo", "-p --noprofile --norc -eo")
    sw = check_doc("swapped", yaml.safe_load(swapped))
    assert len(sw) == 1 and "fails on a trivial script" in sw[0], sw
    print("ci-lock-check self-test ok")


def main():
    if "--self-test" in sys.argv:
        return self_test()
    root = Path(__file__).resolve().parent.parent / ".github" / "workflows"
    problems = check_dir(root)
    for p in problems:
        print(p, file=sys.stderr)
    if problems:
        print(f"{len(problems)} problem(s)", file=sys.stderr)
        sys.exit(1)
    print("workflows: every action pinned by SHA; no interpolated inputs; no unlocked tools")


if __name__ == "__main__":
    main()
