import json,subprocess,sys,os
S=os.environ['FARCOOLER_SCRATCH']
repo=subprocess.check_output(['gh','repo','view','--json','nameWithOwner','-q','.nameWithOwner'],text=True).strip()
runs=json.load(open(f'{S}/runs.json'))
out=[]
for r in runs:
    for a in range(1,r['attempt']+1):
        js=json.loads(subprocess.check_output(['gh','api',f'repos/{repo}/actions/runs/{r["databaseId"]}/attempts/{a}/jobs?per_page=100'],text=True))['jobs']
        for j in js:
            if 'macOS' in j['name'] and j['conclusion'] not in ('success','skipped',None):
                out.append(dict(run=r['databaseId'],attempt=a,maxattempt=r['attempt'],final=r['conclusion'],sha=r['headSha'],job=j['name'],jobid=j['id'],concl=j['conclusion']))
                print(out[-1],flush=True)
json.dump(out,open(f'{S}/macfail.json','w'),indent=1)
