# ov-1536: the web app opens SSH over WebRTC

The web client now reaches a runner over a WebRTC data channel, signaled through the relay. `tailcat.wasm` and its loader are gone. SSH in `farcooler_web.wasm` is unchanged. The signaling contract is unchanged. Nothing was deployed, no relay flag was touched, and no TURN key was used.

## Read this before landing

- **Landing deploys canary.** The relay side (ov-1534, ov-1541) and the runner side (ov-1535) are both on this branch's base now. `web.yml` deploys canary on a push to `main`. The cutover is clean, so the page can't connect unless the new relay is deployed and the runner runs a build with ov-1535.
- **CI's new walk has never run on Linux.** `rtc-walk.mjs` now runs in Chromium, WebKit and Firefox in `web-bundles`. All three passed on this Mac. I had no Linux or Docker to try it, and I couldn't confirm that Playwright's WebKit on Linux supports data channels. If that leg fails in CI, `--engines` narrows it.
- **TURN over TLS on port 443 against Cloudflare is not proven.** The walk uses a local TURN server, with TLS on a loopback port and a throwaway certificate. It runs in Chromium only: WebKit and Firefox have no switch to block UDP, and they refuse that certificate. This needs one check with the real key.
- **The deployed relay was not exercised, and no walk runs the real `signal.ts`.** `rtc-stub.mjs` plays the relay. I compared the page's request and response shapes with the landed `signal.ts` by reading it (see the rebase section).

## Acceptance

| Item | Result |
|---|---|
| Sign in, terminal and chat over the data channel in three engines | Passes on this Mac, both with the stand-in runner end and with ov-1535's Rust peer (below) |
| Direct when it can, relay when it can't | Passes in three engines (direct, TURN/UDP, TURN/TCP) |
| TURN over TLS with UDP blocked | Passes in Chromium, local TURN, not port 443. With only TURN/UDP it fails to connect, so the block is real |
| Reconnect after sleep or a network change, no reload | `sleep-check.mjs`: 24 of 24 across three engines. `rtc-walk.mjs`: the relay is replaced under a live session, and one Reconnect restores the pane |
| `tailcat.wasm` and loader gone; size and time reported | Done, below |
| The page names its path | "Connected directly" or "Connected through a relay" on the runner line. Checked at 320 and 1280 for no clipping or overflow |

Screenshots: `chromium-direct-1280.png`, `firefox-direct-320.png`, `webkit-relay-1280.png`, `webkit-relay-320.png`. "Runner health unavailable" in them comes from the fake runner program.

## Bundle size

Measured the same way on both builds: the parent commit `900244030`, rebuilt in scratch, and this branch. Brotli quality 11; the Tailcat module with the 16 MiB window its build used.

| | Before | After |
|---|---|---|
| Whole `dist/`, brotli | 5,335,062 bytes | **1,474,807 bytes** (72% less) |
| Whole `dist/`, raw | 34,171,420 bytes | 5,596,631 bytes |
| `tailcat.wasm`, brotli / raw | 3,860,986 / 28,579,891 bytes | gone |

The ticket estimated 5.4 MB brotli and 33 MB raw for the module. The build here measured 3.9 MB and 28.6 MB. The size gate's 5.5 MB limit is unchanged.

## Time to first connection

Headless Chromium, 10 runs each, from `dial()` to the first bytes from a scratch sshd.

| | Median (range) |
|---|---|
| Before: Tailcat, through its public relay | **969 ms** (940 to 1,134) |
| Before, also on each cold load: start `tailcat.wasm` from localhost | 54 ms (48 to 61), download not included |
| After: data channel, loopback signaling and path | **56 ms** (39 to 80) |

**These two rows are not like for like.** "Before" crossed the internet to a relay. "After" never left this Mac. In production, add the browser-to-relay round trips: `open`, sending the offer, and the poll that returns the answer happen one after another before ICE can finish. A dial made 8.3 signaling calls on average, and the rest overlap. For a relayed path, ov-1502 measured 0.34 to 0.43 s to open a channel through a local TURN server. Production time is still unmeasured.

From the Connect click to a live pane, including SSH, the software passkey and attach, on loopback:

- Stand-in runner end: about 320 ms direct or over TURN/UDP and 820 ms over TURN/TCP, on a quieter run. Under load, runs ranged up to 1.7 s.
- ov-1535's Rust peer: 810 to 830 ms direct in WebKit, about 1.33 s relayed in Chromium and WebKit, and up to 2.8 s in Firefox.

## With the real runner peer

The committed walks use a stand-in for the runner's WebRTC end (a headless Chromium). They were written before ov-1535 was on this branch. As a one-off, I built ov-1535 (`3a967a0a5`) in scratch and wrapped `farcooler_rtc::Door` and `link::run` in a small host program. A scratch copy of `rtc-walk.mjs` pointed it at the stub relay. **Every case passed in all three engines with no CSP violations.** Nothing from that run is committed.

- The host program admitted any offer. The daemon's `authorized_keys` check (`web_door.rs`) was not part of this. The sshd behind it did check the passkey.
- With the Rust peer, WebKit connected directly. Chromium and Firefox used the relay on this Mac, and the walk was told to accept that (`--relayed-direct`). With the stand-in, all three connected directly. I did not find the cause. ov-1502 found that the macOS firewall holds incoming UDP to unsigned binaries, which may be it.

`rtc-stub.mjs` takes a real runner with `runner(name, port, { standIn: false })`, and both tickets are now on the base, so this can become a committed test. It needs a small host program, because the daemon's own `ssh_port()` is always 22.

## Walks run

| Walk | Result |
|---|---|
| `rtc-walk.mjs`, three engines plus UDP-blocked | pass |
| `sleep-check.mjs`, three engines, with `--turnsrv` | 24 of 24. Without TURN, Firefox did not connect on this Mac |
| `sleep-check.mjs` as CI runs it (Chromium, `--split`, no TURN server) | pass |
| `csp-check.mjs --fake-daemon … --tunnel-delay 100` | pass, no CSP violations |
| `csp-check.mjs --join`, real runner daemon behind sshd | pass |
| `csp-check.mjs` workday, two real runner daemons | pass |
| `shell-check`, `split-check`, `chat-check` | pass |
| `npm test`, both typechecks | 339 and 50 tests pass |
| `cargo test`: `crates/web`, and `farcooler-client` `workday` | pass |
| `actionlint`, `lane-gate.py --self-test`, `landing-policy-test.py` and other workflow self-tests | pass. `landing-policy-test.py` needs the engine's `FARCOOLER_BASE` unset |

"Real runner daemon" in the join and workday walks means the daemon behind sshd. Their WebRTC end is still the stand-in.

## Found while moving the walks

- **Firefox misnamed a relayed path.** If it reaches the runner's TURN address before that candidate arrives, it calls it `prflx` and keeps that label. The page then said "directly". `pathOf` now also matches the relay addresses the runner signaled, with tests both ways.
- `sleep-check.mjs` was missing an import, which left the fake runner slow and failed later cases.
- Playwright's WebKit adds an inline style to take a screenshot. The walk ignores that one violation only while it takes the shot. CI takes none.
- WebKit reports a `style-src-attr` violation for any `<select>`, even on a page with nothing else. The walk ignores that one.
- On macOS, Playwright's Firefox starts with `CFFIXED_USER_HOME` set (ov-1502 could not start it). The folders it makes deny deletion, so cleanup now strips those rules first.

## Rebase onto `2f3d729c0`

The one textual conflict was `sleep-check.mjs`. ov-1530 lowered its screen wait to a documented 30 s in code this branch had moved. The constant and its comment now live in `walk-parts.mjs`, and every screen wait in both files uses it.

The base also brought ov-1541, which changed what the relay tells a browser. The page got both cases wrong, and each now has a test that failed first:

| The relay now | The page said | It now says |
|---|---|---|
| Refuses a `poll` with 404 once the device loses access (or 401 once the sign-in ends) | `signaling`, after three polls: "Far Cooler's server didn't respond" | `not_enrolled` or `signed_out`, at the first |
| Ends a session with `runner_revoked` | `no_path`: the two couldn't reach each other over this network | `runner_offline` |

The stub relay sends neither, so only the unit tests cover them.

Rerun on this Mac on the rebased branch:

| Check | Result |
|---|---|
| `npm test`, both typechecks | 343 and 50 tests pass |
| Canary bundle build and size gate | pass; no file in `dist/` is named for Tailcat |
| `sleep-check.mjs` as CI runs it | 8 of 8 |
| `sleep-check.mjs`, three engines, with `--turnsrv` | 24 of 24 |
| `rtc-walk.mjs`, three engines plus UDP-blocked | every case passed, no CSP violations |
| `csp-check.mjs` fake daemon, join and workday walks | pass, no CSP violations |
| `actionlint`, `web-client-tree-check.py` | pass |
| `landing-policy-test.py`, `lane-gate.py --self-test` | pass with the engine's `FARCOOLER_*` variables unset. With them set, the landing-policy tests fail on "engine requires FARCOOLER_BASE" |

The landing gate runs `csp-check` and `sleep-check` for a web change. It leaves `rtc-walk.mjs` to CI. The sizes and connect times above were not measured again, and neither was the one-off run against ov-1535's Rust peer.

## Rebase onto `origin/main` at `10327971d`

This rebase brought in ov-1535, ov-1489 and ov-1544, with no conflicts. ov-1544 made the same quarantine date change on `main`, so this branch's quarantine commit was dropped. The branch no longer changes `.config/quarantine.txt`.

| Check | Result |
|---|---|
| `npm test`, both typechecks | 343 and 50 tests pass |
| `cargo test`: `crates/web`, and `farcooler-client` `workday` | pass |
| `landing-policy-test.py` | 26 of 26, with every `FARCOOLER_*` variable unset. Unsetting only some of them leaves failures |
| `lane-gate.py --self-test`, `quarantine-test.py`, `shared-core-lint.py`, `web-client-tree-check.py` | pass |
| `actionlint` 1.7.12 | passes when told to ignore `queue` in `web.yml`'s `concurrency`. That line is already on `main`, and this version doesn't know the key |

The browser walks were not run again. Between `2f3d729c0`, where they last ran, and `10327971d`, `main` changed nothing under `services/web`, `services/common`, or `crates/web`, `client`, `protocol` or `ceremony`.

## Left for later tickets

- `services/web/test/turnsrv` is a copy of ov-1535's `crates/rtc/tests/turnsrv`. Both are on the base now, so keep one. It puts a Go step back into `web-bundles`, for tests only, which ticket 5 (delete Tailcat) has to account for.
- The enrollment offer still carries a node key, now derived in Rust (`crates/web/src/nodekey.rs`) and tested against the Go output. It goes when Tailcat goes.
- `TURN_HOSTS` is listed in `connect-src`, but no engine applies that directive to ICE servers. The list documents the destinations and does not restrict them.
