# ov-1602: real browsers echo on the real runner

Scope as decided by the owner on Dec 5 (board decision note):

- The browsers are Chrome on this Mac and Safari on the owner's iPhone. Firefox is dropped, and Playwright's WebKit is optional.
- UDP-blocked TURN: try it from here, and say why if it can't be done. It doesn't block the ticket.
- Direct rate: record what the real sessions show. Twenty sessions aren't required.

## Answer

**Real sessions reach the real runner, and this is the record of them. Two owner steps are left: about five minutes, both of which need the owner's passkey.** From Dec 3 18:15 UTC to Dec 5 17:56 UTC, the canary runner on the owner's Mac logged **19 real web sessions** through the canary relay, all from one device. It logged no refusals of any kind. The full record is `real-sessions.log` (door lines only, colors stripped, no tokens or addresses).

| | |
|---|---|
| Sessions (each counted by its first `web session connected` line) | 19 |
| Direct (`path=host`) | 18 of 19, **95%** |
| Through TURN (`path=relay`, `wire=udp`) | 1 (Dec 5 17:56:16 UTC, rtt 25 ms) |
| Runner's connect time, offer to ICE connected | 0.41 to 1.02 s, **median 0.75 s** |
| Network at each end | Runner: the owner's Mac on its home network. Browser: the same Mac (see "Which browser" below). |
| Ended `reason=failed` (far end silent for 30 s: tab closed, Mac asleep) | 5 |

Notes on reading the log:

- **`connect_ms` is logged 500 ms after ICE connects** (`crates/rtc/src/door.rs:415`). The logged values are 914 to 1515 ms, so the table subtracts 500. That is the runner's connect time, not the browser's time to first byte.
- **Two sessions log `web session connected` twice:** `18d39c2a…` at 21 s and `63ab569b…` at 115 s. Each second line is the connection recovering after it dropped. The counts above use each session's first line.
- **A direct rate from the same machine says little about other networks.** The iPhone on cellular (step B below) is the first session from somewhere else.

### Which browser: the runner says Safari, the board says Chrome

Every session comes from device `farcooler-94fc19866e0d`. On this runner that device's key is labeled `farcooler-Safari-on-Mac-…` (`farcooler-canary client list --json`), and a browser picks its own label when it enrolls. The web client checks for `Chrome/` before `Safari/` (`services/web/src/client/device-name.ts:43`), so Chrome can't have produced that label.

The owner's note says the Dec 5 09:58 connect was Chrome. The runner's 17:51 to 17:56 UTC sessions fall at that time (Pacific). But both Chrome-on-Mac keys on this runner (`farcooler-b3aae7d8d0ba`, `farcooler-bd91d556a8cc`) have never opened a session. At 18:20 UTC, Safari.app wasn't running and Chrome was. Two sessions (17:54:19 and 17:56:16) have no "ended" line, so something on this Mac still holds them. One candidate is a WebKit view inside an app; the Far Cooler app's web pane is a WKWebView (`apps/macos/Sources/FarCooler/WebPane.swift`). This lane didn't drive or inspect the owner's windows.

**So "Chrome echoes on the real runner" is not yet shown by the runner's own record.** Step A below settles it.

## UDP-blocked TURN on 443, tried from here

**It can't be done from here on the real path.** The browser end must be signed in to canary, and canary sign-in is a WorkOS code sent to the owner's inbox, then the owner's passkey. The runner end alone can't show it either:

- The relay sends the runner its ICE list with each offer, and the runner doesn't log it (`crates/rtc/src/ice.rs`).
- Asking canary for that list directly would mean using the live runner's token, and the ticket forbids handling it.

What does stand, and was not repeated here:

- **ov-1558's walk (`reports/ov-1558/cloudflare-tls-443.log`).** Real Chromium, with its own UDP blocked, went through real Cloudflare `turns:turn.cloudflare.com:443`, and the terminal worked. The runner end there was a stand-in behind a stub relay.
- **ov-1543.** It showed the runner's own half on 443.
- **Main's relay offers TLS on 443** (`services/relay/src/turn.ts:40`). Main has been deployed to canary since (Relay runs 47397394850 and 47515390308).

Step A shows the real browser actually receiving that URL from canary.

## Acceptance

| Line (as scoped Dec 5) | State |
|---|---|
| 1. Chrome on the Mac and Safari on the iPhone each open a terminal, type and see the echo; run log committed | **Partly met.** 19 real sessions are committed (`real-sessions.log`), all from a device labeled Safari on Mac. Chrome is unconfirmed (above) and the iPhone hasn't dialed this runner. The runner can't see the echo; only the page can. |
| 2. Authorized keys, host-key pin and passkey step-up each refuse in the real path, in the runner's own log | **Not met.** No refusal has happened in the real path. Steps A and B need the owner's passkey. The host-key pin needs a second runner (below). |
| 3. Direct rate and connect time from real sessions, with each end's network | **Met as rescoped:** 95% direct, median 0.75 s, both ends on this Mac's home network. The iPhone on cellular adds the first remote session if the owner does step B. |
| 4. A signed-in browser receives `turns:turn.cloudflare.com:443?transport=tcp` from canary | **Not met.** Step A, a single screenshot. |

## What the owner does: two steps, about five minutes

Don't touch the soak tab. If you want to watch, run this in Terminal.app:
`tail -f ~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log | grep -E 'farcooler_rtc|web session'`

**A. Chrome on this Mac (lines 1, 2 and 4).**

1. Open a **new Chrome window**. In one tab, open `chrome://webrtc-internals`. In another, open `https://app.canary.farcooler.com`.
2. Click Connect on this Mac and approve the passkey. In webrtc-internals, open the new connection and check that its `iceServers` list includes `turns:turn.cloudflare.com:443?transport=tcp`. Screenshot that list with the `username` and `credential` cropped out.
3. In the terminal that opens, type `echo ov-1602-$RANDOM` and check that it comes back.
4. Click Connect again, and this time **cancel** the passkey prompt. No terminal may open. That is the step-up refusal.

**B. Safari on the iPhone, on cellular (lines 1, 2 and 3).**

1. Turn Wi-Fi off. Open `https://app.canary.farcooler.com` in Safari.
2. Connect to this Mac and type `echo ov-1602-$RANDOM`. Note whether the runner row says "Connected directly" or "Connected through a relay".

Then tell the coordinator "A and B done", attach the screenshot, and say whether each echo came back. A lane reads the runner's log for the rest and adds it here.

**Not needing the owner:**

- **The authorized-keys refusal waits for the ov-1628 soak to end.** It means revoking the connected browser's key and reconnecting at once (step 4 of `reports/ov-1558/report.md`), and doing that now would cut the soak.
- **The host-key pin refusal.** It needs a second runner's host key, so it waits for a canary test user. That is still the one change that would let a lane rerun all of this unattended after each release.
