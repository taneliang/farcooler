"""ov-1744: per-step seconds, cargo compile seconds and compiled-unit counts from one gate's log dir."""
import collections, json, os, re, sys

d = sys.argv[1]
def secs(s):
    m = re.match(r'(?:(\d+)m )?([\d.]+)s', s); return int(m.group(1) or 0) * 60 + float(m.group(2))
recs = []
for f in sorted(os.listdir(d)):
    if f.endswith('-timings.jsonl'):
        recs += [json.loads(l) for l in open(os.path.join(d, f)) if l.strip()]
t0 = min(r['start_monotonic'] for r in recs)
off = None
logs = collections.defaultdict(list)
for f in os.listdir(d):
    m = re.match(r'(.+)-\d+\.log$', f)
    if m:
        logs[m.group(1)].append((os.stat(os.path.join(d, f)).st_mtime, f))
# monotonic -> wall offset: a lane's timings file mtime is its last step's end
for f in os.listdir(d):
    if f.endswith('-timings.jsonl'):
        j = f[:-len('-timings.jsonl')]
        last = max(r['end_monotonic'] for r in recs if r['job'] == j)
        off = os.stat(os.path.join(d, f)).st_mtime - last
        break
rows = []
for r in recs:
    log, comp, units = '', 0.0, []
    for mt, f in logs[r['job']]:
        if abs(r['end_monotonic'] + off - mt) <= 3 and r['seconds'] > 0:
            txt = open(os.path.join(d, f), errors='replace').read()
            comp = sum(secs(s) for s in re.findall(r'Finished `[^`]+` profile \[[^\]]+\] target\(s\) in ((?:\d+m )?[\d.]+s)', txt))
            units = re.findall(r'^\s*Compiling (\S+) v(\S+)', txt, re.M)
            log = f
    rows.append(dict(job=r['job'], cmd=r['command'][:90].replace('\n', ' '), result=r['result'],
                     start=r['start_monotonic'] - t0, end=r['end_monotonic'] - t0, secs=r['seconds'],
                     compile=comp, units=len(units), unit_names=sorted({u[0] for u in units}), log=log))
json.dump(rows, open(sys.argv[2], 'w'), indent=1) if len(sys.argv) > 2 else None
ends = collections.defaultdict(float)
for r in rows:
    ends[r['job']] = max(ends[r['job']], r['end'])
print('lane ends (s from first step):', {k: round(v) for k, v in sorted(ends.items(), key=lambda x: -x[1])})
for r in sorted(rows, key=lambda r: (r['job'], r['start'])):
    if r['secs'] >= 2 or r['units']:
        print('%-12s %6.0f-%6.0f %6.0fs compile %6.1fs units %4d %-8s %s' % (
            r['job'], r['start'], r['end'], r['secs'], r['compile'], r['units'], r['result'][:8], r['cmd']))
