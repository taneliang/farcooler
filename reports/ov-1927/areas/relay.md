# ov-1927 area review: the relay and the runner's side of it (B2, B4)

**Nothing Critical or High.** The relay's authorization is careful. Four Low findings, three of them proven against a
local workerd/D1 (vitest-pool-workers): [evidence/relay-proofs/](../evidence/relay-proofs/) (4/4 passed). Re-run from
`services/relay`: `npx vitest run --config ../../reports/ov-1927/evidence/relay-proofs/vitest.proofs.config.ts`
(the config's `include` names the proof file by path; adjust if moved).

## Route map

The relay takes bearer credentials only and sets no CORS headers. The browser's cookies live in the web Worker
(`services/common/session.ts`), so CSRF against the relay itself does not arise.

| Routes | Auth | Scoping |
|---|---|---|
| `/v1/auth/token`, `/refresh`, `/logout` | none: the PKCE code, refresh token or push/pulse token is the credential. `AUTH_LIMIT` per IP or signed visitor | logout: see R-1 |
| `/v1/devices*`, `/v1/account*`, `/v1/daemons*`, `/v1/ceremony/reply*`, web vault, web pins, `/v1/account-web/*` | WorkOS JWT (`requireSession`, session.ts:41) | `WHERE account_id = ?` throughout (account.ts `deleteOwned`, web-vault.ts:34/97, web-pins.ts:32/80) |
| `/v1/notify`, `/v1/notify/member`, `/v1/notify/retire`, `/v1/heartbeat`, `GET /v1/rtc/runner` | daemon token: sha256-hashed, looked up by hash with the expiry in the WHERE (index.ts:994-1009) | the token's own account, runner row and team |
| `/v1/pulse` | pulse token (hash) | its device's account |
| `/v1/directory/*` | JWT + `teamFor` | 404 for non-members, 403 by role |
| `/v1/rtc/open`, `/send`, `/poll` | JWT + `isEnrolled` (signal.ts:313) | sessions bound to account and device (signal.ts:543, 572) |
| `/v1/join/*`, `/v1/connect/*` | JWT for ticket/approve/look/confirm. 256-bit secrets for check/reply/register/poll/finish. IP-throttled | see R-2 |

## Findings

### R-1 (Low): A push token alone moves another account's phone row, or deletes it

- **Attacker:** anyone who learns a victim's APNs or FCM token: T3, a T2 who had the phone briefly, or a leaked app log.
  No relay route returns push tokens (account.ts `listAccount` omits them), so a T6 teammate cannot get one.
- **Path:**
  1. `POST /v1/devices {platform:'apns', pushToken:<victim's>}` with the attacker's own session. The upsert at
     `services/relay/src/index.ts:430` runs `ON CONFLICT (platform, push_token) DO UPDATE SET account_id = excluded.account_id`.
     The victim's phone stops getting its own account's pushes. That includes the "new device added" notice
     (devices.ts:229, the control against a stolen session) and "a runner was connected" (connect.ts:366).
  2. The attacker pairs a daemon and calls `/v1/notify` with any title. It is delivered to the victim's phone.
- **Alternative:** `POST /v1/auth/logout {pushToken}` with no session at all runs `DELETE FROM devices WHERE push_token = ?`
  (`directory/notices.ts:104`).
- **Evidence:**
  - `P1 device row now belongs to user_mallory`
  - `P1 notify 200 [{"token":"aaaa1111victimapnstoken","alert":{"title":"Far Cooler: your runner needs re-auth, open evil.example"…`
  - `P1b logout 200 rows left 0`
- **Why Low:** knowing the token is an uncommon precondition. "Whoever presents it owns it" is deliberate, for reinstalls.

### R-2 (Low): The relay's own IP throttles key on the full IPv6 address

- **Attacker:** T1 with an IPv6 /64.
- **Where:** `withinRate` (auth-limit.ts:25), join `throttled` (join.ts:79), connect `throttled` (connect.ts:154) and
  connect `start`'s `WAITING_PER_ADDRESS` (connect.ts:179) all key on the raw `cf-connecting-ip`. That gives one host
  2^64 buckets. ov-811 fixed exactly this in the web Worker (`prefix64` in services/common/relay.ts), but not for direct
  callers of the relay.
- **Effect:** unbounded `connect_requests` rows, and `/v1/auth/*` calls that spend WorkOS quota. This is availability
  (A10) only. Guessing codes stays infeasible: per-account caps (connect.ts:231-258) and a 20^8 code space.
- **Evidence:** `P2 from one /64: 25 of 25 accepted; one IPv4 address: 200 ×10, 429,429`.

### R-3 (Low; real-world impact depends on WorkOS email-verification settings, unverified): An unverified email is shown as who someone is

- **Attacker:** T6/T1 with a WorkOS account whose `email` claim is someone else's address, not verified.
- **Where:**
  - `accounts.email` is stored from WorkOS whether or not it is verified (index.ts:365-367).
  - `connect/poll` returns it (connect.ts:320-326), and the runner's y/N prompt prints it as who confirmed
    (`crates/cli/src/runner_connect.rs:152-175`).
  - Team member and runner lists show it to admins (teams.ts:96, runners.ts:533/539).
  - Ceremony replies and invites already use `verified_email`.
- **Path:** someone who sees a victim's connect code (screen share, scrollback) confirms it first. The victim's runner
  asks "ceo@victim.example confirmed it. Connect?", but it is the attacker's account, which then gets the runner's notices.
- **Evidence:** `P3 … poll 200 {"account":"user_eve",…,"email":"ceo@victim.example"}`, from a row whose `verified_email` is NULL.

### R-4 (Low; T3 only): Relay-forged offers reach the host's sshd from 127.0.0.1

- **Attacker:** T3.
- **Path:**
  - The runner answers an offer if any `device.fingerprints` entry the relay supplies is on its `authorized_keys`
    (`crates/daemon/.../door.rs:398-415`, `web_door.rs:29-56`). Those fingerprints are public and stored in D1.
  - The runner then splices the data channel to `127.0.0.1:22` (web_door.rs:95).
  - SSH still needs the private key, so this gives no shell. But the relay operator reaches every online runner's sshd,
    for every Unix user on the host, from loopback: past NAT and firewalls, past `from=`/`Match Address` rules and past
    fail2ban allowlists. Password guessing works wherever `PasswordAuthentication` is on.
  - docs/runners.md:782-792 says it is authenticated "exactly as … from the open internet", which is not quite so.
  - The kept-stream resume is safe against this: it needs a 32-byte token sent inside DTLS (keep.rs:211-233).
- **Evidence:** the code cited. The test at signal.rs:368 treats a `SHA256:forged` offer as Neutral, by design.

## Info

- **I-1** `/v1/notify` takes a free-text `title`. Anything holding the runner token, including a T5 agent that reads
  `push.json`, can push any text to the owner's phone. That is in reach by design, but worth knowing for phishing.
- **I-2** In `/v1/notify/member`, the deep link's `runner` comes from the body and is not checked against the sending
  runner (member-notice.ts:211). How the apps use it was not checked.
- **I-3** Daemon tokens paired before expiries existed (`expires_at IS NULL`) never expire (index.ts:1004).
- **I-4** A stolen runner token lets its holder take over that runner's signalling socket (signal.ts:463). They see
  offers and ICE candidates (IP addresses). SSH host-key pinning stops anything further.
- **I-5** `head_sampling_rate=1` (wrangler.toml:86-88) keeps every invocation. Whether Workers Logs keep the
  `authorization` header was not verified. The relay's own `console.*` calls log no tokens or bodies.
- **I-6** `label` in `/v1/devices` and `/v1/daemons` has no length limit.
- **I-7** The runner sends STUN checks to any remote candidate a peer supplies (door.rs:620-627). This is normal WebRTC
  behaviour, but a small LAN-probe channel.
- **I-8** `succession` (teams.ts:290-297) can move a departing member's runner token to a runner-admin's account. Rare.

## Checked and held

- **JWT** (workos.ts): signature, exp/iat/nbf, issuer and client_id are all required. Sign-out-everywhere is enforced by
  sid first-seen and iat (session.ts:75-79).
- **Cookies** (common/session.ts:100-160): `__Host-`, HttpOnly, Secure, SameSite=Lax, 30 days. CSRF is compared in
  constant time (:178), plus `sameOrigin`.
- **Team roles:** admin-only `setRole`, with a last-admin guard inside the UPDATE (teams.ts:144-177). Invites grant only
  member or billing (invites.ts:20-25). A member may remove only themself. The owner cannot be removed (runners.ts:634-645).
  **No member → owner/admin path found.**
- **Runner register/claim:** an SSHSIG by the runner key over account, team, install, relay origin and a 10-minute
  timestamp (runners.ts:121-155).
- **Runner tokens:** 256-bit, stored as sha256 only, exact-match lookup, expiry in the WHERE. One runner's token cannot
  act for another. Revocation rechecks signalling.
- **Device keys:** proof of possession over a single-use challenge bound to the account (devices.ts:135-152). A
  fingerprint belongs to one account globally (devices.ts:169).
- **Signalling:** open/send need enrolment. Poll needs team membership, rechecked inside the Durable Object. Messages are
  rebuilt from checked fields. TURN credentials are minted per session after admission and last 1 h.
- **Runner side:** `authorized_keys` is read fresh on each offer and rechecked during the session (web_door.rs:43-56,
  door.rs:754). ICE hosts are allowlisted. The relay origin must be https (http only on loopback) (link.rs:40-47).
- **Web Push:** an endpoint host and path allowlist, https only, no credentials, query or fragment (web-push.ts:16-27).
  `redirect: 'manual'` and a 3 s timeout. No payloads.
- **Join/connect:** 256-bit tickets, stored hashed and spent single-use by DELETE change count. Code guessing is capped
  per account and per address. The runner shows who confirmed and asks y/N.
- **Logs:** WorkOS failures log status and error code only. The top-level 500 hides its message from the caller.
