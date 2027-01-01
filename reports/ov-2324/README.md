# ov-2324: the canary app's certificate is listed

`proto/android-apps.json` now lists `com.farcooler.android.canary` under
`app.canary.farcooler.com` with Play's app signing certificate.
`app.farcooler.com` is still empty. No key or secret was made or changed.

## The value, against the run's notice

Run 53097229729 (`android-play.yml`, `certificate_only`, on main at
2977b3ce) succeeded. Its notice, read from GitHub's public check-run
annotations (check run 164421871555):

> 10:F8:66:59:08:06:6C:C4:B8:95:4F:37:E1:A0:33:10:51:AA:3F:61:27:DA:D8:0F:58:AD:3F:D1:FF:E6:C9:70 signs com.farcooler.android.canary 8244. proto/android-apps.json does not list it.

The listed value is the same, all 32 bytes, and the ticket's is too. The notice
names one certificate, for bundle 8244.

## For security review: what this opens

All of it on canary only, once the canary web host and canary runners are
deployed with this list.

1. **Passkey sign-in.** The host serves `assetlinks.json`, so Play services
   makes an assertion for this app, and a runner takes its origin.
2. **A phone's key with no end (ov-2167).** The runner's Android attestation
   check (`attest.rs`) reads the same list. Until now it kept no Android
   phone's key. Now a canary app that proves its key is in hardware, on a
   locked phone, keeps it until it is revoked, as an iPhone does.

**Where the package is checked.** An assertion's origin holds only the
certificate's hash, so the runner's passkey check can't tell one package from
another. Play services does, from `assetlinks.json`, before it makes an
assertion. The attestation check reads the package and refuses another one. I
added no package check to the passkey path: it would rest on
`androidPackageName`, which the passkey provider writes, and SSH logins with the
passkey check no origin at all.

## Tests

| Refused | Where it is shown |
| --- | --- |
| Another certificate | Runner: passkey (`step_up_tests.rs`) and attestation (`android_tests.rs`) |
| Another package | Runner: attestation. Host: the served file names this package alone |
| The production host | Runner: both. Host: no file (`assetlinks.test.ts`) |

## What the owner's phone has to show

Nothing here has a phone with Google Play services. After the canary web and
runner deploys:

1. `curl https://app.canary.farcooler.com/.well-known/assetlinks.json` names
   the package and the certificate above.
2. The app installed from Play's internal testing track (not a locally built
   APK, which has another certificate) shows Google's passkey sheet and signs
   in. Play services caches the file, so allow a few minutes.
3. The app reaches a canary runner: the runner took
   `android:apk-key-hash:…` for this certificate.
4. Under Settings, Devices, the phone appears under Phones: its key is kept.
   A phone that is unlocked, or can't attest, keeps seven days instead.

If the sheet is refused, the first thing to compare is the certificate in Play
Console's app signing page with the one listed here.
