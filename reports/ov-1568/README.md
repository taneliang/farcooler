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
reports where available. The archive and both shards take turns on the shared
background macOS reservation, using one runner at a time. The controller waits
for each worker to finish before dispatching another.

A cancelled runner is recorded and the round is retried at the same streak.
The controller stops at the first failed round and files a GitHub issue with
the named test failures and run links. Setup, build and wrapper errors without
named failures appear as infrastructure failures. A soak allows 24 attempts
total. If the capacity retries exhaust that budget, the report shows the
partial streak and the controller fails. Start a new soak from the controller
workflow to collect a fresh streak.

## Main verification

Pending landing of ov-1539 and the soak workflow on main. This branch has no
post-fix main run IDs.
