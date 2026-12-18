# ov-1974: the landing check runs the browser walks a change reaches

On Dec 17 and 18, main went red three times on walks the landing check had left to CI since ov-1856. Every landing
was held for hours each time. The check now picks the walks by what the change reaches, as it already picks
compiles and browser checks (scripts/landing_reach.py `walk_reach`, docs/landing-check.md "The walks a change
reaches").

## What reaches a walk

- **The client every walk serves**: `services/web/src/`, the web build's own files, `services/common/`, and the
  Rust the wasm module is built from (its tests excluded), `proto/`, the manifests and the toolchain. This reaches
  every `daemon` and `runner` stage. All three walk failures came in this way.
- **A stage's own parts**: what they load, followed as for the browser checks.
- **The runner's RPC** (`RUNNER_DOOR`): the daemon's rpc, enrollment, session keys, step-up, sessions, web door,
  panes and pushes, and the CLI's join, clients and connect. These reach the `runner` stages and the connect walk.
- **The connect walk**: the relay, `services/common/`, `test/fixtures/`, and the runner's RPC.

Markdown, test-only Rust, the gate's own scripts, ci.yml and a change to the ticket runtime alone reach no walk.
`engines` stays CI-only, as before: it needs the Linux x86 toolchain CI downloads.

## Replays

To replay a landing, I made two commits. The base was the landing's own parent plus this branch's three gate
scripts. The head was the base with the landing's commits cherry-picked on top. Then I ran
`scripts/lane-gate.py --landing --only web --fail-fast --wait-for-load --base <base>` on carson, so the change the
gate saw was exactly the landing's. `--only web` keeps the replay to the job the walks are in. The Rust job doesn't
run walks. Script: `replay.sh` in the ticket's scratch, the same steps for each landing.

| Landing | CI failed | The gate's walks (the path that reached them) | Replay |
| --- | --- | --- | --- |
| ov-1948 (4ffc23f8e) | Web workday walks / Walk approving and removing a device: `a key the runner says expired cost 2 touches` | all 9 daemon and runner stages and the connect walk (crates/client/src/session/session_keys.rs; the runner stages by crates/daemon/src/push/key_notice.rs) | **FAIL** at Walk approving and removing a device: `walk-device: revoke FAILED in 17.0 s - the walk stopped: a key the runner says expired cost 2 touches at assert (join-walk.mjs:40:18)` |
| ov-1933 (adf0df3e7..31c80cb68) | walk-device revoke and walk-reconnect sleep (as the ticket names them) | all 9 daemon and runner stages (crates/client/src/glacier_board.rs); not the connect walk | **Did not fail where CI did.** walk-device runner passed (27 s) and walk-reconnect daemon, sleep, passed (175 s). The check failed later, at walk-reconnect runner, idle: `farcooler --json workspace list: invalid runtime root`. That was carson's fault, not ov-1933's, and is fixed here (below) |
| ov-1944 (e7a979217, on ov-1933) | walk-device revoke and walk-reconnect sleep | all 9 daemon and runner stages and the connect walk (crates/client/src/enroll_view.rs; the runner stages by crates/cli/src/clients.rs) | **FAIL** at Walk approving and removing a device: `walk-device: revoke FAILED in 83.1 s - locator.waitFor: Timeout 60000ms exceeded. at revokeWalk (join-walk.mjs:420:69); on screen: Devices on studio`. walk-reconnect daemon, sleep, passed (154 s) |
| ov-1919 (6338a7fbc) | Web tests / Check every story in Chrome and WebKit (934 pictures) | Not a walk. The story check already ran in the landing check, and passed on carson | Not replayable as a failure on carson. CI's runner had fonts-dejavu-extra, and carson didn't, so CI drew other faces. ov-1956 reproduced CI's picture byte for byte with those fonts, and checked the fonts in so both draw the same. The ov-1919 paths still select the story check (`LandingWalkTests`) |

## Time

A change that reaches no walk plans step for step as before. `LandingWalkTests.test_a_change_that_reaches_no_walk_plans_as_before`
compares the plan, with this change and without, for docs, a daemon runtime file, a gate script, a test-only Rust file, a
relay README and a page-only harness. So those checks take what they took.

A change that reaches the walks, from the ov-1948 replay's summary (carson, load 14 to 16, CPU budget shared
with other gates; the web-walks target was cold for the runner binaries):

| Step | Secs |
| --- | --- |
| web module, `test-module.sh --bundle` | 96 |
| canary dist, `build.sh --channel canary --build` | 21 |
| fake daemon build | 60 |
| walk-device daemon | 82 |
| walk-reconnect daemon (web-sleep) | 150 |
| farcoolerd, web_workday_runner and farcooler, canary, in target/web-walks (cold), then walk-join runner | 242 |
| walk-device runner (failed at the revoke part) | 18 (CI's failure) |
| **web families, wall** | **500** (stopped by `--fail-fast` at the failure) |

The ov-1944 replay ran with the runner binaries warm: module 94 s, dist 20 s, fake daemon 43 s, walk-device daemon
77 s, walk-chat daemon 78 s, walk-reconnect daemon 154 s, runner binaries and walk-join runner 143 s, then
walk-device runner failed after 84 s. Web families wall time: **307 s**. The ov-1933 replay ran every walk up to
walk-reconnect runner in 645 s.

So a change that reaches the client now costs about 5 to 11 minutes of walks on carson. The walks run beside the
rest of the job, so the check grows by less than that. This is the cost the ticket accepts: each red main held every
landing for hours.

**Load.** I ran ov-1933's replay a second time, without `--fail-fast`, while load went from 16 to 28. Six walks
timed out that had passed at load 14 to 16, and the story check took 1,421 s. Walks are timing-sensitive under that
load. The gate's CPU budget and `--wait-for-load` are what keep a check below it.

## A walk that could not pass on carson

walk-reconnect's runner stage, part `idle`, failed in every replay on carson (in 1 to 2 s). It puts the core's home
under `tmpdir()`, which the gate sets to its own `RUNNER_TEMP`. A landing check's scratch folder is long, so
`<home>/farcoolerd.sock` came to more than the 103 bytes `RuntimeSelection::from_override` allows, and the runner
refused the home. On CI, `RUNNER_TEMP` is short. Now that the check runs this walk, every client change would have
failed on it. idle-part.mjs now moves the home to a short `/tmp` alias when the socket path would be too long,
the same way app-host.mjs already does. Run alone against replay-1933's binaries with a 64-character
TMPDIR (enough to take the alias): `walk-reconnect: idle passed in 82.4 s`.

The gate prints the walks it chose and the path that reached each one. The summary table has a row with the time for
each walk step. A walk's row is now labelled with its own command, not the `export CARGO_TARGET_DIR=` line in front of it.

## Checks

- `scripts/landing-policy-test.py`: 110 tests pass, with the new `LandingWalkTests` among them. Those replay the
  three landings' paths and check that a plan reaching no walk is the same as before.
- `HEAVY_LOCK_HELD=1 scripts/lane-gate.py --self-test`: passes, landing-gate-test.py included. Its low-disk fixture now
  copies `landing_reach.py`, which the plan imports.
- `scripts/gate-evidence-test.py`: 18 tests pass.
- The three replays above, run once each. ov-1933's was run twice; the second run was under high load.

Everything ran with the session's `FARCOOLER_*` variables unset, except the build and scratch folders. No load or
soak run.
