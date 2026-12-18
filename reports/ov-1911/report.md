# ov-1911: iOS shows "no passkeys saved" before 1Password

## What is proven, and what is not

Proven from Carson's own files (public keys only): the fence's `~/.ssh/authorized_keys` holds **four distinct
passkeys** for this account, on five lines (the `vZHVVqjM` key has two client lines):

| fingerprint | name |
|---|---|
| `SHA256:lPwZhm4N…` | farcooler-Chrome-on-Mac-lPwZhm4N |
| `SHA256:vZHVVqjM…` | farcooler-Chrome-on-Mac-vZHVVqjM |
| `SHA256:s6rn2NC6…` | farcooler-Chrome-on-Mac-s6rn2NC6 |
| `SHA256:dEpQK5Gn…` | farcooler-Chrome-on-Mac-dEpQK5Gn |

So the runner admits more than one passkey, matching the three in 1Password plus others. The RP ID is right
(`passkey.rs`, `Channel::app_host`). `assertWith` (device.ts) sent `allowCredentials` with the one id this browser
remembered, and nothing else.

**Not proven here:** which credential id the page asked for and which one 1Password returned. That is in the
Details record of ov-1903, which only the owner's iPhone has; this run cannot read it. The cause is therefore the
lead in the ticket, stated as the best fit: iOS filters the sheet by `allowCredentials` against the ids the manager
registered with iOS. The remembered id is not among them, so iOS says "no passkeys saved". Picking 1Password by hand
skips that filter.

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
- Not added: a per-runner "last used". Runners record no sign-in time per passkey. Follow-up to file: runner records
  last sign-in per client id and `client.list` returns it.

## Test

`services/web/test/other-passkeys.test.ts`: two tests that fail without the change and pass with it (the prompt names
the admitted passkeys and not a revoked one; an answer from another passkey ends the sign-in and is adopted). The
web suite passes (63 files, 739 tests).

## Which 1Password entry to keep

The rule: tap Connect once (twice if it says "another of your passkeys"). Then open Account; the row badged
"This browser" shows a fingerprint (8 characters) and that passkey is the entry to keep: it is the one 1Password
answered with. Of the four fence fingerprints (`lPwZhm4N`, `vZHVVqjM`, `s6rn2NC6`, `dEpQK5Gn`) the owner reads
which is "This browser" in the page; I cannot name it from here, as only the iPhone's answer says. Every other row
is a stale device: Remove it (its "Seen" time shows the unused ones), then delete the other Far Cooler entries in
1Password. If 1Password shows creation dates, the entry made most recently by the last onboarding is usually it, but the page's badge decides.

## What the owner taps

1. Open the canary page on the iPhone and tap Connect. The first sheet should now list a Far Cooler passkey.
2. If the page says "Your device answered with another of your Far Cooler passkeys", tap Connect once more. That is
   the one-time switch.
3. Open Account (Settings); the "This browser" row's fingerprint is the entry to keep. Remove the other rows, then
   delete the other 1Password entries.
4. If the sheet still says "no passkeys saved", send the Details text: it names the ids.
