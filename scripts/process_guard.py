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
import shlex
from pathlib import Path
import select
import signal
import subprocess
import sys
import time


def run(argv, *, cwd=None, env=None, stdout=None, stderr=None, timeout=0, idle=0, check_leaks=False):
    """A subprocess.run result, with an out-of-process lifetime owner."""
    read, write = os.pipe()
    supervisor = None
    try:
        # The writer is CLOEXEC and is never passed on: children cannot keep
        # the owner alive accidentally. The supervisor gets only the reader.
        supervisor = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), '--supervise', str(read),
             str(timeout), str(idle), str(int(check_leaks)), *argv],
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
        return run(argv, check_leaks=True).returncode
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


def process_states():
    """Read PID and state even when macOS sandboxing disallows /bin/ps."""
    if sys.platform == 'darwin':
        import ctypes
        proc = ctypes.CDLL('/usr/lib/libproc.dylib')
        count = 4096
        while True:
            pids = (ctypes.c_int * count)()
            found = proc.proc_listallpids(pids, ctypes.sizeof(pids))
            if found <= 0:
                raise OSError('cannot list processes')
            if found < count:
                break
            count *= 2
        # PROC_PIDTBSDINFO starts with two uint32 fields, flags and status.
        info = (ctypes.c_uint32 * 64)()
        for pid in pids[:found]:
            if pid > 0 and proc.proc_pidinfo(pid, 3, ctypes.c_uint64(0), info, ctypes.sizeof(info)) > 0:
                yield pid, info[1] == 5  # SZOMB
        return
    listing = subprocess.run(['ps', '-axo', 'pid=,stat='], capture_output=True, text=True, check=True)
    for line in listing.stdout.splitlines():
        pid, state = line.split()
        yield int(pid), state.startswith('Z')


def describe(pid):
    """'PID, parent PPID: command line' for a leak report (ov-1574).

    A bare PID names nothing once the run is over; the command line and the
    parent say which test started it and what still holds it. Best effort: a
    process that exits mid-read is reported with what was read.
    """
    parent, command = '?', ''
    try:
        if sys.platform == 'darwin':
            import ctypes
            proc = ctypes.CDLL('/usr/lib/libproc.dylib')
            # struct proc_bsdinfo: pbi_ppid is the fifth uint32; pbi_comm is
            # char[16] at byte 48 (after 11 uint32 fields and a reserved one).
            info = (ctypes.c_uint32 * 64)()
            if proc.proc_pidinfo(pid, 3, ctypes.c_uint64(0), info, ctypes.sizeof(info)) > 0:
                parent = str(info[4])
                command = bytes(info)[48:64].split(b'\0')[0].decode(errors='replace')
            # The full argument list needs ps, which macOS sandboxing may refuse.
            listing = subprocess.run(['ps', '-o', 'command=', '-p', str(pid)],
                                     capture_output=True, text=True, timeout=5)
            command = listing.stdout.strip() or command
        else:
            stat = Path(f'/proc/{pid}/stat').read_text()
            # The name in parentheses may hold spaces; the parent is the
            # second field after it.
            parent = stat[stat.rindex(')') + 2:].split()[1]
            raw = Path(f'/proc/{pid}/cmdline').read_bytes().rstrip(b'\0')
            command = shlex.join(arg.decode(errors='replace') for arg in raw.split(b'\0')) if raw else ''
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    return f'{pid}, parent {parent}: {command or "(command line unavailable)"}'


def members(session):
    """Live PIDs still in our session, even after nextest has been reparented."""
    found = []
    for pid, zombie in process_states():
        if pid == os.getpid() or zombie:
            continue
        try:
            if os.getsid(pid) == session:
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


def proc_cpu():
    """Linux CPU in clock ticks; `ps time=` there counts whole seconds (ov-1771).

    A child held to a third of a core by a loaded host adds a whole second
    only every few seconds, which a short idle window reads as no activity.
    macOS ps already prints hundredths, so it keeps the ps listing.
    """
    children, times = {}, {}
    for entry in os.scandir('/proc'):
        if not entry.name.isdigit():
            continue
        try:
            with open(f'/proc/{entry.name}/stat') as f:
                stat = f.read()
        except OSError:
            continue  # exited since the listing
        # The command name is parenthesized and may hold spaces or ')'.
        fields = stat[stat.rindex(')') + 2:].split()
        pid, parent = int(entry.name), int(fields[1])
        times[pid] = int(fields[11]) + int(fields[12])  # utime + stime
        children.setdefault(parent, []).append(pid)
    return children, times


def tree_cpu(root):
    """Cumulative CPU by PID, including descendants in other process groups.

    Values are comparable only with other samples from the same host.
    """
    try:
        if os.path.isfile('/proc/self/stat'):
            children, times = proc_cpu()
            return tree_from(root, children, times)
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
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None
    return tree_from(root, children, times)


def tree_from(root, children, times):
    if root not in times:
        return None
    found = {}
    pending = [root]
    while pending:
        pid = pending.pop()
        found[pid] = times[pid]
        pending.extend(children.get(pid, ()))
    return found


def supervise(read, timeout, idle, check_leaks, argv):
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
        code = child.returncode if child.returncode >= 0 else 128 - child.returncode
        if check_leaks:
            # A normally returning test owns teardown. Give already-exiting
            # children a short chance to disappear before reporting a leak.
            deadline = time.monotonic() + 0.25
            while pids := members(os.getsid(0)):
                if time.monotonic() >= deadline:
                    print(f'process-guard: LEAKED processes {pids} after {shlex.join(argv)}',
                          *(f'process-guard:   {describe(pid)}' for pid in pids),
                          sep='\n', file=sys.stderr, flush=True)
                    return code or 1
                time.sleep(0.05)
        return code
    except OSError as error:
        print(f'process-guard: {error}', file=sys.stderr)
        return 127
    finally:
        try:
            if child is not None:
                try:
                    end_session(child)
                finally:
                    # A listing failure must still end and reap our direct child.
                    if child.poll() is None:
                        child.kill()
                    child.wait()
        finally:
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
    if len(sys.argv) > 6 and sys.argv[1] == '--supervise':
        sys.exit(supervise(int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5] == '1', sys.argv[6:]))
    if len(sys.argv) > 3 and sys.argv[1] == '--network':
        sys.exit(retry_network(float(sys.argv[2]), sys.argv[3:]))
    sys.exit('process_guard.py is imported by lane-gate and tmux-leak-check')
