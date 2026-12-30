# ov-2207: the app opens with the last list, marked as old

## Time from opening to a list

Medians of 5 launches. The runner's list is the spinner's length without this change.

| Round trip added | Runner's list | Kept rows (with this change) |
| --- | --- | --- |
| none | 0.41 s | 0.11 s |
| 150 ms | 2.79 s | 0.20 s |
| 400 ms | 5.93 s | 0.14 s |

It is over a second on a slowed network, so the change was made.

Measured with `src/launch-time.mjs`: the test runner (a real sshd and workday core, a stub relay, WebRTC), the app's page in
headless Chrome, and the app's own JavaScript half in Node.

What the figures leave out:

- **No phone.** iOS starting the app, loading its JavaScript, and reading and decrypting the kept file aren't in either column.
- **The slowed network is a delay only,** on relay calls and on the bytes to sshd. WebRTC's setup isn't slowed, and there is no
  bandwidth limit or loss. The runner's figures are lower bounds.
- Chrome ran with `--no-sandbox`, which this machine needs. It loaded only this branch's own export, from localhost.

## What it does

- Needs you, Home's agents and the Board's first tab are written down while the runner is connected, and drawn on the next
  open under a line saying when they were read.
- The runner's list replaces them row for row. A row that didn't change isn't drawn again. The line stays, saying "Connected",
  until the screen is left, and keeps both its sentences while the lists come in one at a time, so nothing moves.
- Answers that send are off until the runner's list is in, and say why. So is the orchestrator's Send, which keeps the room
  for its sentence afterwards. The app writes nothing
  to the runner while a kept Needs you or agents list is still on show, and reads both again as soon as it connects, whatever
  screen is up.

## What is kept, and where

- One file, for the runner on show, in the app's cache, which backups leave out. Switching runners costs one spinner. AES-256-GCM, bound to the account and runner.
- The key is in the Keychain, readable only while the iPhone is unlocked and never carried to another one.
- Deleted at Sign Out (with the key), at a sign-in the relay ends, when the account's pins no longer name the runner, when
  the runner refuses this phone, and when the account's directory no longer lists the runner: asked after a dial that fails,
  and where there is no session key to dial with. A phone that can't reach the relay learns of a removal the next time it
  can.

## Security review

A separate agent read the diff. It did not pass it first: sends from a kept agents list weren't held, a runner removed on the
web kept its file, and a first write could outlive a prune. All three are fixed, with tests.
Its second read found one gap in the first fix: answer buttons stayed on while only the agents list was still the kept one.
Buttons and writes now share one condition. A ticket's Stop and Restart aren't dimmed in that short window: the line above
says "Connected. Updating…", and a press sends nothing.

A later security review found one more: with no live session key nothing asked the directory, so a removed runner's lists
were drawn at every open. It is asked there now, with a test.

## Left out: Android

Android keeps nothing and opens as before. `expo-secure-store` has no unlocked-only setting there, so its key would be usable
while the phone is locked. Holding it that way needs Kotlin in `modules/fc-device` (`setUnlockedDeviceRequired`, which the
signing keys there already use), and this machine has no Android SDK to build it. That is a ticket of its own.

## Checks

- `services/native`: typecheck, and `npm test`. The 19 failures are all in `sign.test.mjs` and `sign-proof.test.mjs`, which need
  `bwrap`; this machine's kernel refuses it, and this change doesn't touch signing. 9 tests are skipped.
- `services/web`: typecheck, 828 and 49 tests pass. `services/glacier-core`: typecheck.
- Nothing was tried on an iPhone or a Simulator (the ticket doesn't require it).
