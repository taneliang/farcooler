"""List recent engine landing checks from receipts: python3 checks.py [days] [--steps N]"""
import collections, glob, json, os, re, sys, time
W = os.path.expanduser('~/.local/share/farcoolercanary/workflow')
days = float(sys.argv[1]) if len(sys.argv) > 1 else 1.5
top = int(sys.argv[2]) if len(sys.argv) > 2 else 0
out = []
for e in os.scandir(W + '/receipts'):
    n = e.name
    if not n.endswith('.output') or n.count('.') != 1 or e.stat().st_mtime < time.time() - days * 86400:
        continue
    text = open(e.path, errors='replace').read()
    if not text.startswith(('lane-gate', 'landing-gate')):
        continue
    out.append((e.stat().st_mtime, n[:-7], text))
for end, n, text in sorted(out):
    m = re.search(r'output-wf1-[0-9a-f]+', text)
    d = os.path.join(W, m[0]) if m else ''
    res = 'PASS' if 'landing-gate: PASS' in text else 'FAIL'
    cov = re.search(r'changed area only \(([^)]*)\)', text)
    lanes = collections.OrderedDict()
    for t in sorted(glob.glob(d + '/*-timings.jsonl')):
        lanes[os.path.basename(t)[:-14]] = [json.loads(l) for l in open(t)]
    print(time.strftime('%b %d %H:%M', time.localtime(end)), n[4:14], res, 'area:', cov and cov[1])
    for lane, rows in lanes.items():
        if not rows:
            continue
        if top:
            print('  ', lane, sorted(((round(r.get('seconds', r.get('duration', 0))), str(r.get('command', r.get('name')))[:150].replace('\n', ' ')) for r in rows), reverse=True)[:top])
