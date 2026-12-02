# ov-1558: a real browser reaches the real runner

## Answer

**No real browser has reached the real runner, and none can yet.** The canary runner on this Mac has been refused by the canary relay on every dial since its WebRTC link shipped. So nobody has used it from a browser.

The fix is one command, and only the owner can run it: `farcooler-canary join` from Add Runner (steps below). Until then, Tailcat and Go stay (ov-1538 still waits on this).

**Second pass, 2026-12-02 (sent back).** The runner was still refused at 08:11 UTC, so the owner hasn't run the join yet. Three acceptance lines stay blocked on it, and there are two ways to close them:

- **The coordinator asks the owner for step 1 of the owner's walk** (the join). Then this ticket is sent back once more to run the three-engine echo, the three refusals and the 20 sessions against the real runner, and commit those logs.
- **Or the owner splits those three lines into a follow-up ticket.**

What this pass added:

- **This branch is on the canary relay.** Run 46836402411 deployed `164c28db7` (which contains `919ef6ae9`) to canary at 09:15 UTC on Dec 2, so canary now offers TURN over TLS on 443. Details below.
- **STUN on `stun.cloudflare.com:443` answers**, both to a raw Binding request and from real Chromium and Firefox (`stun-443.log`). Playwright's WebKit gathers no server-reflexive candidate from *any* STUN server, so it is no evidence for Safari's direct path.
- **ov-1582 is filed:** a runner paired the old way should register itself, or say it needs Add Runner, instead of leaving a log line.

**Third pass, 2026-12-02 (sent back again).** Nothing has changed for the three blocked lines. The runner's last dial, at 09:11:53 UTC, was refused with 403 like every one before it, so the owner still hasn't run the join. This lane can't run it (`join` refuses inside an agent's pane and needs the owner's signed-in browser), so it can't produce the echo, refusal or 20-session logs. Sending this lane back again won't change that. One of the two ways above has to happen first: the owner runs the join, or the coordinator splits the three lines into a follow-up ticket.

This pass only corrected the TURN-443 row below, which still said canary didn't offer 443.

**Fourth pass, 2026-12-02 (sent back a third time).** Still blocked, and this pass checked the one route that doesn't need the owner's own runner.

- **The real runner is still refused.** The dial at 09:21:53 UTC got 403 like every one before it, so the owner hasn't run the join.
- **The scratch route needs a human too.** The manager's restart plan (Dec 1) asked for a scratch account made with a Playwright virtual passkey, and a scratch runner under its own `FARCOOLER_HOME`. No earlier pass tried it or said why not. Here is why it stops:
  - On canary, Sign In goes to WorkOS AuthKit (`stalwart-arch-79-canary.authkit.app`). Its Sign Up form asks only for a first name, a last name and an email, then Continue. It has no passkey, social or test-user option.
  - So a new account needs an email address someone can read. No agent here has a mailbox. The repo has no canary test user (`scripts/workos-test.sh` only checks client ids).
  - The passkey only comes after that. The app enrolls a browser's passkey once WorkOS has signed it in, so a virtual authenticator can't replace the email step.
  - I didn't submit the form, so no stray user was left in WorkOS.
  - The runner half would work from here. `join`'s pane refusal is the live daemon refusing an enrollment from one of its own panes. A scratch daemon has no panes, so this lane could run its `join`. I haven't tested this.
- **So either of two owner steps unblocks lines 1, 2 and 4.** Each takes about two minutes:
  - **(a)** Run step 1 of the owner's walk below, `farcooler-canary join` from Add Runner. This lane then walks the real runner on this Mac, but each browser still needs the owner's sign-in and passkey.
  - **(b)** Or create one scratch canary user in the WorkOS dashboard with a verified email and a password. Put its email and password in a file only this Mac's user can read (`chmod 600`), and give the lane the path. The lane then signs in with Playwright, enrolls a virtual passkey, joins a scratch runner, and runs the three-engine echo, the three refusals and the 20 sessions with no one watching. Afterward it removes the scratch runner and the account's devices, and the owner deletes the user. **(b) is my recommendation:** it never touches the owner's account or live runner, and it can be rerun after every release.

| Acceptance item | Result |
|---|---|
| Chromium, Firefox and WebKit each open a terminal over WebRTC on the canary relay with the real runner, type and see the echo; log committed | **Not met: blocked.** The runner is refused at the relay (below). Walking it also needs the owner's sign-in and passkey in each browser, which a lane can't do. A scratch account would avoid that, but canary's sign-up needs an email inbox (fourth pass, above). |
| The authorized-keys check, the host-key pin and the passkey step-up each shown refusing a wrong value in the real path | **Not met.** Same blocker. Each check is covered only against the stand-in today. The owner's walk below includes a refusal step for each. |
| TURN over TLS on 443 with UDP blocked, from a real browser against real Cloudflare | **Met for the browser's half.** Real Chromium, with its own UDP blocked, reached `turns:turn.cloudflare.com:443`; the terminal and chat worked. The runner end was the walk's stand-in, behind the stub relay. Log: `cloudflare-tls-443.log`. Canary has offered TURN over TLS on 443 since run 46836402411 deployed it at 09:15 UTC on Dec 2, but no signed-in browser has yet been seen receiving the 443 URL from it (below). |
| Direct-path rate and time to first byte over 20 real sessions, with the network | **Not met.** No real session exists to count. How to count them once the runner is registered is below. Run them from Chromium, Firefox or Safari, not Playwright's WebKit, which never finds a direct path (`stun-443.log`). |
| `FARCOOLER_RTC_ICE_HOSTS=*` removed or limited to test builds; what `TURN_HOSTS` in `connect-src` does and does not restrict | **Met.** Removed from every build. `TURN_HOSTS` restricts nothing (below). |
| What real Safari coverage exists, and a five-minute manual Safari and iPhone check | **Met.** There is none. The check is below. |

## Why the real runner can't be reached

The canary app on this Mac (build 6434, commit `ab84fd92a`, which contains `245bd176f`) runs the real runner. Its log has 257 lines like this one, every 10 minutes from 2026-11-29 08:08 UTC to now, and no other `farcooler_rtc` line at all:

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

**The fix.** `farcooler-canary join <code>` registers the runner and saves the token the relay returns (`crates/cli/src/join.rs`). The daemon reads `push.json` before every dial, so the next dial (within 10 minutes) uses the new token. `join` refuses to run inside an agent's pane, and it needs a signed-in browser's code, so the owner has to run it.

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
- To settle it, whoever holds the key mints a `ttl: 60` credential, waits 5 minutes, and runs this case with it. It should fail.

**What this does not show:**

- The runner's own half on 443. ov-1543 showed that against real Cloudflare (`over_tls_443`, 20 of 20).
- The deployed relay offering 443. Before this branch, canary minted from `/credentials/generate`, which lists TLS only on 5349. Commit `919ef6ae9` switches it to `generate-ice-servers`, which adds UDP 443, TCP 80 and TLS 443. It reached canary at 09:15 UTC on Dec 2; production and preview still have no TLS on 443, so there a browser on a network that only allows port 443 has no path to any runner until this branch lands. The deploy is under "Deploying 443 to the canary relay" below.
- Firefox or WebKit with UDP blocked. Neither has a switch for it.

## Deploying 443 to the canary relay

Run 46836402411 (`relay.yml`, `workflow_dispatch` on this branch) deploys `164c28db7`, this branch's head before this pass. That holds `919ef6ae9`. It was dispatched at 07:53 UTC on Dec 2. GitHub's API doesn't return a dispatch's inputs, so the channel shows only when the job's "Choose the environment" step runs. The input defaults to canary.

- **Deployed at 09:15 UTC.** The job's "Choose the environment" step chose `channel="canary"`. Its tests passed, migrations applied, and Deploy succeeded. It waited about 80 minutes first: `relay.yml` shares the `background-macos` concurrency group with the macOS soak and the canary app builds (ov-1190), with `queue: max`.
- **It can be undone without anyone deciding to.** Any push to main that touches `services/relay/**` redeploys main's relay to canary, and that drops 443 again until this branch lands. Since the base, main's only new commit is `9f448b11e`, which doesn't touch the relay.
- **What isn't shown.** The relay has no version endpoint, and `ice_servers` goes only to a signed-in device's socket. So no signed-in browser has yet been seen receiving `turns:turn.cloudflare.com:443?transport=tcp` from canary. The owner's walk shows it in a browser's WebRTC internals.

## STUN on port 443

The relay hands every browser `stun:stun.cloudflare.com:443` as well as `:3478` (`STUN_URLS` in `turn.ts`). That has now been shown to answer (`stun-443.log`, on this Mac's home network, Dec 2):

- **Raw Binding over UDP:** 3 of 3 answered on 443 and 3 of 3 on 3478, in 7 to 9 ms, with the same mapped address. The control port 3477 got no answer.
- **Real browsers** (`services/web/test/browser/stun-probe.mjs`): Chromium 156 and Firefox 157 each gathered server-reflexive candidates from `:443` and `:3478` alone, and none from the `:3477` control. A srflx candidate exists only when the server answered.
- **Not shown:** STUN on 443 from a network that blocks 3478. 443 is meant for that network, but this Mac's network allows both.
- **Playwright's WebKit (27.2) gathers no server-reflexive candidate from any STUN server,** Cloudflare's or Google's. It produces two mDNS host candidates and never finishes gathering. The walks still work in WebKit, because they relay through TURN. So every WebKit walk relays, and none says anything about Safari's direct path.

## `FARCOOLER_RTC_ICE_HOSTS` and `TURN_HOSTS`

**`FARCOOLER_RTC_ICE_HOSTS=*` is gone from every build** (`919ef6ae9`).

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

## The owner's walk (about 15 minutes, once)

This is the real walk the ticket asks for. A lane can't do it, because it needs the owner's sign-in, passkey and the runner's terminal. Use the canary app's own runner on this Mac.

1. **Register the runner.** In Safari, open `https://app.canary.farcooler.com`, sign in, and choose Add Runner. Run the command it shows in Terminal.app on this Mac (not in an agent pane): `farcooler-canary join <code>`. Type yes, check the codes match, and approve in the browser.
2. **Wait for the link.** Run `tail -f ~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log | grep -i rtc`. The 403 lines should stop within 10 minutes.
3. **Echo, in each browser.** In Safari, Chrome and Firefox: sign in, open a terminal on this Mac, type `echo ov-1558-$RANDOM`, and see it echoed. Note what the runner line says: "Connected directly" or "Connected through a relay".
4. **Refusals, once, in any one browser:**
   - **Authorized keys.** Run `farcooler-canary client list`, then revoke that browser's key with `farcooler-canary client revoke <id>`. Reconnect: the page must refuse. Then re-add the browser.
   - **Host-key pin.** Point the browser at a runner with a different host key; this needs a second runner, or a scratch one under a short `FARCOOLER_HOME`. The page must refuse with a host-key message, not connect.
   - **Passkey step-up.** Start Connect, then cancel the passkey prompt. Nothing must open.
5. **Twenty sessions.** Open and close a terminal 20 times, from a browser on a different network from the Mac (a phone hotspot will do). Then count, from the runner's log: `grep 'web session connected' ~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log | tail -20`. The direct rate is the share of those lines whose `path=` is anything but `relay` (`host`, `srflx` or `prflx`; `door.rs` logs the local candidate's kind). For time to first byte, note the Connect-to-pane time each time. Write down which network each end was on.

Paste the browser lines and the log lines into this ticket, with the token and addresses removed.

## Five-minute Safari and iPhone check

This is a subset of the walk above, for a quick check after a release.

1. **Mac Safari** (1 min). Open `https://app.canary.farcooler.com`, already signed in, and connect to this Mac. Type `echo hi`; it must echo. The runner line must read "Connected directly" or "Connected through a relay".
2. **Mac Safari, refused** (1 min). Cancel the passkey prompt on a fresh Connect. Nothing must open, and the page must say why.
3. **iPhone Safari on Wi-Fi** (1 min). Same as step 1, with Face ID for the passkey.
4. **iPhone Safari on cellular** (1 min). Turn Wi-Fi off and connect again. This is a different network, so it shows the path between two networks. Note which path the runner line names.
5. **iPhone, sleep** (1 min). Lock the phone for 30 seconds, then unlock it. The page must offer Reconnect, and one tap must bring the terminal back with no reload.

If any step fails, note the step, the runner line's words and the time, so the runner's log can be read for that minute.

## What changed on this branch

- `919ef6ae9`: the relay mints from `generate-ice-servers`, which adds TLS on 443. `FARCOOLER_RTC_ICE_HOSTS` has no wildcard.
- `164c28db7`:
  - `rtc-walk.mjs --cloudflare FILE`: the UDP-blocked case against real Cloudflare, with the chosen pair read from the page's own stats. `--engines none` runs that case alone.
  - `rtc-stub.mjs`: `iceFor` passes through a server object that carries its own credential.
  - This report and its logs.
- The second pass:
  - `stun-probe.mjs`: whether a real browser gets a server-reflexive candidate from one STUN URL, with a port nothing answers on as the control.
  - `stun-443.log`, and this report's second-pass notes.
  - Watched run 46836402411 put the branch on the canary relay. Filed ov-1582.

## Checks run

| Check | Result |
|---|---|
| `rtc-walk.mjs`, three engines plus UDP-blocked, local TURN | every case passed, no CSP violations (`local-walk-three-engines.log`) |
| `rtc-walk.mjs --engines none --cloudflare`, real Cloudflare | passed; with a wrong credential it fails (`cloudflare-tls-443.log`) |
| Relay signaling suite (`vitest --config vitest.signal.config.ts`) | 42 of 42 |
| `cargo test -p farcooler-rtc --lib ice` | 5 of 5 |
| `cargo test -p farcooler-daemon --lib web_door` | 2 of 2 |
| `cargo clippy -p farcooler-rtc -p farcooler-daemon --all-targets -- -D warnings` | clean |
| `stun-probe.mjs`, Chromium and Firefox (second pass) | 6 of 6, exit 0; the `:3477` control finds nothing in both |
| `stun-probe.mjs --engines webkit` | fails both answering cases, exit 1: the probe can fail |

No secret was printed, logged or committed. The walk reads the credential file and prints only URLs, which carry no credential. The STUN logs hash this Mac's public address. Only the canary relay was deployed, by run 46836402411. No flag was changed.
