# ov-2022: the app reaches a real runner over WebRTC

The native app can now sign in to your account, take your runners from your passkey, and dial one over WebRTC through
the relay. Native Needs you and Board show that runner's real data. **It has run on no iPhone or Android phone yet.**
The proof below is the app's real code and its real exported page, with a stand-in for the phone's key hardware and a
stub relay. No iPhone can sign in until the owner's steps 1 and 2 are done.

## Your steps, from the iPhone

**No step needs a computer if Safari on your iPhone can open your runners, or if any other browser of yours can.** If
no browser can open them, step 3 needs one command in the runner's own terminal. Step 3 tells you which case you're in
before you install anything.

1. **Get the app listed with Apple.** Do steps 1 to 4 of "The app, from the phone, now" in `reports/ov-2053/README.md`:
   turn on Associated Domains for `com.farcooler.ios.canary`, then send your Team ID to the orchestrator. An agent sets
   `TEAM` in `services/web/src/apple-association.ts`, lists the app in `apple-apps.json`, and lands it. Wait for
   canary's web to deploy. Apple's own copy can take 24 hours more.
2. **Let WorkOS send the sign-in back to the app.** At dashboard.workos.com, in the **canary** environment, open
   Redirects and check that `farcooler-canary://auth` is listed. Add it if not. The old Swift app used the same address,
   so it may be there; I couldn't see from here.
3. **Save your runners for the app, in Safari.** Once this has landed and canary's web has deployed, open
   `https://app.canary.farcooler.com/app` on the iPhone and sign in. Opening your runners in Safari isn't enough by
   itself: Safari can open them from its own storage, which the app can't read. This page checks what the app will find:
   - **"Your runners are ready for the app"**: go to step 4.
   - **"Make a passkey for this browser"**, with a **Use a Passkey From Another Device** button: press that button, not
     **Make Passkey**. Your account has saved runners, and one of the others follows (ov-2037).
   - **"Save your runners for the app"**: press **Use Passkey** and accept once. It then says they're ready. This needs
     no terminal and no other device. It is what you'll see if Safari was let in before December 2, or if you
     refused the extra passkey prompt when it was.
   - **"No runners to save yet"**, or **"Make a passkey for this browser"** without that button: Safari can't open any runner. Go on to Far
     Cooler and add a runner there. A browser that already opens it, on any device, can let Safari in. **If you have no
     such browser, someone must run the command Safari shows in the runner's own terminal.** An SSH app on the phone
     would do. Then open `app.canary.farcooler.com/app` again.
   - **"Your runners weren't saved"**: your account already keeps 16 saved lists, the most it can. In the
     app, use a passkey from another browser that opens your runners. Nothing removes a saved list yet, and signing out
     of a browser doesn't either, so a control for that needs its own ticket.

   Install only once it says "Your runners are ready for the app", and names the runners you want.
4. **Install the app.** Follow `reports/ov-2067/README.md`: `check`, `upload`, then install from
   TestFlight.
5. **Connect.** Open the app, then **Account**:
   1. **Sign In**, and finish in the sheet.
   2. **Use Your Passkey**, and accept with Face ID. Your runners appear. If it says none are saved, do step 3 again.
   3. Tap a runner, and accept once more. The app opens on that runner's screen, which
      should say Connected. Go back for Needs you and the Board.
6. **Check it holds.** Lock the phone for a minute, or switch from Wi-Fi to cellular. It should reconnect with no prompt.
   After seven days, or if you remove the phone at the runner, that screen (the last row on Home) shows **Connect** and asks for the
   passkey once.

If it fails, the runner's screen or the Account screen says why. Send that sentence to the orchestrator.

**Android can't sign in yet.** The list of release certificates (`proto/android-apps.json`) is empty, on purpose, until
you make one.

## What was shown

`services/native/scripts/remote-walk.mjs`, once as an iPhone and once as Android. The page ran in headless Chrome and the
app's native half in Node. The WebRTC channel, sshd and workday core were real.

| Step | iPhone | Android |
|---|---|---|
| Native Needs you and Board show the runner's own items; a new question arrives by itself | Pass | Pass, from before the one Board screen |
| First connection: one passkey touch, which also enrolls the seven-day key | 0.7 s | 0.5 s |
| Dropped connection: back on the session key, no prompt | 1.1 s | 1.2 s |
| Key revoked at the runner: deleted here, no prompt by itself, then one press and one touch | Pass | Pass |
| Key ended: one verified touch | Pass | Pass |
| Runner shows another host key: refused, nothing signed | Pass | Pass |
| Sign out: key, pins and tokens gone | Pass | Pass |

- Times are one run each on one computer, with no network between. They say it works, not how fast it is.
- The Android run used a page and runner built with the tests' made-up certificate listed, in a throwaway copy. The
  committed list is still empty.
- The iPhone run was repeated after every fix below. The Android run is from before them: it needs its own build, and what
  changed is the same code on both.
- Raw output: [iPhone](remote-walk-ios.json), [Android](remote-walk-android.json).

## Fixed after review

- **A passkey that opened Safari could find nothing in the app.** The app takes runners only from statements the passkey
  signed, and Safari may have none. The new page at `/app` says so and signs one with one touch
  (`services/web/src/client/for-app.ts`). The app's own messages now name that page. The statement holds what Safari
  already uses, so the app trusts nothing new. Tests: `services/web/test/for-app.test.ts` reads the result as the app
  does, and `walk-device.mjs` does it in Chrome.
- **A first connection that failed lost its reason after a second.** The app dialed again with no key, and "no current key"
  replaced "The runner is offline". It now stops on the real reason, with Connect. With a session key it still tries
  again by itself. Test: "a first connection that fails before the passkey is asked", in `remote.test.mjs`.
- **The branch now has ov-2071's one Board screen.** It shows the remote runner's tickets: the walk draws that screen
  from the connection and finds them.
- **The Board went blank each time the connection dropped**, and what you had typed to the orchestrator left the box
  until it was back. The app fell back to the stand-in's workspace while it wasn't connected. It now keeps the runner's.
  This was so for a runner on your own network too. The walk checks the Board during a drop.
- **Tests failed on a busy computer**, because they slept 5 ms and then looked. They now wait for the state itself.

## ov-2026's conditions

Tests are in `services/native/test/remote.test.mjs` unless another file is named.

| | How it holds | Test |
|---|---|---|
| C-2 | Pins and their floor are stored natively, and each login is given its pin. No pin, no dial: nothing is sent at all. Pins come only from statements the passkey signed | The two `C-2` tests |
| C-3 | An Android signature counts only for a certificate in `proto/android-apps.json`. A malformed list admits none | `C-3`, and `services/web/test/pins.test.ts` |
| C-4 | The tokens stay native. The page may ask for three signaling calls, only for the runner being dialed. The app calls the relay directly, so the web Worker's checks are unchanged | The two `C-4` tests; the walk also searches every message to the page for a token |
| C-5 | Each signer compares the whole SSH login with its own key and user, signs once, and refuses anything else before a key or prompt is touched | `C-5`, for each platform |
| C-6 | One key per account and runner. Deleted on refusal, on expiry, on sign-out, and when another account signs in | The three `C-6` tests, and the one after them |
| C-7 | No source turns on `unstable_useExpoModulesBridge` | `dom-lock.test.mjs`, from ov-2046 |

## Only the phone can show

- The passkey sheet from a TestFlight build, and that Apple accepts the association.
- WebRTC inside the app's WebView, on Wi-Fi and on cellular, where it goes through a TURN server.
- The WorkOS sheet coming back to the app.
- The Secure Enclave key and the Keychain store on real hardware.
- That Hermes runs the pin checks. They use its `TextDecoder`; if it lacked one, the app would refuse every pin.
- Coming back after a long time in the background.

## Checks

| What | Result |
|---|---|
| `services/native`: `npm test`, `tsc`, theme check | 166 pass, 1 skipped (needs Java) |
| `remote.test.mjs` and `account.test.mjs`, 20 runs in a row on one core shared with three busy loops | 20 of 20 pass |
| `services/native`: `expo export` for iOS, and `remote-walk.mjs` and `runner-walk.mjs` on it | Pass |
| The same for Android | Passed before the review fixes; not run again |
| `services/web`: Glacier lint, token lint, both type checks | Pass |
| `services/web`: both vitest runs | 847 pass |
| `services/web`: `walk-device.mjs dist` in Chrome, `/app` for a full account and with no runner included | Passed before the rebase; not run again |
| Every repository lint (`scripts/lint-gate.sh`) | Pass |
| Rust: the app's sign-in in `crates/web`, and the sign-in, step-up and session-key tests in `crates/daemon` and `crates/protocol` | Passed before the review fixes. The Rust here didn't change |

- No Mac, iOS or Android build tools here. The only native source changed is a deletion: Android's unused `sign`, which
  signed any text it was given. `native.yml` compiles both apps after landing.

## Choices, and what to know

- **I made a page for saving runners, instead of only correcting the steps.** Correcting them would have left the
  runner's terminal as the only way out for a browser that already opens the runner.
- **Reconnects never open the passkey sheet.** The app stops and shows Connect, so a phone in a pocket can't prompt.
- **The WebView does see TURN credentials.** WebRTC needs them there. They are short-lived, and aren't your sign-in.
- **A network change drops the connection and dials again.** The web moves the live one instead.
- **Deleting the app may not sign it out.** iOS can keep Keychain items after an app is deleted. Use Sign Out first.
- **I chose Expo's packages** for the secure store, browser sheet and randomness, and noble for hashes and signature
  checks, over new Swift and Kotlin that nothing here could compile.
- **Web Glacier is unchanged for you.** `/app` shows only when you open it. The web's pin check now also reads the Android list, which is empty.
- The new packages change the app's fingerprint, so this needs a new upload, not an over-the-air update.
