#!/usr/bin/env python3
"""ov-1971: add the architecture and security reviews to an exported workflow bundle.

    farcooler-canary workflow bundle <workspace> > today.json
    python3 reports/ov-1971/add-arch-security-reviews.py today.json > draft.json
    farcooler-canary workspace workflow-draft <workspace> --file draft.json

It inserts review-steps.json's four steps just before the owner's path rules (`route`), pinned to the configuration
gate-0 pins, and lists the two reviews' models. A step before them that went to `route` (gate-0's passing ticket, or the
design route's `skip`) now goes to `arch`, so every ticket passes `arch` and `sec`, and a ticket routed to both reviews
takes both. Nothing else in the bundle changes. It refuses a bundle that already has them or has no gate-0 and route.
"""
import json, pathlib, sys

bundle = json.load(open(sys.argv[1]))
step = json.load(open(pathlib.Path(__file__).with_name('review-steps.json')))
d = bundle['definition']
ids = [s['id'] for s in d['stages']]
if any(s['id'] in ids for s in step['stages']) or any(m in d['models'] for m in step['models']):
    sys.exit('the bundle already has the architecture or security review')
if 'gate-0' not in ids or step['before'] not in ids: sys.exit('the bundle has no gate-0 or no route step')
pin = d['stages'][ids.index('gate-0')]['operation']['arguments'][0]
for s in step['stages']: s['operation']['arguments'][0] = pin
at = ids.index(step['before'])
first = step['stages'][0]['id']
for s in d['stages'][:at]:
    for target in s.get('routes', {}).values():
        if target == {'Step': step['before']}: target['Step'] = first
d['stages'][at:at] = step['stages']
d['models'].update(step['models'])
json.dump(bundle, sys.stdout, indent=2)
sys.stdout.write('\n')
