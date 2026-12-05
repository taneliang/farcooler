# ov-1657: the real runner refuses a wrong key, pin and passkey

Split from ov-1602. These refusals ran on Dec 5, 2026 (UTC), on the canary relay and the canary runner on the owner's Mac (Cosmo). Each was shown from a **scratch Chrome profile with a virtual passkey**, never the owner's own browser or device.

## Answer

**Three of the four refusals are shown. The owner waived the untrusted device key and the owner's time (Dec 5, board note `86ef08ee`: "yeah waive the check").**

- **Waived, not shown:** acceptance line 1 (an untrusted device key refused with the runner's own line) and line 4 (the owner's time measured). The Tailcat and Go deletion (ov-1538) no longer waits on them. `revoke.mjs` and the runbook below stay ready if anyone wants to run the sitting later.
- **Closed (22:49Z):** the third scratch window, opened at 22:16Z for a sitting until 23:45Z, was closed by its PIDs after the waiver. Its `events.jsonl` has `hold.ready` and `step.start revoke.mjs` only: no `owner.input`, no join. `client list` still shows the owner's six devices and the dead scratch one.
- **The owner's one cleanup step:** `farcooler-canary client revoke farcooler-744a502b91a7`, in Terminal.app. That is the dead scratch device from the first sitting. Its private half is gone, so nothing can use it, but agents can't revoke it.

- **Shown:** the wrong host-key pin, the cancelled passkey and the failed passkey. Each was refused on the real canary relay and runner, with the runner's own sshd and door lines.
- **Not yet:** the untrusted device key. The scratch window was lost when the lane's first step ended, because the engine clears the scratch directory and the profile and its virtual passkey lived there. So the revoke never ran.
- **Second try (Dec 5, 22:13Z), also not run.** I opened a new scratch window with the revoke step already waiting in it, so the window and its in-memory key would live until the revoke. The board ask for the owner's sitting was blocked by the agent's permission check, so no one knew to sit. I closed the window at 22:13:51Z, and nothing enrolled (`second-attempt-events.jsonl`: no `owner.input`, no passkey created). **This line and the owner's time (acceptance 4) should move to their own ticket**, with the sitting arranged ahead of time (board note `8e333517`). The runbook below is now three owner steps from one agent command.
- **Review fix (Dec 5, third round).** The reviewer found `revoke.mjs` took *any* device missing from `baseline.json` as the scratch key, for up to 6 hours. A phone the owner added in that time would have been offered for revoking. It now matches only this window's own key, as step 4 below says. `node test/browser/real-refusals-fingerprint-check.mjs` checks this. The fingerprint must equal the relay fixture's for a real browser's passkey, and change with the rp id or one key bit. In headless Chrome, the window's own key must be found, and a stored passkey this authenticator never made must not. Each check was broken on purpose and went red. The same round found the read could create the app's IndexedDB before the app did (and hang on it), so it and `state.mjs` now abort that upgrade. The untrusted-key line and the owner's time are still not met. No owner sitting was arranged, and this step can't ask for one.
- **Owner's devices:** none was revoked, pinned wrong or refused, at any point.

| Refusal | Page | Runner's own record | Owner step |
|---|---|---|---|
| Wrong host-key pin | "Cosmo's host key has changed since this browser was added, so Far Cooler won't connect." No passkey touch. | sshd: `Connection closed by 127.0.0.1 port 54450 [preauth]` 16 ms after the connection, with no key offered. Door: `web session ended before it connected`. | None (after the one-time sign-in) |
| Passkey cancelled | "Far Cooler didn't get your passkey, so it didn't connect to Cosmo." No terminal. | sshd: `Postponed publickey for e-liang` then `Connection closed by authenticating user e-liang … [preauth]` | None |
| Passkey failed (bogus signature) | "This browser's passkey couldn't sign in." No terminal. | sshd: the same unauthenticated close, 19 ms after it asked for the signature | None |
| Device key the runner doesn't trust | **Not yet run.** | Expected: door `web session ended … reason=revoked` for the live session, then `refused a web session offer from a device not enrolled here` on the next offer | Sign-in, `join`, and `client revoke` of the **scratch** key, in Terminal.app |

The full records: `runner-record.log` (the runner's door lines for the scratch device, plus sshd's auth lines) and `page-steps.json` (what the page said, when, and how many passkey touches the authenticator answered). The account email is redacted.

## How it was done without touching the owner's devices

**The scratch browser.** `services/web/test/browser/real-refusals-hold.mjs` runs real Chrome (`channel: 'chrome'`) on a fresh profile under the lane's scratch directory, and holds one window on `https://app.canary.farcooler.com`.

- A CDP WebAuthn **virtual authenticator** (`ctap2`, internal, resident keys, UV, PRF) answers every passkey prompt in that window. So the passkey the page made at sign-in is a new scratch key, `SHA256:dEpQK5Gn…`. It is not the owner's synced passkey.
- The runner enrolled that key as `farcooler-744a502b91a7` ("Chrome-on-Mac-dEpQK5Gn"). The owner's Chrome and Safari device, `farcooler-94fc19866e0d`, was never revoked, pinned wrong or refused.
- The holder takes steps as modules dropped into a folder, so the authenticator lives for the whole run. The steps are in `services/web/test/browser/real-refusals/`.

**Why this needed the owner at all.** The relay lets only a signed-in canary browser signal a runner. It also admits a device only if its key is in the runner's last reported key list (`services/relay/src/signal.ts`, `enrolled`). Three things a lane can't do:

- **Sign in.** It takes a WorkOS code sent to the owner's inbox, and no canary test user exists.
- **Add the browser.** `farcooler-canary join` refuses to run from an agent pane (`crates/cli/src/join.rs`).
- **Revoke.** `farcooler-canary client revoke` answers an agent "Only a person can turn that on, not an agent".

Each of those is a guardrail, and none was worked around.

### 1. Wrong host-key pin: the browser refuses, before any passkey touch

`real-refusals/pin.mjs` wrote a foreign fingerprint (`SHA256:Ze6ehne6…`, from a throwaway ed25519 key) over Cosmo's pin in the scratch profile's IndexedDB. The real pin is `SHA256:G2JJRi+N…`. The step then reloaded and pressed Connect.

- **Page (20:21:30Z):** "Cosmo's host key has changed since this browser was added, so Far Cooler won't connect. If you reinstalled it, add this browser again." The authenticator answered **no** assertion between the reload and the refusal.
- **Runner:** sshd took the loopback connection at 20:21:29.121Z and logged `Connection closed by 127.0.0.1 port 54450 [preauth]` 16 ms later. No key was offered, so the browser left at the host-key check, inside the SSH handshake. The door logged `web session ended before it connected` for that session.
- **After:** the real pin was written back, and a reload connected directly with one touch (20:22:14Z).

### 2. Passkey step-up cancelled: no terminal, and sshd never authenticates

The step-up when connecting is SSH's own publickey signature: the page asks the passkey to sign sshd's challenge (`app.ts` `signIn`). `real-refusals/passkey.mjs` `cancelled` took the credential out of the authenticator, so the prompt failed the way a dismissed one does. It then pressed Connect, waited for the Use Passkey screen, and pressed Cancel.

- **Page (20:25:26Z):** "Far Cooler didn't get your passkey, so it didn't connect to Cosmo." No terminal opened, and no touch was answered.
- **Runner:**
  - sshd found the scratch key (`Accepted key ECDSA-SK SHA256:dEpQK5Gn… found at …/authorized_keys:13`), asked for its signature (`Postponed publickey for e-liang`), then logged `Connection closed by authenticating user e-liang 127.0.0.1 port 54876 [preauth]`.
  - The door logged the session connected at 20:25:25.328Z and ended 0.25 s later.
- The credential was put back at once (`restored: 1`).

### 3. Passkey step-up failed: a bogus signature

`passkey.mjs` `failed` set the authenticator's `isBogusSignature` override, then reconnected.

- **Page (20:25:45Z):** "This browser's passkey couldn't sign in. Reload the page and try again." No terminal opened.
- **Runner:** the same sequence as the cancel, `Postponed publickey` and then `Connection closed by authenticating user e-liang … [preauth]`, 19 ms after sshd asked. There is **no `Failed publickey` line**, so the page never sent the bad signature. It found the bad signature itself and closed. sshd didn't judge a bad signature here; it recorded a login that never authenticated.
- The override was cleared straight after.

### 4. A device key the runner doesn't trust

**Not yet run.** The window that held the scratch key was gone before the revoke could happen. The runner still lists that key as `farcooler-744a502b91a7`, but its private half died with the window, so nothing can use it.

**What the runner itself checks.** The relay admits an offer only if the device's key is in the runner's last *reported* list. The runner then checks again for itself, against `~/.ssh/authorized_keys` read fresh:

- on every offer (`crates/daemon/src/web_door.rs`, `FenceEnrollment`), and
- every 10 s for each live session (`crates/rtc/src/door.rs`, `Config::recheck`).

So a revoke gives two refusals that only the runner can log:

1. **The live session ends** within 10 s: `farcooler_rtc::door: web session ended … reason=revoked`.
2. **A Connect pressed at once** reaches the runner before its next heartbeat updates the relay's list. The runner logs `refused a web session offer from a device not enrolled here` and ends the session with `not_enrolled`. If the relay has already caught up, the page says "doesn't list this browser yet". That is the relay's refusal, and the step records it as `relayCaughtUp: true`. Refusal 1 still stands on its own.

`real-refusals/revoke.mjs` does both. It connects, waits up to 10 minutes for the revoke, takes a screenshot of the dropped session, reconnects at once and takes another.

As of 21:35Z the runner's log (`~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log*`) has no `revoked` or `not enrolled` door line at all. Any that appear after the sitting below come from it.

## Owner steps, and their time

| Step | Why only the owner | Time |
|---|---|---|
| Sign in the scratch window: email, then the emailed WorkOS code. The virtual passkey answered, with no Touch ID. | The code goes to the owner's inbox. | Not timed (Dec 5, before 20:19Z) |
| Add Runner's `join` command in Terminal.app, then yes and They Match | `join` refuses agent panes | (in the above) |
| `client revoke` of the scratch key | `client revoke` refuses agents | Not yet done |

**Owner time is not yet measured.** The holder now logs `owner.input` at the owner's first click or keypress in the window, and `revoke.mjs` logs `revoke.joined` and `revoke.dropped`. The owner's time is the first `owner.input` to `revoke.dropped`. The time from `hold.ready` is also recorded, but it includes waiting for the owner to arrive.

- **The pin and passkey refusals needed no owner step of their own.** The owner's one step was signing in the scratch window and adding it, done once before them.
- **The first sitting wasn't timed.** The lane didn't record when the owner started. Each part is a paste or a code entry, so 3 minutes is a fair estimate, but it is not a measurement. The runbook below asks the agent running it to time the sitting from the first `hold.ready` line to the revoke.

## Owner runbook: the one sitting left (about 3 minutes)

The whole sitting runs in **one engine step**, because the scratch window and its key live only as long as the step. Arrange the owner's time first.

1. **Agent:** in `services/web` (after `npm ci`, with node 22 first on `PATH`):
   ```
   farcooler-canary client list --json > "$FARCOOLER_SCRATCH/hold/baseline.json"
   node test/browser/real-refusals-hold.mjs "$FARCOOLER_SCRATCH/hold" &
   cp test/browser/real-refusals/revoke.mjs "$FARCOOLER_SCRATCH/hold/cmd/"
   ```
   A Chrome window opens on the canary app. The revoke step waits in it for up to 6 hours.
2. **Owner:** sign in that window with your email and the emailed code. Its passkey is virtual, so no Touch ID prompt appears.
3. **Owner:** Add Runner for Cosmo, run its `join` command in **Terminal.app**, answer yes and They Match.
4. **The window, by itself:** finds its own device and connects, then shows a yellow box with two lines. Its own device is the one not in `baseline.json` whose fingerprint is this window's passkey: the key the page stored, made by the holder's virtual authenticator (the credential ids must match). Any other new device, say a phone the owner adds meanwhile, is logged as `revoke.ignored` and never offered for revoking.
5. **Owner:** paste both lines into Terminal.app. The first is the new scratch id, and the second is the dead `farcooler-744a502b91a7`. Neither is in the owner's six.
6. **Agent:** copy `revoke.out.json`, `events.jsonl`, the `shots/revoked-*.png`, and the door lines for the new device and its sessions from `farcoolerd.log` into this folder. Check that `client list` shows exactly the six baseline devices, and close the window by the holder's PID.

Never revoke anything but the scratch ids. The six other lines in `client list` (22:11Z) are the owner's, and stay.

## What's left behind

- **The scratch device.** `farcooler-744a502b91a7` is still enrolled on the runner, with no private key left anywhere. The owner can remove it with `farcooler-canary client revoke farcooler-744a502b91a7` in Terminal.app; step 5 of the runbook does the same. It is still a device on the account, with no browser behind it once the window closes. It can be removed from the web app's Devices list. The owner's devices are unchanged: `client list` before and after shows the same six lines.
- **The scratch profile** lived under the lane's scratch directory, which the engine clears when the step ends. The virtual credential's private half was held only in the holder's memory, and never written to disk.

## Notes for next time

- **sshd's auth lines are Info-level.** macOS keeps them in memory only, for a few minutes, so read `log show --info --predicate 'process BEGINSWITH "sshd"'` right after each attempt. The baseline connect's lines aged out before this lane copied them.
- **Why ov-1602's sessions said "Safari on Mac".** The owner's Chrome session at 19:37:59Z (`766c888a`) comes from `farcooler-94fc19866e0d`, labeled `Safari-on-Mac`. One explanation fits: the device is its passkey, a synced passkey is shared by Safari and Chrome on this Mac, and the label is whichever browser enrolled it first. This lane didn't test that.
- **A canary test user would make all of this unattended.** It was raised in ov-1558 and is still the one change that would.
