#!/usr/bin/env python3
"""ov-1182: prove the actual nextest hash partitions cover the full archive.

Checks the archive's unpartitioned inventory against every partition inventory.
Ignored tests retain their normal nextest policy; a missing, filtered, changed,
duplicated, or unexpected runnable test fails closed.

CI's Linux archive job runs this once, before it uploads the archive, so a red
proof stops every shard (ov-1725). The Mac's one job runs it with one
partition (ov-1861). The
archive is extracted once, and the partition inventories read that extraction.
Linux shards run that extraction, repacked by scripts/ci-test-bundle.py.
"""
import argparse
from collections import Counter
from copy import deepcopy
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest

SHARDS = 4
ROOT = Path(__file__).resolve().parent.parent


def cases(inventory):
    result = {}
    for binary, suite in inventory['rust-suites'].items():
        if suite['status'] not in ('listed', 'skipped'):
            raise ValueError(f'unknown suite status: {binary}')
        for name, case in suite['testcases'].items():
            status = case['filter-match']['status']
            if status not in ('matches', 'mismatch') or type(case['ignored']) is not bool:
                raise ValueError(f'invalid case: {binary} {name}')
            result[binary, name] = (case['ignored'], status)
    return result


def verify(full, partitions, shards=SHARDS):
    full = cases(full)
    expected = {key for key, (_, match) in full.items() if match == 'matches'}
    if not expected or len(partitions) != shards:
        raise ValueError('empty full inventory or wrong shard count')
    counts = Counter()
    for inventory in partitions:
        for key, (ignored, match) in cases(inventory).items():
            if key not in full or ignored != full[key][0]:
                raise ValueError(f'unknown or changed test: {key}')
            if match == 'matches':
                counts[key] += 1
    if set(counts) != expected or any(n != 1 for n in counts.values()):
        raise ValueError(f'shard coverage differs: missing={expected - counts.keys()}, '
                         f'extra={counts.keys() - expected}, duplicated='
                         f'{[key for key, n in counts.items() if n != 1]}')
    return len(expected)


def inventory(source, out, partition=None, filterset=None):
    command = ['cargo', 'nextest', 'list', '--profile', 'ci', *source,
               '--workspace-remap', str(ROOT), '--message-format', 'json']
    if filterset:
        command += ['-E', filterset]
    if partition:
        command += ['--partition', partition]
    result = subprocess.run(command, cwd=ROOT, text=True, capture_output=True)
    if result.returncode:
        sys.stderr.write(result.stderr)
        result.check_returncode()
    out.write_text(result.stdout)
    return json.loads(result.stdout)


def prove(archive, out, shards=SHARDS, filterset=None, extract_to=ROOT):
    out.mkdir(parents=True, exist_ok=True)
    extract_to = extract_to.resolve()
    extract_to.mkdir(parents=True, exist_ok=True)
    full = inventory(['--archive-file', str(archive.resolve()), '--extract-to', str(extract_to),
                      '--extract-overwrite'], out / 'full.json', filterset=filterset)
    target = extract_to / 'target'
    extracted = ['--binaries-metadata', str(target / 'nextest/binaries-metadata.json'),
                 '--cargo-metadata', str(target / 'nextest/cargo-metadata.json'),
                 '--target-dir-remap', str(target)]
    partitions = [inventory(extracted, out / f'{i}.json', f'hash:{i}/{shards}', filterset)
                  for i in range(1, shards + 1)]
    return verify(full, partitions, shards)


class CoverageTests(unittest.TestCase):
    def fixture(self, names):
        return {'rust-suites': {'binary': {'status': 'listed', 'testcases': {
            name: {'ignored': name == 'ignored', 'filter-match': {'status':
                   'matches' if name in names else 'mismatch'}}
            for name in ('a', 'b', 'c', 'd', 'ignored')}}}}

    def test_real_partition_union_and_mutations(self):
        full = self.fixture('abcd')
        parts = [self.fixture(name) for name in 'abcd']
        self.assertEqual(verify(full, parts), 4)
        for mutation in ('missing', 'duplicate', 'extra', 'ignored', 'status', 'count', 'empty'):
            bad = deepcopy(parts)
            if mutation == 'missing':
                bad[0]['rust-suites']['binary']['testcases']['a']['filter-match']['status'] = 'mismatch'
            elif mutation == 'duplicate':
                bad[1]['rust-suites']['binary']['testcases']['a']['filter-match']['status'] = 'matches'
            elif mutation == 'extra':
                bad[0]['rust-suites']['binary']['testcases']['ignored']['filter-match']['status'] = 'matches'
            elif mutation == 'ignored':
                bad[0]['rust-suites']['binary']['testcases']['a']['ignored'] = True
            elif mutation == 'status':
                bad[0]['rust-suites']['binary']['status'] = 'unknown'
            elif mutation == 'count':
                bad.pop()
            else:
                full = self.fixture('')
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                verify(full, bad)

    def test_other_shard_counts_preserve_a_native_filter(self):
        full = self.fixture('ab')
        parts = [self.fixture('a'), self.fixture('b')]
        self.assertEqual(verify(full, parts, 2), 2)
        parts[1]['rust-suites']['binary']['testcases']['c']['filter-match']['status'] = 'matches'
        with self.assertRaises(ValueError):
            verify(full, parts, 2)

    def test_workflow_runs_all_partitions_and_guard(self):
        workflow = (ROOT / '.github/workflows/ci.yml').read_text()
        self.assertIn('./scripts/rust-archive.sh target/rust-tests.tar.zst', workflow)
        mac = (ROOT / '.github/workflows/macos.yml').read_text()
        self.assertIn('./scripts/rust-archive.sh target/rust-macos-tests.tar.zst', mac)
        self.assertIn('cargo nextest archive --locked --profile ci --workspace --archive-file',
                      (ROOT / 'scripts/rust-archive.sh').read_text())
        self.assertIn('shard: [1, 2, 3, 4]', workflow)
        self.assertIn('--partition hash:${{ matrix.shard }}/4', workflow)
        # Proven once, by the job that makes the archive, before the upload
        # the shards wait for: not again in each shard.
        jobs = dict(re.findall(r'^  ([\w-]+):\n(.*?)(?=^  [\w-]+:\n|\Z)', workflow, re.M | re.S))
        build, tests = jobs['rust-build'], jobs['rust-tests']
        proof = 'python3 scripts/rust-shards.py --archive target/rust-tests.tar.zst'
        self.assertIn(proof, build)
        # The shards get what the proof extracted, and nothing else.
        pack = 'ci-test-bundle.py pack --from "$RUNNER_TEMP/proof"'
        self.assertIn('--extract-to "$RUNNER_TEMP/proof"', build)
        self.assertLess(build.index(proof), build.index(pack))
        self.assertLess(build.index(pack), build.index('name: rust-tests'))
        self.assertIn('ci-test-bundle.py fetch --name rust-tests --into .', tests)
        self.assertNotIn('--archive-file', tests)
        self.assertNotIn('continue-on-error', build)
        self.assertNotIn('rust-shards.py', tests)
        # web-bundles (ov-1966) and web-stories (ov-2015) for capacity only; the `if` below still reads only the archive.
        self.assertIn('needs: [changes, rust-build, web-bundles, web-stories]', tests)
        self.assertIn("needs.rust-build.result == 'success'", tests)
        self.assertIn('--shards 1 --filterset "$selection"', mac)
        self.assertNotIn('--partition', mac)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--shards', type=int, choices=(1, 3, 4), default=SHARDS)
    parser.add_argument('--filterset')
    parser.add_argument('--extract-to', type=Path, default=ROOT)
    args = parser.parse_args()
    if args.self_test:
        return not unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(CoverageTests)).wasSuccessful()
    if not args.archive or not args.out:
        parser.error('--archive and --out are required')
    count = prove(args.archive, args.out, args.shards, args.filterset, args.extract_to)
    print(f'Partition coverage: {count} runnable tests, each in exactly one of {args.shards} shards')
    return 0


if __name__ == '__main__':
    sys.exit(main())
