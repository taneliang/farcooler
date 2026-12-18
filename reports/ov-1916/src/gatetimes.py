import os,glob,json,datetime,statistics,collections,re
Wd=os.path.expanduser('~/.local/share/farcoolercanary/workflow')
W={'A':('12-07','12-10'),'B':('12-14','12-17')}
jobs={w:collections.defaultdict(list) for w in W}; wall={w:[] for w in W}; steps={w:collections.defaultdict(list) for w in W}
sel={w:collections.Counter() for w in W}
for d in glob.glob(Wd+'/output-wf1-*'):
    day=datetime.datetime.fromtimestamp(os.path.getmtime(d)).strftime('%m-%d')
    w=next((k for k,(a,b) in W.items() if a<=day<=b),None)
    if not w: continue
    rows=[]
    for f in glob.glob(d+'/*-timings.jsonl'):
        for l in open(f):
            try: rows.append(json.loads(l))
            except Exception: pass
    run=[r for r in rows if r.get('seconds',0)>0 and 'start_monotonic' in r]
    if not run: continue
    failed=any(str(r.get('result','')).startswith('FAIL') for r in rows)
    if failed: continue
    if not any(r['job'].startswith('rust') for r in run): continue
    wall[w].append((max(r['end_monotonic'] for r in run)-min(r['start_monotonic'] for r in run))/60)
    byjob=collections.defaultdict(list)
    for r in run: byjob[r['job']].append(r)
    for j,rs in byjob.items():
        jobs[w][j].append((max(r['end_monotonic'] for r in rs)-min(r['start_monotonic'] for r in rs))/60)
        for r in rs:
            if r['seconds']>15: steps[w][(j,r['command'][:80])].append(r['seconds'])
    try:
        s=json.load(open(d+'/rust-selection.json')); sel[w]['full' if s.get('full') else ('area' if s.get('area') else 'other')]+=1
    except Exception: sel[w]['none']+=1
med=lambda v:round(statistics.median(v),1) if v else '-'
p90=lambda v:round(sorted(v)[max(0,int(len(v)*0.9)-1)],1) if v else '-'
print('wall',{w:(len(wall[w]),med(wall[w]),p90(wall[w])) for w in W}, sel)
for j in sorted(set(jobs['A'])|set(jobs['B'])):
    print(j,'|',len(jobs['A'][j]),med(jobs['A'][j]),p90(jobs['A'][j]),'|',len(jobs['B'][j]),med(jobs['B'][j]),p90(jobs['B'][j]))
ks=sorted(set(steps['A'])|set(steps['B']),key=lambda k:-(statistics.median(steps['B'][k]) if steps['B'][k] else 0))
for k in ks[:40]:
    print(k,'|',len(steps['A'][k]),med(steps['A'][k]),'|',len(steps['B'][k]),med(steps['B'][k]))
