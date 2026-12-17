#!/usr/bin/env python3
"""The rust lane of landing checks, from the logs the engine keeps: build against test time, and the slowest tests.

    python3 reports/ov-1892/breakdown.py <output-wf1-... folder>... [--slowest 20]
"""
import argparse
import json
from pathlib import Path
import re

TEST = re.compile(r"^ +(?:PASS|LEAK|FAIL|TIMEOUT) +\[ *([\d.]+)s\] +(?:\([^)]*\) +)?(\S+) (\S+)$", re.M)


def seconds(text):
    return sum(float(n) * {"m": 60, "s": 1}[unit] for n, unit in re.findall(r"([\d.]+)(m|s)", text))


def read(folder):
    """One check: its wall time, the rust lane's end, compile time, and [(seconds, binary, test)] of its nextest runs."""
    rows = [json.loads(line) for t in folder.glob("*-timings.jsonl") for line in t.read_text().splitlines()]
    start = min(r["start_monotonic"] for r in rows)
    rust = [json.loads(line) for line in (folder / "rust-timings.jsonl").read_text().splitlines()]
    # The step that only builds the area's tests, where the check has one; the run's own log then adds next to nothing.
    build, run = sum(r["seconds"] for r in rust if " --no-run " in r["run"]), 0.0
    tests = []
    for log in folder.glob("rust-[0-9]*.log"):
        text = log.read_text(errors="replace")
        if "Starting " not in text:
            continue
        build += sum(seconds(x) for x in re.findall(r"Finished .* in ([\dms. ]+)$", text, re.M))
        run += sum(float(x) for x in re.findall(r"Summary \[ *([\d.]+)s\]", text))
        tests += [(float(s), binary, name) for s, binary, name in TEST.findall(text)]
    return (max(r["end_monotonic"] for r in rows) - start, max(r["end_monotonic"] for r in rust) - start, build, run, tests)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folders", nargs="+", type=Path)
    parser.add_argument("--slowest", type=int, default=0)
    args = parser.parse_args()
    print("| check | all lanes | rust lane | build | tests run | test time | daemon tests | in a row | at once |\n|" + " --- |" * 9)
    for folder in args.folders:
        wall, rust, build, run, tests = read(folder)
        total = sum(t[0] for t in tests)
        daemon = sum(t[1].startswith("farcooler-daemon") for t in tests)
        print(f"| {folder.name[:18]} | {wall:.0f} | {rust:.0f} | {build:.0f} | {len(tests)} | {run:.0f} | {daemon} | {total:.0f} | "
              f"{total / run if run else 0:.1f} |")
        for took, binary, name in sorted(tests, reverse=True)[:args.slowest]:
            print(f"    {took:6.1f}  {binary} {name}")


if __name__ == "__main__":
    main()
