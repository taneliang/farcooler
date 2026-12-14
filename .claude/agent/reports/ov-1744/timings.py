#!/usr/bin/env python3
"""Summarize the cargo --timings reports one landing check left (ov-1744).

usage: timings.py <worktree | saved out.json> [out.json]

Finds every target/**/cargo-timings/cargo-timing-*.html under the worktree (the
gate's target/ and the targets beside it, crates/web's own included), and prints
one row per cargo command: its target, start time, total time, units compiled,
and the command line. Then, per target and over all host-debug targets, how many
times each (crate, version, mode, target kind) unit compiled: a unit listed
twice in one target, with the same features, was compiled twice (a build
script's compile and its run are two units).
"""
import collections
import html
import json
import os
import pathlib
import re
import sys


def parse(path):
    text = path.read_text()
    units = json.loads(re.search(r"const UNIT_DATA = (\[.*?\]);\n", text, re.S).group(1))

    def field(label):
        m = re.search(rf"<td>{label}:</td><td>(.*?)</td>", text, re.S)
        return html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip() if m else ""

    total = field("Total time")
    secs = float(re.match(r"([\d.]+)s", total).group(1)) if re.match(r"[\d.]+s", total) else None
    return {
        "file": str(path),
        "target": str(path.parent.parent),
        "started": field("Build start"),
        "command": field("Targets")[:90],
        "fresh": int(field("Fresh units") or 0),
        "jobs": field("Max concurrency"),
        "profile": field("Profile"),
        "total_s": secs,
        "units": [(u["name"], u["version"], u.get("mode", ""), u.get("target", "").strip(), ",".join(u.get("features", [])))
                  for u in units],
        "unit_s": sum(u["duration"] for u in units),
    }


def main():
    root = pathlib.Path(sys.argv[1])
    if root.suffix == ".json":
        reports = json.loads(root.read_text())
        for r in reports:
            r["units"] = [tuple(u) for u in r["units"]]
        root = pathlib.Path(os.path.commonpath([r["target"] for r in reports])) if reports else root
    else:
        reports = sorted((parse(p) for p in root.rglob("cargo-timing-2*.html")), key=lambda r: r["started"])
    print(f"{'started':<31} {'total s':>8} {'built':>6} {'fresh':>6} {'cpu s':>8}  target / profile / targets")
    for r in reports:
        target = r["target"].replace(str(root) + "/", "")
        print(f"{r['started']:<31} {r['total_s'] or 0:>8.1f} {len(r['units']):>6} {r['fresh']:>6} {r['unit_s']:>8.1f}  "
              f"{target} / {r['profile']} / {r['command']}")
    by_target = collections.defaultdict(collections.Counter)
    for r in reports:
        by_target[r["target"]].update(r["units"])
    print()
    for target, units in by_target.items():
        twice = {u: n for u, n in units.items() if n > 1}
        print(f"{target.replace(str(root) + '/', '')}: {sum(units.values())} units compiled, "
              f"{len(units)} distinct, {len(twice)} compiled more than once")
        for u, n in sorted(twice.items()):
            print(f"    {n}x {u[0]} {u[1]} {u[2]} {u[3]} [{u[4][:60]}]")
    print(f"\nall targets: {sum(len(r['units']) for r in reports)} units, "
          f"{sum(r['unit_s'] for r in reports):.0f} s of compile time over {len(reports)} cargo commands")
    if len(sys.argv) > 2:
        pathlib.Path(sys.argv[2]).write_text(json.dumps(reports, indent=1))


if __name__ == "__main__":
    main()
