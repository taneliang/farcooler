# ov-1972: the iOS Simulator smoke test in CI

**Not yet proved on a Mac.** The builder had no Mac, and its GitHub token was
refused, so it could neither dispatch `native.yml` nor read job logs or
artifacts. The first run on main after landing decides both acceptance items.
Job and step times below come from GitHub's public API.

## Why it failed

1. **The device screen never opened** (2b8e774a0 to 440b66aff, six runs that
   reached the smoke test). The first run's whole artifact, `timing.json` and
   `local.log`, was 386 bytes: room for the server's start line and nothing
   more. The screen posts `launched` as it mounts, before any check.
   - *Likely cause, inferred:* `simctl openurl` with a custom scheme makes iOS
     ask "Open in Far Cooler?". No one is there to answer, and the command
     exits 0, so the `|| simctl launch` fallback never ran. That fallback would
     have opened Home, which runs no check either.
   - Whether the app process started is unknown: nothing recorded it. A failure
     now does.
   - Reaching the Mac isn't the likely fault. The Simulator shares its
     loopback, the app posts to 127.0.0.1:8787, and the prebuilt Info.plist has
     `NSAllowsLocalNetworking`.
2. **Then the build broke** (from f2d125f8f, `xcodebuild` exit 65). ov-1963 made
   the bundle need fc-web's wasm, which the job never made. ov-2044 (6cc07311d)
   added the job that makes it; this branch is on top of that.

## What changed

- `scripts/ios-smoke.sh` launches the test build with `-fcRun device`, which
  the test setup reads from the app's defaults. There is no link and no prompt.
  A normal build has none of this (`test/test-build.test.mjs`). It launches up
  to three times if nothing arrives, and never retries a check that failed.
- On iOS the headless run is the session key alone. Push stops at a permission
  alert, which would cover the screenshot, and iOS has no passkeys in the spike.
- The screenshot is taken pass or fail, and a pass without one fails. A failure
  also uploads the app's log and any crash report. `xcodebuild.log` and
  `boot.log` are always uploaded.

## The job's time

Seconds. "Total" is the whole job, so it is more than the steps shown.

| Run | Install | Prebuild, pods | Xcode | Boot | Smoke (failed) | Total |
|---|---|---|---|---|---|---|
| 50236838677 (first) | 18 | 132 | 667 | 499 | 320 | 1690 |
| 50295405141 | 13 | 96 | 603 | 157 | 312 | 1216 |
| 50322261174 | 16 | 130 | 638 | 197 | 274 | 1302 |
| 50336563202 | 19 | 149 | 811 | 493 | 372 | 1888 |
| 50345383048 | 14 | 109 | 555 | 372 | 335 | 1435 |
| 50411819576 | 15 | 128 | 687 | 519 | 292 | 1687 |
| **After** | not measured | | | | | |

Two cuts, neither measured yet:

- **The boot runs beside install, pods and Xcode**, from the job's start. Those
  took longer than the boot in every run above, so most of its 157 to 519 s
  should go. It will slow the build by some amount, since they share the cores.
- **Xcode builds arm64 only.** The generic Simulator destination builds a
  Release for x86_64 as well.

The "after" row is in the first run's job summary and `timing.json`:
`boot-wait` is what the boot still costs, and `boot (beside the steps above)`
is its full length. `xcodebuild.log` ends with Xcode's own timing summary.

## Checked here

`npm test`, `tsc`, actionlint and the Mac capacity check pass. `ios-smoke.sh`
and the workflow's boot, wait and timing steps ran against a fake `xcrun`: a
pass, a failed check, a refused launch and a failed boot each exit as they
should.
