#!/usr/bin/env python3
"""ov-2029: give the DOM screens due to be ported the light design review.

    farcooler-canary workflow bundle <workspace> > today.json
    python3 reports/ov-2029/add-light-review.py today.json > draft.json
    farcooler-canary workspace workflow-draft <workspace> --file draft.json

It reads docs/dom-port-list.txt and pins it into the `ui` route that ov-1921 added: each of the list's globs answers
`light`, placed before the first rule that answers `design`, so a file on the list takes the light review and any other
UI file still takes the full one (the route answers its most careful file's label: skip, then light, then design). It
adds the `light` review step right after `ui`, with light-brief.txt as its brief, `rejected` back to the build as the
design review's, and `passed` on to where `ui` sends a ticket that skips the design review. Its models are Sonnet 5.6,
then Opus 5.6, by full ID, since the short names can still mean 5.5. Run again on a bundle that already has it, it
re-pins the list and the brief: that is how the list is updated. Nothing else in the bundle changes. It refuses a
bundle with no `ui` or `design` step.
"""
import json, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
LIST = HERE.parent.parent / 'docs' / 'dom-port-list.txt'
MODELS = ['claude:claude-sonnet-5-6', 'claude:claude-opus-5-6']


def port_list(text):
    """The list's globs, in order: one a line, `#` to the end of a line a comment."""
    return [line.split('#', 1)[0].strip() for line in text.splitlines() if line.split('#', 1)[0].strip()]


def main():
    bundle = json.load(open(sys.argv[1]))
    d = bundle['definition']
    ids = [s['id'] for s in d['stages']]
    if 'ui' not in ids or 'design' not in ids: sys.exit('the bundle has no ui route or design review')
    ui = d['stages'][ids.index('ui')]
    rules = json.loads(ui['operation']['arguments'][1])
    kept = [rule for rule in rules['rules'] if rule[1] != 'light']
    at = next((i for i, rule in enumerate(kept) if rule[1] == 'design'), len(kept))
    rules['rules'] = kept[:at] + [[glob, 'light'] for glob in port_list(LIST.read_text())] + kept[at:]
    rules['labels'] = ['skip', 'light', 'design']
    if len(rules['rules']) > 32: sys.exit('the route would carry more than 32 rules')
    ui['operation']['arguments'][1] = json.dumps(rules, separators=(',', ':'))
    ui['routes']['light'] = {'Step': 'light'}
    design = d['stages'][ids.index('design')]
    brief = (HERE / 'light-brief.txt').read_text().rstrip('\n')
    light = json.loads(json.dumps(design))
    light['id'] = 'light'
    light['operation']['arguments'][2] = json.dumps({'prompt': brief}, separators=(',', ':'))
    light['routes'] = {'rejected': design['routes']['rejected'], 'passed': ui['routes']['skip']}
    if len(light['operation']['arguments'][2]) > 4096: sys.exit('the light brief is longer than a step argument holds')
    if 'light' in ids: d['stages'][ids.index('light')] = light
    else: d['stages'].insert(ids.index('ui') + 1, light)
    d['models']['light'] = MODELS
    json.dump(bundle, sys.stdout, indent=2)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main()
