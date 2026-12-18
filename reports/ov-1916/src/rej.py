import json,re,os
ANSI=re.compile(r'\x1b\[[0-9;]*m')
W=os.path.expanduser('~/.local/share/farcoolercanary/workflow/')
g=[x for x in json.load(open('gates.json')) if x['kind']=='GateRejected']
g.sort(key=lambda x:x['t'])
rows=[]
for x in g:
    b=ANSI.sub('',x['brief'])
    step=(re.search(r'^run  (.*)$',b,re.M) or [None,''])[1][:90]
    log=(re.search(r'FAILED, log (\S+)',b) or [None,''])[1]
    loc=W+log.split('/workflow/')[-1] if log else ''
    fails=[]
    if loc and os.path.exists(loc):
        for l in open(loc,errors='replace'):
            l=ANSI.sub('',l)
            m=re.search(r'^\s*(?:FAIL|TIMEOUT|SIGSEGV|SIGABRT)(?: \+ LEAK)?\s*\[\s*[\d.]+s\]\s*(?:\(\s*\d+/\s*\d+\))?\s*(\S+ \S+)',l)
            if m: fails.append(m[1]); continue
            m=re.search(r'^\s*FAIL\s+(test/\S+.*)$',l) or re.search(r'^\s*(?:×|✗)\s+(.*)$',l)
            if m: fails.append(m[1][:150]); continue
            m=re.search(r'(\S+: \S+ FAILED in [\d.]+ s|^FAIL[: ].{0,140}|AssertionError.{0,120}|the walk stopped: .{0,140}|^error(?:\[E\d+\])?: .{0,140}|^FAILED.{0,100}|^not ok.{0,140}|stories-check: .{0,100})',l)
            if m: fails.append(m[1].strip())
        fails=list(dict.fromkeys(fails))[:5]
    else:
        fails=['(log gone) '+' / '.join(l for l in b.splitlines()[3:7])[:300]]
    rows.append(dict(t=x['t'],members=x['members'],step=step,log=os.path.basename(log),fails=fails,receipt=x['receipt']))
json.dump(rows,open('rejections.json','w'),indent=1)
for r in rows: print(r['t'],','.join(r['members']),'|',r['step'][:60],'|',r['log'].split('-')[0],'|',' ;; '.join(r['fails'])[:330])
