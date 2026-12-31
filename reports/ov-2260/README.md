# ov-2260: the Mac app, from the iPhone's code

**Not done: the Mac build is written, and no Mac has run it yet.** There is no Mac, Xcode or Swift compiler here, and
agents hold no GitHub login, so none can push this branch or start its run. So there are no pictures, and nothing below
is called "works" from having been seen.

**The orchestrator or the owner has to start the run, and the ticket stays open until it has passed.** Green CI on main
says nothing about the Mac app: no push or pull request runs its job. Push this branch, then:

```
gh workflow run native.yml --ref ov-2260-mac-catalyst -f mac=true
```

It takes the one background Mac in place of the iOS Simulator job, and leaves an artifact named `mac`: 15 pictures,
what each window held, what each native part answered, and the build log. Expect 40 to 70 minutes, which is a guess: React
Native is compiled from source, and the job stops at 100.

After it: fix what it finds, add its pictures here, and put what `parts.json` says in place of "Expected unsigned" below.
If it shows that Catalyst doesn't work out, say why here. The iPad app is what is left then ("For the owner", 2).

| Acceptance item | State |
|---|---|
| 1. A config plugin and one command build it on a CI Mac; other builds don't change | Written: `mac-catalyst.js`, `scripts/mac.sh build`, the `mac` job. **Never compiled.** Other builds: the iPhone's and Android's fingerprints are the same as before |
| 2. It opens unsigned, with pictures at 900, 1280 and 1920 | **Not done.** `scripts/mac.sh open` takes them in that job |
| 3. Each native part: works, stubbed or broken | Below, from source and Apple's documentation. The job asks each part and writes its answer |
| 4. What can't work unsigned is named | Below |
| 5. If Catalyst doesn't work out | Nothing found rules it out. The fallback is below, and is worth having for Jan 6 anyway |

## What was checked here

- The real `expo prebuild` and the real CocoaPods 1.17.0, on Linux with stand-ins for a few Mac commands. It installed
  all 116 pods. All 132 of their targets are for iOS 16.4 or later, and the app and its notification extension are both offered for the Mac.
- The run that takes the pictures, on stand-ins for the app and macOS's tools. It passes an app that draws, and fails an
  empty list, a window that didn't reach its width, and a native part that never answered.
- What each picture must show before it passes: words that only that screen's rows have. They were taken from the app
  drawn in Chrome at the Mac's three widths. The first ones passed an empty list: its identifier was enough, and in Needs
  you the ticket open beside the list had the key that was looked for, while the list never did.
- The Swift helper that sizes the window (`scripts/mac-window.swift`) has only been read. The job compiles it first, so a mistake shows in a minute.

## Found on the way

- **The Mac app would have opened blank.** A Mac app keeps its pages in `Contents/Resources`, and the page lock
  (`src/dom/lock.ts`) knew only an iPhone's folders, so it dropped everything the core said. Fixed, with a test.
- **React Native's ready-made Mac framework can't be signed.** It has folders where links belong, and `codesign` refuses
  that. It would have worked unsigned, then failed the owner in January. So the Mac build compiles React Native, and
  Expo's modules, whose ready-made ones have no Mac part. The iPhone's build still uses the ready-made ones.
- **react-native-screens 4.31.0 doesn't compile for a Mac**: one file uses a sheet effect that UIKit lacks there. The
  Mac's project compiles a patched copy, and the prebuild stops if that file changes.
- **SwiftUI's menus** show as an empty pop-up button on a Mac, by another app's report. They are told not to.
- A Mac now calls itself "Mac app" in a runner's list of devices, not "iPad app".

## The native parts

"Expected" is what the source and Apple's documentation say. The job's `parts.md` replaces it with what happened.

| Part | Expected unsigned | Expected signed | What it needs |
|---|---|---|---|
| fc-device | Compiles since ov-2278: Catalyst lacks the fold's two APIs, which the Mac's build leaves out | Works | Nothing. Haptics and the fold do nothing on a Mac |
| Passkeys | Broken: refused | Works | The associated domain in the Mac's profile, and the app's own bundle ID, which the Mac build keeps |
| Session key | A key needs a Secure Enclave, which CI's Mac may lack | **Works for 7 days at a time** | Apple's App Attest is off on every Mac, so a runner can't be shown the hardware. The passkey renews the key. A lasting key needs another proof (ov-2167) |
| Notifications: showing them | Permission can be read | Works | The person's permission |
| Notifications: from a runner | Broken: no push token, no notice key | Works | The Mac's own entitlement, `com.apple.developer.aps-environment`, not the iPhone's `aps-environment`. The shared Keychain group for the extension |
| Camera | The picker is there | Works | `com.apple.security.device.camera`, once sandboxed |
| Updates | On in the CI job, with a throwaway certificate. Off elsewhere until the app has its own | Works | **An update made for the Mac.** Its build has its own runtime, so it doesn't take the iPhone's |
| The WebView core | Works, with the page lock's fix | Works | `com.apple.security.network.client`, once sandboxed |
| The message box's glass | Works on macOS 26 or later | Same | Nothing. Before that it has a plain fill |

Nothing is stubbed.

## What can't work unsigned

None of these is a fault to look for until the app is signed:

- **Signing in and staying signed in.** The Keychain refuses an app with no entitlements, so no account, runner pin or
  passkey record is kept.
- **Passkeys**, and so reaching a real runner.
- **Push**, and opening a sealed notice.
- Whatever the Keychain guards: kept lists, unfinished messages and kept crash reports.
- **Sending it to another Mac.** Without a Developer ID and notarization, macOS blocks a downloaded app.

So an unsigned Mac app shows the fixture data and no more. **It isn't usable for work until it is signed.**

## For the owner, before Jan 6

1. Someone with access starts the run above. If it is red, the log names the step.
2. **Turn on the iPad app for Apple silicon Macs as a stopgap.** It is the TestFlight build the iPhone gets, and should need no
   new code or signing, only its availability in App Store Connect. I didn't try it. The page lock already fits it. It has the iPad's
   look, touch-sized rows, no menu bar of ours, and the same 7-day session key.
3. Signing the Mac app needs: the Mac added to the app's identifier; a profile for the app and one for
   `FarCoolerNotify`; the App Sandbox, with the entitlements in the table and files the person picks; and the Mac's own
   pins for its pods. Those pods are unpinned now, which is right only for a build nobody installs.

## Next, for a Mac app that feels like one

One review each, in this order. The pictures may change the order.

1. Read the pictures. Check first that the strip that opens the chat is there: the tab bar moves into the title bar on a Mac.
2. Menu bar and shortcuts: the lists, search, Send, Back.
3. Hover, right-click menus and pointer shapes on rows.
4. A smallest window size, and a remembered one.
5. The Mac's own idiom, not the iPad's at 77%: 900 of the Mac's points are 1169 of the app's now, so text is small.
6. Signing, sandbox, pins and the Mac's push entitlement, with the owner.
