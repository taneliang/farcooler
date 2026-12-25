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

## What proves it

The runner checks an attestation against Apple's or Google's root, pinned in the build. A browser can get neither.

**iPhone: App Attest.** The Secure Enclave gives no attestation of a CryptoKit key, so the proof has two steps:

1. Apple signs that a real iPhone or iPad runs *our app* (`<team>.<bundle id>`, production environment) and that this
   app instance asked for exactly these 32 bytes to be attested.
2. The 32 bytes are `SHA-256("farcooler-phone-key-v1\0" || the key's 65-byte point)`, and the app's **native** code makes
   them from the Secure Enclave key it opened by name. JavaScript and the hidden page pass a name, never bytes.

So Apple vouches for the app, and the app vouches for the key. *What is trusted instead of hardware proof:* our signed
binary's native module, and iOS keeping other code out of it. A jailbroken iPhone can break that.

**Android: Key Attestation.** The Keystore signs a certificate for the SSH key itself. The runner requires:

- a chain, each certificate signed by the next, ending at a pinned Google root's public key;
- the certificate's key is the line's key;
- the key description from the certificate **nearest the root** that has one, and only the leaf may be that certificate.
  Otherwise a phone's own signing key could sign a made-up certificate below its real one;
- TEE or StrongBox for both the key and the attestation; made there (`origin` generated, never imported); signing only;
- a locked bootloader and a verified boot;
- the app's package and signing certificate in `proto/android-apps.json`, the list that already decides which Android
  builds' passkeys count. It is empty today, so no Android phone is kept until the owner's release certificate is in it;
- no certificate in Google's published list of revoked ones, asked for at that moment. No answer means no.

**Not needed: a challenge.** The proof is about a key, and stays true. Replaying it proves the same key again, and the
caller must already have that key's line.

## Who may call it

- Only a device's connection, for a session key line of **its own device id**. A connection a session key signed in may
  keep only that key; one the passkey signed in, any of the device's.
- The line must be live: not expired, not edited, its passkey's line still there. All of it is decided under the fence
  lock, with the same revoked and access rechecks as an enrollment.
- **No passkey prompt.** The person approved this key when it was enrolled. This lets a phone already set up move over
  at its next connection with no prompt.

## The line

`restrict,command="DAEMON --stdio --client ID --scope SCOPE --session-key FINGERPRINT --held ios:SINCE:PHONE" ecdsa-sha2-nistp256 …`

- `--held` says which proof, when it was kept, and the phone's id (below). Read back byte for byte, as every line is.
- A seven-day line whose `expiry-time` somebody took out by hand has no `--held`, and still admits nobody.
- **A runner put back to an older build refuses it**: that build sees `--session-key` with no expiry it wrote, and serves
  nobody. The phone asks for its passkey once and gets a seven-day key.
- It shares its passkey's device id, so removing the device takes it, and lowering the device lowers it.

**The phone's id** is 16 random bytes the app keeps in the Keychain or Keystore, one for each account. It says which of a
device's keys are the same phone, so Devices can show one row and one Revoke for a phone on several runners, and a phone
that was reinstalled or signed in again replaces its own dead line. It proves nothing and is trusted for nothing else.

At most 16 kept keys a device. Past that the key keeps its seven days. A kept key never makes room for a new one.

## Ending it

| How | What happens |
|---|---|
| Revoke in Devices, or `farcooler client revoke-session` | The line goes and its connections close, on every runner connected now. The sheet names the ones that weren't |
| Remove the device | Every key under it goes, as today |
| Sign out of the app | The key is deleted from the Secure Enclave or Keystore first. Then the runner in use is asked to take the line out. On other runners the line stays with no key behind it, until revoked or replaced |

## What the owner is told

Every new key sends a notice, as today. Its words say "7-day key", which would be wrong for a phone a second later, so
they become "a key". Keeping a key more than a minute after it was enrolled sends its own notice: "A phone's key to
*runner* now lasts until you revoke it".

## What an attacker with a stolen passkey session gains

"A stolen passkey session" is one verified passkey signature, or a connection the passkey signed in.

| They have | Before | After |
|---|---|---|
| A browser, or any program | A key for seven days, with a notice | The same. They have no attestation |
| Their own real iPhone with our app, signed in with the passkey | Seven days, with a notice | Until revoked, with a notice, in Devices |
| A jailbroken iPhone running our app | Seven days | Until revoked, and the key could then be a copyable one |
| A leaked Android attestation key Google hasn't revoked | Seven days | The same as the jailbroken iPhone, once an Android build is listed |
| The runner's `control` scope for a minute | A shell, so any line they like in `authorized_keys` | The same |

The last row bounds the rest: only for a `read` device was seven days ever a firm end. What replaces the end is the
notice, the row in Devices, and one tap to revoke.

A lost phone is the other cost. Its key signs only while the phone is unlocked. Whoever has it unlocked has the runner until someone
revokes it, where they had it for up to seven days. The passkey on it still needs a face, a finger or the passcode.

## The app

- After enrolling, and after each connection by a key that still ends, the app asks the platform for the proof and calls
  `client.keep_session`. It never delays or fails a connection. If it fails, the key keeps its end, and the app tries
  again at a connection at least six hours later.
- A kept key has no end in the app's notes, so the renewal offer and the day-before reminder go away.
- Android keys already have a chain, since the app always asked for one. An iPhone makes its proof on the spot, over
  Apple's network.

## Not changed

The pinned host key; who may enroll, by which signature; a browser's key; a phone with no secure hardware, which keeps
no key; the runners' OpenSSH 9.1 floor for session keys.
