#!/usr/bin/env python3
"""End-to-end lifetime checks for lane-gate's self-test process tree."""
import importlib.util
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
import process_guard  # noqa: E402
GATE = SCRIPTS / 'lane-gate.py'
# The waits below are for an event: the fixture is ready, the runner stops, the owner exits. A busy machine puts that off
# by any amount (ov-2140: the fixture's part waited for a place behind every other self-test), so no clock ends them.
# What ends one is the self-test going this long with no output and no CPU used anywhere in its tree: a hang.
STALL = 300
HANG = 3600  # a last resort, for a hang that keeps polling and so never looks stalled
START_CEILING = 300  # FixtureProcessGroups only: one small program, which waits for no place
EXIT_CEILING = 300
REAP_CEILING = 120
SLOTS_ENV = 'FC_SELF_TEST_SLOTS'  # gate_self_tests.SLOTS_ENV


def processes():
    result = subprocess.run(['ps', '-axo', 'pid=,ppid=,stat=,command='], capture_output=True, text=True, check=True)
    rows = {}
    for line in result.stdout.splitlines():
        fields = line.strip().split(None, 3)
        if len(fields) == 4 and not fields[2].startswith('Z'):
            rows[int(fields[0])] = (int(fields[1]), fields[3])
    return rows


def wait_for(event, owner, log, watch):
    """Wait for `event()`; False when `owner` exits without it, or its whole tree stalls for STALL."""
    started = quiet_since = time.monotonic()
    before = None
    while time.monotonic() - started < HANG:
        if event():
            return True
        if owner.poll() is not None:
            return event()
        watch()
        # CPU of the self-test's tree only: this test's own polling is not progress.
        now = (process_guard.tree_cpu(owner.pid), log.stat().st_size)
        if before is None or now[0] is None or now[1] != before[1] or any(
                cpu > before[0].get(pid, 0) for pid, cpu in now[0].items()):
            quiet_since, before = time.monotonic(), now if now[0] is not None else None
        elif time.monotonic() - quiet_since >= STALL:
            return False
        time.sleep(.05)
    return False


def observe(root, known):
    rows = processes()
    parents = {root} | {pid for pid, cmd in known.items() if pid in rows and rows[pid][1] == cmd}
    while True:
        children = {pid for pid, (ppid, _) in rows.items() if ppid in parents} - parents
        if not children:
            break
        parents.update(children)
    for pid in parents - {root}:
        if pid in rows:
            known[pid] = rows[pid][1]
    return rows


class SelfTestLifetime(unittest.TestCase):
    def exercise(self, kill):
        with tempfile.TemporaryDirectory(prefix='lane-lifetime-') as temp:
            ready = Path(temp) / 'ready'
            log = Path(temp) / 'output'
            env = {**os.environ, 'TMPDIR': temp}
            # A landing check asks this run to prove what gate-test-fixture-test.py does too (ov-1876).
            scarce = os.environ.get('FC_SELF_TEST_SCARCE')
            if scarce:
                spec = importlib.util.spec_from_file_location('fixture_test', SCRIPTS / 'gate-test-fixture-test.py')
                fixture_test = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(fixture_test)
                env = fixture_test.scarce_env(Path(temp))
            env.update({'HEAVY_LOCK_HELD': '1', 'FC_SELF_TEST_READY': str(ready)})
            env.pop('FC_SELF_TEST_PAUSE', None)
            if kill:
                env['FC_SELF_TEST_PAUSE'] = '1'
                # Side by side only for the normal run, as a landing check runs these cases (gate_self_tests.take):
                # CI's step names places for all four (ov-1966).
                env.pop(SLOTS_ENV, None)
            known = {}
            with log.open('w') as output:
                owner = subprocess.Popen([sys.executable, str(GATE), '--self-test'], env=env,
                                         stdout=output, stderr=subprocess.STDOUT)
                try:
                    watch = lambda: observe(owner.pid, known)
                    self.assertTrue(wait_for(ready.exists, owner, log, watch),
                                    f'real guard fixture never started (owner exit={owner.poll()})\n{log.read_text()}')
                    runner_pid, fixture_pid = map(int, ready.read_text().split())
                    rows = processes()
                    if fixture_pid in rows:
                        known[fixture_pid] = rows[fixture_pid][1]
                    if kill:
                        # The runner publishes PIDs just before it stops itself.
                        def stopped():
                            status = subprocess.run(['ps', '-p', str(runner_pid), '-o', 'stat='],
                                                    capture_output=True, text=True).stdout.strip()
                            return status.startswith('T')
                        self.assertTrue(wait_for(stopped, owner, log, watch),
                                        f'fixture runner did not stop\n{log.read_text()}')
                        owner.kill()
                    # Observe descendants until the owner's exit so survivors
                    # that are subsequently reparented can still be checked.
                    self.assertTrue(wait_for(lambda: owner.poll() is not None, owner, log, watch),
                                    f'self-test never ended (no output or CPU for {STALL} s, or {HANG} s in all)\n{log.read_text()}')
                    self.assertEqual(owner.poll(), -signal.SIGKILL if kill else 0, log.read_text())
                    if scarce and not kill:
                        self.assertIn('lane-gate self-test: ok', log.read_text())
                    deadline = time.monotonic() + REAP_CEILING
                    while True:
                        rows = observe(owner.pid, known)
                        alive = {pid: cmd for pid, cmd in known.items()
                                 if pid in rows and rows[pid][1] == cmd}
                        if not alive or time.monotonic() >= deadline:
                            break
                        time.sleep(.1)
                    self.assertFalse(alive, f'self-test left processes alive: {alive}')
                finally:
                    if owner.poll() is None:
                        owner.kill()
                    owner.wait()
                    rows = observe(owner.pid, known)
                    for pid, cmd in known.items():
                        if pid in rows and rows[pid][1] == cmd:
                            try:
                                os.kill(pid, signal.SIGKILL)
                            except ProcessLookupError:
                                pass

    def test_killed_self_test(self):
        self.exercise(True)

    def test_normal_self_test(self):
        self.exercise(False)


class FixtureProcessGroups(unittest.TestCase):
    def exercise(self, args, outcome):
        with tempfile.TemporaryDirectory(prefix='fixture-lifetime-') as tmp:
            ready = Path(tmp) / 'ready'
            env = {**os.environ, 'FC_SELF_TEST_READY': str(ready), 'FC_SELF_TEST_PAUSE': '1',
                   'FC_SELF_TEST_FAIL': '1' if outcome == 'fail' else ''}
            env.pop(SLOTS_ENV, None)  # as in a landing check: one after another (ov-1966)
            with tempfile.TemporaryFile(mode='w+') as log:
                owner = subprocess.Popen([sys.executable, *args], env=env,
                                         stdout=log, stderr=subprocess.STDOUT,
                                         start_new_session=True)
                groups = {owner.pid}

                def observe_groups():
                    listing = subprocess.check_output(
                        ['ps', '-axo', 'pid=,ppid=,pgid=,stat='], text=True)
                    rows = {}
                    for line in listing.splitlines():
                        pid, parent, group, state = line.split()
                        rows[int(pid)] = (int(parent), int(group), state)
                    # Follow children of the owner and of previously observed
                    # groups, even after those groups have been reparented.
                    tracked = {pid for pid, (_, group, _) in rows.items() if group in groups}
                    while True:
                        children = {pid for pid, (parent, _, _) in rows.items()
                                    if parent in tracked} - tracked
                        if not children:
                            break
                        tracked.update(children)
                    groups.update(rows[pid][1] for pid in tracked)
                    return rows

                def output():
                    log.seek(0)
                    return log.read()

                try:
                    deadline = time.monotonic() + START_CEILING
                    ready_pids = []
                    rows = {}
                    while owner.poll() is None and time.monotonic() < deadline:
                        # Read the announcement before taking the snapshot. The
                        # worker holds the fixtures here until we signal it. A
                        # prior ps scan can miss a PID that is published later.
                        if not ready_pids and ready.exists():
                            ready_pids = list(map(int, ready.read_text().split()))
                        rows = observe_groups()
                        if ready_pids:
                            worker, *fixtures = ready_pids
                            if (worker in rows and rows[worker][2].startswith('T')
                                    and fixtures and all(pid in rows and not rows[pid][2].startswith('Z')
                                                         for pid in fixtures)):
                                groups.update(rows[pid][1] for pid in fixtures)
                                break
                        time.sleep(.05)
                    else:
                        self.fail(f'self-test never paused with live fixtures '
                                  f'(ready PIDs={ready_pids}, owner exit={owner.poll()})\n'
                                  f'last ps rows (pid: (ppid, pgid, stat)): {rows}\n{output()}')

                    if isinstance(outcome, signal.Signals):
                        owner.send_signal(outcome)
                    else:
                        os.kill(worker, signal.SIGCONT)
                    expected = {'pass': 0, 'fail': 1, signal.SIGTERM: 143, signal.SIGKILL: -9}[outcome]
                    deadline = time.monotonic() + EXIT_CEILING
                    while owner.poll() is None and time.monotonic() < deadline:
                        observe_groups()
                        time.sleep(.1)
                    self.assertEqual(owner.poll(), expected, output())

                    deadline = time.monotonic() + 15
                    while True:
                        live = {group for _, group, state in observe_groups().values()
                                if group in groups and not state.startswith('Z')}
                        if not live or time.monotonic() >= deadline:
                            break
                        time.sleep(.1)
                    self.assertFalse(live, f'self-test left process groups alive: {sorted(live)}')
                finally:
                    if owner.poll() is None:
                        owner.kill()
                    owner.wait()
                    for group in {g for _, g, state in observe_groups().values()
                                  if g in groups and not state.startswith('Z')}:
                        try:
                            os.killpg(group, signal.SIGKILL)
                        except ProcessLookupError:
                            pass

    @unittest.skipUnless(shutil.which('tmux') and shutil.which('lsof'), 'needs tmux and lsof')
    def test_tmux_self_test(self):
        for outcome in ('pass', 'fail', signal.SIGTERM, signal.SIGKILL):
            with self.subTest(outcome=outcome):
                self.exercise([str(SCRIPTS / 'tmux-leak-check.py'), '--self-test'], outcome)

    @unittest.skipUnless(shutil.which('cargo'), 'needs cargo')
    def test_process_guard_self_test(self):
        for outcome in ('pass', 'fail', signal.SIGTERM, signal.SIGKILL):
            with self.subTest(outcome=outcome):
                self.exercise([str(SCRIPTS / 'process_guard_test.py'), '--failfast',
                               'ProcessGuardTests.test_real_cargo_test_dies_with_owner'], outcome)


if __name__ == '__main__':
    unittest.main()
