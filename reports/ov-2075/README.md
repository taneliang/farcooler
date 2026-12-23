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

## What only the phone can show

- That the extension compiles in Xcode. CI's Simulator job does this after landing.
- That Apple's signing accepts the extension and its Keychain group.
- That the extension runs, and reads the key while the phone is locked.
- That a TestFlight build registers. It can't read which of Apple's services it
  belongs to, because Apple removes that file, so the app takes production. If
  that were wrong, "Notifications are on" would still show, no notification would
  come, and the relay's refusals would say `BadDeviceToken`.
- That Apple takes the relay's key and this app's token.
- That a tap opens the item from a closed app, and that handled ones go.

## Checks

| Check | Result |
|---|---|
| Relay: types and all tests | 971 passed |
| Native app: types and all tests | 178 passed, 6 skipped. An earlier run with the real core passed four of those six |
| `expo prebuild` for iOS, on Linux | The Xcode project has the extension and its Swift. Both entitlement files match what the signing job expects |
| `expo export` for iOS, then `remote-walk.mjs` and `runner-walk.mjs` on it | Pass. A real runner kept the notice key the stand-in phone made, and signing out deleted it |
| Workflow lint, and CI's own script checks | Pass |

Two of the skipped tests need a Mac's Swift and Java, the other four the core's
wasm module, which this ticket doesn't change. The Swift one opens a notice the
runner's Rust sealed, so **the extension's Swift has not been compiled or run yet**.
CI's Simulator job does both.

No Rust changed, so its tests weren't run. The fixes for the leftover row, for
TestFlight builds, for the runner's name and for signing out everywhere were made
after the security review, and each has its own test. The prebuild and the walks
weren't run again after the last three. The relay's tests weren't run again after
the last one, which changes only the app.
