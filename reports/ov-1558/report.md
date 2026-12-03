# ov-1558: a real browser reaches the real runner

## Answer

**Lines 1, 2 and 4 are split to ov-1602. This branch lands lines 3, 5 and 6.** Those three lines need a browser signed in to canary, and a lane can't sign in. Six passes have shown no way around that, so this pass took the review's second route:

- **ov-1602** (Web: real browsers echo on the real runner) now carries the three-browser echo, the three refusals in the real path and the 20 sessions. It adds a fourth line: a signed-in browser seen receiving TURN over TLS on 443 from canary.
- **ov-1538** (delete Tailcat and Go) now waits on ov-1602 on the board, so Tailcat stays until a real browser has reached the real runner.
- **ov-1603** checks the TURN credential that Cloudflare accepted 88 hours after it was written (below).
- This ticket's acceptance is now lines 3, 5 and 6, plus a line for the split. The decision note on ov-1558 says how to revert it.

**The real runner is reachable, but no browser has reached it.** The owner ran the join on Dec 2. The canary runner on this Mac was refused for the last time at 17:21:14 UTC. It has listened for web sessions through the canary relay since 17:31:14 UTC. Up to 02:32 UTC Dec 3, no browser offer has reached it: its log has no session, refusal or "not enrolled" line.

**Why a lane can't finish ov-1602.** Canary sign-in is WorkOS two-step: an email address, then a code sent to that inbox. No agent here has that inbox, and no canary test user exists. ov-1602 unblocks with one of these:

- **(b) Recommended:** the owner creates one canary WorkOS test user with a verified email and a password, and puts them in a `chmod 600` file. A lane then runs everything unattended against a scratch runner, including Playwright's WebKit, and can rerun it after every release (fourth-pass notes below).
- **(a) Or the owner runs steps 3 to 5 of the owner's walk below** (about 10 minutes). Steps 1 and 2 are done. ov-1601 removed the `device_pending` refusal, and that relay has been on canary since 01:07 UTC Dec 3. This covers Chrome, Firefox and Safari, but not Playwright's WebKit.

The question is a note on ov-1602 for the coordinator to put to the owner. Moving ov-1602 to needs-decision from this lane was refused by the permission check.

**Canary lost TURN over TLS on 443 again, and landing this branch is the fix.** Main's relay was redeployed to canary three times after this branch's 09:15 UTC deploy: run 46888132114 at 14:23, 46962099264 at 20:42 and 47006585576 at 01:07 UTC Dec 3. Each chose `channel="canary"`. Main doesn't have the 443 change, so canary is back to minting from `/credentials/generate`, which offers TLS on 5349 only. Redeploying this branch would last only until the next relay push to main.

**This pass (sixth, Dec 3):**

- Checked again: still no test-user file, and still no browser offer in the runner's log.
- Made the split on the board (ov-1602, ov-1603, ov-1538 waiting on ov-1602) and amended this ticket's acceptance.
- No code changed, and the branch is still on main at `482e962cb`.

### Earlier passes, in short

- **First (Dec 1):** found why no browser could reach the runner (403 `not a runner`, an old pairing), walked TLS on 443 from real Chromium through real Cloudflare, and removed `FARCOOLER_RTC_ICE_HOSTS=*`.
- **Second (Dec 2):** showed STUN on `stun.cloudflare.com:443` answering real Chromium and Firefox, and found that Playwright's WebKit never gets a server-reflexive address (`stun-443.log`). Filed ov-1582. Deployed this branch to canary (run 46836402411, 09:15 UTC).
- **Third:** the runner was still refused; corrected the TURN-443 row.
- **Fourth: why a scratch account can't stand in.** On canary, Sign In goes to WorkOS AuthKit (`stalwart-arch-79-canary.authkit.app`). Its Sign Up form asks only for a first name, a last name and an email, with no passkey, social or test-user option. So a new account needs an inbox, and the app enrolls a passkey only after WorkOS has signed the browser in. I didn't submit the form, so no stray WorkOS user was left. A scratch runner's `join` would work from a lane, because only the live daemon refuses an enrollment from one of its own panes; this is untested.
- **Fifth (Dec 3):** rebased onto main with ov-1601, recorded the end of the refusals (`canary-runner-refused.log`), and rewrote the owner's walk to start at step 3.

The acceptance as amended on Dec 3:

| Acceptance item | Result |
|---|---|
| TURN over TLS on 443 with UDP blocked, from a real browser against real Cloudflare | **Met for the browser's half.** Real Chromium, with its own UDP blocked, reached `turns:turn.cloudflare.com:443`, and the terminal and chat worked. The runner end was the walk's stand-in, behind the stub relay. ov-1543 showed the runner's own half on 443. Log: `cloudflare-tls-443.log`. Canary offered 443 from 09:15 to 14:23 UTC Dec 2. It won't again until this branch lands (above). |
| `FARCOOLER_RTC_ICE_HOSTS=*` removed or limited to test builds; what `TURN_HOSTS` in `connect-src` does and does not restrict | **Met on this branch.** Removed from every build once it lands. `TURN_HOSTS` restricts nothing (below). |
| What real Safari coverage exists, and a five-minute manual Safari and iPhone check | **Met.** There is none. The check is below. |
| The real-runner lines split to ov-1602, ov-1538 waiting on it, and the report says so and hands over the owner's walk | **Met.** See the answer above. The owner's walk is below. |

The lines that moved to ov-1602, and where each stands:

| Original line | Where it stands |
|---|---|
| 1. Chromium, Firefox and WebKit each echo on the canary relay with the real runner | Not met: blocked on sign-in. The runner has been listening since 17:31 UTC Dec 2. |
| 2. The authorized-keys check, the host-key pin and the passkey step-up each refuse in the real path | Not met: same blocker. Each check is covered only against the stand-in. Step 4 of the owner's walk names the runner log line that shows the runner, not the relay, refused. |
| 4. Direct-path rate and time to first byte over 20 real sessions | Not met: no real session yet. Step 5 of the owner's walk counts them from the runner's log. Use Chrome, Firefox or Safari, not Playwright's WebKit, which never finds a direct path (`stun-443.log`). |

## Why the real runner couldn't be reached until Dec 2

**Fixed on Dec 2.** The owner ran the join. The last refusal was at 17:21:14 UTC, and from 17:31:14 UTC the runner logs `listening for web sessions through the relay` (`canary-runner-refused.log`). The rest of this section explains the refusal, which any other runner paired the old way still gets.

The canary app on this Mac (build 6434, commit `ab84fd92a`, which contains `245bd176f`) runs the real runner. Up to Dec 2 its log had lines like this one every 10 minutes from 2026-11-29 08:08 UTC, and no other `farcooler_rtc` line at all:

```
WARN farcooler_rtc::link: the relay refused this runner's token for web sessions status=403
```

(`canary-runner-refused.log` has the counts, with the first and last lines.)

What the 403 means, from the relay's code:

- The runner's WebSocket (`signal.ts`, `runnerSocket`) first checks the token (`requireDaemon`). A missing or dead token gets **401**.
- It then looks for the runner row that names this token (`runnerOfDaemon`). With none, it answers **403 `not a runner`**. That is the only 403 on this route.
- So this runner's token is live, but it is a push token from the old pairing (`/v1/daemons`), and no runner row names it. Only directory registration (`directory/runners.ts`, `register`) writes a runner row with its own token.
- `push.json` names `https://relay-canary.farcooler.com`. Its token was not printed.
- I did not query the canary database to confirm the missing row; the status code is the evidence.

So the relay never sends this runner an offer, and the browser sees it as offline. Nothing on the page or in the app says why; the only trace is that WARN line in the daemon log every 10 minutes.

**The fix, which the owner ran.** `farcooler-canary join <code>` registers the runner and saves the token the relay returns (`crates/cli/src/join.rs`). The daemon reads `push.json` before every dial, so the next dial (within 10 minutes) uses the new token. `join` refuses to run inside an agent's pane, and it needs a signed-in browser's code, so the owner has to run it.

Any other runner paired the old way is refused in the same way. **ov-1582** (filed on Dec 2) makes the app register such a runner, or at least show this state, rather than leaving a log line.

## TURN over TLS on 443, against real Cloudflare

`rtc-walk.mjs --cloudflare FILE` (finished on this branch, from the stopped builder's draft):

- Chromium is launched with `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`, so it sends no UDP of its own.
- It is handed only `turns:turn.cloudflare.com:443?transport=tcp`. The runner end is relayed through Cloudflare over UDP.
- The page's own `getStats()` must show the chosen pair as `relay`, over `tls`, through `turns:turn.cloudflare.com:443`. Then a terminal and a chat must work.
- The control hands Chromium only TURN over UDP, and must fail with the page's no-path message.

Result on this Mac, on the home network: connected through a relay over TLS to port 443, round trip 16 ms, Connect to live pane 816 ms. The terminal and chat worked, and the control failed as it should.

**The check can fail.** With one character of the credential changed, the 443 case ends at "Can’t connect to studio" (run 2 in the log).

**Something to look into: an old credential still worked.** The only credentials on this Mac are `~/.config/farcooler/turn-ice-1h.json` and `turn-ice-24h.json`, both written on 2026-11-28 at 07:50. That is 88 hours before this run, yet run 1 used the "1h" file and Cloudflare accepted it. The relay's comment (`turn.ts`) says a minted credential is good for an hour "and for nothing after".

- Either the file was not minted with a 1-hour TTL, or Cloudflare doesn't check expiry on new allocations.
- I can't tell which without the key, which builders don't hold.
- To settle it, whoever holds the key mints a `ttl: 60` credential, waits 5 minutes, and runs this case with it. It should fail. This is **ov-1603**.

**What this does not show:**

- The runner's own half on 443. ov-1543 showed that against real Cloudflare (`over_tls_443`, 20 of 20).
- The deployed relay offering 443. Before this branch, canary minted from `/credentials/generate`, which lists TLS only on 5349. Commit `c207bd0d7` (was `919ef6ae9`) switches it to `generate-ice-servers`, which adds UDP 443, TCP 80 and TLS 443. It reached canary at 09:15 UTC on Dec 2, and main's relay replaced it there at 14:23 UTC. Canary, production and preview have no TLS on 443 today, so there a browser on a network that only allows port 443 has no path to any runner until this branch lands. The deploy is under "Deploying 443 to the canary relay" below.
- Firefox or WebKit with UDP blocked. Neither has a switch for it.

## Deploying 443 to the canary relay

Run 46836402411 (`relay.yml`, `workflow_dispatch` on this branch) deploys `164c28db7`, this branch's head before this pass. That holds `919ef6ae9`. It was dispatched at 07:53 UTC on Dec 2. GitHub's API doesn't return a dispatch's inputs, so the channel shows only when the job's "Choose the environment" step runs. The input defaults to canary.

- **Deployed at 09:15 UTC.** The job's "Choose the environment" step chose `channel="canary"`. Its tests passed, migrations applied, and Deploy succeeded. It waited about 80 minutes first: `relay.yml` shares the `background-macos` concurrency group with the macOS soak and the canary app builds (ov-1190), with `queue: max`.
- **It was undone the same day, as this section warned.** Any push to main that touches `services/relay/**` redeploys main's relay to canary. Runs 46888132114 (`7787b9697`, deployed 14:23 UTC Dec 2), 46962099264 (`1ba91e5a9`, 20:42 UTC) and 47006585576 (`bece2f63a`, ov-1601, 01:07 UTC Dec 3) each chose `channel="canary"`. None holds the 443 change, so canary offered 443 for about five hours only. Landing this branch is what keeps it. Redeploying the branch first would only last until the next relay push to main.
- **What isn't shown.** The relay has no version endpoint, and `ice_servers` goes only to a signed-in device's socket. So no signed-in browser was seen receiving `turns:turn.cloudflare.com:443?transport=tcp` from canary while it was offered. Once this branch lands, the owner's walk can show it in a browser's WebRTC internals (`chrome://webrtc-internals`, or `about:webrtc` in Firefox).

## STUN on port 443

The relay hands every browser `stun:stun.cloudflare.com:443` as well as `:3478` (`STUN_URLS` in `turn.ts`). That has now been shown to answer (`stun-443.log`, on this Mac's home network, Dec 2):

- **Raw Binding over UDP:** 3 of 3 answered on 443 and 3 of 3 on 3478, in 7 to 9 ms, with the same mapped address. The control port 3477 got no answer.
- **Real browsers** (`services/web/test/browser/stun-probe.mjs`): Chromium 156 and Firefox 157 each gathered server-reflexive candidates from `:443` and `:3478` alone, and none from the `:3477` control. A srflx candidate exists only when the server answered.
- **Not shown:** STUN on 443 from a network that blocks 3478. 443 is meant for that network, but this Mac's network allows both.
- **Playwright's WebKit (27.2) gathers no server-reflexive candidate from any STUN server,** Cloudflare's or Google's. It produces two mDNS host candidates and never finishes gathering. The walks still work in WebKit, because they relay through TURN. So every WebKit walk relays, and none says anything about Safari's direct path.

## `FARCOOLER_RTC_ICE_HOSTS` and `TURN_HOSTS`

**`FARCOOLER_RTC_ICE_HOSTS=*` is gone from every build once this branch lands** (`c207bd0d7`, was `919ef6ae9`).

- `Hosts::Any` no longer exists. `Hosts::parse` drops any entry containing `*`, so `*` alone means the default (`stun.cloudflare.com`, `turn.cloudflare.com`), and `*, 10.0.0.1` means only `10.0.0.1`.
- The daemon logs a warning when the variable holds a wildcard.
- `ice::tests` asserts all three cases. Under the old code, `parse("*")` returned `Any`, so that assertion fails.
- The variable still exists, for a self-hosted relay. It names hosts one by one, and it is read only from the daemon's own environment, never from the relay.

**What `TURN_HOSTS` in `connect-src` does:** nothing that restricts WebRTC.

- `services/web/wrangler.toml` sets `TURN_HOSTS = "turn.cloudflare.com"`. `headers.ts` adds `https://turn.cloudflare.com` to the shell's `connect-src`.
- No engine applies `connect-src` to ICE servers or to the data channel. The walks relay through a TURN server the policy doesn't name, in Chromium, WebKit and Firefox, with no violation.
- So it does **not** stop the page from using any STUN or TURN server, or from sending data-channel traffic anywhere ICE finds a path.
- What it does: it lets the page `fetch` or `WebSocket` to `https://turn.cloudflare.com`, which the page never does, and it records the intended destination in the policy.
- The real limits sit elsewhere. The browser uses only the ICE servers the relay hands it in `ice_servers`. The runner dials only hosts on its allowlist (`ice::Hosts`, Cloudflare's two names by default).

## Real Safari coverage

**None.** No committed walk, and none run by hand that I could find, has used Safari on macOS or iOS against any runner, stand-in or real.

- "WebKit" in `rtc-walk.mjs`, `sleep-check.mjs` and CI is Playwright's WebKit build.
  - It runs WebKit's WebRTC, but not Safari's: no Safari network stack, no iCloud Keychain passkeys, no Intelligent Tracking Prevention, and none of Safari's own permission prompts.
  - The walks give it a software passkey. On Linux (CI) they also stand in `PublicKeyCredential`.
  - On this Mac it finds no server-reflexive address from any STUN server (`stun-443.log`), so it always relays. Whether real Safari finds a direct path is shown only by the manual check below (step 4 names the path).
- iPhone Safari has never loaded the WebRTC client.

## The owner's walk (about 10 minutes, once)

This is the real walk ov-1602 asks for. A lane can't do it, because it needs the owner's sign-in and the runner's own terminal. Use the canary app's own runner on this Mac.

1. **Register the runner.** Done on Dec 2: the refusals stopped at 17:21 UTC.
2. **Wait for the link.** Done: `listening for web sessions through the relay` since 17:31 UTC. To watch the steps below happen, run `tail -f ~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log | grep -E 'farcooler_rtc|web session'`.
3. **Echo, in each browser.** In Chrome, Firefox and Safari, open `https://app.canary.farcooler.com` and sign in. A browser this runner hasn't enrolled shows Add Runner first: run the command it shows in Terminal.app on this Mac, not in an agent pane. Then open a terminal on this Mac, type `echo ov-1558-$RANDOM`, and see it echoed. Note what the runner line says: "Connected directly" or "Connected through a relay". The runner logs `web session connected` with the path for each one.
4. **Refusals, once, in any one browser:**
   - **Authorized keys.** Run `farcooler-canary client list`, then remove that browser's keys with `farcooler-canary client revoke <id>`, and reconnect at once. The page must refuse. Look at the runner's log next:
     - `refused a web session offer from a device not enrolled here` means the runner's own check refused it. That is what this line of the ticket asks for.
     - No such line means the relay refused first. The relay refuses a device whose key isn't in the runner's last reported key list, with the same 404 (`signal.ts`, `enrolled`). Revoke again and reconnect sooner, before the runner reports its keys.
     - Afterward, re-add the browser with Add Runner's command.
   - **Host-key pin.** Point the browser at a runner with a different host key. This needs a second runner, or a scratch one under a short `FARCOOLER_HOME`. The page must refuse with a host-key message, not connect.
   - **Passkey step-up.** Start Connect, then cancel the passkey prompt. Nothing must open, and the runner must log no `web session connected` line for it. Since ov-1601, step-up accepts a passkey from any device on the account. So the wrong value to try is a cancelled prompt, or a passkey that was removed from the account (the relay answers `unconfirmed`).
5. **Twenty sessions.** Open and close a terminal 20 times, from a browser on a different network from the Mac (a phone hotspot will do). Then count, from the runner's log: `grep 'web session connected' ~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log | tail -20`. The direct rate is the share of those lines whose `path=` is anything but `relay` (`host`, `srflx` or `prflx`; `door.rs` logs the local candidate's kind). For time to first byte, note the Connect-to-pane time each time. Write down which network each end was on.

Paste the browser lines and the log lines into ov-1602, with the token and addresses removed. Or tell the coordinator the walk is done: a lane can read the runner's log and write the 20-session count and the refusal lines into `reports/ov-1558/`.

## Five-minute Safari and iPhone check

This is a subset of the walk above, for a quick check after a release.

1. **Mac Safari** (1 min). Open `https://app.canary.farcooler.com`, already signed in, and connect to this Mac. Type `echo hi`; it must echo. The runner line must read "Connected directly" or "Connected through a relay".
2. **Mac Safari, refused** (1 min). Cancel the passkey prompt on a fresh Connect. Nothing must open, and the page must say why.
3. **iPhone Safari on Wi-Fi** (1 min). Same as step 1, with Face ID for the passkey.
4. **iPhone Safari on cellular** (1 min). Turn Wi-Fi off and connect again. This is a different network, so it shows the path between two networks. Note which path the runner line names.
5. **iPhone, sleep** (1 min). Lock the phone for 30 seconds, then unlock it. The page must offer Reconnect, and one tap must bring the terminal back with no reload.

If any step fails, note the step, the runner line's words and the time, so the runner's log can be read for that minute.

## What changed on this branch

Hashes are after the Dec 3 rebase onto main. The deployed `164c28db7` and the older hashes in the logs are the same commits before it.

- `c207bd0d7` (was `919ef6ae9`): the relay mints from `generate-ice-servers`, which adds TLS on 443. `FARCOOLER_RTC_ICE_HOSTS` has no wildcard.
- `198c770a3` (was `164c28db7`):
  - `rtc-walk.mjs --cloudflare FILE`: the UDP-blocked case against real Cloudflare, with the chosen pair read from the page's own stats. `--engines none` runs that case alone.
  - `rtc-stub.mjs`: `iceFor` passes through a server object that carries its own credential.
  - This report and its logs.
- The second pass:
  - `stun-probe.mjs`: whether a real browser gets a server-reflexive candidate from one STUN URL, with a port nothing answers on as the control.
  - `stun-443.log`, and this report's second-pass notes.
  - Watched run 46836402411 put the branch on the canary relay. Filed ov-1582.
- The fifth pass: rebased onto main with ov-1601, recorded the join and the end of the refusals, recorded that main's relay deploys removed 443 from canary, and rewrote the owner's walk to start at step 3.
- The sixth pass: split lines 1, 2 and 4 to ov-1602 and changed only this report.

## Checks run

| Check | Result |
|---|---|
| `rtc-walk.mjs`, three engines plus UDP-blocked, local TURN | every case passed, no CSP violations (`local-walk-three-engines.log`) |
| `rtc-walk.mjs --engines none --cloudflare`, real Cloudflare | passed; with a wrong credential it fails (`cloudflare-tls-443.log`) |
| Relay signaling suite (`vitest --config vitest.signal.config.ts`), after the rebase onto ov-1601 | 44 of 44 |
| Relay unit suite (`vitest run`) and `tsc --noEmit`, after the rebase | 841 of 841; clean |
| `cargo test -p farcooler-rtc --lib ice`, after the rebase | 5 of 5 |
| `cargo test -p farcooler-daemon --lib web_door`, after the rebase | 2 of 2 |
| `cargo clippy -p farcooler-rtc -p farcooler-daemon --all-targets -- -D warnings` | clean |
| `stun-probe.mjs`, Chromium and Firefox (second pass) | 6 of 6, exit 0; the `:3477` control finds nothing in both |
| `stun-probe.mjs --engines webkit` | fails both answering cases, exit 1: the probe can fail |

No secret was printed, logged or committed. The walk reads the credential file and prints only URLs, which carry no credential. The STUN logs hash this Mac's public address. Only the canary relay was deployed, by run 46836402411; the fifth and sixth passes deployed nothing. No flag was changed. The fifth pass read only the runner's log, and touched neither the live app nor its runner.
