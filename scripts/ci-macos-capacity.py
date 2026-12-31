#!/usr/bin/env python3
"""Check the repository's four landing / one background Mac reservation (ov-1190).

Short Ubuntu-only workflows stay out of the background queue (ov-1644). They
hold no Mac, and are left out of the 20-job total: beyond it GitHub makes a job
wait for a hosted runner, which is shorter than waiting behind a Mac build.

Uses the same small workflow reader as the wire lint; no third-party modules.
All repository triggers are conservatively allowed to overlap one landing;
path filters and deployment variables never reduce the reservation.
Enumerates dependency antichains, including matrix widths, rather than assuming
all named jobs overlap. This is a capacity proof, not a hosted queue benchmark.
"""
import importlib.util
import itertools
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("proto_lint", ROOT / "scripts/proto-lint.py")
proto = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proto)
# What a push to main starts: CI, and the Mac lane beside it (ov-1723).
MACOS = "macos.yml"
LANDING = ("ci.yml", MACOS)
GROUP = "group: background-macos\ncancel-in-progress: false\nqueue: max"
RECORDER = "canary-baseline.yml"
# Canary builds beside CI (ov-1663): its Mac build, canary-mac.yml, holds the
# background lock as one place in the queue, and gives it up without taking a Mac
# when a newer green commit has its own Canary run (ov-2084);
# its Linux builds run outside it, for the same reason as the LINUX workflows
# below: a hosted runner that has to wait is shorter than waiting behind a Mac.
# They stay out of the 20-job total, and may not grow past the two archives.
CANARY = "canary.yml"
CANARY_LINUX_MAX = 2
CANARY_MAC = "canary-mac.yml"
MAC_TURN = "run: ./scripts/canary-gate.py --mac-turn"
# The publish-mac job's opening lines, for the self-test below: unique in
# canary.yml because of the darwin tool it fetches.
PUBLISH_MAC_HEAD = (
    "      group: {{group}}\n      cancel-in-progress: false\n      queue: max\n    steps:\n"
    "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n        with:\n          ref: ${{{{ needs.plan.outputs.sha }}}}\n          fetch-depth: 0\n"
    "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version-file: .nvmrc\n"
    "      - name: Fetch the locked wrangler\n        uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4\n        with:\n          name: ci-wrangler-darwin-arm64"
).replace("{{group}}", "{group}")

RETRY_CONTROLLERS = ("ci-runner-retry.yml", "ci-runner-retry-recover.yml")
RETRY_GROUP = "group: ci-runner-retry\ncancel-in-progress: false\nqueue: max"
# Ubuntu-only workflows outside the background queue, with the concurrency
# block each must declare ("" for none).
LINUX = {
    "advisories.yml": "group: advisories\ncancel-in-progress: false",
    # The Android app to Play, by hand, in a queue of its own (ov-2266).
    "android-play.yml": "group: android-play\ncancel-in-progress: false",
    "claude-prices.yml": "group: claude-prices\ncancel-in-progress: false",
    "openai-prices.yml": "group: openai-prices\ncancel-in-progress: false",
    "site-analytics.yml": "group: site-analytics\ncancel-in-progress: false",
    # Cancels Native runs a newer one replaces, so it can't wait in their queue (ov-2059).
    "native-supersede.yml": "group: native-supersede\ncancel-in-progress: false",
    "doc-comments.yml": "",
    "relay.yml": "group: relay-${{ inputs.environment || 'canary' }}\ncancel-in-progress: false\nqueue: max",
    "site.yml": "group: site\ncancel-in-progress: false\nqueue: max",
    # The owner's deploy of the app's update server, by hand (ov-2106).
    "updates.yml": "group: updates\ncancel-in-progress: false",
    # The owner's signed update of the app, by hand (ov-2159). A new run replaces one waiting for approval.
    "native-update.yml": "group: native-update\ncancel-in-progress: true",
    "web.yml": "",
    # The web client's timings, judged on main and nightly, never in a landing (ov-1773).
    "perf.yml": "group: perf-${{ github.ref }}\ncancel-in-progress: false",
}
SOAK = "macos-rust-soak.yml"
# The test-refactor proof (ov-1844): Ubuntu shards on a builder's request,
# never a Mac, outside background-macos. Two run at once (ov-1864), admitted by
# the workflow's queue job, and narrow enough that both, and the one queued run
# waiting in that job, fit beside a landing in the 20 jobs.
PROOF = "test-proof.yml"
PROOF_SLOTS = 2
PROOF_GROUP = ("group: test-proof-${{ github.event.head_commit.message || inputs.head || 'nightly' }}\n"
               "cancel-in-progress: true")
PROOF_QUEUE = "group: test-proof-queue\ncancel-in-progress: false\nqueue: max"
# The owner's upload to TestFlight (ov-2067): its Mac jobs, one after the other,
# take the fifth Mac, which nothing else here uses. A queue is first in, first
# out, with no way to put one job ahead, so in background-macos an upload waited
# behind every Canary, Native and Nightly job already there (ov-2084). It counts
# in the Macs, and stays out of the 20-job total: it runs one job at a time, by
# hand, and beyond 20 a job waits minutes for a runner, not hours for a queue.
TESTFLIGHT = "testflight.yml"
TESTFLIGHT_GROUP = "group: testflight-macos\ncancel-in-progress: false\nqueue: max"
# The owner's signed Mac app (ov-2264): the same shape, in a queue of its own. It
# takes TestFlight's Mac rather than a sixth: its first job stops while an upload
# is running. An upload started after it can still make six for a while, and then
# GitHub decides which job waits. Both are the owner's, by hand.
MACAPP = "mac-app.yml"
MACAPP_GROUP = "group: mac-app-macos\ncancel-in-progress: false\nqueue: max"
MACAPP_YIELD = 'select(.status != "completed" and .displayTitle == "TestFlight upload")'
BY_HAND = {TESTFLIGHT: TESTFLIGHT_GROUP, MACAPP: MACAPP_GROUP}
SOAK_GROUP = "group: macos-rust-soak\ncancel-in-progress: false\nqueue: max"


def peak(jobs, weights):
    """Largest weighted set whose jobs do not depend on each other."""
    ancestors = {}
    def visit(job, stack=()):
        if job in stack:
            raise ValueError(f"dependency cycle at {job}")
        if job not in ancestors:
            direct = proto.needs_of(jobs[job].get("needs"))
            ancestors[job] = direct | set().union(*(visit(n, (*stack, job)) for n in direct))
        return ancestors[job]
    for job in jobs:
        visit(job)
    names = [n for n in jobs if weights[n]]
    # Maximum-weight independent set of the comparability graph. Branch on
    # each job and discard its relatives; this avoids enumerating all subsets.
    conflicts = {n: {m for m in names if m != n and
                    (m in ancestors[n] or n in ancestors[m])} for n in names}
    def search(remaining):
        if not remaining:
            return 0
        n = max(remaining, key=lambda item: len(conflicts[item] & remaining))
        rest = remaining - {n}
        return max(search(rest), weights[n] + search(rest - conflicts[n]))
    return search(set(names))



def widths(keys, texts):
    """Runnable total/Mac matrix width for the checked-in workflow shapes."""
    if "uses" in keys:
        name = keys["uses"].removeprefix("./.github/workflows/")
        if keys["uses"] != "./.github/workflows/" + name or name not in texts:
            raise ValueError("unmodelled reusable workflow: " + keys["uses"])
        jobs = proto.workflow_jobs(texts[name])
        expanded = {job: widths(value, texts) for job, value in jobs.items()}
        return tuple(peak(jobs, {job: value[i] for job, value in expanded.items()})
                     for i in (0, 1))
    strategy = keys.get("strategy", "").strip()
    if strategy == "fail-fast: false\nmatrix:\nchannel: ${{ fromJSON(needs.plan.outputs.channels) }}":
        # Site's plan emits two channels on push, one on dispatch/call. Refuse
        # changes to that producer until this upper bound is reviewed.
        if "channels='[\"canary\",\"production\"]'" not in texts["site.yml"]:
            raise ValueError("update the Site dynamic matrix capacity model")
        if keys.get("runs-on") != "ubuntu-latest":
            raise ValueError("update the Site runner capacity model")
        return 2, 0
    dynamic = re.fullmatch(
        r"fail-fast: (?:false|true)\nmax-parallel: ([1-9]\d*)\nmatrix: \$\{\{ fromJSON\(needs\.[\w-]+\.outputs\.[\w-]+\) \}\}",
        strategy)
    if dynamic:
        # A planned matrix is as wide as its plan says; only max-parallel
        # bounds it, so it is required.
        runner = keys.get("runs-on", "")
        if not runner or "${{" in runner:
            raise ValueError("unmodelled runner: " + runner)
        limit = int(dynamic[1])
        return limit, limit if re.search(r"macos|xcode", runner) else 0
    if "include:" in strategy:
        if (keys.get("runs-on") != "ubuntu-latest"
                or not re.fullmatch(r"matrix:\ninclude:(?:\n- arch: [^\n]+\ntarget: [^\n]+\nmusl_sha256: [^\n]+)+", strategy)):
            raise ValueError("unmodelled include matrix: " + strategy)
        return len(re.findall(r"^- arch:", strategy, re.M)), 0
    axes = re.findall(r"^(?:os|shard|part): \[([^\]]+)\]$", strategy, re.M)
    known_strategy = all(re.fullmatch(
        r"(?:fail-fast: (?:false|true)|max-parallel: [1-9]\d*|matrix:|(?:os|shard|part): \[[^\]]+\])", line)
        for line in strategy.splitlines())
    if not known_strategy or ("matrix:" in strategy and len(axes) != 1):
        raise ValueError("unmodelled matrix: " + strategy)
    labels = axes[0].split(",") if axes else [keys.get("runs-on", "")]
    if "max-parallel:" in strategy:
        limit = int(re.search(r"max-parallel: (\d+)", strategy)[1])
    else:
        limit = len(labels)
    runner = keys.get("runs-on", "")
    macs = sum(bool(re.search(r"macos|xcode", label)) for label in labels) if "matrix.os" in runner else (len(labels) if re.search(r"macos|xcode", runner) else 0)
    if not runner or ("${{" in runner and "matrix.os" not in runner):
        raise ValueError("unmodelled runner: " + runner)
    return min(len(labels), limit), min(macs, limit)


def canary_turn_problems(texts):
    """How canary-mac.yml could hold a Mac for a commit already replaced, as sentences."""
    jobs, problems = proto.workflow_jobs(texts[CANARY_MAC]), []
    turn = jobs.get("turn", {})
    if (turn.get("runs-on") != "ubuntu-latest" or "needs" in turn or "if" in turn
            or MAC_TURN not in turn.get("steps", "").splitlines()
            or turn.get("outputs", "").strip() != "build: ${{ steps.turn.outputs.build }}"):
        problems.append(f"{CANARY_MAC}/turn must ask canary-gate.py, first and on Ubuntu, whether to step aside")
    if "concurrency" in proto.top_level(texts[CANARY_MAC]) or any("concurrency" in keys for keys in jobs.values()):
        problems.append(f"{CANARY_MAC} would wait for its caller's lock")
    for job, keys in jobs.items():
        needs = proto.needs_of(keys.get("needs"))
        # A skipped job skips what needs it, so only the first one names the answer.
        if job != "turn" and not (needs == {"build"} and "if" not in keys) and not (
                needs == {"turn"} and keys.get("if") == "${{ needs.turn.outputs.build == 'true' }}"):
            problems.append(f"{CANARY_MAC}/{job} must run only when `turn` says to build")
    caller = proto.workflow_jobs(texts[CANARY]).get("mac-runner", {})
    if caller.get("uses") != f"./.github/workflows/{CANARY_MAC}" or caller.get("concurrency", "").strip() != GROUP:
        problems.append(f"{CANARY}/mac-runner must hold background-macos for the whole of {CANARY_MAC}")
    return problems


def check(texts):
    problems, counts, entries = [], {}, []
    nightly_group = proto.top_level(texts["nightly.yml"]).get("concurrency", "").strip()
    if nightly_group != "group: nightly\ncancel-in-progress: false\nqueue: max":
        problems.append("Nightly must queue whole runs separately from its per-job lock")
    for name, text in texts.items():
        top = proto.top_level(text)
        trigger_block = re.search(r"^on:\n((?:[ \t].*\n|\n|#.*\n)*)", text, re.M)
        triggers = set(re.findall(r"^  ([a-z_]+):", trigger_block[1], re.M)) if trigger_block else set()
        if not triggers or triggers - {"push", "pull_request", "workflow_run", "schedule", "workflow_dispatch", "workflow_call"}:
            problems.append(f"{name}: unmodelled trigger")
        # A call-only workflow consumes runners inside its caller's lock, not
        # as an independent run. widths() expands its actual jobs recursively.
        if triggers == {"workflow_call"}:
            continue
        jobs = proto.workflow_jobs(text)
        expanded = {job: widths(keys, texts) for job, keys in jobs.items()}
        total = {job: value[0] for job, value in expanded.items()}
        mac = {job: value[1] for job, value in expanded.items()}
        workflow_lock = top.get("concurrency", "").strip() == GROUP
        counts[name] = peak(jobs, total), peak(jobs, mac)
        if name == SOAK and top.get("concurrency", "").strip() != SOAK_GROUP:
            problems.append(f"{name} must queue one whole soak at a time")
        if name in LINUX:
            if top.get("concurrency", "").strip() != LINUX[name]:
                problems.append(f"{name} must declare its own concurrency: {LINUX[name] or 'none'!r}")
            if counts[name][1] or any(k.get("runs-on") not in ("ubuntu-latest", "ubuntu-24.04") for k in jobs.values()):
                problems.append(f"{name} must run only on Ubuntu")
        if workflow_lock:
            entries.append((name, *counts[name]))
            if counts[name][1] > 1:
                problems.append(f"{name} can use more than one background Mac")
        for job, keys in jobs.items():
            lock = keys.get("concurrency", "").strip() == GROUP
            called = keys.get("uses", "").removeprefix("./.github/workflows/")
            called_lock = proto.top_level(texts.get(called, "")).get("concurrency", "").strip() == GROUP
            child_groups = (keys.get("concurrency", "").splitlines()
                            + proto.top_level(texts.get(called, "")).get("concurrency", "").splitlines())
            if workflow_lock and "group: background-macos" in child_groups:
                problems.append(f"{name}/{job} would wait for its own workflow's lock")
            if name in LANDING:
                waits_for = {
                    "ci.yml": {# Relay, Site, then the advisories take Wire's place when it ends
                               # (ov-1966, ov-2017).
                               "relay": {"wire"}, "site": {"relay"}, "dependency-audit": {"site"},
                               # The stable bundle runs before them, not beside them (ov-1966).
                               "web-browser-checks": {"web-stable"},
                               # The bundles end before the shards start, so the walks, which no longer
                               # wait for them, never make the run wider (ov-1966).
                               # The two halves of the stories end before them too (ov-2015).
                               "rust-tests": {"web-bundles", "web-stories"}},
                    MACOS: {},
                }[name]
                # ov-1861: every stage of Mac jobs is another wait for a
                # hosted runner, so no Mac job here waits for another.
                if name == MACOS and mac[job] and proto.needs_of(keys.get("needs")) - {"changes"}:
                    problems.append(f"{name}/{job} must wait for a runner only once: needs only changes")
                missing = waits_for.get(job, set()) - proto.needs_of(keys.get("needs"))
                if missing:
                    problems.append(f"{name}/{job} must wait for {', '.join(sorted(missing))}")
                if lock or workflow_lock or called_lock:
                    problems.append("landing CI must not wait on background-macos")
                if name == "ci.yml" and mac[job]:
                    problems.append(f"{name}/{job} must not use a Mac: a landing waits for CI")
            elif name in (RECORDER, SOAK, *RETRY_CONTROLLERS):
                # Baseline recording and CI retry must run independently of
                # the shared background queue. The soak controller waits
                # here while its workers take that queue.
                if "group: background-macos" in top.get("concurrency", "").splitlines() + child_groups:
                    problems.append(f"{name}/{job} must remain outside the background-macos queue")
                if keys.get("runs-on") != "ubuntu-latest":
                    problems.append(f"{name}/{job} must run on ubuntu-latest")
                if name in RETRY_CONTROLLERS and keys.get("concurrency", "").strip() != RETRY_GROUP:
                    problems.append(f"{name}/{job} must share the ci-runner-retry queue")
            elif name == PROOF:
                if "group: background-macos" in top.get("concurrency", "").splitlines() + child_groups:
                    problems.append(f"{name}/{job} must remain outside the background-macos queue")
            elif name in LINUX:
                if "group: background-macos" in top.get("concurrency", "").splitlines() + child_groups:
                    problems.append(f"{name}/{job} must remain outside the background-macos queue")
            elif name in BY_HAND:
                # One Mac at a time, in no queue but its own.
                own = keys.get("concurrency", "").strip()
                if workflow_lock or "group: background-macos" in child_groups:
                    problems.append(f"{name}/{job} must not wait behind the background Mac's queue")
                if "uses" in keys or own != (BY_HAND[name] if mac[job] else ""):
                    problems.append(f"{name}/{job}: its Mac jobs, and only those, queue in {BY_HAND[name].split()[1]}")
                if total[job] != 1 or counts[name] != (1, 1):
                    problems.append(f"{name} must run one job at a time")
            elif not workflow_lock:
                if name == "nightly.yml" and job.startswith("yield-"):
                    # Linux gate that waits for main CI; holds no Mac (ov-1226).
                    if keys.get("runs-on") != "ubuntu-latest" or total[job] != 1 or mac[job]:
                        problems.append(f"{job} must be one Linux job")
                    continue
                if lock:
                    entries.append((f"{name}/{job}", total[job], mac[job]))
                elif name == CANARY:
                    # publish-mac holds a Mac only for the minutes packaging
                    # takes, in the manifest's queue so no two writes of the
                    # one signed feed overlap (ov-1663).
                    if job == "publish-mac":
                        if "group: canary-runner-manifest" not in keys.get("concurrency", "").splitlines():
                            problems.append(f"{name}/{job} must queue in canary-runner-manifest, with publish-linux")
                    elif mac[job]:
                        problems.append(f"{name}/{job} uses a Mac outside background-macos")
                elif not called_lock and called not in LINUX:
                    problems.append(f"{name}/{job} escapes background-macos")
        if name == "nightly.yml":
            for job, keys in jobs.items():
                if mac[job] and not any(n.startswith("yield-") for n in proto.needs_of(keys.get("needs"))):
                    problems.append(f"Nightly {job} must wait on a yield-* gate for main CI")
        if name == "nightly.yml" and counts[name][1] > 1:
            problems.append("Nightly's Mac jobs must remain sequential")
    # A main push runs both at once.
    landing = tuple(map(sum, zip(*(counts.get(name, (0, 0)) for name in LANDING))))
    problems += canary_turn_problems(texts)
    # Not both: the Mac app stops while an upload runs.
    by_hand_mac = max(counts.get(name, (0, 0))[1] for name in BY_HAND)
    first = proto.workflow_jobs(texts.get(MACAPP, "")).get("check", {})
    if MACAPP_YIELD not in first.get("steps", "") or proto.needs_of(first.get("needs")):
        problems.append(f"{MACAPP} must stop, before it takes a Mac, while TestFlight uploads")
    canary_linux = 0
    canary_mac = 0
    if CANARY in counts:
        canary_jobs = proto.workflow_jobs(texts[CANARY])
        locked = {j for j, k in canary_jobs.items() if k.get("concurrency", "").strip() == GROUP}
        canary_weights = {j: widths(k, texts)[0] for j, k in canary_jobs.items()}
        canary_linux = peak(canary_jobs, {j: 0 if j in locked else w for j, w in canary_weights.items()})
        # Canary's Mac jobs outside the background lock (publish-mac) still hold
        # a Mac while they run, beside a full landing and one background job.
        canary_mac = peak(canary_jobs, {j: 0 if j in locked else widths(k, texts)[1] for j, k in canary_jobs.items()})
        if canary_linux > CANARY_LINUX_MAX:
            problems.append(f"Canary's Linux builds are {canary_linux} wide; the budget leaves {CANARY_LINUX_MAX} unmodelled")
    if PROOF not in counts:
        problems.append(f"{PROOF} was not checked")
    else:
        proof = proto.workflow_jobs(texts[PROOF])
        if proto.top_level(texts[PROOF]).get("concurrency", "").strip() != PROOF_GROUP:
            problems.append(f"{PROOF} must let a ticket's new proof replace only its own: {PROOF_GROUP!r}")
        if (proof.get("queue", {}).get("concurrency", "").strip() != PROOF_QUEUE
                or proto.needs_of(proof.get("queue", {}).get("needs"))
                or f"test-proof.py queue --slots {PROOF_SLOTS} " not in texts[PROOF]):
            problems.append(f"{PROOF}/queue must admit {PROOF_SLOTS} proofs, one waiting at a time")
        for job, keys in proof.items():
            needs, seen = list(proto.needs_of(keys.get("needs"))), set()
            while needs:
                n = needs.pop()
                if n not in seen:
                    seen.add(n)
                    needs += proto.needs_of(proof[n].get("needs"))
            if job != "queue" and "queue" not in seen:
                problems.append(f"{PROOF}/{job} must wait for the queue job")
        if counts[PROOF][1] or any(not re.fullmatch(r"ubuntu-[\w.]+", k.get("runs-on", "")) for k in proof.values()):
            problems.append(f"{PROOF} must run only on Ubuntu")
        if PROOF_SLOTS * counts[PROOF][0] + 1 + landing[0] > 20:
            problems.append(f"{PROOF}: {PROOF_SLOTS} proofs {counts[PROOF][0]} jobs wide and one queued, "
                            f"beside a landing's {landing[0]}, exceed 20")
    background = max((entry[1] for entry in entries), default=0)
    background_mac = max((entry[2] for entry in entries), default=0)
    for name in LINUX:
        if name not in counts:
            problems.append(f"{name} is listed as Ubuntu-only but was not checked")
    for name in (RECORDER, SOAK, *RETRY_CONTROLLERS):
        if counts.get(name) != (1, 0):
            problems.append(f"{name} must reserve exactly one Linux job")
    # The two retry controllers serialize across CI attempts and runs.
    recorder = counts.get(RECORDER, (0, 0))[0]
    retry = max(counts.get(name, (0, 0))[0] for name in RETRY_CONTROLLERS)
    # One Nightly yield gate can be waiting beside the background entry.
    total = landing[0] + background + recorder + retry + counts.get(SOAK, (0, 0))[0] + 1 + canary_mac
    if landing[1] + background_mac + canary_mac + by_hand_mac > 5:
        problems.append("landing plus shared background plus Canary's publish-mac plus TestFlight or the Mac app exceeds five Macs")
    if total > 20:
        problems.append("landing + background + independent Linux jobs + Nightly yield exceeds 20 total jobs")
    counts["canary-unlocked-mac"] = (0, canary_mac)
    return problems, counts, total


def main():
    paths = ROOT / ".github/workflows"
    texts = {path.name: path.read_text() for path in paths.glob("*.y*ml")}
    problems, counts, total = check(texts)
    if "--self-test" in sys.argv:
        cases = [
            ("Canary overlaps Nightly", "canary.yml", "  group: background-macos", "  group: canary"),
            ("Nightly pending run replacement", "nightly.yml", "  queue: max\n", ""),
            ("Nightly pending shard replacement", "nightly.yml", "      queue: max\n", ""),
            ("Nightly cancels shipping", "nightly.yml", "      cancel-in-progress: false", "      cancel-in-progress: true"),
            ("publish-mac off the manifest queue", "canary.yml", PUBLISH_MAC_HEAD.format(group="canary-runner-manifest"), PUBLISH_MAC_HEAD.format(group="other")),
            ("a second Nightly Mac", "nightly.yml", "    runs-on: ubuntu-latest", "    runs-on: xcode-27"),
        ]
        cases += [
            ("Nightly Rust Mac ignores main CI", "nightly.yml", "needs: [yield-rust]", "needs: []"),
            ("Mac platform checks queue behind the native tests", "macos.yml",
             "  rust:\n    name: Rust (macos-latest)\n    needs: changes",
             "  rust:\n    name: Rust (macos-latest)\n    needs: [changes, rust-macos-tests]"),
            ("a Mac back in the landing's CI", "ci.yml", "    runs-on: ubuntu-24.04", "    runs-on: macos-latest"),
            ("Relay beside Wire", "ci.yml", "needs: [changes, wire]", "needs: changes"),
            ("Site beside Relay", "ci.yml", "needs: [changes, relay]", "needs: changes"),
            ("the shards beside the bundles the walks no longer wait for", "ci.yml",
             "needs: [changes, rust-build, web-bundles, web-stories]", "needs: [changes, rust-build, web-stories]"),
            ("the shards beside the stories", "ci.yml",
             "needs: [changes, rust-build, web-bundles, web-stories]", "needs: [changes, rust-build, web-bundles]"),
            ("Promote outside the budget", "promote.yml", "group: background-macos", "group: promote"),
            ("the advisories beside Site", "ci.yml", "needs: [changes, site]", "needs: changes"),
            ("the stable bundle beside the browser checks", "ci.yml", "needs: [changes, web-bundles, web-stable]",
             "needs: [changes, web-bundles]"),
            ("total-job overflow", "ci.yml", "jobs:\n", "jobs:\n  overflow:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        shard: [1, 2, 3, 4]\n"),
            ("concurrent soak controllers", SOAK, "group: macos-rust-soak", "group: other"),
            ("soak controller uses a Mac", SOAK, "runs-on: ubuntu-latest", "runs-on: macos-latest"),
            ("soak worker escapes the background queue", "macos-rust-soak-round.yml", "group: background-macos", "group: other"),
            ("a wider proof than a landing leaves room for", PROOF, "max-parallel: 2", "max-parallel: 3"),
            ("a replay beside coverage", PROOF, "needs: [plan, coverage]", "needs: plan"),
            ("a third proof slot", PROOF, "queue --slots 2", "queue --slots 3"),
            ("a proof that skips the queue", PROOF, "    needs: queue\n", ""),
            ("unbounded waiting queue jobs", PROOF, "      group: test-proof-queue\n", "      group: test-proof-queue-${{ github.run_id }}\n"),
            ("one group for every ticket", PROOF, "group: test-proof-${{ github.event.head_commit.message || inputs.head || 'nightly' }}", "group: test-proof"),
            ("a proof on a Mac", PROOF, "runs-on: ubuntu-24.04\n    timeout-minutes: 60", "runs-on: macos-latest\n    timeout-minutes: 60"),
            ("TestFlight waiting behind the background queue", TESTFLIGHT, "group: testflight-macos", "group: background-macos"),
            ("TestFlight's Mac jobs in no queue", TESTFLIGHT, "group: testflight-macos", "group: testflight-${{ github.run_id }}"),
            ("an old Canary build that never steps aside", CANARY_MAC, " --mac-turn", ""),
            ("an old Canary build that ignores the answer", CANARY_MAC, "    if: ${{ needs.turn.outputs.build == 'true' }}\n", ""),
            ("a Canary build beside the check", CANARY_MAC, "    needs: turn\n", ""),
            ("a Mac held to ask whether to step aside", CANARY_MAC, "runs-on: ubuntu-latest", "runs-on: xcode-27"),
            ("a signature that runs without its build", CANARY_MAC, "    needs: build\n", "    needs: build\n    if: ${{ always() }}\n"),
            ("Canary's Mac jobs waiting for their caller's lock", CANARY_MAC, "\njobs:\n",
             "\nconcurrency:\n  group: background-macos\n  cancel-in-progress: false\n  queue: max\n\njobs:\n"),
            ("TestFlight's jobs side by side", TESTFLIGHT, "    needs: core\n", ""),
            ("the Mac app waiting behind the background queue", MACAPP, "group: mac-app-macos", "group: background-macos"),
            ("the Mac app in the iPhone's queue", MACAPP, "group: mac-app-macos", "group: testflight-macos"),
            ("the Mac app beside an upload", MACAPP, "TestFlight upload", "TestFlight check"),
            ("the Mac app's jobs side by side", MACAPP, "    needs: core\n", ""),
            ("a proof in the background queue", PROOF, "group: test-proof-queue", "group: background-macos"),
        ]
        for label, name, old, new in cases:
            changed = dict(texts)
            changed[name] = changed[name].replace(old, new)
            if changed[name] == texts[name] or not check(changed)[0]:
                problems.append("self-test did not reject " + label)
        nested = dict(texts)
        nested["canary.yml"] = nested["canary.yml"].replace(
            "\nenv:\n", "\nconcurrency:\n  group: background-macos\n  cancel-in-progress: false\n  queue: max\n\nenv:\n", 1)
        if not any("own workflow's lock" in p for p in check(nested)[0]):
            problems.append("parent/child lock deadlock escaped the model")
        for name, block in LINUX.items():
            queued = dict(texts)
            own = "concurrency:\n" + "".join(f"  {line}\n" for line in block.splitlines()) if block else ""
            shared = "concurrency:\n" + "".join(f"  {line}\n" for line in GROUP.splitlines())
            queued[name] = (texts[name].replace(own, shared) if own
                            else texts[name].replace("jobs:\n", shared + "jobs:\n"))
            if not any(f"{name}/" in p and "outside the background-macos queue" in p for p in check(queued)[0]):
                problems.append(f"self-test did not keep {name} out of background-macos")
            mac = dict(texts)
            mac[name] = texts[name].replace("runs-on: ubuntu-latest", "runs-on: macos-latest")
            if name != "site.yml" and not any(f"{name} must run only on Ubuntu" in p for p in check(mac)[0]):
                problems.append(f"self-test let {name} take a Mac")
        for name in ("relay.yml", "site.yml"):
            unordered = dict(texts)
            unordered[name] = texts[name].replace("  queue: max\n", "", 1)
            if not any(f"{name} must declare" in p for p in check(unordered)[0]):
                problems.append(f"self-test let {name} drop its deploy queue")
        unbounded = dict(texts)
        unbounded[PROOF] = texts[PROOF].replace("      max-parallel: 2\n", "")
        try:
            check(unbounded)
            problems.append("self-test: a planned matrix without max-parallel was modelled")
        except ValueError:
            pass
        new_workflow = dict(texts, **{"new.yml": "on:\n  push:\njobs:\n  job:\n    runs-on: ubuntu-latest\n"})
        if not check(new_workflow)[0]:
            problems.append("a newly discovered workflow escaped the budget")
        for name in RETRY_CONTROLLERS:
            for old, new, expected in (
                ("runs-on: ubuntu-latest", "runs-on: xcode-27", "must reserve exactly one Linux job"),
                ("runs-on: ubuntu-latest", "runs-on: windows-latest", "must run on ubuntu-latest"),
                ("runs-on: ubuntu-latest", "runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        shard: [1, 2]", "must reserve exactly one Linux job"),
                ("group: ci-runner-retry", "group: private-retry", "must share the ci-runner-retry queue"),
                ("queue: max", "queue: single", "must share the ci-runner-retry queue"),
                ("jobs:\n", "concurrency:\n  group: background-macos\njobs:\n", "must remain outside the background-macos queue"),
            ):
                changed = dict(texts)
                changed[name] = texts[name].replace(old, new)
                if not any(name in p and expected in p for p in check(changed)[0]):
                    problems.append(f"self-test did not enforce {name}: {expected}")
        # publish-mac and TestFlight sit outside the lock but still hold a Mac
        # each: both must be counted, and one more landing Mac must then break
        # the limit of five.
        if counts["canary-unlocked-mac"][1] != 1:
            problems.append("self-test: publish-mac's Mac is not counted")
        # One more landing Mac makes four with the background job, so only
        # counting both of the others rejects it.
        wider = dict(texts)
        wider[MACOS] = texts[MACOS].replace(
            "    name: Rust (macos-latest)\n",
            "    name: Rust (macos-latest)\n    strategy:\n      matrix:\n        shard: [1, 2]\n")
        if not any("exceeds five Macs" in p for p in check(wider)[0]):
            problems.append("self-test: a landing that leaves publish-mac no Mac was accepted")
        # Exercise graph width independently of current hardcoded job counts.
        graph = {"a": {}, "b": {}, "c": {"needs": "[a, b]"}}
        if peak(graph, {"a": 2, "b": 1, "c": 4}) != 4:
            problems.append("weighted dependency antichain self-test failed")
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    print(f"Mac capacity: landing {sum(counts[name][1] for name in LANDING)} + shared background 1 + Canary publish {counts['canary-unlocked-mac'][1]} + TestFlight or the Mac app {counts[TESTFLIGHT][1]} (limit 5); "
          f"total-job upper bound {total}/20 (including the Nightly yield gate and soak controller)")
    print(f"Outside the budget: {sum(counts[n][0] for n in LINUX)} short Ubuntu jobs (ov-1644)")
    print(f"Test proof: {PROOF_SLOTS} runs at once, {counts[PROOF][0]} Ubuntu jobs wide each, and 1 queued; "
          f"with a landing's {sum(counts[name][0] for name in LANDING)}, within 20 (ov-1844, ov-1864)")
    print("All triggers/path matches conservatively overlap; reusable calls expanded inside their caller budget")
    print("Workflow peaks (total, macOS): " + str(counts))
    return 0


if __name__ == "__main__":
    sys.exit(main())
