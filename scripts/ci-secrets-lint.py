#!/usr/bin/env python3
"""Every CI job that reads a secret runs in a protected environment (ov-1942).

The repository's secrets were all repo-level: any workflow on any pushed branch
could read them. The fix has two halves. This half is in the workflows: each
job that reads `secrets.*` names the GitHub environment its secrets live in,

    release  signing certificates, Apple, App Store, Play and Sparkle keys
    deploy   the Cloudflare token and account, and nothing else
    updates  the app update server's own Cloudflare token and account (ov-2106)
    update-signing  the app's temporary update key, and the token of the bucket
             its updates go in (ov-2159)

so the owner can move every secret into those environments, limit them to main
and release tags, and delete the repo-level copies (the other half, the
owner's, in reports/ov-1942/README.md). A job that read a secret without an
environment would break the day the repo-level copy goes, or, worse, keep
reading one somebody re-added at repo level.

What this lint refuses:

  * a job reading a secret with no `environment:`, or the wrong one: a job
    reading only Cloudflare secrets is `deploy`, any other secret `release`
  * a secret read outside a job (top-level `env:`), where no environment binds it
  * `pull_request_target` anywhere: it runs with the base repository's secrets
    on a fork's request
  * a workflow a push to a branch other than main starts (or one with no branch
    filter) reaching a secret, itself or through a workflow it calls
  * `secrets:` passed to a called workflow that reads none
  * the App Store's keys (APP_STORE_*, IOS_CERTIFICATE*) read by a workflow that
    anything but workflow_dispatch starts, or by a job that does not ask for
    main and for a run the owner started: only the owner sends the app to Apple
    (ov-2067). Such a run may be rerun by the owner or by this repository's own
    token, which is how ci-runner-retry.yml brings back a job that never got a
    machine (ov-2084); `github.actor` stays whoever started it
  * a job that reads a secret, or names one of those environments, using a
    cache: other jobs' code writes caches, so what signs or holds a key reads
    none (ov-2131). A job whose token can write a release or a package counts too
  * a job whose artifact such a job downloads, directly or through other jobs,
    using a cache (ov-2149): what it built is what gets signed or published.
    A cache of downloads is refused as well. Cargo doesn't check a restored
    .crate against the lockfile, and restoring any cache can write any file

`secrets.GITHUB_TOKEN` is the run's own token, not a stored secret, and is not
counted. Uses proto-lint.py's small workflow reader: no PyYAML, which this
repository's Macs lack.

    scripts/ci-secrets-lint.py              lint .github/workflows
    scripts/ci-secrets-lint.py --report     each workflow's triggers and reach
    scripts/ci-secrets-lint.py --self-test
"""
import importlib.util
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKFLOWS = ROOT / ".github/workflows"
spec = importlib.util.spec_from_file_location("proto_lint", ROOT / "scripts/proto-lint.py")
proto = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proto)

DEPLOY_SECRETS = {"CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"}
UPDATES_SECRETS = {"UPDATES_CLOUDFLARE_API_TOKEN", "UPDATES_CLOUDFLARE_ACCOUNT_ID"}
UPDATE_SIGNING_SECRETS = {"APP_UPDATE_KEY", "APP_UPDATE_R2_ACCOUNT_ID", "APP_UPDATE_R2_KEY_ID", "APP_UPDATE_R2_SECRET"}
ENVIRONMENTS = ("release", "deploy", "updates", "update-signing")
# Branch pushes that may reach a secret: main only. Its environments' branch
# policy lets nothing else in.
PROTECTED_BRANCHES = {"main"}

# Read only by a run the owner started, on main (ov-2067, ov-2106, ov-2159).
# GitHub reads a secret's name in any case, and `*` is the whole context.
BY_HAND = re.compile(r"APP_STORE_|IOS_CERTIFICATE|UPDATES_|APP_UPDATE_|\*", re.IGNORECASE)
OWNERS_RUN = ("github.ref == 'refs/heads/main' && github.actor == github.repository_owner && "
              "(github.triggering_actor == github.repository_owner || github.triggering_actor == 'github-actions[bot]')")
OWNER_ON_MAIN = re.compile(r"\$\{\{ " + re.escape(OWNERS_RUN) + r"( && [^|]*)? \}\}")

EXPRESSION = re.compile(r"\$\{\{(.*?)\}\}")
SECRET_NAME = re.compile(r"\bsecrets\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)|\bsecrets\s*\[\s*'([^']+)'\s*\]")
WHOLE_CONTEXT = re.compile(r"\bsecrets\b(?!\s*[.\[])")
# actions/cache and its restore, other people's cache actions, and setup-*'s `cache:`.
CACHE = re.compile(r"\buses:\s*['\"]?([\w./-]*cache[\w./-]*)@|(?:^|[{,])[ \t]*(cache):(?![ \t]*['\"]?(?:false)?['\"]?[ \t]*(?:$|[,}]))", re.MULTILINE | re.IGNORECASE)
# A job token that can publish without a stored secret, as release.yml's does.
PUBLISHING_TOKEN = re.compile(r"\b(?:contents|packages|pages|id-token|attestations):\s*['\"]?write\b|\bwrite-all\b")
ARTIFACT = re.compile(r"\buses:\s*['\"]?([\w./-]*(up|down)load-artifact[\w./-]*)@", re.IGNORECASE)
LOCAL_CALL = re.compile(r"^\./\.github/workflows/([^@\s]+)$")


def strip_comments(text):
    out = []
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        out.append(line.split(" #", 1)[0].rstrip())
    return "\n".join(out)


def secrets_read(text):
    """The stored secrets a piece of workflow text reads, by name; `*` for the
    whole context (`toJSON(secrets)`)."""
    names = set()
    for expression in EXPRESSION.findall(strip_comments(text)):
        for dotted, indexed in SECRET_NAME.findall(expression):
            names.add(dotted or indexed)
        if WHOLE_CONTEXT.search(expression):
            names.add("*")
    names.discard("GITHUB_TOKEN")
    return names


def wanted_environment(names):
    if names and names <= UPDATES_SECRETS:
        return "updates"
    if names and names <= UPDATE_SIGNING_SECRETS:
        return "update-signing"
    return "deploy" if names and names <= DEPLOY_SECRETS else "release"


def environment_of(job):
    """`environment: x` or `environment:` with `name: x` under it."""
    value = job.get("environment")
    if value is None:
        return None
    first, *rest = value.splitlines()
    if first.strip():
        return first.strip().strip("'\"")
    for line in rest:
        if line.startswith("name:"):
            return line[len("name:"):].strip().strip("'\"")
    return ""


def triggers(text):
    """The `on:` block as {event: {filter: [values]}}; filters only for push."""
    on, event, sub, in_on = {}, None, None, False
    for raw in strip_comments(text).splitlines():
        if not raw.strip():
            continue
        indent = len(raw) - len(raw.lstrip())
        line = raw.strip()
        if indent == 0:
            in_on = line.startswith("on:")
            value = line[3:].strip() if in_on else ""
            if in_on and value:
                for name in value.strip("[]").split(","):
                    if name.strip():
                        on[name.strip()] = {}
            continue
        if not in_on:
            continue
        if indent == 2:
            event, sub = line.split(":", 1)[0].strip(), None
            on.setdefault(event, {})
            if line.startswith("- "):
                event = line[2:].strip()
                on[event] = {}
        elif indent == 4 and event and ":" in line and not line.startswith("- "):
            sub, value = line.split(":", 1)
            value = value.strip()
            on[event][sub] = [v.strip().strip("'\"") for v in value.strip("[]").split(",") if v.strip()]
        elif event and sub and line.startswith("- "):
            on[event][sub].append(line[2:].strip().strip("'\""))
    return on


def branch_push(on):
    """Does a push to a branch other than main start this workflow?"""
    if "push" not in on:
        return False
    push = on["push"]
    if "branches-ignore" in push:
        return True
    if "branches" in push:
        return bool(set(push["branches"]) - PROTECTED_BRANCHES)
    # No branch filter: every branch, unless only tags are named.
    return "tags" not in push and "tags-ignore" not in push


def load(directory):
    return {path.name: path.read_text() for path in sorted(directory.glob("*.y*ml"))}


def reach(name, files, seen=None):
    """The secrets a workflow can read: its own jobs' and its callees'."""
    seen = seen if seen is not None else set()
    if name in seen or name not in files:
        return set()
    seen.add(name)
    found = secrets_read(files[name])
    for job in proto.workflow_jobs(files[name]).values():
        call = LOCAL_CALL.match(job.get("uses", ""))
        if call:
            found |= reach(call.group(1), files, seen)
    return found


def artifacts(steps):
    """The artifact names a job uploads, and those it downloads as (name, whether
    from any run). `*` stands for what this can't read, so a shape it doesn't
    know matches too much, never too little."""
    up, down = [], []
    for step in re.split(r"^(?=- )", steps, flags=re.MULTILINE):
        if re.search(r"\bgh\s+run\s+download\b", step):
            down.append(("*", True))
        used = ARTIFACT.search(step)
        if not used:
            continue
        action, inputs = used.group(1).lower(), re.split(r"^(?:- )?with:", step, maxsplit=1, flags=re.MULTILINE)
        given = dict(reversed(re.findall(r"^([\w-]+):[ \t]*(.*)$", inputs[1], re.MULTILINE))) if len(inputs) == 2 else {}
        name = given.get("name") or given.get("pattern")
        if name:
            name = re.sub(r"\$\{\{.*?\}\}", "*", name.strip("'\""))
        # Flow style, a block scalar, or a glob with more than `*` in it.
        if len(inputs) == 2 and inputs[1].split("\n", 1)[0].strip() or name and re.search(r"[^\w.*-]", name):
            name = "*"
        if action == "actions/upload-artifact":
            up.append(name or "artifact")
        elif action == "actions/download-artifact":
            down.append((name if name and "artifact-ids" not in given else "*", "run-id" in given or name == "*"))
        else:
            up.append("*")
            down.append(("*", True))
    return up, down


def overlap(a, b):
    """Can one name match both globs, where `*` is the only wildcard?"""
    if not a or not b:
        return not (a + b).strip("*")
    if a[0] == "*":
        return overlap(a[1:], b) or overlap(a, b[1:])
    if b[0] == "*":
        return overlap(b, a)
    return a[0] == b[0] and overlap(a[1:], b[1:])


def called(name, files, seen=None):
    """The workflow files one run of `name` is made of."""
    seen = seen if seen is not None else set()
    if name in files and name not in seen:
        seen.add(name)
        for job in proto.workflow_jobs(files[name]).values():
            call = LOCAL_CALL.match(job.get("uses", ""))
            if call:
                called(call.group(1), files, seen)
    return seen


def key_holders(files):
    """The (file, job) pairs that hold a key, or a token that can publish."""
    held = set()
    for name, text in files.items():
        for job_name, job in proto.workflow_jobs(text).items():
            body = "\n".join(f"{k}: {v}" for k, v in job.items())
            token = job.get("permissions", proto.top_level(text).get("permissions", ""))
            if "uses" not in job and (secrets_read(body) or environment_of(job) in ENVIRONMENTS
                                      or PUBLISHING_TOKEN.search(token)):
                held.add((name, job_name))
    return held


def feeders(files, held):
    """{(file, job): the job it hands an artifact to}, for every job whose
    artifact reaches one of `held`, through any number of jobs between."""
    handled = {(name, job_name): artifacts(job.get("steps", ""))
               for name, text in files.items() for job_name, job in proto.workflow_jobs(text).items()}
    runs = [called(name, files) for name in files]
    found, waiting = {}, sorted(held)
    while waiting:
        taker = waiting.pop()
        for wanted, any_run in handled[taker][1]:
            for giver, (up, _) in handled.items():
                if giver in found or giver in held or giver == taker:
                    continue
                if not any_run and not any({giver[0], taker[0]} <= run for run in runs):
                    continue
                if any(overlap(wanted, name) for name in up):
                    found[giver] = taker
                    waiting.append(giver)
    return found


def problems(files):
    out = []
    held = key_holders(files)
    fed = feeders(files, held)
    for name, text in files.items():
        if "pull_request_target" in strip_comments(text):
            out.append(f"{name}: pull_request_target runs a fork's request with this repository's secrets")
        jobs = proto.workflow_jobs(text)
        top = proto.top_level(text)
        for key, block in top.items():
            if key not in ("jobs", "on") and secrets_read(block):
                out.append(f"{name}: top-level `{key}:` reads {', '.join(sorted(secrets_read(block)))}; "
                           "read a secret in the job that needs it, under its environment")
        for job_name, job in jobs.items():
            body = "\n".join(f"{k}: {v}" for k, v in job.items())
            names = secrets_read(body)
            call = LOCAL_CALL.match(job.get("uses", ""))
            if "uses" in job and names:
                # A calling job can name no environment: the called job must.
                out.append(f"{name}: job `{job_name}` passes {', '.join(sorted(names))} by name; "
                           "pass none and read them in the called job, under its environment")
                continue
            if "secrets" in job:
                if not call:
                    out.append(f"{name}: job `{job_name}` passes secrets to a workflow outside this repository")
                elif not reach(call.group(1), files):
                    out.append(f"{name}: job `{job_name}` passes secrets to {call.group(1)}, which reads none")
            cache = CACHE.search(strip_comments(body))
            if cache and (name, job_name) in fed:
                taker = fed[name, job_name]
                out.append(f"{name}: job `{job_name}` reads a cache (`{cache.group(1) or 'cache:'}`), which another job's code "
                           f"could have written, and hands an artifact to `{taker[1]}` ({taker[0]}) on its way to being signed "
                           "or published; build it without a cache")
            if cache and (name, job_name) in held:
                out.append(f"{name}: job `{job_name}` holds a key and reads a cache (`{cache.group(1) or 'cache:'}`), "
                           "which another job's code could have written; build in a job without the key")
            if not names:
                continue
            want = wanted_environment(names)
            have = environment_of(job)
            listed = ", ".join(sorted(names))
            if any(BY_HAND.match(n) for n in names):
                if set(triggers(text)) != {"workflow_dispatch"}:
                    out.append(f"{name}: job `{job_name}` reads {listed}; only workflow_dispatch may start such a workflow")
                if not OWNER_ON_MAIN.fullmatch(job.get("if", "").strip()):
                    out.append(f"{name}: job `{job_name}` reads {listed}; its `if:` must ask for main and the repository's owner")
            if have is None:
                out.append(f"{name}: job `{job_name}` reads {listed} with no environment; "
                           f"add `environment: {want}`")
            elif have != want:
                out.append(f"{name}: job `{job_name}` reads {listed} in environment `{have}`; "
                           f"it belongs in `{want}`")
        if branch_push(triggers(text)) and reach(name, files):
            out.append(f"{name}: a push to a branch other than main starts it, and it reaches "
                       f"{', '.join(sorted(reach(name, files)))}")
    return out


def report(files):
    rows = []
    for name, text in files.items():
        on = triggers(text)
        described = []
        for event, filters in on.items():
            detail = "; ".join(f"{k} {', '.join(v)}" for k, v in filters.items()
                               if k in ("branches", "branches-ignore", "tags", "workflows"))
            described.append(f"{event} ({detail})" if detail else event)
        jobs = proto.workflow_jobs(text)
        bound = sorted({f"{j}→{environment_of(job)}" for j, job in jobs.items()
                        if secrets_read("\n".join(f"{k}: {v}" for k, v in job.items()))})
        calls = sorted({m.group(1) for job in jobs.values()
                        for m in [LOCAL_CALL.match(job.get("uses", ""))] if m})
        secrets = sorted(reach(name, files))
        rows.append((name, ", ".join(described), ", ".join(bound) or "-",
                     ", ".join(calls) or "-", ", ".join(secrets) or "nothing"))
    print("| Workflow | Triggers | Jobs → environment | Calls | Secrets it can reach |")
    print("|---|---|---|---|---|")
    for row in rows:
        print("| " + " | ".join(row) + " |")


def self_test():
    def check(files, expect):
        found = problems(files)
        assert len(found) == len(expect), (found, expect)
        for problem, fragment in zip(sorted(found), sorted(expect)):
            assert fragment in problem, (problem, fragment)

    job = ("on:\n  push:\n    branches: [main]\njobs:\n  ship:\n    runs-on: ubuntu-latest\n"
           "{env}    steps:\n      - run: x\n        env:\n          K: ${{{{ secrets.{secret} }}}}\n")
    # Bound and in the right environment: clean.
    check({"a.yml": job.format(env="    environment: deploy\n", secret="CLOUDFLARE_API_TOKEN")}, [])
    check({"a.yml": job.format(env="    environment:\n      name: release\n", secret="MACOS_CERTIFICATE")}, [])
    # Unbound, or in the wrong environment.
    check({"a.yml": job.format(env="", secret="CLOUDFLARE_API_TOKEN")}, ["add `environment: deploy`"])
    check({"a.yml": job.format(env="    environment: deploy\n", secret="CANARY_SPARKLE_KEY")},
          ["belongs in `release`"])
    check({"a.yml": job.format(env="    environment: release\n", secret="CLOUDFLARE_ACCOUNT_ID")},
          ["belongs in `deploy`"])
    # The App Store's keys: by hand, on main, by the owner.
    mine = ("on:\n  workflow_dispatch:\njobs:\n  ship:\n    if: ${{ " + OWNERS_RUN + " }}\n    environment: release\n    steps:\n"
            "      - run: x\n        env:\n          K: ${{ secrets.APP_STORE_KEY_P8 }}\n")
    check({"a.yml": mine}, [])
    check({"a.yml": mine.replace("') }}", "') && inputs.action == 'upload' }}")}, [])
    check({"a.yml": mine.replace("') }}", "') || true }}")}, ["must ask for main"])
    # A rerun by the token counts only on a run the owner started.
    check({"a.yml": mine.replace("github.actor == github.repository_owner && ", "")}, ["must ask for main"])
    check({"a.yml": mine.replace("github.actor == github.repository_owner", "github.actor != ''")}, ["must ask for main"])
    check({"a.yml": mine.replace("(github.triggering_actor == github.repository_owner || github.triggering_actor == 'github-actions[bot]')", "true")},
          ["must ask for main"])
    check({"a.yml": mine.replace("github.ref == 'refs/heads/main' && ", "")}, ["must ask for main"])
    check({"a.yml": mine.replace("github.ref == 'refs/heads/main' && ", "").replace("APP_STORE_KEY_P8", "app_store_key_p8")}, ["must ask for main"])
    # The app's update key: the same, in an environment of its own.
    update = mine.replace("APP_STORE_KEY_P8", "APP_UPDATE_KEY").replace("environment: release", "environment: update-signing")
    check({"a.yml": update}, [])
    check({"a.yml": update.replace("environment: update-signing", "environment: release")}, ["belongs in `update-signing`"])
    check({"a.yml": update.replace("github.ref == 'refs/heads/main' && ", "")}, ["must ask for main"])
    for event in ("schedule", "workflow_call", "workflow_run", "pull_request"):
        check({"a.yml": mine.replace("on:\n", f"on:\n  {event}:\n")}, ["only workflow_dispatch"])
    # A job that holds a key reads no cache; one that holds none may.
    held = job.format(env="    environment: release\n", secret="APPLE_ID")
    pin = "@0057852bfaa89a56745cba8c7296529d2fc39830 # v4\n"
    for step in ("uses: actions/cache" + pin, "uses: actions/cache/restore" + pin, "name: x\n        uses: Swatinem/rust-cache" + pin,
                 "uses: actions/setup-node" + pin + "        with:\n          cache: npm\n",
                 "uses: actions/setup-node" + pin + "        with: {node-version: 24, cache: npm}\n"):
        cached = held + "      - " + step
        check({"a.yml": cached}, ["reads a cache"])
        check({"a.yml": cached.replace("secrets.APPLE_ID", "github.sha")}, ["reads a cache"])
        check({"a.yml": cached.replace("secrets.APPLE_ID", "github.sha").replace("    environment: release\n", "")}, [])
    for off in ("        with:\n          cache: false\n", "        with: {cache: false, node-version: 24}\n"):
        check({"a.yml": held + "      - uses: actions/setup-go" + pin + off}, [])
    check({"a.yml": held + "      # uses: actions/cache@v4\n      - run: scripts/clear-cache.sh\n"}, [])
    # Nor does a job whose artifact one that holds a key downloads (ov-2149).
    up, down = "      - uses: actions/upload-artifact" + pin, "      - uses: actions/download-artifact" + pin
    cached = "    steps:\n      - uses: Swatinem/rust-cache" + pin
    signer = held.split("jobs:\n")[1]
    named = "        with:\n          {}: {}\n"
    build = "on: workflow_call\njobs:\n  build:\n" + cached + up + named.format("name", "bin-${{ matrix.arch }}")
    split = build + signer + down
    fed = ["job `build` reads a cache"]
    check({"a.yml": split + named.format("name", "bin-x86")}, fed)
    check({"a.yml": split + named.format("pattern", "'bin-*'")}, fed)
    check({"a.yml": split}, fed)
    check({"a.yml": split + "        with: {name: bin-x86}\n"}, fed)
    check({"a.yml": split + named.format("name", "docs")}, [])
    check({"a.yml": split.replace("      - uses: Swatinem/rust-cache" + pin, "") + named.format("name", "bin-x86")}, [])
    check({"a.yml": split.replace("Swatinem/rust-cache" + pin, "actions/cache" + pin + named.format("path", "~/.cargo/registry/cache"))
           + named.format("name", "bin-x86")}, fed)
    # An unnamed upload is called `artifact`; a step's own name isn't its artifact's.
    bare = split.replace(named.format("name", "bin-${{ matrix.arch }}"), "")
    check({"a.yml": bare + named.format("name", "artifact")}, fed)
    check({"a.yml": bare + named.format("name", "bin-x86")}, [])
    check({"a.yml": split.replace("- uses: actions/download", "- name: bin-x86\n        uses: actions/download") + named.format("name", "docs")}, [])
    # Through a job between them, and across a called workflow.
    between = "  pack:\n    steps:\n" + down + named.format("name", "bin-x86") + up + named.format("name", "packed")
    check({"a.yml": build + between + signer + down + named.format("name", "packed")}, ["hands an artifact to `pack`"])
    caller = "on: workflow_dispatch\njobs:\n  linux:\n    uses: ./.github/workflows/b.yml\n" + signer + down
    check({"a.yml": caller + named.format("pattern", "bin-*"), "b.yml": build}, fed)
    # Another run's artifact counts only when the download names a run, or can't be read.
    alone = "on: workflow_dispatch\njobs:\n" + signer + down + named.format("name", "bin-x86")
    check({"a.yml": alone, "b.yml": build}, [])
    check({"a.yml": alone + "          run-id: 7\n", "b.yml": build}, fed)
    check({"a.yml": alone.replace("actions/download-artifact", "someone/download-artifact"), "b.yml": build}, fed)
    check({"a.yml": held + "      - run: gh run download 7\n", "b.yml": build}, fed)
    # A token that can write a release publishes with no secret, whichever level grants it.
    token = "  publish:\n    permissions:\n      contents: write\n    steps:\n" + down
    check({"a.yml": build + token}, fed)
    check({"a.yml": build + token.replace("write", "read")}, [])
    check({"a.yml": "permissions:\n  contents: write\n" + build.replace("  build:\n", "  build:\n    permissions: {}\n")
           + token.replace("    permissions:\n      contents: write\n", "")}, fed)
    # Indexed and whole-context reads count; GITHUB_TOKEN and comments do not.
    check({"a.yml": job.format(env="", secret="X }} ${{ secrets['APPLE_ID']")}, ["APPLE_ID, X"])
    check({"a.yml": job.format(env="", secret="X }} ${{ toJSON(secrets)")},
          ["only workflow_dispatch", "must ask for main", "*, X"])
    check({"a.yml": job.format(env="", secret="GITHUB_TOKEN")}, [])
    check({"a.yml": "jobs:\n  a:\n    steps:\n      # ${{ secrets.APPLE_ID }}\n      - run: x\n"}, [])
    # A top-level env reading a secret has no environment to bind it.
    check({"a.yml": "on: workflow_dispatch\nenv:\n  K: ${{ secrets.APPLE_ID }}\njobs:\n  a:\n    runs-on: x\n"},
          ["top-level `env:`"])
    # pull_request_target, in either spelling.
    check({"a.yml": "on:\n  pull_request_target:\njobs:\n  a:\n    runs-on: x\n"}, ["pull_request_target"])
    check({"a.yml": "on: [push, pull_request_target]\njobs:\n  a:\n    runs-on: x\n"},
          ["pull_request_target"])
    # A branch push reaching a secret, directly or through a call; main alone is fine.
    branchy = job.format(env="    environment: deploy\n", secret="CLOUDFLARE_API_TOKEN")
    for on in ("on:\n  push:\n    branches: [main, 'landing/**']\n", "on:\n  push:\n",
               "on: push\n", "on:\n  push:\n    branches-ignore: [x]\n"):
        check({"a.yml": on + branchy.split("\n", 3)[3]}, ["a push to a branch other than main"])
    check({"a.yml": "on:\n  push:\n    tags: ['v*']\n" + branchy.split("\n", 3)[3]}, [])
    caller = ("on:\n  push:\n    branches: [feature]\njobs:\n  c:\n"
              "    uses: ./.github/workflows/b.yml\n")
    check({"a.yml": caller, "b.yml": "on: workflow_call\n" + branchy.split("\n", 3)[3]},
          ["a push to a branch other than main"])
    # Secrets passed to a callee that reads none, or out of the repository.
    passer = "on: workflow_dispatch\njobs:\n  c:\n    uses: {uses}\n    secrets: inherit\n"
    check({"a.yml": passer.format(uses="./.github/workflows/b.yml"),
           "b.yml": "on: workflow_call\njobs:\n  b:\n    runs-on: x\n"}, ["which reads none"])
    check({"a.yml": passer.format(uses="./.github/workflows/b.yml"),
           "b.yml": "on: workflow_call\n" + branchy.split("\n", 3)[3]}, [])
    check({"a.yml": passer.format(uses="org/repo/.github/workflows/b.yml@v1")}, ["outside this repository"])
    named = "on: workflow_dispatch\njobs:\n  c:\n    uses: ./.github/workflows/b.yml\n    secrets:\n      K: ${{ secrets.APPLE_ID }}\n"
    check({"a.yml": named, "b.yml": "on: workflow_call\n" + branchy.split("\n", 3)[3]}, ["passes APPLE_ID by name"])

    # The trigger reader, on the shapes this repository writes.
    on = triggers("on:\n  push:\n    branches: [main, 'landing/**']\n    paths:\n      - a\n"
                  "  workflow_run:\n    workflows: [CI]\n    branches: [main]\n  workflow_dispatch:\n")
    assert on == {"push": {"branches": ["main", "landing/**"], "paths": ["a"]},
                  "workflow_run": {"workflows": ["CI"], "branches": ["main"]},
                  "workflow_dispatch": {}}, on
    # And the repository itself.
    assert not problems(load(WORKFLOWS)), problems(load(WORKFLOWS))
    print("ci-secrets-lint self-test: ok")


def main(argv):
    if argv == ["--self-test"]:
        self_test()
        return 0
    if argv == ["--report"]:
        report(load(WORKFLOWS))
        return 0
    if argv:
        print(__doc__, file=sys.stderr)
        return 2
    found = problems(load(WORKFLOWS))
    for problem in found:
        print(problem, file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
