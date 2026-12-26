# ov-2167 design: a phone keeps its own key

Written before the code. The security review is in [review.md](review.md); what it changed is marked **(review)**.

## Today

A phone signs in with its passkey, and on that connection enrolls a P-256 key made in the Secure Enclave or the Android
Keystore (`client.enroll_session`, ov-1899). The runner writes a line with sshd's `expiry-time` seven days on. A
browser's WebCrypto key gets the same line, and the runner can't tell the two apart: the algorithm, the request and the
label are the same, and the label is whatever the client says.

The seven days answer a browser's risk: its key is a file, and a copied file works anywhere. A key in a phone's secure
hardware can't be copied off it, so the end buys little there and costs a prompt a week for each runner.

## The change in one paragraph

Enrolling doesn't change: the same passkey signature, by the same rules, writes the same seven-day line. A new call,
`client.keep_session`, then takes away the end of **one line that is already enrolled**, when the caller proves that the
line's own key is in a phone's secure hardware. No new way to add a key exists, and who may enroll is untouched. A phone
that can't prove it, and every browser, keeps the seven-day line it has.

**After ov-2144**, which landed later: a session key nobody used for three days ends too. That is the same browser's risk, so
a kept key never goes idle, and every other key does. A key that has gone idle has ended and can't be kept, even while its
line is still there: the phone asks for its passkey once, and the new key is kept.

## What proves it

The runner checks an attestation against Apple's or Google's root, pinned in the build. A browser can get neither.

**iPhone: App Attest.** The Secure Enclave gives no attestation of a CryptoKit key, so the proof has two steps:

1. Apple signs that a real iPhone or iPad runs *our app* (`<team>.<bundle id>`, production environment) and that this
   app instance asked for exactly these 32 bytes to be attested.
2. The 32 bytes are `SHA-256("farcooler-phone-key-v1\0" || the key's 65-byte point || the phone's id)`, and the app's
   **native** code makes them from the Secure Enclave key it opened by name and the id it keeps. JavaScript and the
   hidden page pass a name, never bytes. No other native code may call App Attest; a test holds that. **(review S2)**

So Apple vouches for the app, and the app vouches for the key. *What is trusted instead of hardware proof:* our signed
binary's native module, and iOS keeping other code out of it. A jailbroken iPhone can break that.

The runner checks everything Apple's page asks of a server **(review S1)**: the format is `apple-appattest`; the chain
ends at the pinned App Attest root, every certificate valid now; `SHA-256(authData || SHA-256 above)` is the value in the
leaf's `1.2.840.113635.100.8.2`; `SHA-256` of the leaf's point is the credential id; the app id hash is one of this
channel's apps (`services/web/src/apple-apps.json`, the list that decides whose passkeys count); the counter is 0; the
environment is production. A Mac's attestation is refused: it has an access rule (`…100.8.6`) and, unlike a new iPhone's, doesn't name
`iphoneos` in `…100.8.7`. If Apple says how the app was distributed, it
must be TestFlight or the App Store. Older iOS doesn't say, and that is taken: the gap is a development build signed by
our own team, and whoever holds that certificate could ship an app anyway.

**Android: Key Attestation.** The Keystore signs a certificate for the SSH key itself. The runner requires:

- a chain, each certificate signed by the next, ending at one of Google's two current roots by public key (RSA, and the
  P-384 one that replaced it in 2026);
- every certificate but the leaf and the root valid now. **(review S3)** Google lets a server take expired
  factory-installed ones. We don't: the phone it shuts out keeps its seven days, as it has now;
- the certificate's key is the line's key;
- the key description from the certificate **nearest the root** that has one, and only the leaf may be that certificate.
  Otherwise a phone's own signing key could sign a made-up certificate below its real one;
- TEE or StrongBox for both the key and the attestation; made there (`origin` generated, never imported); P-256, signing
  only. All read from the hardware's own list, never the software's;
- a locked bootloader and a verified boot;
- exactly one package and one signing certificate, both in `proto/android-apps.json`, the list that already decides which Android
  builds' passkeys count. It is empty today, so no Android phone is kept until the owner's release certificate is in it;
- no certificate in Google's list of revoked or suspended ones, kept for as long as its `Cache-Control` says and at most a
  day. With no fresh copy and no answer, the proof is refused.

The phone's id is in the attestation challenge, set when the key is made. A key made by an older app has none, so it
keeps its seven days and the next one is kept.

**Left out on purpose: a one-time challenge.** The proof is about a key, and stays true. Replaying it proves the same key again, and the
caller must already have that key's line.

## Who may call it

- Only a device's connection, for a session key line of **its own device id**. A connection a session key signed in may
  keep only that key; one the passkey signed in, any of the device's.
  (Any, because the proof names the key: a caller can keep only one it has a proof for.)
- The cheap checks come first, then the proof, then Google's list, all **before** the fence lock. Under the lock the
  line is looked at again: still there, live, unedited, its passkey's line still there, the caller not revoked and its
  access unchanged. If it has gone the answer is "not found", so a revoke during a check wins. **(review S8)**
- **Limits (review S9):** 32 KB of proof, 8 certificates, nesting 8 deep, two proofs checked at once on a runner, and 10
  seconds and 4 MB for Google's list. No address in a certificate is ever fetched.
- **No passkey prompt.** The person approved this key when it was enrolled. This lets a phone already set up move over
  at its next connection with no prompt.

## The line

`restrict,command="DAEMON --stdio --client ID --scope SCOPE --session-key FINGERPRINT --held ios:SINCE:PHONE" ecdsa-sha2-nistp256 …`

- `--held` says which proof, when it was kept, and the phone's id (below). Read back byte for byte, as every line is.
- A seven-day line whose `expiry-time` somebody took out by hand has no `--held`, and still admits nobody.
- **A runner put back to an older build refuses it**: that build sees `--session-key` with no expiry it wrote, and serves
  nobody. The phone asks for its passkey once and gets a seven-day key.
- It shares its passkey's device id, so removing the device takes it, and lowering the device lowers it.

- **A session key is served at no more than its passkey line's scope (review S4).** A build that can't read `--held` would
  lower the device and leave this line as it was. The end used to clean that up.

**The phone's id (review B1)** is 16 bytes the app's native code makes from a random secret, kept on this device only, and
the account. It is **inside the proof**, so a real phone can't claim another's. It says which of a device's keys are the
same phone: Devices shows one row and one Revoke for a phone on several runners, and a phone that was reinstalled or
signed in again replaces its own dead line. A row says how many keys it holds on a runner if that isn't one. Only a
jailbroken phone could claim another's id, and what it did would still send a notice.

At most 16 kept keys a device, counted apart from its 16 ending ones. The seventeenth keeps its seven days. A kept key never
makes room for a new one. **(review S7)**

**Older clients (review S6)** get a separate `held_by`, and an `expires_at` a hundred years on, so an old page says "expires
in 36,500 days" and not "in less than a minute", and an old app doesn't throw the key away.

## Ending it

| How | What happens |
|---|---|
| Revoke in Devices, or `farcooler client revoke-key` | The line goes and its connections close, on every runner connected now. The sheet names the ones that weren't |
| Remove the device | Every key under it goes, as today |
| Sign out of the app | The runner in use is asked to take the line out, for three seconds at most. Then the key is deleted from the Secure Enclave or Keystore. On other runners the line stays with no key behind it, until revoked or replaced |

## What the owner is told

Every new key sends a notice, as today. Its words say "7-day key", which would be wrong for a phone a second later. They
become true either way: a new key can open the runner, and a phone's lasts until it is revoked. Keeping a key sends the
same kind of notice, at most one a minute for a key, so a phone moving over says so and a phone being set up says it
once. It is a kind the relay already knows, so the relay needn't change first. **(review S5)**

## What an attacker with a stolen passkey session gains

"A stolen passkey session" is one verified passkey signature, or a connection the passkey signed in.

| They have | Before | After |
|---|---|---|
| A browser, or any program | A key for seven days, with a notice | The same, unless they also have a jailbroken iPhone: Apple doesn't say whose iPhone it was, so one serves any number of thefts |
| Script in our own app (its hidden page, or a signed update) | Logins signed while it runs, for up to seven days a prompt | Logins signed while it runs, until revoked. It can't take the key out, or have one of its own kept |
| Their own real iPhone with our app, signed in with the passkey | Seven days, with a notice | Until revoked, with a notice, in Devices |
| A jailbroken iPhone running our app | Seven days | Until revoked, and the key could then be a copyable one |
| A leaked Android attestation key Google hasn't revoked | Seven days | The same as the jailbroken iPhone, once an Android build is listed |
| The runner's `control` scope for a minute | A shell, so any line they like in `authorized_keys` | The same |

Three more things the end used to clean up, and nothing does now:

- A runner that is offline when a phone is revoked keeps its line. Devices names it, and it must be revoked there later.
- An attestation key that Google or Apple revokes later doesn't undo a key already kept.
- `--held` is a label. Somebody with `control` can write one by hand and Devices will call it a phone.

The last row bounds the rest: only for a `read` device was seven days ever a firm end. What replaces the end is the
notice, the row in Devices, and one tap to revoke.

A lost phone is the other cost. Its key signs only while the phone is unlocked. Whoever has it unlocked has the runner until someone
revokes it, and goes on getting its notices, where they had it for up to seven days. The passkey on it still needs a face, a finger or the passcode.

## The app

- After enrolling, and after each connection by a key that still ends, the app asks the platform for the proof and calls
  `client.keep_session`. It never delays or fails a connection. If it fails, the key keeps its end, and the app tries
  again at a connection at least six hours later.
- A kept key has no end in the app's notes, so the renewal offer and the day-before reminder go away.
- Android keys already have a chain, since the app always asked for one. An iPhone makes its proof on the spot, over
  Apple's network.

## Not changed

The pinned host key; who may enroll, by which signature; a browser's key; a phone with no secure hardware, which keeps
no key; the runners' OpenSSH 9.1 floor for session keys. "Older build" above means one
that knows session keys (ov-1899); one from before that would serve such a line without knowing what it is.
