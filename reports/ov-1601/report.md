# ov-1601: sign-in alone confirms a device

The owner's model, Dec 2:

- An app or browser joins the account by signing in (WorkOS two-step sign-in, or enterprise SSO). No other approval.
- A runner admits only clients enrolled on it by its own CLI (`join`, `client enroll`).
- The relay may only remove or reduce access (ov-1588).

Before this change, the relay made every device after the first `pending` until another device certified it. The web app then refused to connect with `device_pending`. That is what the owner hit after a successful join.

Built from main (c338ed261). None of the replaced runner-approves-browser commits are reused.

## What changed

- `devices/register` writes every device as `trusted`: the first, the second, a browser after an app. `me` reports only `trusted` or `revoked`.
- Old rows that still say `pending` or `certified` count as on the account. Every reader now asks only `state != 'revoked'`. Such a row is written back as `trusted` the next time it signs in. The relay may only add migrations, not rewrite rows, so this is the only safe way to retire the old states.
- Removing a device revokes that device alone. Its signaling sessions end on every runner of the account at once (`recheckSignaling`), and every app is told. No other device depends on it any more.

## What was deleted, and why each is safe under the owner's model

| Deleted | Where | Why it's safe |
|---|---|---|
| The `pending` state for new devices, and the `device_pending` refusal and its copy ("Your account hasn't approved this browser yet…") | `devices.ts` registration; web `runner-dial.ts`, `copy.ts` | Under the owner's model, sign-in is the approval. What a device can reach is still decided by each runner's `authorized_keys` (see "What still gates a runner" below). |
| The certify step: `certifyDevice`, `certifyStatement`, `CERTIFY_NAMESPACE`, the R-52 cascade (`uncertifyVouched`), the rule that sent a certified device back to pending when its node key changed, and the phone re-key handover (`successor` moving certificates) | `devices.ts` | Certificates only decided account standing, which sign-in now decides. No runner ever checked them: the runner reads only its own `authorized_keys` (`crates/daemon/src/web_door.rs`). With no device vouching for another, there is nothing to cascade or hand over. |
| The R-75 trust reset (`trustIfNoneConfirmed`, `trust_reset`, the `device.trusted` reset audit, the "now confirmed on your account" push) | `devices.ts`, `notices.ts` | R-75 let a locked-out account confirm its next device. Every device is confirmed now, so there is nothing to reset. |
| The R-76 hold (all of `hold.ts`): the 72-hour hold, `held`/`heldUntil`/`holdConfirmations`, the `teams/devices/confirm` route, and the "team admin confirmed" push | `hold.ts` (file deleted), `teams.ts`, `index.ts`, `ceremony-reply.ts` | The hold only existed to slow down R-75's reset, and the reset is gone. The `device_hold_confirmations` table stays unread, because migrations may only add. |
| The `uncertified_device` inventory reason and its site copy | `inventory.ts`, site `runners.ts` | No device is uncertified any more. |
| The site's device-state copy ("Not confirmed yet. Scan its code…", "Confirmed when it signed in, since none…", the hold sentences) | site `runners.ts` | Nothing left to describe. A live device's row just shows its key words and the date it was added. |
| The Account sheet's "Waiting to be confirmed" badge, the overview's `confirmed` field, and the "no confirmed browser" wording | `account-web.ts`, `crates/client/src/account_view.rs` | Every listed device is on the account. The "keep one browser" rule now counts any browser. |
| The "or approve this browser from a device that opens it" clause in the `key_rejected` copy | web `copy.ts` | There is no approve step. Add Runner plus the runner's own command is the way in. |
| Tests: `trust-hold.test.ts` (deleted); the R-75 blocks in `device-trust.test.ts`; the same-account ceremony block (file renamed to `device-notices.test.ts`); certify, R-52 and handover tests in `directory`, `device-rekey`, `device-registration` and `passkey-registration` | `services/relay/test` | Each one tested a deleted mechanism. They're replaced by tests of the new rule, listed below. |

`devices/certify` is kept as a compatibility answer only. It writes nothing and checks no signature. It answers 409 `{state: 'trusted'}` for a device on the account, 409 `{state: 'revoked'}` for a removed one, and 404 for one the caller's account doesn't hold. Native builds from before ov-1601 still call it, the phone's Make a New Key included. They read that 409 as "already confirmed" and carry on. Without it, their re-key flow would get stuck asking for a scan. `devices/revoke` still accepts a `successor` for the same reason, and ignores it.

## What still gates a runner

- **Runner door** (`crates/rtc/src/door.rs`, via `crates/daemon/src/web_door.rs`): it answers an offer only when one of the device's fingerprints is on an `authorized_keys` line of its own, read fresh every time. New test: `a_device_confirmed_by_sign_in_alone_is_refused_until_this_runner_enrolls_it` (`crates/rtc/tests/a_forged_relay_message.rs`). The owner's new browser, relayed honestly with its real key, gets `end not_enrolled` and nothing binds. Once the runner's enrollment holds that key, the same offer gets past the door. The existing `web_door.rs` tests show the same against a real `authorized_keys` file.
- **Relay pre-check** (`signal.ts`): before anything reaches the runner, the device must be on the account and not revoked, one of its keys must be in the runner's last reported inventory, and the caller must be on the runner's team. A device on the account whose key isn't on that runner is refused with the same 404 (existing tests, unchanged).

## Removal still cuts everywhere, at once

These tests still pass:

- `signal.test.ts`: a revoked device or removed member is cut off mid-session and refused on poll, including when the relay was never told. That one used to demote the device to pending; it now revokes it directly in the database.
- `account-web.test.ts`: removal and sign-out-everywhere still work.
- `daemon` `web_door`: revoking a line reaches the next check.

New relay tests:

- Removing one device leaves the account's other devices on it.
- A revoke that lands while the device is signing in again is never undone. The write is guarded on `state != 'revoked'`, and a race test proves the race actually happened.
- A passkey that was removed is refused by step-up (`unconfirmed`).
- A removed key can never register again.

## Security notes for review

- **Step-up** (`account-web.ts` `stepUp`) now accepts a passkey from any device on the account. A stolen WorkOS session can register its own passkey and then pass step-up, which before needed a device certified by another one. This is the owner's model as stated. Everything step-up gates only takes access away: removing a device, install, runner or pairing, and signing out everywhere.
- **Teammate reply authority** (`ceremony-reply.ts`) lists every device of the poster that isn't revoked. A stolen poster session could sign a reply. The browser still checks every runner attestation against runner keys, which a session can't forge.
- **`teams/members` `keys`** (behind `DEVICE_KEYS_ENFORCED`, off everywhere; I didn't change the flag) would now list every device of a member that isn't revoked.

## Left in place: native code under the web-first freeze

The relay never produces these states or answers any more, so none of this code can be reached from a current relay:

- AgentKit `DeviceCertification.swift`, `DeviceHold.swift`, the `PhoneRekey` certify call, and the pending/hold/reset copy in `AccountDeviceKeys.swift` and `DeviceNotice.swift`.
- The Mac `CeremonyStore` certify ceremony.
- `crates/client` `device_keys::certificate*` and its FFI.
- `crates/ceremony` `teammate.rs` `held` parsing.
- `scripts/device-keys-readiness.py`'s `certify` and `hold` adoption gates.

Deleting them is native work, which the web-first pivot paused. A follow-up ticket can remove them in one pass.

## Checks run

- `services/relay`: `tsc --noEmit`; `npm test` gives 841 + 44 (signal) passed.
- `services/web`: `tsc` for both configs; `vitest run` gives 373 passed.
- `services/site`: `tsc`; `vitest run` gives 339 passed.
- `cargo test -p farcooler-client --lib account_view` passed, with the fixture regenerated.
- `cargo test -p farcooler-rtc --test a_forged_relay_message`: 3 passed, the new runner test included.
- `scripts/copy-lint.py`, `scripts/file-size-budget.py`, `scripts/device-keys-readiness.py --self-test` all pass.
