# ov-2167: a phone keeps its own key

The iPhone app asks for the passkey once for each runner. Its key then lasts until it is revoked, its device is removed
or the app signs out. The design was written first ([design.md](design.md)) and reviewed before any code
([review.md](review.md)). The review found one blocker, ten findings to fix and seven notes; each has its answer there.

## What proves it is a phone

Enrolling is as it was: one passkey signature, a seven-day line. A new call, `client.keep_session`, takes the end off a
line that is already enrolled, for a caller that proves where the line's key is. A browser has nothing to prove it with.

| | What the runner checks | What is trusted |
|---|---|---|
| iPhone | App Attest: Apple signed that our app, on a real iPhone or iPad, asked about exactly this key | Our app's native code to ask only about a key in the Secure Enclave. The enclave attests no key of this kind itself |
| Android | Key Attestation: the phone's hardware certified the SSH key itself, for our app, with a locked bootloader | Google's root and its list of revoked keys |

**Android keeps seven days for now.** `proto/android-apps.json` lists no release certificate yet, so no Android build is
taken as ours. Adding it there turns this on, for keys made after that by an app with this change.

## What a stolen passkey session gains

- **A browser, or any program:** nothing new. The key it enrolls still ends in seven days and still sends a notice.
- **With a real iPhone and our app:** a key until it is revoked, where it had seven days. It sends a notice and is in Devices.
- **With a jailbroken iPhone:** the same, and the key may be one that can be copied. Apple doesn't say whose iPhone it
  was, so one such phone serves any number of thefts.
- **With `control` of the runner for a minute:** nothing new. It could always write any line it liked.

A lost phone costs more too: whoever has it unlocked can open its runners until someone revokes it, not for seven days at
most.

## Where it shows

- **Devices, on the web:** a Phones list with one row for each phone, the runners it opens, when it was last used, and one Revoke for
  every runner connected now. Any that were offline are named. It opens in any browser, a phone's too. The app has no
  Devices screen yet, and this ticket doesn't add one.
- **Notices:** every new key sends one, and so does a key that stops ending. The words now fit both kinds.
- **In the app:** the renewal offer and the day-before reminder go away once the key lasts.

## A phone already set up

It moves over at its next connection, with no prompt, or with one if its key had ended: at seven days, or after three days
unused (ov-2144). A key that lasts never ends for being unused. If the proof fails, the connection is unaffected, the key keeps its seven days,
and the app tries again on a connection six hours later.

## What the rebase onto ov-2144 changed

ov-2144 landed first and changed how a session key ends, in the same files. Both are kept, as the owner approved each:

| | Ends at |
|---|---|
| A browser's key, and a phone's before it is kept | Sign Out, 3 days unused, 7 days, or Revoke |
| A phone's kept key | Sign Out in the app, Revoke, or its device's removal. No end and no unused limit |

- The three-day check skips a kept key, and so does taking an idle key's line out.
- `client.keep_session` refuses a key that has gone idle, even if its line is still there. It ended, as a browser's would have.
- A kept key's uses are noted while its connection is open, as ov-2144 does for every key, so Devices' last use stays right.
- One test has both kinds side by side: four days unused refuses the browser's and serves the phone's, and Sign Out ends each.

## Choices

- **Prove after enrolling, not during.** Who may enroll didn't have to change, and a phone already set up needs no prompt.
- **No one-time challenge.** The proof is about a key and stays true, so replaying it proves the same key again.
- **Expired Android certificates are refused,** though Google allows some. Those phones keep seven days.
- **Signing out** asks the runner in use to drop its key, for three seconds at most. Other runners keep a line with no key
  behind it, listed under Phones.
- **An older daemon refuses a kept line** and doesn't serve it without an end. After a rollback the phone asks for its passkey.

## What was checked here

- The Apple check reads the sample attestation Apple publishes. The Android one reads chains Google publishes, factory and remotely
  provisioned. Tests with made-up chains refuse another key, another app, a changed byte and lapsed certificates.
- While building it, real iPhone attestations showed that the review's rule for telling a Mac apart would have refused
  every iPhone on iOS 27. The rule is now the platform name Apple puts in the certificate.
- A real sshd serves a kept line, and refuses it once it is gone.

## What only a device shows

Nothing here compiled the Swift or Kotlin, and no phone was used.

1. The iOS and Android builds compile (native.yml).
2. App Attest answers on a real iPhone from a TestFlight build, and the runner takes it: Account shows no renewal offer,
   and Devices lists the phone under Phones.
3. The same phone after an app update still connects with no prompt.
4. Revoke in Devices closes the app's connection, and Connect asks for the passkey.
5. Sign Out takes the phone off the list for the runner in use.
6. Android, once its certificate is listed: a new key is kept, on a phone with StrongBox and on one without.

If App Attest is refused for the App ID, turn on its App Attest capability in Apple's developer portal.
