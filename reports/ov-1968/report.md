# ov-1968: an expired session key is replaced with one touch again

Main CI at 4ffc23f8e failed "Web workday walks / Walk approving and removing a device":
`a key the runner says expired cost 2 touches` (services/web/test/browser/join-walk.mjs). ov-1948 made
`client.enroll_session` need the passkey's user-verified signature over the request and a challenge
the connection asked for. That challenge exists only after the login, so a browser whose key had
expired or been revoked paid one prompt to sign in and a second to enroll the next key.

## The fix

The ticket offered two routes. I took the sign-in assertion's UV. The other route, one assertion
whose challenge binds the enrollment, isn't open: an SSH login's WebAuthn challenge is the SSH
signed data (session id, user, key), which the page can't extend.

- The page asks the sign-in prompt to verify the person (`userVerification: 'preferred'`) and sends
  that assertion with the enrollment as its signature: step-up alg `webauthn-login-es256`
  (services/web `session-key.ts`, crates/web `Runner::enroll_session_key`).
- The runner takes it only for `client.enroll_session` (crates/daemon `step_up::admit_passkey_login`).
  It must be signed by the passkey on the device's own line, with UP and UV set, from this build's
  origin in a top-level page. It must sign an SSH userauth request for that same passkey key, on a
  connection the passkey made and not a session key's. Each login is spent once, by its SSH
  session id (`Store::spend_login_proof`, in `meta`, so a restart forgets none).
- When the sign-in verified nobody (an authenticator that can't), or the runner refuses the proof
  (a runner from before this change), the ov-1948 prompt over the request still enrolls the key.
  That costs two prompts, as before.

ov-1948's step-up is not weakened where its test looks: a page with no verified prompt adds no key,
and `a_silent_page_adds_no_session_key` passes unchanged. The `admit_passkey_login` doc comment
records the trade. The runner can't see which session sshd let this connection in on, so a
verified login the page never presented could be presented later, once, on a connection the
passkey made. The page presents each verified sign-in as it makes it.

Cost: every passkey sign-in to a runner now prefers verification. A security key with a PIN asks
for the PIN on those sign-ins, which come about once a week per runner that takes session keys.
ov-1948 already asked for verification that often. A platform passkey verifies anyway.

## Why the landing gate passed ov-1948, and what catches this now

The landing gate (`scripts/landing-gate`, `lane-gate.py --landing`) runs no browser walks. That was
the owner's ruling of Dec 14 (ov-1856, docs/landing-check.md): "Move the Rust suite and the walks to
CI after landing." With the walks, a check took a median of 2,060 s instead of 1,089 s. They also
need the Linux x86 wasm toolchain and Chromium that the web job downloads, plus an sshd and tmux.
`crates/web`, which is its own workspace, is in no crate the gate selects, so its tests are left to
CI too. Putting `web-workday` back into the landing gate would undo that ruling, so it stays in CI.

For ov-1948 the gate ran the daemon's changed-area tests and the vitest files related to
`session-key.ts`. Both passed, because neither counted prompts. The vitest fake had been rewritten
to need the second prompt.

Three cheaper checks now catch it, and the landing gate runs each one when the change reaches it:

| Check | Where | Runs in the landing gate when | Fails on |
| --- | --- | --- | --- |
| `costs one passkey prompt in all, the sign-in, when that verified the person (ov-1968)` | services/web/test/session-key.test.ts | `session-key.ts` or what imports it changes (web vitest, related files) | every prompt counted the way the walk counts touches (sign-in, expiry in the browser, refusal by the runner): more than one per key. Verified failing on the pre-fix `session-key.ts` |
| `a_verified_login_enrolls_the_next_key_with_no_second_prompt` | crates/daemon/src/enrollment/session_keys_tests.rs | farcooler-daemon's step-up or session-key code changes | the runner refusing a verified login as the key's signature, or taking a touch-only, foreign, spent or non-login one |
| `a_verified_passkey_login_is_the_proof_the_runner_reads` | crates/daemon/tests/it/a_real_sshd_admits_a_passkey.rs | the daemon's integration tests are selected | the runner reading a different signed-data format from the one russh signs and a real sshd accepts. It caught this branch's own first attempt, which expected the signature's algorithm name where the key type goes; that attempt still cost 2 touches in the walk |

What only CI still proves is the wasm glue in `crates/web` (`wire.rs`, `js.rs`) and the walk end to end.

## Test proof

Run on this branch, at b0afa2221 plus the follow-up commit (no code change in between):

- `walk-device.mjs runner` (the failing CI step, canary bundle built from this branch): passed in
  39 s. "an expired session key cost one touch, which renewed it"; "a revoked one was refused: its
  browser paid one touch, then none".
- `walk-join.mjs runner`: passed.
- `cargo nextest run -p farcooler-daemon -p farcooler-store`, filtered to the step-up, session-key,
  login-proof and real-sshd passkey tests: 72 passed.
- `cargo test --manifest-path crates/web/Cargo.toml`: all passed.
- `npm test` in services/web: 763 and 76 passed. `tsc --noEmit` is clean.
- `cargo clippy -p farcooler-daemon -p farcooler-store -p farcooler-client --all-targets -D warnings`:
  clean. file-size-budget and doc-comment-check: ok.
