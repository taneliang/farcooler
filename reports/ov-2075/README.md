# ov-2075: the iPhone app gets notifications for what needs you

A runner already seals each notice for the web. The relay now sends the same
sealed notice to the iPhone app through Apple, and the phone opens it. What Apple
gets is the sealed text and fixed words, such as "Something needs your attention."
It gets no runner's name or place, even when a runner joins your account.
The relay can't open the sealed text either.

**The relay still gets some of the words another way, as before this ticket.** The
runner also sends it the plain title and subtitle, which only the retired apps'
pushes used. The new path never reads them, but until the runner stops sending
them, the relay can see them. That needs its own ticket.

**It has run on no phone.** No Mac and no Apple key is reachable from here. "What
only the phone can show" lists what your first run has to prove.

## Your steps, from the iPhone

First finish the steps in `reports/ov-2022/README.md`, so the app is signed in and
connected to a runner. Then use Safari. If a page hides a button, choose Request
Desktop Website.

**1. Upload a new build.** This one has a new part, the notification extension,
which an older build lacks. GitHub, Actions, TestFlight, Run workflow, `main`:
`check`, then `upload` (`reports/ov-2067/README.md`). The check's "Notification
extension" row may say `com.farcooler.ios.canary.notify` is not registered yet.
That is expected: the upload has Apple register it. If the upload fails on it,
add it at developer.apple.com/account, Identifiers, +, App IDs, App: explicit,
that name, no capability ticked. Then upload again.

**2. See whether the relay already has a key.** The old iPhone app used the same
four secrets, so they may still be set. Install the build, then open **Account**,
press **Turn On Notifications** and allow them.

- **"Notifications are on."** The relay has a key. Go to step 4.
- **"Far Cooler's relay can't send notifications to the app yet."** Do step 3.

**3. Give the relay a key.** Only you do this. Don't send the key to an agent or
paste it into a ticket.

1. developer.apple.com/account, Certificates, Identifiers & Profiles, **Keys**,
   **+**. You need to be the Account Holder or an Admin.
2. Name it, tick **Apple Push Notifications service (APNs)**, press **Configure**.
   Choose **Team Scoped**, and an environment that includes **Production**:
   TestFlight builds use Apple's production service. Continue, then Confirm.
3. Note the **Key ID**, then **Download**. Apple gives the file once. If it won't
   let you add a key, an old one may have to be revoked first. Check that nothing
   else uses it.
4. In Files, the `.p8` is plain text. If it won't open, rename it to end in `.txt`.
   Copy all of it, with the BEGIN and END lines.
5. dash.cloudflare.com, **Workers & Pages**, `farcooler-relay-canary`, **Settings**,
   **Variables and Secrets**, **Add**. Add these four, each with the type **Secret**,
   then press **Deploy**:

   | Name | Value |
   |---|---|
   | `APNS_KEY_P8` | the file's text |
   | `APNS_KEY_ID` | the Key ID |
   | `APNS_TEAM_ID` | your Team ID (Apple, Membership details) |
   | `APNS_TOPIC` | `com.farcooler.ios.canary` |

6. Delete the file from Files, and clear the clipboard by copying something else.
7. Close the app fully and open it. **Account** should say "Notifications are on."

**4. Try it.** Lock the phone and have an agent ask you something.

- The notification should name the item, for example "ov-1899 needs your decision".
- Tap it. The app should open that item in Needs you.
- Answer one on the computer, then open the app. Its notification should go.

**If a notification only says "Something needs your attention",** the phone couldn't
open it. Press **Connect** on the runner's screen, which makes a new key, and try
again. **If none comes,** tell the orchestrator. Apple's reason is in the relay's
refusals (`services/relay/README.md`), which an agent can read. A wrong key shows
there and not in the app: "Notifications are on" means only that all four are set.

## What it does

| | |
|---|---|
| What needs you, or an orchestrator that finished | A notification |
| Landed, main went red, work resumed | A notification, only when the phone can open it |
| A runner joined your account | A notification in fixed words. The web's also says which runner and where from |
| Tap one item that needs you | Opens it in Needs you |
| Tap one that names several | Opens Needs you |
| Tap landed or main red | Opens the Board |
| Tap a finished orchestrator | Opens its pane |
| Handled anywhere | Goes when the app next reads that runner's list |
| Sign out | The relay forgets the phone, and the notice keys are deleted |
| Sign out everywhere | The relay forgets the phone. It is registered again when you next sign in on it |

## Limits

- **A handled one goes only once the app runs.** Nothing on the phone runs when you
  answer elsewhere. The web has the same limit. A silent push could do it, but iOS
  may delay or drop those, so it isn't built.
- **After seven days** without a passkey sign-in the phone's key ends, and
  notifications say only the fixed words until you press Connect.
- **Landed and main red open the Board, not a ticket.** The app has no ticket page yet.
- **Only a runner's first workspace opens,** as everywhere in the app today.
- **Android has none yet.**

## Choices

- **The keys are shared with the extension through a Keychain group,** not an App
  Group, which you would have had to turn on at Apple. The extension can read the
  notice keys and nothing else: not your sign-in or your session keys.
- **iOS asks only when you press Turn On Notifications.** A refusal can only be undone
  in Settings, so the app doesn't ask before you know why.
- **Landed, main red and resumed aren't sent to a phone that can't open them.** Their
  fixed words would say nothing.
- **Apple's refusals are kept with the web's,** so there is one place to look.
- **The signing job allows this one extension** and refuses any other.

## Security review

An agent that hadn't seen this work read the whole diff. **It passes: nothing
exploitable was found.** It read the code and ran nothing.

| Checked | Result |
|---|---|
| Registering and removing a phone | Needs a signed-in session. Taking over or removing a phone needs Apple's token for it, which no answer or log shows |
| What Apple is sent | The relay's fixed words, the sealed text, the kind of notice, the fingerprint of the phone's session key, and a hash that stands for the runner |
| A forged push from the relay | Can show any words, repeat an old notice or replace one. A tap on one can only open a screen, of a runner this phone already trusts. It approves nothing and opens no link |
| The notice keys | Deleted at sign-out, at a change of account, at expiry and after a failed enrollment. They never leave the phone |
| The sealing | The phone's and runner's halves match, and both check the other's point |
| The signing job | Takes exactly one extension, with the right name and build, and makes its entitlements from the repository's own code |

A later review of the ticket found one thing this one missed. **Fixed: a runner
joining your account was told to Apple by name and place,** such as "studio
connected from Oakland, US". The phone now says only that a runner was connected,
and to remove it if that wasn't you.

It raised two smaller points:

- **Fixed: a leftover row from the old app.** The old iPhone app had the same bundle ID.
  If its row for your phone were still valid, Apple would also have been sent the plain
  words. Registering the phone now deletes that row.
- **Not changed: the runner's plain title and subtitle,** described at the top.

The next review found one defect. **Fixed: after "sign out everywhere", signing in
again on the phone said "Notifications are on" though the relay had forgotten it,**
so none came until the app was next started afresh. The app now registers again at
every new sign-in.

A later review found one more. **Fixed: on a real iPhone the app asked Apple for
its token without end, for as long as it ran.** iOS announces each answer to the
app's token listener, even when the token is the one it had, and that listener asked
again. It now takes the token it is handed and never asks, so Apple is asked once
at each start, return to the front, sign-in or new notice key. A new test runs the
app's own wiring against a stand-in that announces every answer, as the library's
iOS code does. It fails on the old wiring. The fix sends the relay nothing new.

The branch was then rebased onto main, which has ov-2022 as it landed and ov-2048.
The agent that did it checked by hand where they meet: a key ov-2048 finds is a
software one is deleted, and its notice key goes with it. A phone that can't make a
session key makes no notice key.

**A second agent then read the rebased code, and it passes too: nothing exploitable.**
It ran nothing. **Fixed from it:** a notice key that had expired stayed on the phone
until its runner was next dialed. The app now deletes expired keys as it starts.
Four small things are left as they are:

- Someone holding Apple's token for your phone could stop its notifications without
  signing in, through sign-out. No answer or log shows that token, and the app
  registers again.
- If the app is killed while a runner enrolls a key, that notice key stays until you
  sign out.
- If this phone's sign-in ends without a sign-out, it can still show notices until
  you sign in or out again. "Sign out everywhere" does stop them.
- If notifications were off when the app started, signing out doesn't tell the relay
  to forget the phone. The app tells Apple itself.

## What a screen says when a connection drops

- **A drop now reads "The connection to the runner was lost. Trying again in 1 s."**
  It showed the internal word "lost".
- **A word with no sentence never shows.** The Runner screen and its row on Home say
  "The connection to the runner failed." Account says "That didn't work. Try again."
- **Two raw errors are gone too:** a refused runner address, and the app failing to
  start. Each now has a sentence.
- **Connect is the Account screen's own button:** 48 px high, with the 12 px corner.

ov-2022's test expects `saysWhy` to give an unknown word back, and it had to pass
unchanged. So `saysWhy` still does, and screens call `saysFailure` or `saysStatus`.

## What this adds to ov-2022's files

Each starts from main's version. Files of ov-2022's not listed are main's, unchanged.
Its report, the `/app` page and that page's tests are among those.

| File | What this ticket adds |
|---|---|
| `.github/workflows/native.yml` | The Simulator job checks that the extension is in the app, and runs its Swift |
| `services/native/README.md` | The section on notifications |
| `app.json`, `package.json`, `package-lock.json` | The extension's plugin, and `expo-application` named as a dependency |
| `scripts/remote-walk.mjs` | Checks that the runner kept the notice key, and that signing out deleted it |
| `src/App.tsx` | Opens what a tap names and watches for handled items. The status sentences moved to `words.ts`, and Connect is Account's button |
| `src/account/native.ts`, `relay.ts` | Signing out hands the relay the phone's push token to forget |
| `src/account/phone.ts` | Makes, lists and deletes notice keys with the session keys |
| `src/account/words.ts` | The notification sentences, the ones for a dropped connection, and the fallback |
| `src/dom/GlacierCore.tsx` | Passes the notice key's public half when enrolling |
| `src/runner/remote.ts` | Makes that key beside the session key, and passes on Needs you as it is read |
| `src/screens/Account.tsx` | Turning notifications on. Its button is now a component |
| `test/account.test.mjs`, `test/remote.test.mjs` | New tests and lines. No assertion of theirs changed, only one import |
| `test/phone.mjs` | The stand-in iPhone makes notice keys |

`modules/fc-device/index.ts`, `FcDeviceModule.swift` and `src/signin/device.ts`, which
ov-2048 changed, each gain the three notice-key calls.

## What only the phone can show

- That the extension compiles in Xcode. CI's Simulator job does this after landing.
- That Apple's signing accepts the extension and its Keychain group.
- That the extension runs, and reads the key while the phone is locked.
- That a TestFlight build registers. It can't read which of Apple's services it
  belongs to, because Apple removes that file, so the app takes production. If
  that were wrong, "Notifications are on" would still show, no notification would
  come, and the relay's refusals would say `BadDeviceToken`.
- That Apple takes the relay's key and this app's token.
- That the app asks for the token once each time and then rests. The test's stand-in
  follows the library's Swift, but no iPhone has run it.
- That a tap opens the item from a closed app, and that handled ones go.

## Checks

After the token fix, the branch was rebased onto main again (`6b5ef6a20`, then `b45925bde`, which changes nothing in the native app or the relay). These were
run again on the first of those: the native app's types and all its tests, main's own copies
of the two ov-2022 test files this ticket adds to (31 passed), and `expo export` for
iOS. The other rows are from the code before it. The fix changes only
`src/notices/native.ts` and `register.ts`, which the walks don't load, and the relay's
code is the same.

| Check | Result |
|---|---|
| Relay: types and all tests | 974 passed |
| Native app: types and all tests | 199 passed, 2 skipped, with the core's wasm built |
| Main's own copies of ov-2022's and ov-2048's native tests, on this code | 60 passed |
| The Runner screen and Home's row, drawn at 390, 744, 1024 and 1280 px, light and dark | The sentences and the button are as above |
| `expo prebuild` for iOS, on Linux | The Xcode project has the extension and its Swift. Both entitlement files match what the signing job expects |
| `expo export` for iOS, then `remote-walk.mjs` and `runner-walk.mjs` on it | Pass: 24 and 20 checks. A dropped connection came back by itself. A real runner kept the notice key the stand-in phone made, and signing out deleted it |
| Workflow lint, and CI's own script checks | Pass |

The two skipped tests need a Mac's Swift and Java. The Swift one opens a notice
the runner's Rust sealed. It was run afterwards on Linux, with Swift 6.2.3 and
Apple's swift-crypto in CryptoKit's place, and **it passes**: `Notice.swift` opens
the runner's notice and says it in the right words. `NotificationService.swift`,
`NoticeKeys.swift` and the three calls added to `FcDeviceModule.swift` type-check
there against small stand-ins for Apple's Keychain and notification frameworks.
**None of it has been built with Apple's SDK yet.** CI's Simulator job does that,
and runs the test on a Mac, after landing. No Rust or web client code changed, so
their tests weren't run.
