#!/usr/bin/env python3
"""sample.py OUT SECONDS: every 10 s, one line per sample: time, load1, and per builder (FARCOOLER_WORKFLOW_ITEM of the
process, else 'other') its rustc processes, test processes (a binary under a deps/ folder or nextest's), and their threads."""
import os, sys, time, json
out, seconds = sys.argv[1], float(sys.argv[2])
end = time.time() + seconds
with open(out, "a") as f:
    while time.time() < end:
        per = {}
        for pid in os.listdir("/proc"):
            if not pid.isdigit(): continue
            try:
                comm = open(f"/proc/{pid}/comm").read().strip()
                exe = os.readlink(f"/proc/{pid}/exe")
            except OSError: continue
            try: parent = open(f"/proc/{open(f'/proc/{pid}/stat').read().rsplit(')', 1)[1].split()[1]}/comm").read().strip()
            except OSError: parent = ""
            test = "/deps/" in exe or parent == "cargo-nextest"
            if comm != "rustc" and not test: continue
            try:
                env = open(f"/proc/{pid}/environ", "rb").read().split(b"\0")
                threads = int(open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[17])
            except OSError: continue
            item = next((e[24:].decode() for e in env if e.startswith(b"FARCOOLER_WORKFLOW_ITEM=")), "other")
            try:  # the worktree it runs in names its ticket better: test runs clear FARCOOLER_*
                cwd = os.readlink(f"/proc/{pid}/cwd")
                if "/worktrees/" in cwd: item = cwd.split("/worktrees/", 1)[1].split("/")[1].split("-")[0:2]; item = "-".join(item)
            except OSError: pass
            gate = any(e.startswith(b"FC_MACHINE_BUDGET_HELD=") for e in env)
            key = item + ("/gate" if gate else "")
            p = per.setdefault(key, [0, 0, 0])
            if comm == "rustc": p[0] += 1
            elif comm not in ("cargo", "cargo-nextest"): p[1] += 1; p[2] += threads
        f.write(json.dumps({"t": int(time.time()), "load1": os.getloadavg()[0], "per": per}) + "\n"); f.flush()
        time.sleep(10)
