import json,subprocess,os,re
S=os.environ['FARCOOLER_SCRATCH']
repo=subprocess.check_output(['gh','repo','view','--json','nameWithOwner','-q','.nameWithOwner'],text=True).strip()
for f in json.load(open(f'{S}/macfail.json')):
    p=f'{S}/logs/{f["jobid"]}.log'
    if not os.path.exists(p):
        r=subprocess.run(['gh','api',f'repos/{repo}/actions/jobs/{f["jobid"]}/logs'],capture_output=True)
        open(p,'wb').write(r.stdout)
