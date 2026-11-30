import json,re,os,collections
ansi=re.compile(r'(\x1b|\^\[)\[[0-9;]*m')
from pathlib import Path

scratch = Path(os.environ['FARCOOLER_SCRATCH'])
fails=json.load(open(scratch / 'macfail.json'))
rows=[]
for f in fails:
    if f['concl'] != 'failure': continue
    p=scratch / f'logs/{f["jobid"]}.log'
    L=[ansi.sub('',l.split('\t',2)[-1][29:]).rstrip() for l in open(p,errors='replace')]
    si=[i for i,l in enumerate(L) if re.match(r'\s+Summary \[',l)]
    tests=[]
    if si:
        for l in L[si[-1]+1:]:
            m=re.match(r'\s*(FAIL(?: \+ LEAK)?|TIMEOUT|SIG\w+|LEAK-FAIL|ABORT)\s*\[\s*([\d.]+)s\]\s*\(\s*\d+/\d+\)\s*(\S+)\s+(\S+)',l)
            if not m: break
            name=m.group(4); loc=''
            for i,x in enumerate(L):
                if name in x and re.search(r'^\s*(FAIL|TIMEOUT|SIG)',x) or ('test '+name.split('::',0)[0] in x and 'FAILED' in x):
                    for k in range(i,min(i+300,len(L))):
                        mm=re.search(r"panicked at ([^\s]+:\d+:\d+)",L[k])
                        if mm: loc=mm.group(1); break
                    if loc: break
            tests.append(dict(kind=m.group(1),secs=float(m.group(2)),test=name,loc=loc))
    leak=[]
    for i,l in enumerate(L):
        if re.search(r'left \d+ temp entries',l):
            k=i+1
            while k<len(L) and L[k].startswith('  '): leak.append(L[k].strip()); k+=1
    rows.append(dict(f,tests=tests,leak=leak,summary=L[si[-1]].strip() if si else ''))
json.dump(rows,open(scratch / 'rows.json','w'),indent=1)
for r in rows:
    print(r['run'],f"a{r['attempt']}/{r['maxattempt']}",r['final'],r['job'][-4:-1],r['concl'],r['summary'][:60])
    for t in r['tests']: print('   ',t['kind'],t['secs'],t['test'],t['loc'])
    if r['leak']: print('    LEAK',r['leak'])
