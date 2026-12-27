#!/usr/bin/env python3
"""ov-2158: send the engine's guards, the landing and install scripts and the app's signing code to the security review.

    farcooler-canary workflow bundle <workspace> > today.json
    python3 reports/ov-2158/guard-routes.py today.json > draft.json
    farcooler-canary workspace workflow-draft <workspace> --file draft.json

It replaces the `sec` step's path rules and nothing else. It refuses a bundle whose `sec` step has a rule this script
doesn't know, so a rule added since is never dropped. A step holds at most 32 rules (MAX_RULES), and this list is 32.
Run again on its own output, it changes nothing.
"""
import json, sys

SKIP_TESTS = ['**/*_tests.rs', '**/*.test.ts', '**/test*/**']
# Before the test skips: what the Dec 24 security review found skipped (E-3).
GUARDS = [
    '**/*.toml',                                 # .cargo/config.toml, deny.toml, wrangler.toml
    '**/*local**',                               # services/native/local, the signing code; local_web.rs
    'crates/**/*step_up*',
    'crates/daemon/src/**git**',                 # git_guard, git_sandbox, agent_github
    'crates/daemon/src/workflow_drafts.rs',
    '**/review_shell*',
    '**/scripts/**',                             # the landing check, installers and their keys, TestFlight
    'services/*/src/*',                          # services/updates; services/web/src's own files
]
REST = [
    '**/Cargo.*', '**/package*.json', 'crates/fence/**', 'crates/ceremony/**', 'services/relay/**', 'services/common/**',
    'crates/web/src/**',
    '**/*enroll**',                              # was crates/daemon/src/enrollment/** and **/*enroll*
    '**/*key*',                                  # was crates/**/*key*.rs, **/*passkey* and **/*session-key*
    '**/*sign**',                                # was **/*sign_in* and **/sign-*
    '**/*login*', '**/*access*', '**/*scope*', '**/*grant*', '**/*seal*', '**/*ssh*', '**/*vault*', '**/*secret*',
    'crates/core/src/redact.rs', '.github/**',
]
# Rules the new list replaces with a wider one.
MERGED = [
    'crates/daemon/src/enrollment/**', '**/*enroll*', 'crates/**/*key*.rs', '**/*passkey*', '**/*session-key*',
    '**/*sign_in*', '**/sign-*', 'services/web/src/*.ts', 'crates/cli/src/local_web.rs', '**/wrangler.toml',
]


def rules():
    return ([['reports/**', 'skip']] + [[g, 'security'] for g in GUARDS] + [[g, 'skip'] for g in SKIP_TESTS]
            + [[g, 'security'] for g in REST])


def main():
    given = json.load(open(sys.argv[1]))
    bundle = {'definition': given['definition'], 'adapter': given['adapter']}
    step = next((s for s in bundle['definition']['stages'] if s['id'] == 'sec'), None)
    if step is None: sys.exit('the bundle has no `sec` step')
    pinned = json.loads(step['operation']['arguments'][1])
    known = {tuple(r) for r in rules()} | {(g, 'security') for g in MERGED}
    unknown = [r for r in pinned['rules'] if tuple(r) not in known]
    if unknown: sys.exit(f'`sec` has rules this script would drop: {unknown}')
    pinned['rules'] = rules()
    step['operation']['arguments'][1] = json.dumps(pinned, separators=(',', ':'), ensure_ascii=False)
    json.dump(bundle, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main()
