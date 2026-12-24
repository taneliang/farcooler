# ov-2148: a sign-in signature enrolls only the key it names

Finding S-1a of the Dec 24 review ([ov-1953](../ov-1953/report.md)): a verified passkey sign-in could enroll any session
key, because the signature covered the SSH login and not the key.

## The fix

One prompt still does both. The browser or app makes its next session key before it logs in, and logs in as
`user:SHA256:<the key's fingerprint, in base64url>` (`farcooler_protocol::login_name`). What an SSH client signs holds that name, and
those bytes are the passkey's challenge, so the one assertion commits to the key.

- **sshd takes the name.** OpenSSH reads what follows the first `:` as a login "style". It puts the style back into the
  data it checks the signature over, and a public key login uses it for nothing else. Checked in
  `auth2.c`, `auth2-pubkey.c` and `monitor.c` at 9.1 (the oldest version session keys work with) and 10.2.
- **No `/` in the name.** The real-sshd test found that Ubuntu's sshd refuses a login whose name has a `/`, which about
  half of all fingerprints have. The likely cause is Debian's SELinux patch, which reads `user/role`; upstream has no such
  code. So the name spells the hash in base64url, which stands for the same digest.
- **The runner checks it.** `step_up::login_proof` takes the fingerprint of the key the request asks for, and refuses a
  login that names another key, or none, with `step_up_failed`. The refusal doesn't spend the login.
- **One name for each connection.** sshd keeps the style of the first attempt, so the current session key's attempt gives
  the same name. That is why the next key is made before every login that may ask the passkey. One that isn't needed is
  dropped.
- **In the app, the native side holds the page to it.** `bridge-signers.ts` signs only a login that names the key the
  native side made.

ov-1968 ruled this route out because "the page can't extend" the SSH signed data. The user name is the part it can.

The other two ways to add a session key already sign over the key itself: the ov-1948 prompt covers the whole request,
and They Match covers a hash of it (ov-2036).

## What it doesn't stop

A malicious page can make its own key before the prompt and have the login name that. The passkey's prompt shows no key,
so asking twice wouldn't stop it either. What is gone is using a signature made for one key, or for an ordinary login, to
enroll another. The push for each new key is still the check on the page itself. The label, the key it replaces and the
notice key are not in the login's signature.

## Updating

| Client | Runner | What happens |
|---|---|---|
| New | Old | Works with one prompt: the old runner takes any user name |
| Old web page | New | The login is refused as proof, and the page asks a second time (the ov-1948 prompt) |
| Old phone app | New | **No new session key.** The app has no second prompt. Its current key works until its seven days end; then each connection asks for the passkey, until the app is updated |

**For the owner:** send out the app update (TestFlight) before, or together with, the runner update. No secret, account
or setting changes.

## Tests

| Test | Where | Shows |
|---|---|---|
| `a_login_proof_presented_with_another_key_is_refused` | crates/daemon `session_keys_tests.rs` | Another key, no key, and near-miss names are refused; the named key still enrolls |
| `a_verified_passkey_login_is_the_proof_the_runner_reads` | crates/daemon, real sshd | sshd accepts the name, and the proof is good for that key alone |
| `a_session_key_signs_in_with_no_touch_until_it_expires_or_is_removed` | crates/web, real sshd | Session key and passkey both sign in under the name on one connection |
| `a_login_name_enrolls_the_one_key_it_spells` | crates/protocol | The name's spelling, and what is refused |
| `ov-2148: the login names the key it will enroll…` | services/native `remote.test.mjs` | A page that names its own key gets no signature and no prompt |
| `ov-2148: a login that a later one overtook…` | services/native `remote.test.mjs` | Two logins at once each leave the other's new key alone |
| `names the key the signing tab will enroll…` | services/web `shared-hub.test.ts` | The shared login passes the name on |

The two app fixtures were made again with the test's own command, since the login they hold now names the key.
