# ov-2022: the app reaches a real runner over WebRTC

The native app can now sign in to your account, take your runners from your passkey, and dial one over WebRTC through
the relay. Native Needs you and Board show that runner's real data. **It has run on no iPhone or Android phone yet.**
The proof below is the app's real code and its real exported page, with a stand-in for the phone's key hardware and a
stub relay. No iPhone can sign in until the owner's steps 1 and 2 are done.

## Your steps, from the iPhone

**No step needs a computer, if your iPhone's passkey already opens your runners in Safari.** Step 3 checks that. If it
doesn't, one step needs the runner's terminal once, and it is marked.

1. **Get the app listed with Apple.** Do steps 1 to 4 of "The app, from the phone, now" in `reports/ov-2053/README.md`:
   turn on Associated Domains for `com.farcooler.ios.canary`, then send your Team ID to the orchestrator. An agent sets
   `TEAM` in `services/web/src/apple-association.ts`, lists the app in `apple-apps.json`, and lands it. Wait for
   canary's web to deploy. Apple's own copy can take 24 hours more.
2. **Let WorkOS send the sign-in back to the app.** At dashboard.workos.com, in the **canary** environment, open
   Redirects and check that `farcooler-canary://auth` is listed. Add it if not. The old Swift app used the same address,
   so it may be there; I couldn't see from here.
3. **Check your passkey in Safari.** Open `https://app.canary.farcooler.com` on the iPhone and sign in. Your runners
   should open after one passkey touch.
   - If Safari asks you to add a runner, this passkey isn't on it yet. A browser that is already connected can let it in.
     **If you have none, someone must run the command Safari shows in the runner's own terminal.** That is the only step
     that can need a computer. An SSH app on the phone would do too.
   - When the codes match, press **They Match** and accept the passkey prompt after it. That touch is what gives the app
     your runner's key. Without it the app says "No browser has saved your runners for the app yet".
4. **Install the app.** Once this has landed, follow `reports/ov-2067/README.md`: `check`, `upload`, then install from
   TestFlight.
5. **Connect.** Open the app, then **Account**:
   1. **Sign In**, and finish in the sheet.
   2. **Use Your Passkey**, and accept with Face ID. Your runners appear.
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
| Native Needs you and Board show the runner's own items; a new question arrives by itself | Pass | Pass |
| First connection: one passkey touch, which also enrolls the seven-day key | 0.9 s | 0.5 s |
| Dropped connection: back on the session key, no prompt | 1.2 s | 1.2 s |
| Key revoked at the runner: deleted here, no prompt by itself, then one press and one touch | Pass | Pass |
| Key ended: one verified touch | Pass | Pass |
| Runner shows another host key: refused, nothing signed | Pass | Pass |
| Sign out: key, pins and tokens gone | Pass | Pass |

- Times are one run each on one computer, with no network between. They say it works, not how fast it is.
- The Android run used a page and runner built with the tests' made-up certificate listed, in a throwaway copy. The
  committed list is still empty.
- Raw output: [iPhone](remote-walk-ios.json), [Android](remote-walk-android.json).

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
| `services/native`: `npm test`, `tsc`, theme check | 152 pass, 1 skipped (needs Java) |
| `services/native`: `expo export` for iOS and Android, `remote-walk.mjs` on each, `runner-walk.mjs` | Pass |
| `services/web`: `npm test`, both type checks, token lint, production bundle | 836 pass, all clean |
| Rust: the app's sign-in in `crates/web`, and the sign-in, step-up and session-key tests in `crates/daemon` and `crates/protocol` | Pass. The Rust didn't change |

- No Mac, iOS or Android build tools here. The only native source changed is a deletion: Android's unused `sign`, which
  signed any text it was given. `native.yml` compiles both apps after landing.

## Choices, and what to know

- **Reconnects never open the passkey sheet.** The app stops and shows Connect, so a phone in a pocket can't prompt.
- **The WebView does see TURN credentials.** WebRTC needs them there. They are short-lived, and aren't your sign-in.
- **A network change drops the connection and dials again.** The web moves the live one instead.
- **Deleting the app may not sign it out.** iOS can keep Keychain items after an app is deleted. Use Sign Out first.
- **I chose Expo's packages** for the secure store, browser sheet and randomness, and noble for hashes and signature
  checks, over new Swift and Kotlin that nothing here could compile.
- **Web Glacier is unchanged for you.** The web's pin check now also reads the Android list, which is empty.
- The new packages change the app's fingerprint, so this needs a new upload, not an over-the-air update.
