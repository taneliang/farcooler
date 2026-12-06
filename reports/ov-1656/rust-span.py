#!/usr/bin/env python3
"""Summarize a landing gate's Rust plan from its *-timings.jsonl files (ov-1656).

Usage: rust-span.py LOGDIR...   Prints each Rust step's seconds and the plan's
span: first Rust step start to last Rust step end, across rust, rust-lints and
rust-features. Also prints the span from the first cargo step, which leaves out
the quick phase and any wait for load or the machine-wide heavy-job lock, and
the full nextest run's test counts (the largest "N tests run" summary).
"""
import json, re, sys
from pathlib import Path

SUMMARY = re.compile(r"Summary \[\s*[\d.]+s\] (\d+) tests? run: (\d+) passed.*?(\d+) skipped")

for d in sys.argv[1:]:
    rows = []
    for f in sorted(Path(d).glob("rust*-timings.jsonl")):
        rows += [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
    if not rows:
        print(f"{d}: no Rust timings"); continue
    t0 = min(r["start_monotonic"] for r in rows)
    print(f"== {d}")
    for r in sorted(rows, key=lambda r: r["start_monotonic"]):
        if r["seconds"] < 0.5 and r["result"].startswith("skipped"):
            continue
        print(f"  {r['job']:<14} {r['start_monotonic']-t0:7.0f} +{r['seconds']:6.0f}  {r['result'][:10]:<10} {r['command'][:90]}")
    end = max(r["end_monotonic"] for r in rows)
    span = end - t0
    print(f"  Rust plan span: {span:.0f} s ({span/60:.1f} min)")
    cargo = [r["start_monotonic"] for r in rows if r["command"].lstrip().startswith("cargo ")]
    if cargo:
        print(f"  from the first cargo step: {end - min(cargo):.0f} s")
    best = None
    for log in Path(d).glob("rust-*.log"):
        for m in SUMMARY.finditer(log.read_text(errors="replace")):
            run = int(m.group(1))
            if best is None or run > best[0]:
                best = (run, int(m.group(2)), int(m.group(3)))
    if best:
        print(f"  full run: {best[0]} tests run, {best[1]} passed, {best[2]} skipped")
