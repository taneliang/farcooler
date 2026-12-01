# ov-1568 macOS Rust soak

Once ov-1539 and this workflow have landed on main, dispatch **macOS Rust soak**
on main with the full SHA of the landed ov-1539 fix. The workflow tests the main
commit selected at dispatch. The default target is 20 consecutive passing
rounds. With the landed fix SHA in `OV1539_COMMIT`, run

```sh
gh workflow run macos-rust-soak.yml --ref main -f ov1539_commit="$OV1539_COMMIT"
```

The workflow runs independently in GitHub Actions. Open the controller run
summary for the streak, worker run IDs, shard job links and any failed test
names. The last controller phase's `report.md` contains all attempts. Every
completed attempt also has a JSON artifact record in its phase, with JUnit
reports where available. Each worker queues once for the shared background
macOS reservation and builds the archive and runs both shards on one runner at
a time. If a Linux phase reaches its 310-minute polling limit, the next phase
resumes watching the same worker, preserving its queue position and the streak.

GitHub's hosted runner acquisition annotation confirms that an unassigned
cancelled job can be retried at the same streak. Job timeouts and other
cancellations fail the round and reset the streak. Each shard has 60 minutes
to set up, run tests, and upload its report. Nextest can terminate an individual
hung test after 10 minutes and record its name in JUnit.
The controller stops at the first failed round and files a GitHub issue with
the named test failures and run links. Setup, build and wrapper errors without
named failures appear as infrastructure failures. A soak allows 24 attempts
across up to 12 Linux phases. If those limits are exhausted, the report shows
the partial streak, and the controller cancels any active worker before exiting.

## Main verification

Pending landing of ov-1539 and the soak workflow on main. This branch has no
post-fix main run IDs.
