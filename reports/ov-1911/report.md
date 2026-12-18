# ov-1911: iOS shows "no passkeys saved" before 1Password

## Cause, from Carson's sshd log (`/var/log/auth.log*`, Oct 24 to Dec 17)

Every passkey login to the fence is an `Accepted publickey ... ECDSA-SK SHA256:<fingerprint>` line. Those are the
keys that actually answered, whatever the page asked for:

| fingerprint (fence name) | accepted logins | first | last |
|---|---|---|---|
| `lPwZhm4N` (farcooler-Chrome-on-Mac-lPwZhm4N) | 65 | Dec 6 | Dec 17 16:22 |
| `vZHVVqjM` (farcooler-Chrome-on-Mac-vZHVVqjM, two lines) | 1 | Dec 15 10:01 | Dec 15 10:01 |
| `s6rn2NC6` (farcooler-Chrome-on-Mac-s6rn2NC6) | 0 | | |
| `dEpQK5Gn` (farcooler-Chrome-on-Mac-dEpQK5Gn) | 0 | | |

The owner's report was Dec 17 13:36. The logins either side of it are `lPwZhm4N` at 13:12:10 and 13:35:28 (one
minute before), then 15:06 and 16:22. The log cannot say which device made each login (all come from the relay on
127.0.0.1), so "the iPhone answered with `lPwZhm4N`" is the best fit, not a proof: it holds if the 13:35 login was
the iPhone's hand-picked 1Password sign-in.

What that says about the earlier stated cause: the old `assertWith` sent the one remembered id, and the runner
checked the answer against that remembered key's line. A login that succeeded therefore means the passkey that
answered *was* the remembered one. 1Password did not "answer with another passkey". The remembered credential is the
right one for the runner; iOS's first sheet did not list it. So the cause is on iOS's side of the match: the id
`lPwZhm4N` is not in the credential identity store 1Password fills for the iPhone (1Password registered its other
entries, or none of them), so iOS filters it out against `allowCredentials` and says "no passkeys saved"; picking
1Password by hand bypasses that filter. This is inferred from the log plus the code. The page cannot read iOS's
store, and nothing in Carson's files shows it.

So naming the other admitted ids (below) only helps if one of the other 1Password entries *is* in iOS's store. If
none is, the first sheet will still say "no passkeys saved" and the real fix is on the phone: make the iPhone's own
entry for `lPwZhm4N` get registered (open 1Password on the phone, let it finish syncing, then Settings > Passwords >
Password Options, turn 1Password off and on as the AutoFill provider so it re-registers its identities), or add the
iPhone as a new device in Account, which creates a passkey on the phone itself and registers it at creation.

### What the evidence is, and is not

- **Credential id the page asks for:** the one this browser remembers. The page's Details record (ov-1903) prints it,
  but no Details text from the owner's iPhone is in the ticket or on Carson, so I cannot quote it. The fence names it
  by key fingerprint instead: a login by the remembered id is `lPwZhm4N` (the only key with logins on Dec 17).
- **What 1Password returns when picked by hand:** the sshd line at 13:35, `lPwZhm4N`, the same key. 1Password's own
  entry ids are not readable from here (1Password shows no ids), so "which of the three entries" cannot be named.
- **Keys Carson's fence lists:** four passkey lines, in the table above.
- Still an inference, not a measurement: that the iPhone's identity store lacks `lPwZhm4N`. The Details text
  step 4 of the taps is how the owner settles it.

## The change

- `src/client/other-passkeys.ts` (new): the prompt now names every passkey the account's runners admit that the page
  can name, with this browser's own first. They come from the account's pin statements (credential id and public
  key), and only where that public key is on the account's device list and not revoked, which is what the fence is
  written from. Who may log in is unchanged, and `crates/fence` is untouched.
- If another of those passkeys answers, the SSH key was already offered as the old one, so that sign-in ends with
  `passkey_switched` ("Connect again"). This browser adopts the passkey that answered and keeps the old one named.
  The next Connect is one touch with the same security, and the first sheet then shows a passkey iOS has.
- `joinRunner` read the passkey once per page; it now reads it at each sign-in, so Reconnect uses the adopted one.
- A relay-named key is never adopted on its word: when another passkey answers, its signature over this page's own
  challenge is verified against the key the pin names (`verifyAssertion`), else the sign-in fails as before. A test
  has the relay pair a real credential id with a key it holds; it is refused.
- Settings, Account: each passkey device row now ends with the first 8 characters of its key fingerprint, beside
  "Seen N ago" (the relay's last use). These are the same 8 characters in the fence's names
  (`farcooler-Chrome-on-Mac-lPwZhm4N`).
- Devices sheet: lists every connected runner's devices, each once with the runners that admit it.
- **Aimed at the stated cause (iOS's store lacks the remembered id):** a prompt that is refused (on iOS, backing out
  of "no passkeys saved") makes the next one name no ids (`alsoAllowed.open`). With no list, iOS shows every Far Cooler
  passkey its managers registered, including 1Password's entries that iOS does know, not only the ids the page
  remembers. Whatever answers must be one the account admits and is verified against the key the pin names, else the
  sign-in fails; it is then adopted as above. It asks once: the prompt after it names the ids again. Same touch, same
  runner security: the runner still checks the signature against the key offered, and who may log in is unchanged.
  If iOS's store holds none of the admitted passkeys, no page change can surface one; the phone steps below do.
- **Last sign-in per runner (daemon, not the fence):** the daemon notes a device's connection as it is accepted
  (`client_last_used.rs`, one JSON file in the runner root, at most one write a minute per device) and `client.list`
  returns it as `last_used_at` (proto field 11). The Devices sheet shows it under each device, for each runner that
  admits it: "Last signed in 3 hours ago" or "No sign-in noted yet". A runner notes it only from the day it runs this
  build, so "none noted" on a runner that has not been restarted on it is not "never". Account's relay "Seen N ago"
  is unchanged.

## Test

`services/web/test/other-passkeys.test.ts` (5 tests; the three before plus: after a refused prompt the next names no
ids, an answer from another admitted passkey switches, and the prompt after names the ids again; an open prompt
answered by a passkey the account does not admit is refused). Rust: `client_last_used` (noted once a minute, read
back), `a_device_says_when_it_last_signed_in_on_a_runner`, and `lastUsedAt` in the `client.list` JSON.

## Which to keep and which are stale

Keep the passkey this browser ends up using, not a fixed one: after the switch flow the page adopts whichever passkey
the iPhone answers with, and Account's "This browser" row shows its fingerprint. Removing the row that says "This
browser" would remove the passkey just adopted, so the steps below remove only rows that are not it.

From the log (only the four **passkey** rows, `farcooler-Chrome-on-Mac-…`; the app rows are different keys, leave
them): `lPwZhm4N` carries 65 of 66 logins and is the likely one to keep; `s6rn2NC6` and `dEpQK5Gn` have no accepted
login; `vZHVVqjM` has one (Dec 15) and may be another browser's, so leave it unless you know.

- If "This browser" ends `lPwZhm4N`: remove `s6rn2NC6` and `dEpQK5Gn`.
- If it ends `s6rn2NC6` or `dEpQK5Gn` (the iPhone answered with one of those, so it is the one iOS holds): keep that
  one and `lPwZhm4N`, remove the other of the two. Do not remove the row marked "This browser".
- 1Password does not show a fingerprint, so a 1Password entry cannot be named from here. Remove 1Password entries
  only after the first sheet lists a passkey and the sign-in works, and keep the one you just used.

## What is and is not delivered

Acceptance 2 is **not met as written** for the first sheet. The page cannot read iOS's credential store, so on an
iPhone whose store lacks every admitted id the first Connect still shows "no passkeys saved". What changed: the
prompt names every admitted id (so it lists a passkey whenever iOS holds any of them), and after a refusal the person
made (a tap, or a wait of a second or more) the next prompt names no ids and lists everything iOS holds. A refusal no
one made (instant, with no tap, such as an automatic reconnect) leaves the next prompt naming the ids, so one touch is
kept elsewhere. On the owner's phone the first Connect may therefore still need the back-out-and-Connect-again below.

## What the owner taps

1. Open the canary page on the iPhone and tap Connect. If the sheet says "no passkeys saved", back out of it (don't
   pick 1Password), then tap Connect again: this prompt names no ids and lists every Far Cooler passkey iOS has.
2. If the page says "Your device answered with another of your Far Cooler passkeys", tap Connect once more. That is
   the one-time switch; from then on the first sheet names that passkey.
3. Open Settings > Account and read "This browser" (the fingerprint). Then open Devices: each device shows its last
   sign-in per runner. Remove only rows with "No sign-in noted yet" or an old date that are not "This browser", by the
   rules above.
4. If the second prompt also says "no passkeys saved", iOS's store has none of them. On the phone: open 1Password and
   let it sync, then Settings > Passwords > Password Options, turn 1Password off and on as the AutoFill provider.
   Then tap Connect again. The Details text names the ids the page asked for; send it if this still fails.
