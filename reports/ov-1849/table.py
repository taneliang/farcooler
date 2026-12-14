import json, re, statistics, collections, sys
g = [x for x in json.load(open('full.json')) if x['result']=='PASS'][-30:]
info = {i['outdir']: i for i in json.load(open('info.json'))}
comp = json.load(open('compile.json'))
want_walks = sys.argv[1] == 'walks'
def pct(v, p):
    v = sorted(v); k = (len(v)-1)*p; f = int(k); c = min(f+1, len(v)-1); return v[f] + (v[c]-v[f])*(k-f)
med = statistics.median
def norm(c, run=''):
    c = re.sub(r'\b[0-9a-f]{12,40}\b', '<base>', c)
    if c.startswith('export CARGO_TARGET_DIR'):
        body = [l for l in run.splitlines()[1:] if l.strip() and not l.startswith('#')]
        c = 'walks: ' + (body[0] if body else '')
    return c
sub = [x for x in g if info[x['outdir']]['walks'] == want_walks]
mt = med([info[x['outdir']]['tot'] for x in sub])
steps = collections.defaultdict(list)
for x in sub:
    i = info[x['outdir']]; base = x['s0'] - x['off']; fam = i['quick'] + i['wait']
    for j, v in x['lanes'].items():
        for r in v:
            if r['seconds'] > 0:
                steps[(j, norm(r['command'], r['run']))].append((r['seconds'], 'quick' if r['start_monotonic'] - base < fam - 1 else 'family'))
rows = []
for k, v in steps.items():
    s = [a for a, _ in v]
    if med(s) < 2 or len(v) < 5: continue
    if want_walks and not (k[1].startswith('walks') or 'csp-check' in k[1] or 'sleep-check' in k[1] or '--bundle' in k[1] or 'wasm-canary' in k[1]): continue
    ph = collections.Counter(p for _, p in v).most_common(1)[0][0]
    crit = 'yes' if (k[0] == 'web' and ph == 'family') or ph == 'quick' else 'no'
    c = comp.get('|'.join(k))
    rows.append((med(s), pct(s, .9), len(v), k, ph, crit, c))
rows.sort(key=lambda r: -r[0])
print('| Lane | Step | Gates | Median s | p90 s | Share of median total | Cargo compile s | Phase | Critical path |')
print('|---|---|---:|---:|---:|---:|---:|---|---|')
for m, p, n, k, ph, crit, c in rows:
    cmd = k[1].splitlines()[0][:72].replace('|', '\\|').replace('`', "'")
    print('| %s | `%s` | %d | %.0f | %.0f | %.0f%% | %s | %s | %s |' % (k[0], cmd, n, m, p, 100*m/mt, '%.0f' % c if c else '', ph, crit))
