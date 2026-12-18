import os,glob,re,datetime,json,collections
A=re.compile(r'\x1b\[[0-9;]*m'); TS=re.compile(r'^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?')
Wd=os.path.expanduser('~/.local/share/farcoolercanary/workflow')
start=datetime.datetime(2026,12,3).timestamp()
fails=collections.defaultdict(lambda:collections.Counter())
for d in glob.glob(Wd+'/output-wf1-*'):
    if os.path.getmtime(d)<start: continue
    for f in glob.glob(d+'/rust*.log'):
        for l in open(f,errors='replace'):
            l=TS.sub('',A.sub('',l))
            m=re.match(r'\s*(FAIL|TIMEOUT|SIGSEGV|SIGABRT|FAIL \+ LEAK|LEAK-FAIL)\s*\[\s*[\d.]+s\]\s*(?:\(\s*\d+/\s*\d+\))?\s*(\S+) (\S+)',l)
            if m: fails[m[2].split('::')[0]+' '+m[3]]['gate']+=1
    for f in glob.glob(d+'/flaky-log.tsv'):
        for l in open(f,errors='replace'):
            p=l.rstrip('\n').split('\t')
            for x in p:
                if re.match(r'farcooler-\S+ \S+',x): fails[x.split(' ')[0].split('::')[0]+' '+x.split(' ',1)[1]]['flakylog']+=1
for l in open('fails.txt'):
    for t in l.split('|\t',1)[1].split(' ;; '):
        t=t.strip()
        if re.match(r'farcooler-\S+ \S+$',t): fails[t.split(' ')[0].split('::')[0]+' '+t.split(' ')[1]]['ci']+=1
json.dump({k:dict(v) for k,v in fails.items()},open('rust-fails.json','w'))
print(len(fails))
