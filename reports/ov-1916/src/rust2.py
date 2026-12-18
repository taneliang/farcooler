import re,collections,statistics,json
A=re.compile(r'\x1b\[[0-9;]*m'); TS=re.compile(r'^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?')
rows=[l.rstrip('\n').split('\t') for l in open('sample.tsv')]
runs=collections.defaultdict(dict)  # (win,rid) -> test->secs
wall=collections.defaultdict(float)
for win,t,rid,jid,name in rows:
    if not name.startswith('Rust tests ('): continue
    for l in open(f'slogs/{jid}.log',errors='replace'):
        l=TS.sub('',A.sub('',l))
        m=re.match(r'\s*(PASS|FLAKY|SLOW)\S*\s*\[\s*([\d.]+)s\]\s*(?:\(\s*\d+/\s*\d+\))?\s*(\S+) (\S+)',l)
        if m and m[1]=='PASS': runs[(win,t,rid)][m[3]+' '+m[4]]=float(m[2])
res={}
for w in 'AB':
    rs=sorted(k for k in runs if k[0]==w)
    counts=[len(runs[k]) for k in rs]; secs=[sum(runs[k].values()) for k in rs]
    last=runs[rs[-1]]
    def bucket(d):
        c=collections.defaultdict(lambda:[0,0,0.0])
        for k,s in d.items():
            cr,_=k.split(' ',1); b=cr.split('::')[0]; it='::' in cr
            c[b][1 if it else 0]+=1; c[b][2]+=s
        return c
    print(w,'runs',len(rs),'counts',counts,'test-s',[round(s) for s in secs])
    b=bucket(last)
    print('  last run',rs[-1][1],'unit',sum(v[0] for v in b.values()),'it',sum(v[1] for v in b.values()),'binaries',len({k.split(' ')[0] for k in last}))
    for cr,v in sorted(b.items(),key=lambda x:-x[1][2])[:10]: print('   ',cr,v[0],v[1],round(v[2]))
    res[w]={'runs':[[k[1],k[2],len(runs[k]),sum(runs[k].values())] for k in rs]}
# per-test medians in B over runs where present
B=[runs[k] for k in sorted(runs) if k[0]=='B']
names=set().union(*B)
med={n:(statistics.median([r[n] for r in B if n in r]),max(r[n] for r in B if n in r),sum(1 for r in B if n in r)) for n in names}
json.dump({'B':med,'Bnames_last':list(B[-1])},open('rust-B.json','w'))
s=sorted(((v[0],n) for n,v in med.items() if v[2]>=3),reverse=True)
tot=sum(v[0] for n,v in med.items() if n in B[-1])
print('B last-run test-s by median',round(tot))
for th in (0.1,1,5):
    sel=[v[0] for n,v in med.items() if n in B[-1] and v[0]<th]; print(' under',th,len(sel),round(sum(sel)))
top=sorted((med[n][0] for n in B[-1]),reverse=True)
print(' top20',round(sum(top[:20])),'top100',round(sum(top[:100])),'top500',round(sum(top[:500])),'>5s',sum(1 for x in top if x>5),round(sum(x for x in top if x>5)))
