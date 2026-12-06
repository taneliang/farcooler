#!/usr/bin/env python3
"""Summarize a landing gate's Rust plan from its *-timings.jsonl files (ov-1656).

Usage: rust-span.py LOGDIR...   Prints each Rust step's seconds and the plan's
span: first Rust step start to last Rust step end, across rust, rust-lints and
rust-features.
"""
import json, sys
from pathlib import Path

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
    span = max(r["end_monotonic"] for r in rows) - t0
    print(f"  Rust plan span: {span:.0f} s ({span/60:.1f} min)")
