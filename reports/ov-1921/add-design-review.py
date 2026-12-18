#!/usr/bin/env python3
"""ov-1921: add the design review to an exported workflow bundle.

    farcooler-canary workflow bundle <workspace> > today.json
    python3 reports/ov-1921/add-design-review.py today.json > draft.json
    farcooler-canary workspace workflow-draft <workspace> --file draft.json

It inserts design-step.json's two steps after gate-0, pinned to the configuration gate-0 pins, and lists the design
step's models. Nothing else in the bundle changes. It refuses a bundle that already has them or has no gate-0 and route.
"""
import json, pathlib, sys

bundle = json.load(open(sys.argv[1]))
step = json.load(open(pathlib.Path(__file__).with_name('design-step.json')))
d = bundle['definition']
ids = [s['id'] for s in d['stages']]
if any(s['id'] in ids for s in step['stages']): sys.exit('the bundle already has the design review')
if step['after'] not in ids or 'route' not in ids: sys.exit('the bundle has no gate-0 or no route step')
at = ids.index(step['after'])
pin = d['stages'][at]['operation']['arguments'][0]
for s in step['stages']: s['operation']['arguments'][0] = pin
d['stages'][at + 1:at + 1] = step['stages']
d['models'].update(step['models'])
json.dump(bundle, sys.stdout, indent=2)
sys.stdout.write('\n')
