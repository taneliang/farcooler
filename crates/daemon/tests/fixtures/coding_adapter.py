import json, os, pathlib, subprocess, sys, time
stage = sys.argv[1]
mode = os.environ['MODE']
candidate = os.environ['FARCOOLER_CANDIDATE']
iteration = os.environ['FARCOOLER_ITERATION']
binding = os.environ['FARCOOLER_OPERATION_BINDING']
receipt = pathlib.Path(os.environ['FARCOOLER_RECEIPT'])
if stage == 'build':
    if mode == 'build-restart' and pathlib.Path(os.environ['STARTED']).exists():
        assert pathlib.Path('result.txt').read_text().startswith('candidate')
        sys.exit(0)
    if mode == 'build-timeout':
        time.sleep(30)
    if mode == 'build-crash':
        for line in range(20): print('build line ' + str(line), flush=True)
        print('\x1b[31mpanicked: the last words\x1b[0m', file=sys.stderr, flush=True)
        sys.exit(3)
    if mode == 'build-wide':
        # A terminal's full-width rules, three bytes a character, then accented output at two (ov-1593).
        for line in range(20): print(('\u00e9' if line == 19 else '\u2500') * 300, flush=True)
        sys.exit(4)
    pathlib.Path('result.txt').write_text('candidate iteration ' + iteration + ' run ' + os.environ['FARCOOLER_WORKFLOW_RUN'])
    if mode == 'cancel' or (mode == 'cancel-once' and not pathlib.Path(os.environ['STARTED']).exists()):
        started = pathlib.Path(os.environ['STARTED'])
        staged = started.with_name(f'{started.name}.{os.getpid()}.tmp')
        staged.write_text(str(os.getpid()))
        os.replace(staged, started)
        subprocess.run(['/bin/sleep', '30'])
    if mode == 'prose':
        print('candidate ready; review passed; CI succeeded')
        sys.exit(0)
    subprocess.check_call(['/usr/bin/git', 'add', '--', 'result.txt'])
    if mode == 'fast-checks':
        pathlib.Path('crates/daemon/src/workflow_runtime.rs').write_text('fn bad() { crate::rpc::serve(); }\n' if iteration == '0' else '')
        subprocess.check_call(['/usr/bin/git', 'add', '--', 'crates/daemon/src/workflow_runtime.rs'])
    subprocess.check_call(['/usr/bin/git', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'build '+iteration])
    if mode == 'build-restart':
        pathlib.Path(os.environ['STARTED']).touch()
        time.sleep(30)
elif stage == 'check':
    if mode == 'check-fail':
        print('gate stdout', flush=True)
        for line in range(50): print('gate line ' + str(line), flush=True)
        print('gate stderr', file=sys.stderr, flush=True)
        sys.exit(1)
    if mode == 'mutate':
        pathlib.Path('result.txt').write_text('changed after candidate')
        sys.exit(0)
    assert pathlib.Path('result.txt').read_text().startswith('candidate')
elif stage == 'review':
    if mode == 'review-restart':
        started = pathlib.Path(os.environ['STARTED'])
        if not started.exists():
            started.touch()
            time.sleep(30)
        receipt.write_text(json.dumps(dict(binding=binding, identity='reviewer', candidate=candidate, passed=True)))
        sys.exit(0)
    if mode == 'review-fifo':
        # Where the step runs in a view its receipt is a file it can write and not replace: too large a one is refused too.
        if receipt.exists():
            receipt.write_bytes(b'x' * (8 * 1024 * 1024 + 1))
        else:
            os.mkfifo(receipt)
        sys.exit(0)
    receipt.write_text(json.dumps(dict(binding='foreign' if mode == 'review-foreign' else binding, identity='reviewer', candidate=candidate,
        passed=iteration != '0' and mode != 'review-reject' and mode != 'review-limit',
        summary='Finding at review round ' + iteration if mode == 'review-limit' else None)))
elif stage == 'ci':
    if mode == 'ci-fifo':
        os.mkfifo(receipt)
        sys.exit(0)
    if mode == 'ci-missing': sys.exit(0)
    if mode == 'ci-wrong': candidate = 'a' * 40
    receipt.write_text(json.dumps(dict(binding='foreign' if mode == 'ci-foreign' else binding, repository='offline/repository', run=dict(
        id=73, name='configured-check', head_sha=candidate, status='in_progress' if mode == 'ci-pending' else 'completed',
        conclusion='failure' if mode == 'ci-fail' else 'success', html_url='fixture://ci/73',
        created_at='2026-01-01T00:00:00Z', event='push'))))
