import sys,glob,json,os,re
d=sys.argv[1]; t0=min(json.loads(open(t).readline())['start_monotonic'] for t in glob.glob(d+'/*-timings.jsonl') if os.path.getsize(t))
for t in sorted(glob.glob(d+'/*-timings.jsonl')):
    rows=[json.loads(l) for l in open(t)]
    print(os.path.basename(t)[:-14],'end %.0f'%(max(r['end_monotonic'] for r in rows)-t0),[(round(r['start_monotonic']-t0),round(r['seconds']),r['run'].strip().split('\n')[0][:45]) for r in rows if r['seconds']>4])
for l in glob.glob(d+'/rust-*.log'):
    for x in re.findall(r'(Finished.*|Starting \d+ tests.*|Summary.*)',open(l,errors='replace').read()): print('  ',os.path.basename(l)[:10],x[:110])
