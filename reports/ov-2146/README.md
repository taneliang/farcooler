# ov-2146: the app's native code is pinned

Finding U-2 of `reports/ov-1953/report.md`. **The app now builds only from native code this repository names by
hash.** `services/native/README.md`, "The native code is pinned", has the files and how to write them again.

| Acceptance item | State |
|---|---|
| Pods compared after `pod install` in `testflight.yml`'s `archive` | Done, and CocoaPods itself stops on a difference before it downloads a pod |
| Hashes of React Native's and Expo's prebuilt archives come from here | Done: `pods.json` |
| Gradle dependency verification on for release builds | Done, for test builds too, so CI uses it on every native change |
| A test changes one pinned value and the check fails | Done: `test/pins.test.mjs` for pods, a step in `native.yml` for Gradle |
| Security review | The engine's, after this commit |

## What ran here, and what didn't

No Mac and no Android SDK here, and nothing has run on GitHub yet. **The first `native.yml` run after landing is the
proof on real machines.** If it is red at "Prebuild and install pods" or "Build the release APK", a pin is wrong or
missing and the log names it. Start no TestFlight upload before it is green.

- **Pods:** the real CocoaPods 1.17.0 on Linux, with stand-ins for a few macOS commands. Two folders gave the same
  `Podfile.lock` and hashes. A fresh install by the pins passes. With ReachabilitySwift's checksum changed, CocoaPods
  stopped before downloading it.
- **React Native's six archives** came from its own mirror. Maven Central's copies have the same SHA-256.
- **Gradle:** the real Gradle 9.4.1 over the release build's tasks, with a stand-in for the Android SDK. So it
  resolved and checked every file, but compiled neither the C++ nor all the Kotlin, and made no APK. The list was written from an empty Gradle folder and checked from another.
  With one hash changed, Gradle stopped.
- The hashes are of what the servers had on Dec 24. Pinning shows a later swap, not an earlier one.

## Found on the way

- **A git tag can be moved.** `Podfile.lock` holds only ReachabilitySwift's tag, so `pods.json` hashes its files too.
- **CocoaPods downloads React Native's archives a second time**, past React Native's own check. The unpacked folders are
  hashed as well.
- **Gradle downloaded a JDK 17 by itself,** which its verification doesn't cover. That is now off, so a computer that
  builds the Android app needs JDK 17 installed beside 21. GitHub's image has both.

## For the owner

No secret, account or deploy changes. The app's update runtime changes with this, so an update made after it needs a
build made after it. No build takes updates today: no certificate is committed yet.
