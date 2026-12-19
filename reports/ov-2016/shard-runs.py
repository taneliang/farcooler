#!/usr/bin/env python3
"""ov-2016: each Rust shard's test seconds, failures and end, per ci.yml run (first attempt).

Usage: shard-runs.py RUN_ID...   Reads the public API, no token (60 requests an hour; two a run)."""
import datetime as dt
import json
import sys
import urllib.request

API = 'https://api.github.com/repos/taneliang/farcooler/actions/runs/'


def get(path):
    with urllib.request.urlopen(API + path) as reply:
        return json.load(reply)


def at(stamp):
    return dt.datetime.fromisoformat(stamp.replace('Z', '+00:00'))


total = failed = 0
print('| run | commit | 1/4 s | 2/4 s | 3/4 s | 4/4 s | last shard ends, min | failed |\n|--|--|--|--|--|--|--|--|')
for run in sys.argv[1:]:
    info = get(f'{run}/attempts/1')
    cells, ends, bad = {}, [], []
    for job in get(f'{run}/attempts/1/jobs?per_page=50')['jobs']:
        if not job['name'].startswith('Rust tests ('):
            continue
        shard = job['name'][len('Rust tests (')]
        for step in job['steps']:
            if step['conclusion'] == 'failure':
                bad.append(f'{shard}: {step["name"]}')
            if step['name'] == 'Full Rust workspace shard' and step['conclusion'] in ('success', 'failure'):
                total += 1
                failed += step['conclusion'] == 'failure'
                cells[shard] = f'{(at(step["completed_at"]) - at(step["started_at"])).total_seconds():.0f}'
                ends.append((at(job['completed_at']) - at(info['run_started_at'])).total_seconds() / 60)
    print(f'| {run} | {info["head_sha"][:9]} | ' + ' | '.join(cells.get(s, '-') for s in '1234')
          + f' | {max(ends, default=0):.1f} | {"; ".join(bad) or "none"} |')
print(f'\nFull-shard test steps: {total}, failed: {failed}.')
