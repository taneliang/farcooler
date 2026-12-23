#!/usr/bin/env python3
"""ov-2087: run the landing check's quick checks between the build and the first review.

    farcooler-canary workflow bundle <workspace> > today.json
    python3 reports/ov-2087/add-quick-checks.py today.json > draft.json
    farcooler-canary workspace workflow-draft <workspace> --file draft.json

It adds one check, `scripts/lane-gate.py --quick-only`, with the landing check's own environment, and a `quick-checks`
step right after `build` that runs it and sends a failure back to `build`. Run again on a bundle that has the step, it
puts the same command in place. Nothing else changes. The adapter's pin does, since it covers the checks: the runner
re-pins every step when the draft is filed (ov-1468).
"""
import json, sys

STEP = 'quick-checks'
ARGV = ['/usr/bin/nice', '-n', '10', '/usr/bin/env', 'python3', 'scripts/lane-gate.py', '--quick-only']
TIMEOUT_MS = 900_000  # it takes under a minute; this only ends one that hangs
SEND_BACKS = 4


def main():
    given = json.load(open(sys.argv[1]))
    bundle = {'definition': given['definition'], 'adapter': given['adapter']}
    stages, checks = bundle['definition']['stages'], bundle['adapter']['config']['checks']
    ids = [s['id'] for s in stages]
    if ids.count('build') != 1 or not checks: sys.exit('the bundle has no build step or no landing check')
    landing = next((c for c in checks if 'scripts/landing-gate' in ' '.join(c['argv'])), None)
    if landing is None: sys.exit('no check runs scripts/landing-gate, so its environment is not known')
    command = {'argv': ARGV, 'environment': dict(landing['environment']), 'timeout_ms': TIMEOUT_MS}
    build = stages[ids.index('build')]
    if STEP in ids:
        checks[int(stages[ids.index(STEP)]['operation']['arguments'][1])] = command
    else:
        checks.append(command)
        stages.insert(ids.index('build') + 1, {
            'id': STEP, 'kind': 'Check', 'progression': 'Automatic', 'max_attempts': 2,
            'operation': {'adapter_version': 'coding-check/v1',
                          'arguments': [build['operation']['arguments'][0], str(len(checks) - 1)], 'environment': {}},
            'routes': {'rejected': {'Step': 'build'}}, 'limit': SEND_BACKS})
    json.dump(bundle, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main()
