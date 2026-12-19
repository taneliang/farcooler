#!/usr/bin/env python3
"""ov-1923: keep one screenshot per step of every flow, shrunk as ov-1741's and ov-1918's were.

    python3 -I pick-shots.py OUT REPORT

Reads OUT/flows.json (flows-part.mjs's record) and copies each step's screenshot to REPORT/shots/, scaled to at
most 720 px on its long side and cut to 128 colours. Shots taken between steps are kept as well. A wait that took under 0.2 s and ended well shows the same
screen as the step before it, so its shot is left out. Writes REPORT/flows.json with the kept names, and the
per-flow totals to REPORT/totals.json.
"""
import json
import os
import sys

from PIL import Image

out, report = sys.argv[1], sys.argv[2]
shots = os.path.join(report, 'shots')
os.makedirs(shots, exist_ok=True)
flows = json.load(open(os.path.join(out, 'flows.json')))


def shrink(src, dst):
    im = Image.open(src).convert('RGB')
    scale = 720 / max(im.size)
    if scale < 1:
        im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    im.quantize(colors=128, method=Image.Quantize.MEDIANCUT).save(dst, optimize=True)


totals = []
names = set(os.listdir(out))
# Shots a flow took between its steps (the first screen at work, a device asleep) are kept too.
stepped = {s.get('shot') for f in flows for s in f['steps']}
for extra in sorted(n for n in names if n.endswith('.png') and n not in stepped):
    shrink(os.path.join(out, extra), os.path.join(shots, extra))
for flow in flows:
    for step in flow['steps']:
        shot = step.get('shot')
        if not shot or shot not in names:
            step['shot'] = None
            continue
        if step['kind'] == 'wait' and step['ok'] and step['ms'] < 200:
            step['shot'] = None
            continue
        shrink(os.path.join(out, shot), os.path.join(shots, shot))
    waits = [s for s in flow['steps'] if s['kind'] == 'wait']
    totals.append({
        'flow': flow['name'], 'device': flow['device'],
        'taps': flow['count'].get('tap', 0), 'typed': flow['count'].get('type', 0), 'keys': flow['count'].get('key', 0),
        'offDevice': flow['count'].get('offDevice', 0),
        'waitS': round(flow['waitMs'] / 1000, 1),
        'longestWaitS': round(max([s['ms'] for s in waits] or [0]) / 1000, 1),
        'passkeyTouches': flow.get('passkeyTouches', 0),
        'deadEnds': sum(1 for n in flow['notes'] if n['kind'] == 'dead-end'),
        'confusions': sum(1 for n in flow['notes'] if n['kind'] == 'confusion'),
    })
json.dump(flows, open(os.path.join(report, 'flows.json'), 'w'), indent=1, ensure_ascii=False)
json.dump(totals, open(os.path.join(report, 'totals.json'), 'w'), indent=1, ensure_ascii=False)
kept = os.listdir(shots)
print(f'{len(kept)} shots, {sum(os.path.getsize(os.path.join(shots, k)) for k in kept) / 1e6:.1f} MB')
