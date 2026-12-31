# ov-2264: a Mac app the owner can install

**The workflow is ready, and nothing has been signed, opened or installed yet.** There is no Mac here, GitHub refused this
ticket's token, and two profiles are missing at Apple. The workflow now makes those itself (ov-2298), and the manager runs that
part. Your steps are below. They take a few minutes on a phone.

**One question first.** The ticket says two things: its first lines say the Mac app goes out by TestFlight, and its
acceptance list asks for Developer ID, which is Apple's way of signing a download outside the App Store. I built the list's.
[What TestFlight would take](#testflight-instead) is below, if that is what you meant.

## The manager's step, before January 5

**Make the two profiles.** GitHub, Actions, **Mac app**, Run workflow on `main`, `profiles`. It takes a minute, and ends with
the table `check` prints. It makes only what is missing, so it can be run again. You have nothing to do unless it stops:

- **Apple refused.** The run says which request, and Apple's reason. Make them [by hand](#by-hand).
- **A profile there has a fault.** The run names it and makes nothing. Delete it at developer.apple.com, Profiles. Then the manager runs `profiles` again.
- **No certificate matches.** The one GitHub holds isn't on Apple's list, so it was revoked or is another team's. That needs a new one, which only you can make.

## Your steps

All but the last can be done on a phone.

1. **Build it.** GitHub, Actions, **Mac app**, Run workflow, `build`. It does `check` first, and each ❌ says what to do. Allow an hour and a half, or more if GitHub is short of Macs. If a job never got a
   Mac, open the run and choose Re-run failed jobs. It stops at once if an iPhone upload is running.
2. **On the Mac, January 6.** If the iPad's Far Cooler is on it, delete that first: the two have the same identity. Open the
   run, download **Far Cooler for Mac** under Artifacts, unzip it twice, move it to Applications and open it. Then go through
   [the list](#not-checked) with an agent.

Nothing else needs you. The certificate, Apple's notary login and the App Store Connect key are the ones GitHub already has
for the Mac runner and the iPhone. **If this isn't ready by the 6th,** the iPad app from TestFlight or the web client is the way to work.

### By hand

Only if the manager's run was refused. In Safari, choose Request Desktop Website if a button is missing.

developer.apple.com/account, Profiles, **+**. Under Distribution choose **Developer ID**, and **Mac Catalyst** if it asks for a
type. Pick the app `com.farcooler.ios.canary`, then the certificate, name it, and Generate. Do the same for
`com.farcooler.ios.canary.notify`. There is nothing to download or paste: the workflow reads them from Apple. Then run `check`.
If it names the wrong certificate, make that profile again with the other one in the list.

## Where each item stands

| Acceptance | State |
|---|---|
| A workflow by hand, on main only: signed, notarised, stapled, Apple silicon only, a download | Written. **Not run** |
| No queue, job or required check shared | Done, and `ci-macos-capacity.py` holds it. One gap, below |
| Entitlements and profile checked on the built app, which is then opened | Written, and tried on stand-ins for Apple's tools. **Not run** |
| What a Developer ID build can't have | Below, and in every check's summary |
| Updates by Sparkle | **Not proved: no Mac.** The code and the proof are written. Updates are off, and each build says so |
| One short list for the owner | Above. **Someone has to send it**: this ticket can't |
| Sign-in, session key, notifications, staying connected | **None checked** |

**The gap.** The account can run five Mac jobs, and landings, the background queue, Canary and an iPhone upload can fill them.
So a Mac build won't start while an upload runs. If you start an upload after it, there can be six, and a landing's Mac job could wait.

## Not checked

Each needs the signed app on your Mac:

- **Signing in** with your passkey.
- **The session key.** It is to be kept in the Keychain ([below](#choices-made-here)). CI's Mac app is unsigned, so macOS refuses it the
  Keychain, and making a key and signing with it there is first tried in the signed app. After signing in,
  `defaults read com.farcooler.ios.canary | grep fc.session` in Terminal should print nothing. No Mac has Apple's App Attest, so a runner can't be shown the key is in hardware. The passkey should renew it every 7 days.
- **Notifications:** turning them on, one arriving, and its words being readable with the app closed.
- **Staying connected** through sleep and a change of network.

## What a Developer ID build can't have

From [Apple's table of Mac capabilities][cap], read December 31:

- **Allowed, and claimed:** push, associated domains (for passkeys), Keychain sharing.
- **Not allowed, and not used by the app:** Sign in with Apple, In-App Purchase, WeatherKit, HomeKit, Game Center, Shared with You.
- **App Attest** is on no Mac, however it is signed.

The profile has to stay valid for the app to open. Apple makes these [valid for 18 years][cert].

## Updates

Sparkle is built for the Mac and not for Catalyst, so the app can't link it. [Sparkle's documentation][sparkle] says to put it in
a small bundle of the Mac's own code that the app loads, and that is what is written here. It also says formatted release
notes can't be shown that way, so they are off.

- **To prove it:** run Native with `mac` ticked. The step "Sparkle updates it" has one copy of the app update another with a
  throwaway key, then checks that a changed update is refused. It can't show what a Developer ID signature adds.
- **To turn it on, after that:** you make a lasting key, `mac/updates.json` names its public half and the feed's address, and a
  new ticket publishes the feed. Nothing publishes one yet, so don't add the file before then.

### TestFlight instead

It updates the app by itself, and Apple makes the profiles, so **the manager's step goes away**. It would take:

- **You:** add macOS to the app's record in App Store Connect. Apple allows a Catalyst app the iPhone app's bundle ID.
- **A ticket:** the App Sandbox for the app, with its claims for the network, camera and chosen files; and an upload job like the iPhone's.
- **What it costs:** a build stops working after 90 days, and the sandbox is one more thing that could refuse something on the first day.

I'd stay with the download for January 6, since it is written, and move to TestFlight if you want updates before a Sparkle key exists.

## How the profiles are made (ov-2298)

**Not run yet.** It was tried on a stand-in for Apple, so whether Apple takes the request is known only from the first run.
The request was checked against Apple's reference on December 31:

| What | Apple's page |
|---|---|
| `POST /v1/profiles`, the only request that changes anything | [Create a profile][make] |
| Its fields: `name`, `profileType`, `bundleId` and `certificates`. `devices` is optional, and left out | [ProfileCreateRequest][body] |
| The types: `MAC_CATALYST_APP_DIRECT`, then `MAC_APP_DIRECT` only if Apple refuses the first as a type | [its attributes][types] |
| Finding the certificate: types `DEVELOPER_ID_APPLICATION` and `DEVELOPER_ID_APPLICATION_G2`, compared by fingerprint | [List certificates][certs] |
| A refusal's `status`, `code`, `title` and `detail` | [ErrorResponse][errors] |

- **Apple's reference doesn't say in words that the two `DIRECT` types are Developer ID.** [fastlane][fastlane], which many teams
  release with, uses them so. The table at the end reads what was made and says if it isn't one.
- **Nor does it say which keys may make one.** Apple asks for the Account Holder or an Admin for [other profiles][role], and this key is meant to be an Admin's.
- **The logs are public.** Apple's words are printed without your name, the team, the key's names, e-mail addresses, or anything long enough to be a key.

## Choices made here

- **The app isn't sandboxed,** which Developer ID doesn't ask for. Its notification extension is, as macOS asks of every extension.
  So the app's settings are a plain file that any program of yours on the Mac can read, an agent's included.
- **So the session key is kept in the Mac's Keychain, in the app's own group,** and never in those settings. The iPhone keeps it in the
  app's settings, which no other app can read there. On a Mac, any program that read it could have signed in to your runners as
  you, for up to 7 days. macOS gives a Keychain group only to apps signed by your team. If the Keychain refuses, no key is kept
  anywhere. Native's `mac` job leaves a key in the settings and fails if the app signs with it, or if the app leaves one there.
- **Nor is its cache its own.** It is your `~/Library/Caches`, which every program shares. This is from the code, and a test over
  a stand-in cache; no Mac has shown it. The app leaves there:
  - `com.farcooler.ios.canary/pictures`: your runners' pictures, **unencrypted, so any program of yours can read them**. Each
    goes once nothing shows it. What a run leaves goes when the next one shows its first picture.
  - `com.farcooler.ios.canary/kept`: the last lists of the runner on show, encrypted, with the key in the Keychain. They go at Sign Out.
  - `com.farcooler.ios.canary/window`: the address of the page the window last showed, unencrypted. No words of yours are in it.
    It was a file in your own Documents folder until this ticket. If the cache is cleared, the next launch opens as a first one does.
  - `ImagePicker` and `DocumentPicker`: a copy of each photo or file you attach, unencrypted. Expo's pickers choose these two
    folders, and another app built with Expo may use the same ones. Far Cooler deletes only its own copy, once it is read or
    refused. One can be left if the app quits first, and nothing clears it later.

  The first two were straight in `Caches`, where the app could have deleted another program's `pictures` or `kept`. They are now
  under the app's own name. The sandbox would give the app a cache of its own, which is one more reason for it if you choose TestFlight.
- **The Mac's pods are pinned** (`mac/Podfile.lock`, `mac/pods.json`). They were made on Linux. The same method made the
  iPhone's committed pins again exactly, so they should hold. If a Mac disagrees, the build stops and prints the difference.
  Five headers that glog writes for the Mac it is on aren't pinned. Its source and its tag's commit are.
- **`ci-lock-check.py` has one named exception.** A build that ran npm's packages may be handed to the job that signs it,
  since that job never runs it. The iPhone's does the same, and the check didn't see it.
- **The download can be fetched by anyone signed in to GitHub,** as the repository is public. It holds no secret. As with any
  signed Mac app, the certificate in it names you.
- **The iPhone app's native code changed a little** (one menu command's type), so over-the-air updates need a new TestFlight build first.

## Before you start: worth a run by an agent

**Native with `mac` ticked, on this code.** It compiles the new Swift, tries the pins on a real Mac and proves Sparkle. A fault
found there costs nobody's January 6.

[make]: https://developer.apple.com/documentation/appstoreconnectapi/post-v1-profiles
[body]: https://developer.apple.com/documentation/appstoreconnectapi/profilecreaterequest
[types]: https://developer.apple.com/documentation/appstoreconnectapi/profilecreaterequest/data-data.dictionary/attributes-data.dictionary
[certs]: https://developer.apple.com/documentation/appstoreconnectapi/get-v1-certificates
[errors]: https://developer.apple.com/documentation/appstoreconnectapi/errorresponse
[fastlane]: https://github.com/fastlane/fastlane/blob/master/sigh/lib/sigh/module.rb
[role]: https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/
[cap]: https://developer.apple.com/help/account/reference/supported-capabilities-macos/
[cert]: https://developer.apple.com/help/account/certificates/create-developer-id-certificates/
[sparkle]: https://sparkle-project.org/documentation/programmatic-setup/
