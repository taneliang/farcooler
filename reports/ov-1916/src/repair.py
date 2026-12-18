import json,re,datetime,collections
commits=[];cur=None
for l in open('commits.txt'):
    l=l.rstrip('\n')
    if l.startswith('C\t'):
        _,h,t,s=l.split('\t',3); cur=dict(h=h,t=int(t),s=s,files=[]); commits.append(cur)
    elif l and cur: cur['files'].append(l)
seen=set(); uniq=[]
for c in commits:
    k=(c['s'],c['t'])
    if k in seen: continue
    seen.add(k); uniq.append(c)
def kind(f):
    if re.search(r'(_tests?\.rs$|/tests?/|tests\.rs$|test_support|\.test\.tsx?$|/test/|-test\.(py|sh)$|_test\.py$|fixture|stand_in|/stories/)',f): return 'test'
    if f.startswith(('reports/','docs/')) or f.endswith('.md'): return 'doc'
    if f.startswith(('scripts/','.github/','.config/')): return 'ci'
    if f.startswith(('crates/','services/','proto/')): return 'product'
    return 'other'
gates=json.load(open('gates.json'))
rej=json.load(open('rejections.json'))
byitem=collections.defaultdict(list)
for g in gates:
    for m in g['members']: byitem[m].append(datetime.datetime.fromisoformat(g['t']).timestamp())
out=[]
for r in rej:
    t=datetime.datetime.fromisoformat(r['t']).timestamp()
    rep=[]
    for m in r['members']:
        nxt=min([x for x in byitem[m] if x>t+60] or [t+6*3600])
        for c in uniq:
            if c['s'].startswith(m+':') and t-120<c['t']<=nxt+60: rep.append(c)
    kinds=collections.Counter(kind(f) for c in rep for f in c['files'])
    r['repair']=[c['h'][:9]+' '+c['s'][:100] for c in rep][:4]; r['repair_kinds']=dict(kinds)
    out.append(r)
json.dump(out,open('rejections2.json','w'),indent=1)
for r in out: print(r['t'],','.join(r['members']),'|',r['log'].split('-')[0],'|',r['step'][:40],'|',dict(r['repair_kinds']),'|',(r['repair'] or ['-'])[0][:90])
