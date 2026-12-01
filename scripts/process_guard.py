#!/usr/bin/env python3
"""Own a command's session even when its calling gate is killed (ov-1138).

A finally block cannot run after SIGKILL. A separate supervisor owns the
command and watches a pipe held only by the gate. EOF means the gate went
away; a finished command means its remaining children must go too. Only the
new session created here is signaled, including nextest's separate test groups.
Daemons/tmux servers that leave the session remain the responsibility of
tmux-leak-check's private TMUX_TMPDIR checks.
"""
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time


def run(argv, *, cwd=None, env=None, stdout=None, stderr=None, timeout=0, idle=0):
    """A subprocess.run result, with an out-of-process lifetime owner."""
    read, write = os.pipe()
    supervisor = None
    try:
        # The writer is CLOEXEC and is never passed on: children cannot keep
        # the owner alive accidentally. The supervisor gets only the reader.
        supervisor = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), '--supervise', str(read),
             str(timeout), str(idle), *argv],
            cwd=cwd, env=env, stdout=stdout, stderr=stderr, pass_fds=(read,), start_new_session=True,
        )
        os.close(read)
        read = None
        return subprocess.CompletedProcess(argv, supervisor.wait())
    finally:
        os.close(write)
        if read is not None:
            os.close(read)
        if supervisor is not None:
            # KeyboardInterrupt also closes the lease; wait for cleanup before
            # allowing a caller to release its heavy-job lock.
            supervisor.wait()


def run_self_test(argv):
    """Wait for fixture cleanup on catchable signals, and leave a lease for SIGKILL."""
    def interrupted(signum, _frame):
        for sig in previous:
            signal.signal(sig, signal.SIG_IGN)
        raise SystemExit(128 + signum)

    previous = {sig: signal.signal(sig, interrupted)
                for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT)}
    try:
        return run(argv).returncode
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def self_test_ready(*pids):
    """Publish exact fixture identities for the lifetime regressions."""
    if ready_file := os.environ.get('FC_SELF_TEST_READY'):
        ready = Path(ready_file)
        pending = ready.with_suffix('.tmp')
        pending.write_text(' '.join(map(str, (os.getpid(), *pids))))
        first_report = not ready.exists()
        pending.replace(ready)
        if first_report and os.environ.get('FC_SELF_TEST_PAUSE'):
            os.kill(os.getpid(), signal.SIGSTOP)
        if os.environ.get('FC_SELF_TEST_FAIL'):
            raise AssertionError('injected self-test failure after fixture startup')


def members(session):
    """Exact PIDs still in our session, even after nextest has been reparented."""
    listing = subprocess.run(['ps', '-axo', 'pid='], capture_output=True, text=True, check=True)
    found = []
    for value in listing.stdout.split():
        pid = int(value)
        try:
            if pid != os.getpid() and os.getsid(pid) == session:
                found.append(pid)
        except ProcessLookupError:
            pass
    return found


def end_session(child):
    """Nextest uses setpgid per test; ending only its own group misses them."""
    # The supervisor itself leads this session and remains alive throughout
    # cleanup, pinning the ID even after the command's PID has been reaped.
    session = os.getsid(0)
    for sig, grace in ((signal.SIGTERM, 1), (signal.SIGKILL, 1)):
        deadline = time.monotonic() + grace
        while True:
            child.poll()
            pids = members(session)
            if not pids:
                break
            for pid in pids:
                try:
                    # Recheck immediately before signaling: never signal a
                    # recycled PID now belonging to someone else's session.
                    if os.getsid(pid) == session:
                        os.kill(pid, sig)
                except ProcessLookupError:
                    pass
            if time.monotonic() >= deadline:
                break
            time.sleep(0.05)
    child.wait()


def tree_cpu(root):
    """Cumulative CPU by PID, including descendants in other process groups."""
    try:
        listing = subprocess.run(['/bin/ps', '-axo', 'pid=,ppid=,time='],
                                 capture_output=True, text=True, check=True, timeout=5)
        children = {}
        times = {}
        for line in listing.stdout.splitlines():
            pid, parent, clock = line.split()
            pid, parent = int(pid), int(parent)
            days, sep, clock = clock.rpartition('-')
            seconds = 0
            for part in clock.split(':'):
                seconds = seconds * 60 + float(part)
            times[pid] = seconds + (int(days) * 86400 if sep else 0)
            children.setdefault(parent, []).append(pid)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    if root not in times:
        return None
    found = {}
    pending = [root]
    while pending:
        pid = pending.pop()
        found[pid] = times[pid]
        pending.extend(children.get(pid, ()))
    return found


def supervise(read, timeout, idle, argv):
    child = None
    try:
        # Cancellation may target the runner's whole process group. Keep the
        # supervisor outside that group so it can still reap separate test
        # groups. Stay in our session, which bounds cleanup to this run.
        # This standalone supervisor has no threads; preexec_fn also supports
        # the system Python 3.9 (Popen's process_group requires Python 3.11).
        started = time.monotonic()
        child = subprocess.Popen(argv, preexec_fn=os.setpgrp)
        sample_every = min(15, idle / 4)
        next_sample = quiet_since = started
        previous_cpu = previous_size = None
        while child.poll() is None:
            now = time.monotonic()
            if timeout and now - started >= timeout:
                return 124
            if idle and now >= next_sample:
                next_sample = now + sample_every
                cpu, size = tree_cpu(child.pid), os.fstat(1).st_size
                active = cpu is not None and previous_cpu is not None and any(
                    total > previous_cpu.get(pid, 0) for pid, total in cpu.items())
                if cpu is None or previous_cpu is None or size != previous_size or active:
                    quiet_since = now
                elif now - quiet_since >= idle and child.poll() is None:
                    print(f'process-guard: failed after {idle:g}s without output or CPU activity',
                          file=sys.stderr, flush=True)
                    return 124
                previous_cpu, previous_size = cpu, size
            if select.select([read], [], [], 0.1)[0] and not os.read(read, 1):
                return 125  # owner gone; no caller remains to receive this
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    except OSError as error:
        print(f'process-guard: {error}', file=sys.stderr)
        return 127
    finally:
        if child is not None:
            end_session(child)
        os.close(read)


def retry_network(timeout, argv):
    """Each attempt has its own owned session, cleaned up before the next."""
    # The cold typeshare install compiles, so it has a long deadline. Cut
    # short a quiet stall there before the enclosing step's idle window.
    idle = 300 if timeout > 600 else 0
    env = {**os.environ, "CARGO_NET_RETRY": "0", "npm_config_fetch_retries": "0",
           "GIT_TERMINAL_PROMPT": "0"}
    command = " ".join(argv[:1] if argv[0] in {"curl", "wget"} else argv[:2])
    for attempt in (1, 2):
        code = run(argv, env=env, timeout=timeout, idle=idle).returncode
        if code == 0:
            return 0
        if code == 124:
            reason = f'timed out (limit {timeout:g}s or {idle:g}s idle)' if idle else f'timed out after {timeout:g}s'
        else:
            reason = f'exited {code}'
        action = 'retrying once' if attempt == 1 else 'both attempts failed'
        print(f'landing network: {command} {reason}, {action}', file=sys.stderr, flush=True)
    return code


if __name__ == '__main__':
    if len(sys.argv) > 5 and sys.argv[1] == '--supervise':
        sys.exit(supervise(int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5:]))
    if len(sys.argv) > 3 and sys.argv[1] == '--network':
        sys.exit(retry_network(float(sys.argv[2]), sys.argv[3:]))
    sys.exit('process_guard.py is imported by lane-gate and tmux-leak-check')
