import json, os, re, statistics, collections, sys
g = [x for x in json.load(open('full.json')) if x['result']=='PASS'][-30:]
def norm(c): return re.sub(r'\b[0-9a-f]{12,40}\b', '<base>', c)
def secs(s):
    m = re.match(r'(?:(\d+)m )?([\d.]+)s', s); return int(m.group(1) or 0)*60 + float(m.group(2))
comp = collections.defaultdict(list); matched = collections.Counter()
for x in g:
    d = x['outdir']; logs = collections.defaultdict(list)
    for f in os.listdir(d):
        m = re.match(r'(.+)-\d+\.log$', f)
        if m: logs[m.group(1)].append((os.stat(os.path.join(d, f)).st_mtime, f))
    for j, recs in x['lanes'].items():
        for mt, f in logs[j]:
            best = min(recs, key=lambda r: abs(r['end_monotonic'] + x['off'] - mt))
            if abs(best['end_monotonic'] + x['off'] - mt) > 3 or best['seconds'] == 0: continue
            txt = open(os.path.join(d, f), errors='replace').read()
            c = sum(secs(s) for s in re.findall(r'Finished `[^`]+` profile \[[^\]]+\] target\(s\) in ((?:\d+m )?[\d.]+s)', txt))
            k = (j, norm(best['command'])); comp[k].append(c); matched[k] += 1
out = {}
for k, v in comp.items():
    out['|'.join(k)] = statistics.median(v)
    if statistics.median(v) > 1: print('%-10s n=%2d compile median %6.1f p90 %6.1f  %s' % (k[0], len(v), statistics.median(v), sorted(v)[int(.9*(len(v)-1))], k[1][:80].replace('\n',' ')))
json.dump(out, open('compile.json','w'))
