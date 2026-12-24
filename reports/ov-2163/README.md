# ov-2163: TestFlight signs on an ordinary Mac, and its retries end with a message

**"Sign and upload" can very likely run on `macos-latest`, so it does now.** Apple documents the upload and `codesign`
parts. It says nothing about an older Xcode exporting a newer archive, so that part is a guess. If the export is refused,
the app is signed on `xcode-27` instead. No upload was started, so none of this has run on GitHub yet.

| Acceptance item | State |
|---|---|
| Whether each tool works on `macos-latest` | Below |
| Sign there, fall back to `xcode-27`, same checks; the build stays on `xcode-27` | Done, tested with stand-ins for Apple's tools |
| Retried for 12 hours, then the manager is told | Done and tested. The message is a GitHub issue |
| Key, environment, entitlements and who can start an upload | Unchanged |
| Security review | The engine's, after this commit |

## Can an ordinary Mac sign it?

`macos-latest` is macOS 26.7.3 with Xcode 26.6. `xcode-27` is macOS 27.0.1 with Xcode 27.1 ([images][img], read Dec 24).

| Tool | What Apple says | Still a guess |
|---|---|---|
| `altool` | An iOS app is "built using Xcode 26 or later" and "uploaded using Xcode 14 or later", and `altool` can upload every kind of app ([Upload builds][up]). So an older Xcode may upload it. | Little. Apple doesn't give an example with the 27.1 SDK. |
| `codesign` | It comes with macOS, not Xcode's SDK. Signing on macOS 11 or later gives the format iOS needs, and App Store Connect signs the app again before anyone gets it ([signature format][sig]). | Little. We use it for a keyless signature that carries the entitlements, and to check the result. The export makes the real signature. |
| `xcodebuild -exportArchive` | I found no page that allows or forbids an Xcode older than the archive's. | **That it works.** The upload table hints at it, as Xcode's own upload starts from an archive. A developer says Xcode 14 uploaded an Xcode 15 beta archive ([forum][forum]). |

One known fault doesn't apply: on macOS 26.6, automatic signing can't upload apps that use Hardware-Checked Pointer
Arithmetic ([Xcode 27 notes][x27]). Our app doesn't claim it.

## What changed

- **`sign` runs on `macos-latest`.** The checks before and after the export are the same script.
- **`sign-again` runs on `xcode-27`, only if the export was refused.** A test holds its steps equal to `sign`'s.
- **What counts as refused:** the export fails three times and the last reason isn't one the script knows. Apple documents
  no wording for a refusal. The export sends nothing, so no build can be uploaded twice.
- **What still fails, with no second Mac:** a problem with the key, an agreement, a profile, a certificate or the
  network, a wrongly signed app, or a failed upload.
- **The build is recorded only after an upload**, whichever job made it.

## Retries

- **A TestFlight run is retried for 12 hours from its first start.** On Dec 24 an attempt took about 16 minutes, so that is about 45.
- **GitHub allows 50 reruns of a run** ([limits][lim]). If that comes first, the retries end there and the issue says so.
- **When they end, an issue names the run.** One also opens if GitHub won't take a rerun and the recovery job can't fix it.
- **The manager has to look at the open issues.** GitHub can't reach the manager's session, and red nightly runs are
  reported the same way. Both retry workflows gained `issues: write` for this. They hold no secrets.
- CI, macOS and Native still stop at 8 attempts.

## Dec 24, from the public job times

This change would have saved part of that wait, not all of it.

- **The build waited 96 minutes for `xcode-27`** (10:34 to 12:10 PST). It still needs that image.
- **Signing then waited 47 minutes** (12:21 to 13:08). `macos-latest` jobs asked for at 12:27 and 12:33 started within 4 seconds.
- **`macos-latest` was short too, earlier.** Most of its jobs asked for between 11:15 and 12:17 got no Mac.
- Attempt 9, after the controller had stopped at 8, signed and uploaded the build by 13:14.

## Checks

The retry tests, every native app test (including the signing script's), actionlint, the secrets lint and the Mac capacity
check pass. The first real upload is the test of the export. If "Sign and upload on xcode-27" runs then, Xcode 26.6 refused it.

[img]: https://github.com/actions/runner-images/tree/main/images/macos
[up]: https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/
[sig]: https://developer.apple.com/documentation/xcode/using-the-latest-code-signature-format
[forum]: https://developer.apple.com/forums/thread/736959
[x27]: https://developer.apple.com/documentation/xcode-release-notes/xcode-27-release-notes
[lim]: https://docs.github.com/en/actions/reference/limits
