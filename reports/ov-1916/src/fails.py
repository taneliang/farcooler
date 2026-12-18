import re,json,glob,collections,sys
ANSI=re.compile(r'\x1b\[[0-9;]*m')
TS=re.compile(r'^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?')
runs={}
for f in glob.glob('jobs/*.attempts'):
    runs[f.split('/')[1].split('.')[0]]=int(open(f).read().strip())
runinfo={str(x['databaseId']):x for x in json.load(open(sys.argv[1]))}
for line in open('failed.tsv'):
    jid,rid,att,st,name=line.rstrip('\n').split('\t')
    if name=='Web': continue
    txt=[TS.sub('',ANSI.sub('',l)) for l in open(f'logs/{jid}.log',errors='replace')]
    fails=[]
    for l in txt:
        m=re.search(r'^\s*(?:FAIL|SIGSEGV|SIGABRT|TIMEOUT)\s*\[\s*[\d.]+s\]\s*(?:\(\s*\d+/\d+\))?\s*(\S+ \S+)',l)
        if m: fails.append(m[1]); continue
        m=re.search(r'^\s*(?:×|✗|FAIL)\s+(\S+\.(?:test|spec)\.\w+.*?)(?:\s+\d+ms)?$',l)
        if m: fails.append(m[1][:140]); continue
        m=re.search(r'##\[error\](.*)',l)
        if m and 'Process completed with exit code' not in m[1]: fails.append('ERR '+m[1][:160])
    fails=list(dict.fromkeys(fails))[:6]
    final=runinfo.get(rid,{}).get('conclusion')
    print(st[:16], rid, f'a{att}/{runs.get(rid)}', final, name, '|', ' ;; '.join(fails) or '(no test found)', sep='\t')
