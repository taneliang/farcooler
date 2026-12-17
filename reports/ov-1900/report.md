# ov-1900: an iPhone connects again

Carson's SSH server hangs up 20 seconds after a connection opens, and unlocking a passkey in 1Password on a phone can take
longer. The page then held a login that no longer existed, so the passkey did nothing. ov-1898 is not the cause, and neither
is the tap's user activation. The page now notices, dials again and asks for the passkey again.

## The cause

`/etc/ssh/sshd_config.d/99-dev-host-hardening.conf` on Carson says `LoginGraceTime 20`. The file was created on Dec 6 at
11:22, which fits "used to work maybe a couple weeks ago". The page was written for sshd's default of 120 s.

Every web sign-in to Carson on the morning of Dec 17, from the runner's log and sshd's (Pacific time):

| Connected | Took to connect | sshd: "Timeout before authentication" | Connection held |
| --- | --- | --- | --- |
| 09:14:08 | 1.6 s | 09:14:30 | 23 s |
| 09:14:47 | 1.6 s | 09:15:08 | 22 s |
| 09:17:18 | 1.5 s | 09:17:40 | 24 s |

None got as far as a signature. sshd adds up to 4 s of its own to the 20. The same line appears for earlier web sign-ins on
Dec 11, 12 and 13; the ones that worked answered in time.

**What the page did with it.** The passkey signs data that belongs to one SSH login. Once sshd has hung up:

- A passkey that answers is signing for a login that is gone. The page said the runner "doesn't recognize this browser's
  key", or that the connection closed.
- A prompt that is dismissed led to Use Passkey, which asked again for the same dead login. Cancel there, or 60 s without a
  click, is `passkey_declined`: "Far Cooler didn't get your passkey".

**What is inferred, not seen.** Nothing on Carson records the phone's screen. The logs don't name the browser: the sign-ins
used the passkey enrolled as "Chrome on Mac", which 1Password could also offer on the iPhone. That the owner's tap came after
the 20 s follows from the times above. I had no iPhone to try.

## Why it is not the await

From the Connect tap to `navigator.credentials.get`, with no shared login:

| Step | Before ov-1898 | Since ov-1898 |
| --- | --- | --- |
| `RunnerDialer.join` → `Sharing.join` | not there | added: no network and no worker in Safari, see below |
| `find`: `directory/me`, sometimes `directory/teams/runners` | a request to the relay | the same |
| `tunnel.dial`: `rtc/open`, offer, answer, ICE, data channel | several round trips | the same |
| SSH key exchange, then the runner's request for a signature | round trips to the runner | the same |
| `signIn` → `assertWith` → `credentials.get` | no await between them | the same |

- **The await costs Safari nothing.** The page shares only in a browser that keeps a SharedWorker past its last page
  (`keepsWorkers`). caniuse lists no Safari up to iOS 27.2 that does. There, `join` answers null without asking a worker.
- **The prompt can't start in the same task as the tap.** What the passkey signs includes the SSH session's id, which exists
  only after the key exchange. Dialing before the tap would start sshd's 20 s early and make this worse.
- **WebKit no longer asks for a gesture.** It removed the rule in December 2023
  ([bug 264444](https://bugs.webkit.org/show_bug.cgi?id=264444)), which a forum post puts in iOS 17.4. Before that the page
  had about 5 s by our walks' model, and these connections took 1.6 s. If a prompt is refused, Use Passkey asks inside its click.
- **The commits listed on the ticket** (ov-1873, 1719, 1653, 1623, 1597, 1601, 1596, 1590) don't change the passkey request
  a first Connect makes. A content policy that blocked it would not let the connection reach sshd and wait there.

So acceptance 2 and 3 are met by the rule that does apply: the passkey must answer while the runner still waits, and when it
doesn't, the page must ask again on a login that is live.

## The fix

- A sign-in whose login ended before the passkey answered is now its own failure, `passkey_late`.
- On it the page dials again and asks again, up to twice, and says why. By then the passkey manager is unlocked, so one more
  tap should be quick. This costs a second touch, only in this case.
- Use Passkey checks that the runner still waits. If not, its click dials first, then asks.
- Reconnect no longer uses a connection dialed ahead that sshd has already closed. It used to keep one for up to 30 s.
- If it is still late after that, the page says so and names `LoginGraceTime`.

It covers the runner in front, the runners behind it, Reconnect, and Chromium's shared login.

## Seen failing first

`slow-passkey`, a new part of the reconnect walk: a real sshd with `LoginGraceTime 2`, and a passkey that answers, or is
dismissed, after 9 s. Playwright's Linux WebKit has no WebAuthn, so the passkey is the walks' software one, set to refuse a
prompt more than 5 s after a click.

| | c38ba4ba5 | Now |
| --- | --- | --- |
| WebKit, late answer | "studio doesn't recognize this browser's key" | connects |
| WebKit, dismissed, then Use Passkey | the same | connects |
| Chromium, both | the same | connects |
| Firefox, both | the same | connects |

## What was run

On Carson, with Linux builds of the browsers: the web unit tests, type checks, and the size, copy and shared-core lints; and the walks `slow-passkey` (three engines), `tabs`,
`sleep` (Chromium), `enroll`, `runner-choice` and `runners`. `tabs` gives the same touch counts as ov-1898's report. The
`paths` walk and the walks against real Rust runners were not run; CI runs them.

## Getting it to the iPhone

The page comes from the Cloudflare Worker at app.canary.farcooler.com, not from Carson, so Carson needs no update. When this
lands on main, `web.yml` builds it, and deploys it once CI passes: about 17 minutes for c38ba4ba5. The page is served
`no-store`, so a reload gets it.

To confirm, on the iPhone:

1. Reload app.canary.farcooler.com and tap **Connect**.
2. Choose the passkey in 1Password and unlock it, at any speed.
3. If that took over 20 s, the page says Carson stopped waiting and asks once more. Tap the passkey again. It should connect.

**To fix it now, and avoid the second tap:** on Carson, change `LoginGraceTime 20` to `120` in
`/etc/ssh/sshd_config.d/99-dev-host-hardening.conf`, then `sudo systemctl reload ssh`. I did not change it: it is the owner's
hardening, and needs root.
