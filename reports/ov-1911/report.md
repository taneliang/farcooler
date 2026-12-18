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
- Not added: a per-runner "last used" in Settings. The only record of a passkey's last sign-in on a runner is sshd's
  own log, which the daemon does not read and the fence (untouched here) does not store; `client.list` has no such
  field. The table above is that record for Carson. Follow-up to file: the daemon records last sign-in per client id
  and `client.list` returns it, so Account can show it per runner.

## Test

`services/web/test/other-passkeys.test.ts`: two tests that fail without the change and pass with it (the prompt names
the admitted passkeys and not a revoked one; an answer from another passkey ends the sign-in and is adopted). The
web suite passes (63 files, 739 tests).

## Which to keep and which are stale

Judged only from the log above, and only the four **passkey** rows (the ones named `farcooler-Chrome-on-Mac-…`,
kind Browser). The app rows (iPhone app `hiz3pF96`, Pixel `MQD1Ta6+`, the Mac apps) are different keys and are not
in this list: do not remove them.

- **Keep `lPwZhm4N`.** It carries 65 of 66 passkey logins, including the last one before the report. In Account its
  row should read "This browser" on the iPhone (if the badge shows another fingerprint, stop: the page's remembered
  id is not the one in use, and send the Details text).
- **Stale: `s6rn2NC6` and `dEpQK5Gn`.** Neither has a single accepted login in the retained log. Remove those two rows.
- **Unclear: `vZHVVqjM`.** One login (Dec 15 10:01). It may be another browser's passkey that is in use; leave it
  unless you know it is not.
- **1Password entry:** 1Password does not show a fingerprint, so the entry cannot be named from here. Order in the
  fence file says `lPwZhm4N` was added first, so the oldest of the three Far Cooler entries (the Nov 27 one) is the
  likeliest match; treat that as a guess. A safe order: remove the two stale rows in Account first (no 1Password
  change), tap Connect and read which fingerprint "This browser" shows, and only then delete 1Password entries other
  than the one you tapped for that sign-in.

## What the owner taps

1. Open the canary page on the iPhone and tap Connect. The first sheet should now list a Far Cooler passkey.
2. If the page says "Your device answered with another of your Far Cooler passkeys", tap Connect once more. That is
   the one-time switch.
3. Open Account (Settings). Confirm "This browser" ends `lPwZhm4N`. Remove only the `s6rn2NC6` and `dEpQK5Gn`
   rows. Leave app rows and `vZHVVqjM` alone.
4. If the sheet still says "no passkeys saved", send the Details text: it names the ids.
