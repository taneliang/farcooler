#!/usr/bin/env python3
"""Rehearse a Mac's first move off the app, including one that fails (ov-1572),
its dry run, and the first `runner update` after it (ov-1606).

Everything lives in a scratch HOME under scratch launchd labels, so it can run
on a Mac whose real runner is working. Build the new runner with those labels
and a target directory of its own, then run:

    export CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/rehearsal-target"
    FARCOOLER_CHANNEL=canary \\
    FARCOOLER_REHEARSAL_STANDALONE_LABEL=com.farcooler.rehearsal.standalone \\
    FARCOOLER_REHEARSAL_LOGIN_LABEL=com.farcooler.rehearsal.bootstrap \\
    FARCOOLER_REHEARSAL_APP_LABEL=com.farcooler.rehearsal.app \\
        cargo build -p farcooler-cli -p farcooler-daemon --bins
    python3 scripts/mac-runner-first-move-rehearsal.py \\
        "/Applications/Far Cooler Canary.app" "$CARGO_TARGET_DIR/debug"

The app bundle is only read: its CLI and daemon are copied. The fixture's app
executable stands in for ServiceManagement by loading and unloading a plist
like the one in the bundle, so SMAppService itself is not exercised here.

A web tab stays open on the runner through the good move and the update after
it (ov-1674): a `farcoolerd --stdio` session through the daemon link, which
is what sshd runs for a tab, reconnecting whenever its session ends.
`--app-runs-this-build` puts the new build's runner in the scratch app from
the start, standing for an app that has updated to it: the old runner's stop
and the tab's relay are then this build's, not the installed app's.
"""

import argparse
import fcntl
import hashlib
import json
import os
import pathlib
import plistlib
import runpy
import shutil
import signal
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
HANDOFF = runpy.run_path(str(ROOT / "scripts/mac-runner-handoff-test.py"))
run, environment = HANDOFF["run"], HANDOFF["environment"]
RUNTIME, RESOURCES = HANDOFF["RUNTIME"], HANDOFF["APP_RESOURCES"]
STANDALONE = "com.farcooler.rehearsal.standalone"
BOOTSTRAP = "com.farcooler.rehearsal.bootstrap"
APP = "com.farcooler.rehearsal.app"
UID = os.getuid()
HIDDEN = []  # (path, replacement) pairs kept out of the log
STARTED = time.monotonic()


def log(text):
    for path, name in HIDDEN:
        text = text.replace(path, name)
    print(f"[{time.monotonic() - STARTED:7.2f}s] {text}", flush=True)


def loaded(job):
    return run("/bin/launchctl", "print", job, check=False).returncode == 0


def job_pid(job):
    out = run("/bin/launchctl", "print", job, check=False).stdout
    return next((int(line.split()[-1]) for line in out.splitlines() if line.strip().startswith("pid = ")), None)


def wait(what, ready, seconds=20):
    end = time.monotonic() + seconds
    while not (value := ready()):
        if time.monotonic() >= end:
            raise RuntimeError(f"Timed out waiting for {what}")
        time.sleep(0.1)
    return value


def peer_pid(endpoint):
    """Who accepts on the socket. Connecting never starts a runner; a CLI call would."""
    with socket.socket(socket.AF_UNIX) as peer:
        try:
            peer.connect(str(endpoint))
            return peer.getsockopt(0, 2)  # SOL_LOCAL, LOCAL_PEERPID
        except OSError:
            return None


class Watch:
    """Sample the socket to time how long no runner accepts on it."""

    def __init__(self, endpoint):
        self.endpoint, self.samples, self.done = endpoint, [], threading.Event()
        self.thread = threading.Thread(target=self.sample)

    def sample(self):
        while not self.done.is_set():
            self.samples.append((time.monotonic(), peer_pid(self.endpoint)))
            self.done.wait(0.05)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.done.set()
        self.thread.join()

    def outage(self, old):
        """From the last answer by `old` to the first answer by anyone else."""
        last = max(t for t, pid in self.samples if pid == old)
        return next(t for t, pid in self.samples if t > last and pid not in (None, old)) - last


class WebTab:
    """A web tab open on the runner. Each session is what sshd's forced command runs for one, `farcoolerd --stdio`
    through the link the move repoints, held open until the runner ends it; then the tab dials again at once. On
    Dec 5 the owner's tab did this every ~20 s. At once here, so a dial lands in every gap the move leaves."""

    def __init__(self, link, env):
        self.link, self.env, self.done = link, env, threading.Event()
        self.sessions = []  # [began, ended or None, exit code or None, last stderr line]
        self.thread = threading.Thread(target=self.dial)

    def dial(self):
        while not self.done.is_set():
            relay = subprocess.Popen([str(self.link), "--stdio"], env=self.env, stdin=subprocess.PIPE,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, start_new_session=True)
            session = [time.monotonic(), None, None, ""]
            self.sessions.append(session)
            while relay.poll() is None and not self.done.wait(0.1):
                pass
            if relay.poll() is None:
                relay.terminate()
            err = relay.communicate(timeout=10)[1].decode(errors="replace").strip().splitlines()
            session[1:] = [time.monotonic(), relay.returncode, err[-1] if err else ""]
            self.done.wait(0.2)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.done.set()
        self.thread.join()

    def connected(self, since):
        """Whether a session is connected now, and has been since `since`. A relay waits at most 10 s for a runner
        and then exits, so one open longer than that is connected; and one connected to a runner that has since
        exited would have ended with it."""
        now = time.monotonic()
        return any(ended is None and now - began >= 11 and now > since for began, ended, _, _ in self.sessions)

    def summary(self):
        refused = [s for s in self.sessions if s[2] not in (None, 0, -signal.SIGTERM)]
        return (f"{len(self.sessions)} sessions; {len(refused)} ended in an error"
                + "".join(f"\n    exit {code}: {line}" for _, _, code, line in refused[-5:]))


def data_folder(runtime):
    """The data folder as it stands: file count, and the database's identity."""
    files = [p for p in runtime.rglob("*") if stat.S_ISREG(p.lstat().st_mode)]
    database = runtime / "farcooler.db"
    with sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True) as conn:
        dump = "\n".join(conn.iterdump())
        meta = dict(conn.execute("SELECT key, value FROM meta"))
        tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        rows = {t: hashlib.sha256(repr(conn.execute(f'SELECT * FROM "{t}"').fetchall()).encode()).hexdigest()
                for t in tables}
    sidecars = {name: hashlib.sha256((runtime / name).read_bytes()).hexdigest()
                for name in ("farcooler.db", "farcooler.db-wal") if (runtime / name).exists()}
    return dict(files=sorted(str(p.relative_to(runtime)) for p in files), inode=database.stat().st_ino,
                bytes=sidecars, dump=hashlib.sha256(dump.encode()).hexdigest(), rows=rows,
                schema=meta.get("schema_version"), floor=meta.get("compatible_down_to"))


def describe(label, state):
    hashes = ", ".join(f"{name} sha256 {digest[:16]}" for name, digest in state["bytes"].items())
    log(f"Data folder {label}: {len(state['files'])} files; database inode {state['inode']}; {hashes}; "
        f"contents (SQL dump) sha256 {state['dump'][:16]}; schema {state['schema']}, floor {state['floor']}")


def compare(before, after, labels):
    added = sorted(set(after["files"]) - set(before["files"]))
    removed = sorted(set(before["files"]) - set(after["files"]))
    changed = sorted(t for t in set(before["rows"]) | set(after["rows"])
                     if before["rows"].get(t) != after["rows"].get(t))
    log(f"  {labels}: file count {len(before['files'])} -> {len(after['files'])}; added {added or 'none'}; "
        f"removed {removed or 'none'}; database bytes {'identical' if before['bytes'] == after['bytes'] else 'differ'}; "
        f"tables with changed rows: {', '.join(changed) or 'none'}")
    assert before["inode"] == after["inode"], "the database file was replaced"
    assert (before["schema"], before["floor"]) == (after["schema"], after["floor"]), "the schema moved"
    assert not removed or all(name.endswith(("-wal", "-shm")) for name in removed), removed


def fixture_app(source, home, domain):
    """Copies of the app's runner, in a bundle whose agent has a scratch label."""
    bundle = home / "Far Cooler Canary.app"
    resources = bundle / RESOURCES
    resources.mkdir(parents=True)
    info = plistlib.loads((source / "Contents/Info.plist").read_bytes())
    info["FarCoolerAgentLabel"] = APP
    (bundle / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    for name in ("farcoolerd", "farcooler"):
        shutil.copy(source / RESOURCES / name, resources / name)
        run("/usr/bin/codesign", "-f", "-s", "-", resources / name)
    # The shipped agent's keys. BundleProgram resolves only under SMAppService,
    # and HOME must be set or launchd would hand the daemon the real one.
    agent = plistlib.loads((source / "Contents/Library/LaunchAgents/com.farcooler.daemon.canary.plist").read_bytes())
    del agent["BundleProgram"]
    output = str(home / "app-runner.log")
    # Through the daemon link, as on the owner's Mac: the hooks the engine pins then run the CLI link beside it, the
    # one the move repoints to the standalone runner's CLI (ov-1647).
    agent.update(Label=APP, ProgramArguments=[str(home / ".local/bin/farcoolerd-canary")], StandardOutPath=output,
                 StandardErrorPath=output, EnvironmentVariables=dict(
                     HOME=str(home), PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"))
    plist = home / "app-agent.plist"
    plist.write_bytes(plistlib.dumps(agent))
    probe = bundle / "Contents/MacOS/FarCooler"
    probe.parent.mkdir()
    # Each call also snapshots the data folder: at unregister the old runner has
    # stopped and the new one hasn't started; at register, the reverse.
    probe.write_text(f"""#!/bin/sh
echo "$FARCOOLER_SERVICE_PROBE" >> '{home}/probe.log'
'{sys.executable}' '{__file__}' --snapshot '{home}' "$FARCOOLER_SERVICE_PROBE"
case "$FARCOOLER_SERVICE_PROBE" in
unregister) /bin/launchctl bootout {domain}/{APP}; echo "state:  notRegistered" ;;
register) /bin/launchctl bootstrap {domain} '{plist}' && echo "state:  registered" ;;
*) exit 1 ;;
esac
""")
    probe.chmod(0o700)
    return bundle, plist


def rehearse(source, profile, temp, home, feed, app_runs_this_build=False):
    env = environment(home)
    gui = f"gui/{UID}"
    domain = gui if loaded(gui) else f"user/{UID}"
    # The standalone runner's job runs in the login session since ov-1641.
    app_job, job, login_job = f"{domain}/{APP}", f"{gui}/{STANDALONE}", f"{gui}/{BOOTSTRAP}"
    app, app_plist = fixture_app(source, home, domain)
    if app_runs_this_build:
        for name in ("farcoolerd", "farcooler"):
            shutil.copy(profile / name, app / RESOURCES / name)
            run("/usr/bin/codesign", "-f", "-s", "-", app / RESOURCES / name)
    old_cli = app / RESOURCES / "farcooler"
    new_cli = home / ".local/bin/farcooler-canary"
    new_cli.parent.mkdir(parents=True)
    new_cli.symlink_to(old_cli)
    new_cli.with_name("farcoolerd-canary").symlink_to(app / RESOURCES / "farcoolerd")
    runtime = home / RUNTIME
    endpoint = runtime / "farcoolerd.sock"
    release_root = home / ".local/share/farcooler-runner-canary"
    plists = [home / f"Library/LaunchAgents/{label}.plist" for label in (STANDALONE, BOOTSTRAP)]
    server = None
    tab = None

    def start_installer(*extra):
        return subprocess.Popen(["/bin/bash", str(feed.installer), "--migrate-app", str(app), *extra], env=env,
                                text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                start_new_session=True)

    def printed_command(output):
        return next(line.strip() for line in output.splitlines() if line.startswith("  launchctl bootout "))

    def installer(label, *extra):
        process = start_installer(*extra)
        lines = []
        for line in process.stdout:
            lines.append(line)
            log(f"  {label} installer: {line.rstrip()}")
        return process.wait(timeout=10), "".join(lines)

    def old_answers():
        pid = job_pid(app_job)
        return pid if pid and peer_pid(endpoint) == pid else None

    try:
        log(f"App build {plistlib.loads((app / 'Contents/Info.plist').read_bytes())['CFBundleVersion']}: "
            f"{run(old_cli, '--version', env=env).stdout.strip()}; new build: "
            f"{run(profile / 'farcooler', '--version', env=env).stdout.strip()}")
        log(f"Old runner under launchd as {app_job}; scratch HOME {home}")
        run("/bin/launchctl", "bootstrap", domain, app_plist, env=env)
        wait("the old runner", old_answers)

        repo = home / "repo"
        repo.mkdir()
        run("git", "-C", repo, "init", "-b", "main", env=env)
        run("git", "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
            "commit", "--allow-empty", "-m", "initial", env=env)
        run(old_cli, "root", "add", home.resolve(), env=env)
        run(old_cli, "repo", "register", repo.resolve(), env=env)
        keep = json.loads(run(old_cli, "--json", "workspace", "create", "repo", "--name", "Keep", "--prefix", "keep",
                              env=env).stdout)
        tree = json.loads(run(old_cli, "--json", "worktree", "create", "repo", "keep-tree",
                                         "--branch", "keep-tree", "--workspace", "Keep", env=env).stdout)
        install_id = (runtime / "install-id").read_text().strip()
        server = f"farcooler-{install_id}"
        run(old_cli, "terminal", "create", tree["id"], "--preset", "shell", env=env)

        def panes():
            return run("tmux", "-L", server, "list-panes", "-a", "-F", "#{pane_id} pid #{pane_pid}",
                       env=env).stdout.strip()

        pane = panes().split()[0]
        # The engine's hooks, pinned by the app's runner itself (`workflow get --full` writes Codex's): they run the CLI
        # link, which the owner's dry run on Dec 5 refused (ov-1647). Asked from the runner's own pane, a caller it
        # knows.
        got = home / "workflow-get.status"
        run("tmux", "-L", server, "send-keys", "-t", pane,
            f"sh -c '\"$0\" workflow get --full \"$1\" >/dev/null 2>\"$2.err\"; echo $? > \"$2\"' "
            f"'{new_cli}' {keep['id']} '{got}'", "Enter", env=env)
        wait("workflow get", lambda: got.exists() and got.read_text().strip() != "")
        assert got.read_text().strip() == "0", (got.read_text(), got.with_name(got.name + ".err").read_text())
        pinned = sorted(runtime.glob("workflow-codex-hooks-*.json"))
        assert pinned and all(f"'{new_cli}' hook --agent codex " in p.read_text() for p in pinned), pinned
        log(f"The app's runner pinned {', '.join(p.name for p in pinned)}, running {new_cli}")

        # A stand-in agent: a long-lived process in the pane that keeps working.
        beat, agent_pid = home / "agent.beat", home / "agent.pid"
        run("tmux", "-L", server, "send-keys", "-t", pane,
            f"sh -c 'echo $$ > {agent_pid}; while :; do echo . >> {beat}; sleep 0.2; done'", "Enter", env=env)
        wait("the stand-in agent", lambda: beat.exists() and agent_pid.exists())
        agent = int(agent_pid.read_text())
        terminals = panes()
        log(f"tmux panes: {terminals}; stand-in agent pid {agent}")

        def survived(when):
            assert panes() == terminals, (panes(), terminals)
            os.kill(agent, 0)
            count = beat.stat().st_size
            wait("the agent to keep working", lambda: beat.stat().st_size > count, 5)
            assert int(agent_pid.read_text()) == agent
            assert "Keep" in run(old_cli, "--json", "workspace", "list", env=env).stdout
            assert tree["id"] in run(old_cli, "--json", "worktree", "list", env=env).stdout
            # The runner's hook socket, where every pane's agent hooks report: no daemon deletes another's (ov-1665).
            with socket.socket(socket.AF_UNIX) as hooks:
                hooks.connect(str(runtime / "h.sock"))
            log(f"{when}: same tmux panes ({terminals}), agent pid {agent} alive and still writing; "
                "workspace and worktree listed; the hook socket answers")

        def untouched(old):
            assert old_answers() == old, "the old runner was disturbed"
            assert not (release_root / "current").is_symlink()
            assert not any(path.exists() for path in plists)
            assert not (home / "probe.log").exists()
            assert new_cli.readlink() == old_cli

        old = old_answers()
        log("PHASE 1: a build the app's runner couldn't read after the move is refused")
        database = runtime / "farcooler.db"
        schema = int(data_folder(runtime)["schema"])

        def set_schema(value):
            with sqlite3.connect(database, timeout=10) as conn:
                conn.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", (str(value),))

        HANDOFF["publish"](feed, 899999, profile)
        # Make the database look one schema older than the new build writes.
        set_schema(schema - 1)
        try:
            code, output = installer("one-way")
        finally:
            set_schema(schema)
        assert code and "Nothing was changed. A failed move couldn't be undone automatically" in output, output
        untouched(old)
        log(f"Refused with the old runner (pid {old}) untouched: no release selected, no plist, app never asked")

        app_build = int(plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleVersion"])
        if app_build < 6601:
            log(f"PHASE 1b: app build {app_build} couldn't run the link's hooks after an undo, so the move is refused")
            code, output = installer("undo would refuse hooks")
            assert code and "If this move had to be undone, the app's runner couldn't run the hooks" in output, output
            assert f"Far Cooler Canary build {app_build} runs only hooks that call its own CLI" in output, output
            assert "Nothing was changed." in output, output
            untouched(old)
            log("Refused with the old runner untouched. Updating the scratch app to this build, as the refusal says")
            for name in ("farcoolerd", "farcooler"):
                shutil.copy(profile / name, app / RESOURCES / name)
                run("/usr/bin/codesign", "-f", "-s", "-", app / RESOURCES / name)
            info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
            info["CFBundleVersion"] = "899999"
            (app / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
            run("/bin/launchctl", "bootout", app_job, env=env)
            wait("the old runner to stop", lambda: not loaded(app_job))
            run("/bin/launchctl", "bootstrap", domain, app_plist, env=env)
            old = wait("the updated app runner", old_answers)
            schema = int(data_folder(runtime)["schema"])
            survived("After the app update")

        log("PHASE 2: the new runner never answers within its 30 seconds")
        hung_source = temp / "hung.c"
        marker = home / "hung.pid"
        hung_source.write_text('#include <stdio.h>\n#include <unistd.h>\nint main(void) {\n'
                               f'  FILE *f = fopen("{marker}", "w"); fprintf(f, "%d", getpid()); fclose(f);\n'
                               '  for (;;) pause();\n}\n')
        hung = temp / "hung-daemon"
        run("/usr/bin/cc", hung_source, "-o", hung)
        run("/usr/bin/codesign", "-f", "-s", "-", hung)
        feed.publish(900000, profile / "farcooler", hung, profile / "farcooler-lfs-filter")
        served = data_folder(runtime)
        describe("while the old runner serves, before the move", served)
        began = time.monotonic()
        with Watch(endpoint) as watch:
            code, output = installer("failing")
            # Nothing runs between the installer and this but the wait.
            restored = wait("the old runner to answer again", old_answers)
            time.sleep(0.2)
        took = time.monotonic() - began
        assert code and "The app's runner is back on and answering." in output, output
        notice = "This moves the runner out of Far Cooler Canary for the first time."
        command = printed_command(output)
        assert notice in output and command.startswith(
            f"launchctl bootout {gui}/{BOOTSTRAP}; launchctl bootout {job}; "), output
        assert command.endswith(f"FARCOOLER_SERVICE_PROBE=register '{app.resolve()}/Contents/MacOS/FarCooler'")
        assert output.index(command) < output.index("The move failed")
        assert marker.is_file(), "launchd never started the hung runner"
        assert took >= 30, took
        assert (home / "probe.log").read_text().split() == ["unregister", "register"]
        assert restored != old
        assert not loaded(job) and not loaded(login_job)
        assert not (release_root / "current").is_symlink()
        assert not any(path.exists() for path in plists)
        assert new_cli.readlink() == old_cli
        log(f"OLD RUNNER ANSWERING AGAIN: {app_job} pid {restored} (was {old}), with no person involved")
        log(f"DOWNTIME, failed move: {watch.outage(old):.1f}s with no runner accepting connections "
            f"(installer ran {took:.1f}s)")
        assert run(old_cli, "status", env=env).returncode == 0
        assert (runtime / "install-id").read_text().strip() == install_id
        survived("After the failed move")
        stopped = json.loads((home / "snapshot-unregister.json").read_text())
        resumed = json.loads((home / "snapshot-register.json").read_text())
        describe("with the old runner stopped, before the new one", stopped)
        describe("after the failed new one, before the old restarts", resumed)
        compare(stopped, resumed, "across the failed new runner")
        assert stopped["bytes"] == resumed["bytes"] and stopped["dump"] == resumed["dump"]
        recovered = data_folder(runtime)
        describe("after recovery", recovered)
        compare(served, recovered, "before the move -> after recovery")

        log("PHASE 3: the installer is killed while it waits, and a person runs the printed command")
        marker.unlink()
        feed.publish(900001, profile / "farcooler", hung, profile / "farcooler-lfs-filter")
        process = start_installer()
        wait("the hung runner to start", marker.is_file, 60)
        os.killpg(process.pid, signal.SIGKILL)
        output = process.communicate(timeout=10)[0]
        command = printed_command(output)
        assert peer_pid(endpoint) is None and not loaded(app_job), "nothing should have recovered yet"
        # The runner's own plist, and no login helper: launchd loads an Aqua job at login by itself (ov-1641).
        assert (release_root / "current").is_symlink() and plists[0].exists() and not plists[1].exists()
        log("Installer killed: no runner answers, the app agent is unregistered, the new release is selected")
        log(f"Running exactly what it printed: {command}")
        # A step that finds nothing to undo fails, and the next one still runs.
        run("/bin/sh", "-c", command, env=env)
        restored = wait("the old runner to answer after the command", old_answers, 40)
        assert not loaded(job) and not loaded(login_job) and not any(path.exists() for path in plists)
        assert not (release_root / "current").is_symlink()
        assert new_cli.readlink() == old_cli
        log(f"OLD RUNNER ANSWERING AGAIN after the one command: pid {restored}")
        survived("After the manual command")

        log("PHASE 4: a dry run with the app open changes nothing and says to quit it")
        before = restored
        served = data_folder(runtime)
        describe("while the old runner serves, before the good move", served)
        (home / "snapshot-unregister.json").unlink()
        HANDOFF["publish"](feed, 900002, profile)
        releases = sorted(p.name for p in (release_root / "releases").glob("*"))
        probes = (home / "probe.log").read_text()
        # The app holds this lock while it's open (AppControl.swift).
        with open(runtime / "app.sock.lock", "a") as app_open:
            fcntl.flock(app_open, fcntl.LOCK_EX)
            code, output = installer("dry run", "--dry-run")
        assert code == 0, output
        for line in ("Dry run: the move's checks passed and nothing was changed.",
                     "It would install standalone canary runner build 900002.",
                     f"It would stop the app's runner, unregister the app's LaunchAgent, and start {job}.",
                     "No engine agents are running now, so the move ends none.",
                     "Quit Far Cooler Canary before the move.",
                     "If the new runner fails, the installer turns the app's runner back on by itself."):
            assert line in output, (line, output)
        assert f"{new_cli} -> {release_root}/current/farcooler-canary (now {old_cli})" in output, output
        # Phases 2 and 3 left releases and app probes behind; the dry run adds none.
        assert old_answers() == before, "the old runner was disturbed"
        assert not (release_root / "current").is_symlink()
        assert not any(path.exists() for path in plists)
        assert new_cli.readlink() == old_cli
        assert (home / "probe.log").read_text() == probes, "the dry run asked the app to act"
        assert sorted(p.name for p in (release_root / "releases").glob("*")) == releases
        assert not (home / "snapshot-unregister.json").exists()
        compare(served, data_folder(runtime), "before the dry run -> after it")
        survived("After the dry run")
        log("Dry run printed the plan; old runner, links, plists, releases and data folder untouched")

        log("PHASE 5: the same Mac then moves with a good build, with a web tab open on the runner")
        tab = WebTab(new_cli.with_name("farcoolerd-canary"), env).__enter__()
        wait("the web tab to reach the old runner", lambda: tab.connected(0), 30)
        log(f"Web tab open on the old runner (pid {before})")
        with Watch(endpoint) as watch:
            moving = time.monotonic()
            code, output = installer("good")
            assert code == 0 and "build 900002 is running" in output, output
            moved = time.monotonic()
            time.sleep(0.2)
        new = job_pid(job)
        assert new and peer_pid(endpoint) == new and not loaded(app_job)
        log(f"DOWNTIME, successful move: {watch.outage(before):.1f}s; {job} pid {new} answers")
        log(f"The move took {moved - moving:.1f}s with the web tab reconnecting")
        wait("the web tab to reach the new runner", lambda: tab.connected(moved), 30)
        assert job_pid(job) == new and peer_pid(endpoint) == new, "the tab's relay started a runner of its own"
        log(f"WEB TAB back on the new runner (pid {new}): {tab.summary()}")
        assert (runtime / "install-id").read_text().strip() == install_id
        survived("After the successful move")
        stopped = json.loads((home / "snapshot-unregister.json").read_text())
        after = data_folder(runtime)
        describe("with the old runner stopped, before the good move", stopped)
        describe("with the new runner serving", after)
        compare(stopped, after, "old runner stopped -> new runner serving")
        compare(served, after, "before the move -> new runner serving")
        # The migration question, answered by what happened: the new build
        # opened the app build's database and ran no migration.
        assert int(after["schema"]) == schema
        log(f"SCHEMA: the app's runner and the new build both use schema {schema}; no migration ran")

        log("PHASE 6: `runner update` once, from the standalone CLI the move linked")
        assert new_cli.readlink() == release_root / "current/farcooler-canary"
        assert all(p.is_file() for p in pinned), pinned
        log(f"The hooks the app's runner pinned now run the standalone CLI through {new_cli}")
        HANDOFF["publish"](feed, 900003, profile)
        with Watch(endpoint) as watch:
            updating = time.monotonic()
            update = run(new_cli, "runner", "update", env=env)
            updated_at = time.monotonic()
            time.sleep(0.2)
        log("  runner update: " + (update.stdout + update.stderr).strip().replace("\n", "\n  runner update: "))
        assert "build 900003 is running" in update.stdout, update.stdout + update.stderr
        updated = job_pid(job)
        assert updated and updated != new and peer_pid(endpoint) == updated
        assert release_build(release_root / "current") == 900003
        log(f"DOWNTIME, runner update: {watch.outage(new):.1f}s; {job} pid {updated} (was {new}) answers")
        log(f"The update took {updated_at - updating:.1f}s with the web tab reconnecting")
        wait("the web tab to reach the updated runner", lambda: tab.connected(updated_at), 30)
        assert job_pid(job) == updated and peer_pid(endpoint) == updated, "the tab's relay started a runner of its own"
        tab.__exit__()
        log(f"WEB TAB back on the updated runner (pid {updated}): {tab.summary()}")
        survived("After runner update")
        again = run(new_cli, "runner", "update", env=env)
        assert "build 900003 is up to date" in again.stdout, again.stdout + again.stderr
        assert job_pid(job) == updated
        log("A second `runner update` found build 900003 current and left the runner alone")
        # The standalone runner runs git itself here (ov-1665: its launchd PATH must find git). Last, because the
        # worktree opens a pane that `survived` would count.
        made = json.loads(run(new_cli, "--json", "worktree", "create", "repo", "git-check", "--branch", "git-check",
                              "--workspace", "Keep", env=env).stdout)
        assert made["id"] and "git-check" in run("git", "-C", repo, "worktree", "list", env=env).stdout, made
        log("The standalone runner ran git: it created worktree git-check")
        log("PASS")
    except BaseException:
        if tab:
            tab.__exit__()
            log(f"web tab: {tab.summary()}")
        runner_log = home / "app-runner.log"
        if runner_log.exists():
            log(f"old runner log tail:\n{runner_log.read_text()[-3000:]}")
        raise
    finally:
        for target in (login_job, job, app_job):
            run("/bin/launchctl", "bootout", target, check=False)
        for target in (login_job, job, app_job):
            wait(f"{target} to unload", lambda target=target: not loaded(target))
        if server:
            run("tmux", "-L", server, "kill-server", env=env, check=False)


def release_build(current):
    return int(os.readlink(current).split("/")[-1].split("-")[0])


def main():
    if sys.argv[1:2] == ["--snapshot"]:
        home, action = pathlib.Path(sys.argv[2]), sys.argv[3]
        state = data_folder(home / RUNTIME)
        (home / f"snapshot-{action}.json").write_text(json.dumps(state))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=pathlib.Path)
    parser.add_argument("profile", type=pathlib.Path)
    parser.add_argument("--app-runs-this-build", action="store_true",
                        help="the scratch app's runner is the new build's, as after the app updates to it")
    args = parser.parse_args()
    profile = args.profile.resolve()
    built = (profile / "farcooler").read_bytes()
    # A CLI without the scratch labels would act on this account's real jobs.
    if any(label.encode() not in built for label in (STANDALONE, BOOTSTRAP, APP)) or any(
            label in built for label in (b"com.farcooler.daemon.canary.standalone",
                                         b"com.farcooler.daemon.canary.bootstrap")):
        raise SystemExit("Build the CLI with the three rehearsal labels first. See this script's help.")
    jobs = [f"{domain}/{UID}/{label}" for domain in ("user", "gui") for label in (STANDALONE, BOOTSTRAP, APP)]
    if UID == 0 or any(loaded(job) for job in jobs):
        raise SystemExit("Run as a regular Mac user with the rehearsal's jobs unloaded.")
    agents = pathlib.Path.home() / "Library/LaunchAgents"

    def real_account():
        """Read only: what this rehearsal must leave exactly as it was."""
        return (sorted((p.name, p.stat().st_mtime_ns) for p in agents.glob("*")),
                job_pid(f"gui/{UID}/com.farcooler.daemon.canary"),
                [loaded(f"{domain}/{UID}/com.farcooler.daemon.canary.standalone") for domain in ("user", "gui")])

    before = real_account()
    with tempfile.TemporaryDirectory(dir=os.environ.get("FARCOOLER_SCRATCH")) as temp:
        temp = pathlib.Path(temp)
        # Only this alias is outside scratch: sun_path can't fit the socket's
        # name beneath the scratch directory.
        short = pathlib.Path("/tmp") / ("f" + uuid.uuid4().hex[:6])
        short.symlink_to(temp, target_is_directory=True)
        HIDDEN.extend([(str(temp.resolve()), "$SCRATCH"), (str(temp), "$SCRATCH"),
                       ("/private" + str(short), "$SCRATCH"), (str(short), "$SCRATCH"),
                       (str(profile), "$BUILD"), (str(pathlib.Path.home()), "~"), (f"/{UID}/", "/$UID/")])
        try:
            feed = runpy.run_path(str(ROOT / "scripts/mac-runner-package-test.py"))["FixtureFeed"](temp)
            rehearse(args.app.resolve(), profile, temp, short / "m", feed, args.app_runs_this_build)
        finally:
            short.unlink()
            after = real_account()
            same = before == after
            log(f"Real account unchanged (~/Library/LaunchAgents names and times, the app agent's pid, "
                f"no real standalone job): {same}")
            assert same, (before, after)


if __name__ == "__main__":
    main()
