"""Read a gate's *-timings.jsonl files: whole-check span, lane ends and the longest steps (ov-1856).

    python3 reports/ov-1856/span.py <output dir> [<output dir> ...]

The span runs from the first step's start to the last step's end, on the monotonic clock all
lanes share. It leaves out what comes before the first step (disk admission, planning) and
after the last (summary). The wall time printed by the replay script, or read from the receipt
files as ov-1849 did, includes those.
"""
import json
import pathlib
import sys


def read(outdir):
    steps = []
    for f in sorted(pathlib.Path(outdir).glob("*-timings.jsonl")):
        for line in f.read_text().splitlines():
            if line.strip():
                steps.append(json.loads(line))
    return steps


def main(dirs):
    for d in dirs:
        steps = [s for s in read(d) if "start_monotonic" in s]
        t0 = min(s["start_monotonic"] for s in steps)
        t1 = max(s["end_monotonic"] for s in steps)
        lanes = {}
        for s in steps:
            lanes[s["job"]] = max(lanes.get(s["job"], 0), s["end_monotonic"] - t0)
        print(f"{d}\n  span {t1 - t0:.0f} s; lane ends: "
              + ", ".join(f"{k} {v:.0f}" for k, v in sorted(lanes.items(), key=lambda kv: -kv[1])))
        for s in sorted(steps, key=lambda s: -s["seconds"])[:8]:
            print(f"    {s['job']:<12} {s['seconds']:>6.0f} s  {s['command'][:90]}")


if __name__ == "__main__":
    main(sys.argv[1:])
