"""Lane end times of landing gates, read from their recorded timings (ov-1850).

Usage: lanes.py <check-dir> [label]
   or: lanes.py <start_epoch> <end_epoch> <gate-log-dir> [label]

A check dir here (check1/, check2/, check3/) holds the gate's
*-timings.jsonl files and wall.json, the start and end epochs taken around
the `scripts/landing-gate` run.

Same reading as reports/ov-1849/analyze.py and final.py: a lane's end is its
last step's end_monotonic, counted from the gate's first step start. The whole
check is the wall time of the landing-gate run (start/end epochs taken around
it, as the receipt's .owner.json/.json mtimes are for engine gates). Also
prints the web-wasm family's steps and cargo's compile time for the web
lane's test-module.sh steps (wasm-bindgen-cli cache hit or rebuild).
"""
import json, os, re, sys

if os.path.isdir(sys.argv[1]):
    d = sys.argv[1]; wall = json.load(open(os.path.join(d, 'wall.json')))
    start, end, rest = wall['start'], wall['end'], sys.argv[2:]
else:
    start, end, d, rest = float(sys.argv[1]), float(sys.argv[2]), sys.argv[3], sys.argv[4:]
label = rest[0] if rest else os.path.basename(os.path.normpath(d))
lanes = {}
for f in sorted(os.listdir(d)):
    if f.endswith('-timings.jsonl'):
        recs = []
        for line in open(os.path.join(d, f)):
            try: recs.append(json.loads(line))
            except ValueError: pass
        if recs: lanes[f[:-len('-timings.jsonl')]] = recs
base = min(r['start_monotonic'] for v in lanes.values() for r in v)
ends = {j: max(r['end_monotonic'] for r in v) - base for j, v in lanes.items()}
walks = any('csp-check' in r['command'] and r['seconds'] > 0 for r in lanes.get('web', []))
print('## %s  (walks: %s, lanes: %d)' % (label, 'yes' if walks else 'no', len(lanes)))
for j in sorted(ends, key=lambda j: -ends[j]):
    print('  lane end %-12s %6.0f s' % (j, ends[j]))
print('  whole check     %6.0f s' % (end - start))
for j in ('web-wasm', 'web'):
    for r in lanes.get(j, []):
        c = r['command']
        if r['seconds'] > 0 and ('wasm32' in c or 'test-module.sh' in c):
            print('  %-8s %6.0f s  start %5.0f  end %5.0f  %s' % (j, r['seconds'], r['start_monotonic'] - base, r['end_monotonic'] - base, c.splitlines()[0][:90]))
for f in sorted(os.listdir(d)):
    if f.startswith('web-') and f.endswith('.log'):
        txt = open(os.path.join(d, f), errors='replace').read()
        for line in txt.splitlines():
            if 'test-module.sh: wasm-bindgen' in line or 'Installing wasm-bindgen-cli' in line or 'Installed package `wasm-bindgen-cli' in line:
                print('  %s: %s' % (f, line.strip()[:120]))
