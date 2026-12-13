#!/usr/bin/env python3
"""Passive sampler for ov-1845: load and heavy-lock queue waits on this machine. Reads /proc and the queue only.

    python3 reports/ov-1845/sample.py --minutes 60 --every 30 > before.tsv

One line per sample: time, 1- and 5-minute load, the runner steps (distinct FARCOOLER_WORKFLOW_ITEM among live
processes), queue tickets, how many of them belong to a step, the oldest waiter's wait in seconds, and the holder.
"""
import argparse
import os
import pathlib
import time

QUEUE = pathlib.Path("/tmp/lane-gate.lock.queue")


def environ(pid):
    try:
        raw = pathlib.Path(f"/proc/{pid}/environ").read_bytes()
    except OSError:
        return {}
    return dict(e.split(b"=", 1) for e in raw.split(b"\0") if b"=" in e)


def steps():
    items = set()
    for d in pathlib.Path("/proc").iterdir():
        if d.name.isdigit():
            item = environ(d.name).get(b"FARCOOLER_WORKFLOW_ITEM")
            if item:
                items.add(item.decode(errors="replace"))
    return sorted(items)


def tickets():
    out = []
    for t in sorted(QUEUE.glob("*.ticket")):
        arrived, _, pid = t.stem.partition("-")
        if pid.isdigit() and pathlib.Path(f"/proc/{pid}").exists():
            env = environ(pid)
            out.append((int(arrived), int(pid), bool(env.get(b"FARCOOLER_WORKFLOW_RUN") or env.get(b"FARCOOLER_NATIVE_HOLD_SOCKETS")),
                        t.read_text(errors="replace").strip()))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--every", type=float, default=30)
    a = ap.parse_args()
    print("time\tload1\tload5\tsteps\ttickets\tstep_tickets\toldest_wait_s\tholder", flush=True)
    end = time.time() + a.minutes * 60
    while time.time() < end:
        l1, l5, _ = os.getloadavg()
        ts = tickets()
        now = time.time_ns()
        waiters = ts[1:]  # the oldest live ticket holds the lock (a passed one sorts first anyway)
        oldest = max(((now - w[0]) / 1e9 for w in waiters if w[0] > 0), default=0)
        holder = ts[0][3].split(", running ")[-1][:60] if ts else "-"
        print(f"{time.strftime('%H:%M:%S')}\t{l1:.1f}\t{l5:.1f}\t{','.join(steps()) or '-'}\t{len(ts)}\t"
              f"{sum(t[2] for t in ts)}\t{oldest:.0f}\t{holder}", flush=True)
        time.sleep(a.every)


if __name__ == "__main__":
    main()
