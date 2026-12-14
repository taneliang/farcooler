import os, re, json, sys, statistics, collections, datetime
W = os.path.expanduser('~/.local/share/farcoolercanary/workflow')
rows = json.load(open(sys.argv[1]))
FULL = {'doc-comments','relay','rust','rust-lints','site','web','wire'}
def norm(c): return re.sub(r'\b[0-9a-f]{12,40}\b', '<sha>', c)
gates = []
for r in rows:
    d = r['outdir']
    if not d or not os.path.isdir(d) or r['start'] is None or r['end'] is None: continue
    lanes = {}
    for f in os.listdir(d):
        if f.endswith('-timings.jsonl'):
            job = f[:-len('-timings.jsonl')]
            recs = []
            for l in open(os.path.join(d, f)):
                try: recs.append(json.loads(l))
                except ValueError: pass
            if recs: lanes[job] = (recs, os.stat(os.path.join(d, f)).st_mtime)
    if set(lanes) != FULL: continue
    # wall = mono + off, from each lane file's mtime ~ its last step's end; take the median
    offs = [mt - max(x['end_monotonic'] for x in recs) for recs, mt in lanes.values()]
    off = statistics.median(offs)
    allrecs = [x for recs, _ in lanes.values() for x in recs]
    s0 = min(x['start_monotonic'] for x in allrecs) + off
    s1 = max(x['end_monotonic'] for x in allrecs) + off
    sel = json.load(open(os.path.join(d, 'rust-selection.json'))) if os.path.exists(os.path.join(d,'rust-selection.json')) else {}
    gates.append(dict(r, lanes={j: v[0] for j, v in lanes.items()}, off=off, s0=s0, s1=s1,
                      total=r['end']-r['start'], pre=s0-r['start'], post=r['end']-s1, sel=sel))
gates.sort(key=lambda g: g['start'])
print('full gates:', len(gates), collections.Counter(g['result'] for g in gates))
json.dump(gates, open(sys.argv[2], 'w'))
