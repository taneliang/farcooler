import json, re, statistics, collections, datetime
g = [x for x in json.load(open('full.json')) if x['result']=='PASS'][-30:]
allfull = json.load(open('full.json'))
allg = json.load(open('gates.json'))
comp = json.load(open('compile.json'))
def pct(v, p):
    v = sorted(v); k = (len(v)-1)*p; f = int(k); c = min(f+1, len(v)-1); return v[f] + (v[c]-v[f])*(k-f)
med = statistics.median
def norm(c, run=''):
    c = re.sub(r'\b[0-9a-f]{12,40}\b', '<base>', c)
    if c.startswith('export CARGO_TARGET_DIR'):
        body = [l for l in run.splitlines()[1:] if l.strip() and not l.startswith('#')]
        c = 'walks: ' + (body[0] if body else '')
    return c
def walks(y): return any('csp-check' in r['command'] and r['seconds']>0 for r in y['lanes']['web'])
iv = [(r['start'], r['end'], r['receipt']) for r in allg if r['outdir'] and r['start'] and r['end']]
w0, w1 = g[0]['start'], g[-1]['end']
print('window', datetime.datetime.fromtimestamp(w0), datetime.datetime.fromtimestamp(w1))
print('fails in window', sum(1 for x in allfull if x['result']!='PASS' and w0 <= x['start'] <= w1))
info = []
for x in g:
    base = x['s0'] - x['off']
    fam = min(x['lanes'][j][0]['start_monotonic'] for j in ('site','relay','rust-lints')) - base
    quick_end = max(r["end_monotonic"] - base for v in x["lanes"].values() for r in v if r["seconds"] > 0 and r["start_monotonic"] - base < fam - 1)
    ov = sum(max(0, min(e, x['end']) - max(s, x['start'])) for s, e, rc in iv if rc != x['receipt'])
    le = {j: max(r['end_monotonic'] for r in v) - base for j, v in x['lanes'].items()}
    lock = any('heavy-job lock' in w and 'waiting' in w for w in x['waits']); load = any('load average' in w for w in x['waits']); pause = any('passing' in w for w in x['waits'])
    info.append(dict(x=x, fam=fam, quick=quick_end, wait=fam-quick_end, ov=ov, le=le, lock=lock, load=load, pause=pause, walks=walks(x), tot=x['total']))
for cls, sub in (('all', info), ('no walks', [i for i in info if not i['walks']]), ('walks', [i for i in info if i['walks']])):
    t = [i['tot'] for i in sub]
    print('\n##', cls, 'n', len(sub), 'total med %.0f p90 %.0f' % (med(t), pct(t,.9)))
    for k in ('quick','wait','ov'):
        v = [i[k] for i in sub]; print('  ', k, 'med %.0f p90 %.0f max %.0f' % (med(v), pct(v,.9), max(v)), 'nonzero', sum(1 for a in v if a > 5))
    for j in ('rust','web','rust-lints','wire','relay','site','doc-comments'):
        v = [i['le'][j] for i in sub]; print('   lane end %-12s med %5.0f p90 %5.0f' % (j, med(v), pct(v,.9)))
    print('   web-rust slack med %.0f' % med([i['le']['web']-i['le']['rust'] for i in sub]))
    print('   flags lock %d load %d pause %d overlap>30s %d' % tuple(sum(1 for i in sub if c(i)) for c in (lambda i: i['lock'], lambda i: i['load'], lambda i: i['pause'], lambda i: i['ov']>30)))
    # per-step
    steps = collections.defaultdict(list); first = collections.Counter()
    for i in sub:
        for j, v in i['x']['lanes'].items():
            for r in v:
                if r['seconds'] > 0: steps[(j, norm(r['command'], r['run']))].append((r['seconds'], i))
    mt = med(t)
    rows = []
    for k, v in steps.items():
        s = [a for a, _ in v]
        if med(s) < 2: continue
        ovm = [a for a, i in v if i['ov'] > 30]; quiet = [a for a, i in v if i['ov'] <= 30]
        rows.append((med(s), pct(s,.9), len(v), k, comp.get('|'.join(k)), med(ovm) if ovm else None, med(quiet) if quiet else None))
    rows.sort(key=lambda r: -r[0])
    print('   | Lane | Step | n | Median s | p90 s | Share | Compile s | quiet med | beside other gate med |')
    for m, p, n, k, c, om, qm in rows:
        print('   | %s | `%s` | %d | %.0f | %.0f | %.0f%% | %s | %s | %s |' % (k[0], k[1].splitlines()[0][:70].replace('|','\\|'), n, m, p, 100*m/mt, '%.0f' % c if c else '', '%.0f' % qm if qm else '', '%.0f' % om if om else ''))
json.dump([dict(t=i['x']['start'], tot=i['tot'], walks=i['walks'], ov=i['ov'], wait=i['wait'], quick=i['quick'], lock=i['lock'], load=i['load'], pause=i['pause'], le=i['le'], outdir=i['x']['outdir']) for i in info], open('info.json','w'))
