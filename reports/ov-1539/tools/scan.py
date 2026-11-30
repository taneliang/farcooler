import concurrent.futures, json, subprocess, os
S=os.environ['FARCOOLER_SCRATCH']
repo=subprocess.check_output(['gh','repo','view','--json','nameWithOwner','-q','.nameWithOwner'],text=True).strip()
runs=json.load(open(f'{S}/runs.json'))

def attempt(pair):
    run, number = pair
    url = f'repos/{repo}/actions/runs/{run["databaseId"]}/attempts/{number}/jobs?per_page=100'
    pages = json.loads(subprocess.check_output(
        ['gh', 'api', '--cache', '1h', '--paginate', '--slurp', url], text=True))
    return [dict(run=run['databaseId'], attempt=number, maxattempt=run['attempt'],
                 final=run['conclusion'], sha=run['headSha'], job=job['name'],
                 jobid=job['id'], concl=job['conclusion'])
            for page in pages for job in page['jobs'] if 'macOS' in job['name']]

attempts = [(run, number) for run in runs for number in range(1, run['attempt'] + 1)]
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    jobs = [job for batch in pool.map(attempt, attempts) for job in batch]
failures = [job for job in jobs if job['concl'] not in ('success', 'skipped', None)]
for filename, records in [('macjobs.json', jobs), ('macfail.json', failures)]:
    with open(f'{S}/{filename}', 'w') as out:
        json.dump(records, out, indent=1)
print(f'{len(attempts)} attempts, {len(jobs)} macOS jobs, {len(failures)} failed or cancelled')
