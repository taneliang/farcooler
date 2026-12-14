import os, re, json, sys, collections
R = os.path.expanduser('~/.local/share/farcoolercanary/workflow/receipts')
rows = []
for e in os.scandir(R):
    n = e.name
    if not n.endswith('.output') or n.count('.') != 1: continue
    try:
        with open(e.path, 'rb') as f: head = f.read(20)
    except OSError: continue
    if not (head.startswith(b'lane-gate') or head.startswith(b'landing-gate')): continue
    text = open(e.path, errors='replace').read()
    m = re.search(r'logs in (\S+output-wf1-[0-9a-f]+)', text)
    base = e.path[:-len('.output')]
    start = os.stat(base + '.owner.json').st_mtime if os.path.exists(base + '.owner.json') else None
    end = os.stat(base + '.json').st_mtime if os.path.exists(base + '.json') else None
    res = 'PASS' if 'landing-gate: PASS' in text else ('FAIL' if 'landing-gate: FAIL' in text else '?')
    waits = [l for l in text.splitlines() if not l.startswith('|') and re.search(r'waiting|passing a|paus|queued', l, re.I)]
    rows.append(dict(receipt=n[:-7], outdir=m.group(1) if m else None, start=start, end=end, result=res, waits=waits))
json.dump(rows, open(sys.argv[1], 'w'))
print(len(rows), collections.Counter(r['result'] for r in rows), sum(1 for r in rows if r['outdir']))
c = collections.Counter(re.sub(r'[0-9.]+', 'N', w)[:150] for r in rows for w in r['waits'])
for k, v in c.most_common(30): print(v, k)
