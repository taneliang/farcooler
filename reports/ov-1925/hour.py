#!/usr/bin/env python3
"""hour.py SAMPLES: the live hour summed up: load, and per builder its rustc, test processes and test threads."""
import json, sys, collections
rows = [json.loads(l) for l in open(sys.argv[1])]
replay = lambda r: any(k.startswith("replay") for k in r["per"])
print(f"samples {len(rows)}, {sum(map(replay, rows))} of them during my replays (left out below)")
rows = [r for r in rows if not replay(r)]
mins = (rows[-1]["t"] - rows[0]["t"]) / 60
loads = [r["load1"] for r in rows]
print(f"{mins:.0f} minutes; 1-minute load max {max(loads):.1f}, mean {sum(loads)/len(loads):.1f}, "
      f"samples at 20 or more {sum(l >= 20 for l in loads)}")
builders = lambda r: [k for k in r["per"] if k != "other" and not k.endswith("/gate")]
rustc_b = [sum(r["per"][k][0] for k in builders(r)) for r in rows]
print(f"rustc of builders at once: max {max(rustc_b)}, mean {sum(rustc_b)/len(rustc_b):.1f}; "
      f"all rustc max {max(sum(v[0] for v in r['per'].values()) for r in rows)}")
per = collections.defaultdict(lambda: [0, 0, 0, 0])
for r in rows:
    for k, (rc, tp, tt) in r["per"].items():
        p = per[k]; p[0] = max(p[0], rc); p[1] = max(p[1], tp); p[2] = max(p[2], tt); p[3] += 1
print(f"{'who':24}{'rustc max':>10}{'tests max':>10}{'threads max':>12}{'samples':>9}")
for k, p in sorted(per.items()):
    print(f"{k:24}{p[0]:>10}{p[1]:>10}{p[2]:>12}{p[3]:>9}")
hi = [(r["load1"], sum(r["per"][k][0] for k in builders(r)), len(builders(r))) for r in rows if r["load1"] >= 20]
if hi:
    print("at load 20 or more: builders' rustc mean %.1f, builders with work mean %.1f" %
          (sum(h[1] for h in hi) / len(hi), sum(h[2] for h in hi) / len(hi)))
