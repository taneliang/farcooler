#!/usr/bin/env python3
"""Guard the CI workflow's main and branch concurrency policy."""
import pathlib
import re
import unittest

WORKFLOW = pathlib.Path(__file__).resolve().parent.parent / '.github/workflows/ci.yml'


class ConcurrencyTest(unittest.TestCase):
    def test_overlapping_runs(self):
        workflow = WORKFLOW.read_text()
        block = re.search(r'(?ms)^concurrency:\n((?:  [^\n]*\n|\n)+)', workflow)
        self.assertIsNotNone(block)
        # Pin the expressions whose behavior is modeled below. A change to either
        # policy must update this test and reconsider GitHub's pending-run limit.
        self.assertRegex(block.group(1), re.escape("group: ci-${{ github.ref }}-${{ github.ref == 'refs/heads/main' && github.run_id || 'shared' }}"))
        self.assertRegex(block.group(1), re.escape("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}"))

        def group(ref, run_id):
            return f"ci-{ref}-{run_id if ref == 'refs/heads/main' else 'shared'}"

        # GitHub keeps at most one pending run per group, even when running
        # jobs are not cancelled. Three main pushes must all have distinct groups.
        self.assertEqual(len({group('refs/heads/main', run) for run in (1, 2, 3)}), 3)
        for ref in ('refs/heads/feature', 'refs/pull/42/merge'):
            self.assertEqual(group(ref, 1), group(ref, 2))
            self.assertNotEqual(ref, 'refs/heads/main')  # cancel-in-progress is true
        self.assertNotEqual(group('refs/heads/feature', 1), group('refs/pull/42/merge', 1))


class RustSchedulingTests(unittest.TestCase):
    def test_archive_first_and_parallel_consumers(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "capacity", pathlib.Path(__file__).resolve().with_name("ci-macos-capacity.py"))
        capacity = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(capacity)
        jobs = capacity.proto.workflow_jobs(WORKFLOW.read_text())
        needs = lambda job: capacity.proto.needs_of(jobs[job].get("needs"))
        mac = capacity.proto.workflow_jobs(WORKFLOW.with_name("macos.yml").read_text())
        # A long unrelated build cannot hold the Linux consumers; both Mac
        # jobs must be eligible at the first stage (ov-1861). The one other
        # job the shards wait for is web-bundles, for capacity (ov-1966): it
        # ends about a minute before the archive, and a cold Cargo.lock
        # rebuilds the archive, much the larger build, too.
        self.assertEqual(needs("rust-tests"), {"changes", "rust-build", "web-bundles", "web-stories"})
        self.assertEqual(capacity.proto.needs_of(mac["rust-macos-tests"].get("needs")), {"changes"})
        self.assertEqual(capacity.proto.needs_of(mac["rust"].get("needs")), {"changes"})
        self.assertEqual(capacity.widths(jobs["rust-tests"], {}), (4, 0))
        self.assertEqual(capacity.widths(mac["rust-macos-tests"], {}), (1, 1))
        # Nothing a landing waits for is a Mac (ov-1723).
        self.assertFalse(any(capacity.widths(job, {})[1] for job in jobs.values()))
        # Capacity predecessors may fail/skip. Only an absent archive should
        # prevent the Linux consumers, not the result of Swift or Android checks.
        for job in (jobs["rust"], mac["rust"], mac["rust-macos-tests"], jobs["relay"], jobs["site"]):
            self.assertIn("!cancelled()", job["if"])


class CapacityAndYieldTests(unittest.TestCase):
    def test_capacity_and_yield(self):
        import subprocess
        import sys
        for script in ("ci-macos-capacity.py", "ci-yield-to-main.py"):
            with self.subTest(script=script):
                subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve().parent / script), "--self-test"], check=True)


if __name__ == '__main__':
    unittest.main()
