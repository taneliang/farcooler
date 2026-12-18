import json,glob,collections,statistics,datetime as dt
P=lambda s:dt.datetime.fromisoformat(s.replace('Z','+00:00'))
W={'A':('2026-12-07','2026-12-10'),'B':('2026-12-15','2026-12-18')}
data={w:collections.defaultdict(list) for w in W}
steps={w:collections.defaultdict(list) for w in W}
for f in glob.glob('jobs/*.json'):
    if '.a' in f.split('/')[-1]: continue
    js=json.load(open(f)).get('jobs',[])
    if not js: continue
    d=js[0]['created_at'][:10]
    w=next((k for k,(a,b) in W.items() if a<=d<=b),None)
    if not w: continue
    if any(j['conclusion'] not in ('success','skipped') for j in js): continue
    ran=[j for j in js if j['conclusion']=='success' and j['started_at'] and j['completed_at']]
    if not any(j['name'].startswith('Rust tests') for j in ran): continue
    data[w]['_run wall']. append((max(P(j['completed_at']) for j in ran)-min(P(j['started_at']) for j in ran)).total_seconds()/60)
    shard=[]
    for j in ran:
        m=(P(j['completed_at'])-P(j['started_at'])).total_seconds()/60
        n=j['name']
        if n.startswith('Rust tests ('): shard.append(m); n='Rust tests (one shard)'
        data[w][n.split(' (ubuntu')[0]].append(m)
        for s in j.get('steps',[]):
            if s.get('conclusion')=='success' and s.get('started_at') and s.get('completed_at'):
                sec=(P(s['completed_at'])-P(s['started_at'])).total_seconds()
                if sec>20: steps[w][(n.split(' (')[0],s['name'][:70])].append(sec)
    if len(shard)==4: data[w]['Rust tests (slowest shard)'].append(max(shard))
med=lambda v:round(statistics.median(v),1)
p90=lambda v:round(sorted(v)[int(len(v)*0.9)-1 if len(v)>1 else 0],1)
names=sorted(set(data['A'])|set(data['B']))
print('job | A n med p90 | B n med p90')
for n in names:
    a=data['A'].get(n,[]); b=data['B'].get(n,[])
    print(n,'|',len(a),a and med(a),a and p90(a),'|',len(b),b and med(b),b and p90(b))
print()
keys=sorted(set(steps['A'])|set(steps['B']),key=lambda k:-statistics.median(steps['B'].get(k) or steps['A'].get(k)))
for k in keys[:45]:
    a=steps['A'].get(k,[]); b=steps['B'].get(k,[])
    print(k,'|',len(a),a and round(statistics.median(a)),'|',len(b),b and round(statistics.median(b)))
