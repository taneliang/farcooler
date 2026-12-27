# Far Cooler relay

The only server Far Cooler has, and it exists for one reason: a browser or a
phone that is asleep or closed cannot be reached over SSH. Everything else in
this product is daemon-to-device over a connection the user already owns. The
relay holds the account, confirms which devices belong to it, signals the
browser's connection to a runner, and sends Web Push notices, because a push
service will only deliver a notification that came from a service holding its
credentials. The web client (`services/web`) is served from the same origin.

> **The native apps are gone** (ov-1497, ov-1547). The phone apps and the Mac
> app no longer exist, so no new install registers a push token, a Live
> Activity or a pulse. The routes and tables below that were written for them
> (the `devices` table, Live Activities, `devices/certify`) remain only
> so a months-old install keeps working until its row is revoked (ov-1573).
> Nothing sends one an alert any more (ov-2105, ov-2130), and nothing sends
> through Google's FCM: a `FCM_SERVICE_ACCOUNT` secret is no longer read.
> Text about "the phone" or "the app" describes those installs.

## What it is not

It is not a backend for the fleet. It never sees a transcript, a repository, a
command, or a terminal's output. It knows: which accounts exist, which devices
they own, which runners they have paired, and — as counters — how much all of
that gets used.

## The rule that makes it safe

**A daemon never names the destination.** It says "notify my user"; the relay
resolves which devices that means. A daemon token is therefore worth exactly one
thing to a thief: the ability to notify its own owner's devices. Annoying,
revocable from the web client's Devices page, and useless as a spam vector.

Contrast with the obvious design — accept `(device_token, payload)` — which is
one leaked credential away from being an open gateway to anyone whose token you
can guess or steal.

## Shape

    account ──owns──> devices          (apns / fcm token, + push-to-start token)
            ├─owns──> daemons          (hashed bearer token, scoped to the account)
            └─has───> install_cards    (one update token, one card, per install)

- **Identity** is WorkOS. The relay verifies a WorkOS session JWT and never
  stores a password, an email/password flow, or a session of its own.
- **Storage** is D1: accounts, devices, daemons. Small, relational, and the
  same everywhere.
- **Metrics** are Analytics Engine, deliberately NOT D1 — see `analytics.ts`.

## The team directory

`/v1/directory/*` (`src/directory/`, migration 0021) is phase 1 of the teams
design (`.claude/agent/reports/ov-480/design.md`, ov-487): teams with admin,
member and billing roles, a personal team per person, invite links, runners
registered into a team with their install id, who the directory says may reach
each runner, each person's devices with their public keys, and an append-only
audit log.

It holds **public keys only**, each admitted with an SSH signature made by its
private half (`src/sshsig.ts`, the format `ssh-keygen -Y sign` writes). A
device proves its key over a challenge the relay chose (`devices/challenge`,
migration 0024), which the registration spends, so a copied proof registers
nothing (ov-549). A team's admins can see each member's Key A fingerprints in
`teams/members`; nobody else sees any.

**Signing in is a device's whole standing on the account** (the owner's model,
Dec 2, ov-1601). WorkOS's two-step sign-in, or the team's enterprise SSO,
decides who the person is, and a device that registers under that session is
one of their devices at once: `devices/register` answers `state: 'trusted'`
for the first device and every later one. There is no waiting state, no device
vouching for another, no reset and no hold. What a device can *reach* is
decided by each runner, never here: a runner admits only keys in its own
`authorized_keys`, put there by its own CLI (`join`, `client enroll`), and the
relay can only remove or reduce (ov-1588). Rows written before ov-1601 may
still say `pending` or `certified`; every reader asks only whether a row is
revoked, and one that signs in again is written back as `trusted`.
`devices/certify` stays only for native app builds from before then: it writes
nothing and answers that the device is already confirmed.

That `keys` list is behind **`DEVICE_KEYS_ENFORCED`** (ruling R-72), off by
default: unset, `teams/members` sends no `keys` at all, which the teammate rule
(`crates/client/src/ceremony/teammate.rs`) reads as "not told" and so checks
nothing. Set it to `1` (a `[vars]` entry per environment) to turn the match on.
`scripts/device-keys-readiness.py --env canary|preview|stable` reads each
environment's migrations, phone builds and unannounced devices and says which of
these gates are ready, without changing anything.

A stolen session can register a device too, so the person is told (ov-549
review M1). The record is `directory/me`, which lists every device key with
`createdAt` and `revokedAt`, and no route deletes a row: each signed-in app
shows a banner for any device added or removed since it last showed one, until
the person dismisses it, and its Settings lists the keys with their key words,
the date each was added, and Remove. A notice to each of the account's browsers
and iPhones (`src/directory/notices.ts`, ov-2130) is
only a hint, since the same session could delete every subscription first. It is
in fixed words, and never quotes the label the device gave itself.
Removing a device ends its signaling sessions on every runner of the account
at once (`recheckSignaling`), and no other device depends on it.

A device keeps the label it first registered with (ov-560 R2), and every label
is stored and shown without format characters (bidi controls, zero-width
characters) or quote marks and their lookalikes, the apostrophe aside (R1).

A known limit (ov-549 review N2): on an iPhone or Android phone, Key A belongs
to the phone, whoever is signed in, and is the key every runner it was enrolled
on already holds. So a second account signed in on the same phone gets
`409 claimed` and is never listed; an admin's scan of that phone for the second
person is refused. Listing it would tell admins the key is that person's while
it also opens the first account's runners. Per-account phone keys, as the Mac
has, need re-enrollment and their own change.

The same one key makes a second limit (ov-565): a phone whose Key A was
removed, by its person or by a stolen session, can never be listed again,
because a revoked key can't be registered again (`409 revoked`) and the phone
has no other key to offer. It fails closed: the phone keeps working on the
runners that already hold its key and on its person's own runners (the
same-account ceremony doesn't ask the directory), and only an admin's scan for
The phone apps' **Make a New Key** was the way back (ov-569); they and the
runner's `client.rekey` are gone (ov-2153). A `successor` that older builds
name on a revoke is accepted and changes nothing: no device depends on
another.

A runner is identified by its **runner key**, an Ed25519 key it keeps in its
own runtime directory, never by its install id, which any Unix user on the
host can read from `ps`. Registering or claiming a runner needs a fresh
signature by that key over the account, team and install id, so only someone
who can make the box sign (a shell on it) can put it in a team. The daemon
side of that, making the key and signing on request, is not built yet.

It **records** access and never grants it. A runner's `authorized_keys` stays
the only thing sshd obeys; adding a key there will need a grant signed by a
runner admin's device (phase 4). Only removals may come from the directory
alone, because they can only take access away.

## Sign out everywhere

`POST /v1/account/signout-all` (`src/signout.ts`, migration 0026, ov-564) ends
every session on the caller's account.

- **Access tokens:** it stamps `accounts.sessions_revoked_at` and writes a
  `sessions.revoked_all` audit line in one batch. `requireSession`
  (`src/session.ts`, the only caller of `verifySession`) then refuses a token
  whose `iat` is within two seconds of the stamp or before it.
- **Refresh tokens:** a refresh keeps its `sid` and mints a fresh `iat`, so the
  stamp can't stop one. `sessions_seen` records the first time the relay saw
  each `sid`, and a token whose `sid` was first seen at or before the stamp is
  refused whatever its `iat`. Sign-out records every session WorkOS lists as
  seen at the stamp, revokes each at WorkOS, and stamps again afterwards.
- **Credentials no session guards:** it sends the account's other iPhones a "You
  were signed out everywhere" notice (a browser's session, which would read one,
  has just ended), then deletes every push row, pulse token and
  Live Activity or card row for the account. The apps register again at the
  next sign-in.
- **Runner pairings stay.** They aren't sessions. The answer lists the ones
  paired since the account last did this (or in the last 30 days) so the person
  can check them.
- **Signaling sessions end at once** (ov-1549). Each of the account's runners
  rechecks its signaling sessions, and one opened at or before the stamp ends.

## The web app's account page

`POST /v1/account/web/...` (`src/account-web.ts`, ov-1549) is the web app's
list of the account's devices, app installs and runners, and the changes the
phone apps made with `devices/revoke`, `daemons/revoke` and `signout-all`:
removing a device, an install or a runner, and signing out everywhere. Each
change also asks for a passkey signature, with the person verified, over a
statement naming the account, a spent-on-use challenge, the change and its
subject, from a device on the account (not revoked). The web Worker
forwards these routes and not the session-only ones. Every change only takes
access away.

The answer is `{ ok, complete, ended, runners }`. `complete: false` means WorkOS
could not confirm every session ended. The stamp still holds and every session
the relay has seen is still refused; asking again retries WorkOS.

**What it can't do.** A session the relay has never seen, that WorkOS also
couldn't list, keeps working through a refresh until it is revoked upstream. And
a stolen session can run Sign Out Everywhere itself, which signs the person out
too. That is accepted: it costs the person a sign-in, the audit line records
it, and every other session ends with it.

## Sealed ceremony replies

A browser can't scan the granting phone's reply, so the phone posts it here
sealed (`src/ceremony-reply.ts`, migration 0030, ov-769). The browser's offer
names an X25519 `reply_key`, and the phone seals the reply to it with HPKE
(`crates/ceremony/src/seal.rs`). The relay holds ciphertext and who posted it.
It never sees a runner, a host key or a token.

- `POST /v1/ceremony/reply` takes `{ceremony, account, sealed}`, at most 12 KB.
  The poster must be signed in as `account`, or be its teammate: both `admin`
  or `member` of a team that isn't personal, the rule `teammate.rs` uses for
  granting (`TEAMMATE_RULE`). Anyone else gets 403. Each poster gets one reply
  per ceremony (a second gets 409 `already_posted`; a teammate with no slot gets
  409 `slots_full`). The account's own post always gets in, and
  its teammates share three more slots, so neither a stranger's post nor four
  teammates' can block the account's own phone. A body that looks like an
  unsealed reply gets 400.
- `GET /v1/ceremony/reply/<ceremony>` answers only `account`, with every reply
  for it and who posted each (`posted_by`, and `posted_by_email` as the relay
  has it, or null), and the read deletes them. After 120 seconds a
  reply is gone, and the five-minute cron deletes what nobody read. Every
  refusal is the same 404.
- Both routes spend `CEREMONY_REPLY_LIMIT`, 120 a minute per account.

**Teammate reply authority (ov-1020).** HPKE alone authenticates no sender.
For a teammate, the phone obtains a `ceremony.authority` attestation from each
live runner after its normal admin/step-up gate. The runner signs this offer's
ceremony, account, channel, target, reply key and the actual connection's device
fingerprint in the `farcooler-ceremony-authority-v1` SSH namespace. The phone
then signs the complete manifest and attestations with Key A in the separate
`farcooler-teammate-reply-v1` namespace, and seals that signed reply. Runner ids
in it are runner-key fingerprints, replacing the phone's local ids.

A runner that is offline, or whose enrollment or attestation failed, goes in
the reply as `pending` with no attestation and keeps its local id (ov-1149).
The device signature still covers it, so the browser shows it as not enrolled
and never dials it, while the runners that did attest enroll as usual. At least
one runner must attest: with none, the phone posts nothing.

The read includes independent `authority` for each teammate poster: the
fingerprints of the poster's devices still on their account and the registered
runner fingerprints that the poster administers in a team shared with the
reader. Revoked devices are excluded, regardless of the roster feature flag.
The browser checks every
enrolled runner's attestation and pin, and the whole device signature, against
this authority (a pending entry turned enrolled meets both checks);
missing, legacy and mismatched proofs fail closed. `granted_by` must also match
the poster's verified email. The same-account reply still relies on its
session-authenticated poster and the in-person comparison code.

The browser has no raw QR reply fallback: a reply with its grantor field removed
cannot bypass these checks. Both screens still compare the HPKE exporter code
before anything is kept. Signed plaintext is bounded at 8 KB; ordinary QR
manifests retain their 1,800-byte budget. The relay stores only ciphertext;
authority metadata is looked up at read time, never taken from the poster.

## Browsers' sealed copies

A browser keeps its runner list in site storage, which Safari wipes after
seven days without a visit. So the page also keeps a copy here, one per
passkey (`src/web-vault.ts`, migration 0032, ov-779). It is AES-GCM under a key
the page derives from the passkey's PRF output, which the relay never sees.

- `POST /v1/web/vault` takes `{credential, uv, sealed}` and replaces the
  account's copy for that passkey. `sealed` is at most 12 KB of base64url, and
  a body that looks unsealed gets 400. An account keeps at most 8 passkeys'
  copies; a ninth gets 409 `full`, and no copy is dropped to make room.
- `GET /v1/web/vault` answers `{vaults}`, every copy the signed-in account
  keeps, and nobody else's.
- `POST /v1/web/vault/delete` takes `{credential}` and deletes the signed-in
  account's copy for that passkey. Sign Out calls it.
- All three spend `CEREMONY_REPLY_LIMIT`.

The relay can't read or forge a copy, but it can't tell who saved one either:
a session without the passkey could overwrite a copy with junk. The page
checks after each passkey touch that the relay's copy opens with its key,
and repairs it only if it is missing or unreadable. The relay could also withhold a copy, which costs the
person a new enrollment, or hand back an older one, which lists the runners as
they were then.

## Passkeys' pin statements

A synced passkey signs in to its runners from any browser that holds it, but a
browser whose passkey provider doesn't sync PRF can't open the sealed copy, so
it lacks the runner list and each runner's host-key pin. So when a browser
keeps runners from an enrollment whose codes the person compared, its passkey
signs a statement of them: `farcooler-pin-v1`, the RP ID, the account, the
passkey's credential id and public key, and each runner's id, label, login
user and host key (`src/web-pins.ts`, migration 0037, ov-1597). The page
checks each statement against the passkey's own key, proved by a fresh
signature over a challenge of its own, so the relay can't forge or swap a pin.

- `POST /v1/web/pins/save` takes `{credential, statement, authenticatorData,
  clientDataJSON, signature, replaces}`, deletes the account's statements
  named in `replaces` under that credential, and keeps this one under the
  base64url SHA-256 of `statement`. A statement is at most 16 KB, and one that
  isn't a `farcooler-pin-v1` statement for that credential gets 400. An account
  keeps at most 16; a seventeenth gets 409 `full`, and none is dropped to make
  room.
- `GET /v1/web/pins` answers `{pins}`, every statement the signed-in account
  keeps, newest first, and nobody else's.
- Both spend `CEREMONY_REPLY_LIMIT`.

The statements are in the clear: runner labels and host-key fingerprints need
integrity, not secrecy. The relay can withhold a statement, which costs an
enrollment, or hand back an older one, whose pin admits only whoever holds
that older host key. Saving one grants nothing: a runner admits only the lines
its own CLI or a phone wrote.

## WebRTC signaling

A browser reaches a runner over a WebRTC data channel, and the relay is where
the two meet (`src/signal.ts`, `src/turn.ts`, ov-1534). Each runner has one
Durable Object, `Signal`, named by its directory id; the runner holds a
hibernating WebSocket to it and a browser calls it over HTTPS.

- `GET /v1/rtc/runner` is the runner's WebSocket, with its daemon token. The
  object is the one for the runner row that token belongs to. A token with no
  runner row gets 403. A second connection replaces the first.
- `POST /v1/rtc/open` takes `{runner, device}` and answers
  `{session, ice_servers}`; the runner is sent the same `ice_servers` first.
- `POST /v1/rtc/send` takes `{runner, device, message}`: an offer, a
  candidate or an end. The runner gets the offer with `device {id, account,
  fingerprints}` added, the device the relay checked.
- `POST /v1/rtc/poll` takes `{runner, session, after, wait}` and answers
  `{messages, cursor, ended}`, waiting up to 25 s for a message.

`open` and `send` refuse, with one 404, unless the session's account owns
`device`, the device is not revoked, one of its keys is in the
runner's last reported `authorized_keys` (the inventory), and the account is
in the runner's team. `poll` answers only the account that opened the
session. The relay rebuilds every message from the fields it checked.

TURN credentials are minted per session, for an hour, by Cloudflare's
credential endpoint with `TURN_KEY_ID` (a var) and `TURN_KEY_API_TOKEN` (a
secret). The orchestrator sets both. Without either, sessions get Cloudflare's
STUN only, marked `stun_only: "no_key"`; a failed mint gives
`stun_only: "refused"`. Neither the key nor a credential is logged.

The suite for this runs on its own (`vitest.signal.config.ts`), because the
test pool can't isolate storage under a SQLite Durable Object holding a
WebSocket. `npm test` runs both.

## Tests and time

No test sleeps or checks a margin against the real clock. Wait for the event
itself (the signaling suite's `line.dealtWith()`, `line.closed`), and stop the
clock with `vi.useFakeTimers` to assert exact values. On Linux the suite keeps
workerd's D1 files in `/dev/shm`: on disk, each commit waits for whatever else
is writing, and tests timed out (ov-1806).

## Refused Web Pushes

A push service that doesn't take a Web Push says why, and the relay keeps it
(`src/web-push.ts`, migration 0038, ov-1556): a `web push refused` line in
Workers Logs, and a row in `web_push_refusals`, one per account, service and
status, with the latest reason, a count and the time.

```sh
npx wrangler d1 execute DB --env canary --remote --command \
  "SELECT account_id, host, status, reason, count, datetime(last_at / 1000, 'unixepoch') AS last FROM web_push_refusals ORDER BY last_at DESC"
```

(Leave out `--env` for stable.)

| `status` | Meaning |
| --- | --- |
| 404, 410 | The subscription is gone. The relay removed it, and the browser has to turn Web Push on again. |
| Another number | The service refused the push. The subscription stays. 400, 401 or 403 usually points at the key pair. |
| 0, with a `host` | No answer: the send threw or timed out. |
| 0, empty `host` | The relay couldn't read `WEB_PUSH_PRIVATE_JWK`, so it sent nothing. |

No row holds a subscription's address or a key. A service may quote what it was
sent, so addresses, long unbroken runs and pieces of what the relay sent are
replaced with `[redacted]`. An accepted push records nothing, so compare `last`
with when you expected a notice.

## Account notices in browsers

A Web Push carries nothing (`src/web-push.ts`), so a notice a browser must show
in the relay's own words is kept in `account_notices` (migration 0040, ov-1612)
for a day, the time a push service holds a wake-up. The relay wakes the
account's browsers under the topic `account-notice`, and the service worker
(`services/web/src/web-push-worker.ts`) asks `/v1/account/notices` for the
session's account's notices, shows each it hasn't shown before, and shows the
generic Needs You line only when there is none. The first is a runner connected
by `farcooler runner connect` or added by `farcooler join`, which also goes to
every iPhone as a push, and so does a device added to the account or removed.

A runner's `/v1/notify` keeps one too, in fixed words (`WAKES`, ov-1904), so the
worker can say which it was: `needs_you`, or `orchestrator_finished` for a
notice with `web: "finished"`. Only the newest of each kind is kept for each
runner, which is its install and not its token: one paired again replaces its
own, and a runner's notices go when it is removed, claimed away or unpaired. `web: "needs"` on a count notice marks an item no other notice told of.
`web: "landed"`, `web: "main_red"` (ov-1926) and `web: "resumed"` (ov-2052, work
a usage limit had stopped is going again) wake browsers only with a `sealed` summary, and `web: "main_green"` drops the runner's `main_red`.

`sealed` is what the notice is about, encrypted by the runner to each browser's
notice key (`crates/daemon/src/push/notice_seal.rs`). The relay checks its
shape, keeps it and hands it back; it holds no key that opens it. The answer's
`web: {taken, refused}` counts the browsers woken, and the runner logs it: `push
sent … browsers=1 refused=0`. `browsers=0 refused=0` means no browser on the
account has Web Push on; no `browsers` at all means the relay has no key.

A new key and a member's notice come the same way (ov-2130):

- **`/v1/notify/key`** (`src/key-notice.ts`): a runner let in a new device
  (`device_added`) or a browser's or phone's key (`session_key_added`). It goes to the
  account that paired the runner. Every one is kept, up to 16 of a kind for each runner, and shown
  by itself, so a second never stands in for the first, and they stay when the
  runner is removed: whoever added a key can't take its notice back that way.
- **`/v1/notify/member`** (`src/member-notice.ts`): a team member's own `login`,
  `approval` or `needs_you`. It goes to that member's devices, sealed to them
  alone. `sent` in the answer says whether a push service took one, and the
  runner buzzes its owner when it is false.

Both carry `kind`, `event` and `sealed`, up to 32 KB. The relay's words name
neither the runner nor the device; the seal names the runner, and nothing quotes
the label a new device gave itself. A tap in a browser opens Devices; the iPhone
app has no such screen yet, so the words say where to look.

## The connect email

A runner that connects or joins also emails the account's owner
(`src/connect-email.ts`, ov-1611): when, from where, the runner's key
fingerprint, and a link to the web app's `/account/<runner>`, which marks it
for removal. Every word is the relay's: the runner's name is never in it. It
goes to the sign-in's verified email only, through Cloudflare Email Sending
(the `EMAIL` binding, from `notices@farcooler.com`). There is no secret to set,
but `farcooler.com` must be onboarded to Email Sending on a paid Workers plan.
A send that fails doesn't fail the connect: Workers Logs has `connect email
failed` and the code, such as `E_SENDER_DOMAIN_NOT_AVAILABLE`.

## Notices in the iPhone app

The same wakes go to the iPhone app through APNs (`src/app-push.ts`, ov-2075).
Unlike a Web Push, the push carries what it says: the relay's fixed words
(`WAKES`), and this phone's own entry of the runner's `sealed`, as it came. The
app's notification extension opens that on the phone and puts the real words in
place of the fixed ones (`services/native/modules/fc-device/notify/`). Of what
is said, Apple sees only the fixed words, and nothing in `src/app-push.ts` reads
any others. A runner that joined the account is told of in fixed words too
(`CONNECTED`), without the name and place a browser is told. Beside the words
Apple gets the wake's kind, the fingerprint of the phone's session key, and a
hash that stands for the runner (`apns-collapse-id`). Registering a phone here
deletes its row in `devices`, the retired apps' table. A push without a `sealed` entry for that
phone says the fixed words, and `landed`, `main_red` and `resumed`, which would
then say nothing, aren't sent to it.

- **`/v1/account/apns/add`** takes `{token, environment, keys, installSecret}`:
  Apple's device token, which of its two services made it, the fingerprints of
  the phone's session keys, which say whose entry is this phone's, and the secret
  this install made once (only its hash is kept). A token another account holds
  moves only with that secret, or the answer is 409 `taken`. It is kept in `app_push`
  (migration 0044), apart from the retired apps' `devices`. 503 means the relay
  has no APNs key. **`/v1/account/apns/remove`** forgets it, and so do signing
  out (`pushToken` on `/v1/auth/logout`) and `signout-all`. A sign-out deletes
  a row only for the account its refresh token proves, or with `installSecret`:
  a push token alone deletes and moves nothing (ov-2150).
- **Apple's refusals** are kept in `web_push_refusals` too, under Apple's host
  (see "Refused Web Pushes"). 410, and `BadDeviceToken`, remove the phone, and it
  registers again when the app next opens. `DeviceTokenNotForTopic` means
  `APNS_TOPIC` isn't the app's bundle ID. 403 points at `APNS_KEY_P8`,
  `APNS_KEY_ID` or `APNS_TEAM_ID`. Status 0 with Apple's host and "couldn't read
  its APNs key" means `APNS_KEY_P8` isn't a private key.
- **`web: {taken, refused}`** in the answer to `/v1/notify` counts the phones with
  the browsers.

The secrets are `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_TOPIC`.
Only the owner sets them: `reports/ov-2075/README.md` has the steps from a phone.

## What a runner's notice says

`/v1/notify` has no words in it (ov-2105). It says what happened with a kind, a
status or a class from a fixed list, with ids and counts, and what it was about
is `sealed`, which only the owner's devices open. A runner older than that also
sends the retired apps' plain `title`, `subtitle`, `label`, `workspace`, `task`,
`options`, the `ask`'s tool and its boards (`plan`), and `/v1/notify/key` a
`label`. The relay reads none of them, so it neither keeps, logs nor sends one,
and it no longer alerts the retired apps for a runner's notice: their card still
moves, in the relay's words. The cron empties the columns where earlier relays
kept such words (`forgetWords`).

**Deploy the relay before the runners it serves.** A relay older than ov-2105
answers 400 to an agent or task notice with no `title`, and that wake is lost.
One older than ov-2130 answers 400 to a new key's or a member's notice of more
than 4 KB, which a sealed one is with a few devices.

## Live Activities

A `/v1/notify` that carries a `status` also drives the retired apps' lock-screen
card. Two tokens are involved and they aren't interchangeable:

- the **push-to-start token**, one per app install, which is the only way to
  create a card while the app is not running — which is the whole point, since
  the agent blocks while the phone is in a pocket;
- the **update token**, issued per running activity and dead when it ends, which
  the app reports to `/v1/devices/activity` and withdraws with `updateToken:
  null`.

**One card per install, not per terminal.** Four running agents used to mean
four stacked cards, and a Dynamic Island that can present exactly one picking
between them. The card now LEADS with a single agent — `install_cards` remembers
which, because this worker holds nothing between requests — and the phone counts
the rest off the fleet snapshot it already keeps in its App Group. Blocked
outranks working, an agent that is not the leader never moves the card, and only
the leader's `done` ends it. `/v1/notify/retire` still names terminals, because
the runner is the side that knows whether a run is still behind one; at most one
of them can be the leader, and only that one takes the card down.

**The header counts what needs you, per machine.** Every notice may carry
`needsYou`, that runner's count of its asks, blocked agents, decisions and
reviews. The relay keeps the latest per machine on `daemons` (migration 0010),
overwriting and never adding. The card's `needsYou` is per runner: each
machine's count where it sent one, plus the blocked rows of the machines that
didn't (migration 0012 records whose row is whose). A machine silent for a day
is purged from the sum, a revoked one is gone with its row, and re-pairing under
the same label clears the old token's count. With no machine reporting, the card has no
`needsYou` and the app counts `blocked` rows as before. Two notices carry no
agent, `kind: "task"` and `kind: "count"`, and move the card silently. Neither writes a roster row or starts a
card.

**A pull request counts once.** Runners signed in to one gh login are each asked
to review the same pull requests, so summing `needsYou` would count each once per
runner. A notice may also carry `prReviews`, how many of its `needsYou` items are
review requests (migration 0028): a number, never which ones, because the relay
sees no repository, title, URL or login. The card's total adds every runner's
`needsYou` minus its `prReviews`, plus the largest `prReviews` of any runner. That
is exact when the runners share a login, and undercounts only when they don't and
are asked about different pull requests. A daemon too old to send it is summed
whole, as before.

The wake is the guarantee and the card is the enhancement: an activity push
that fails is logged and dropped, never allowed to cost anyone the wake.

**Known hole.** A card the relay push-started has no update token until the
person next opens the app, so between those two moments the relay cannot end it
— an agent answered from the Mac leaves "Needs You" on the lock screen. The
start payload therefore carries a `stale-date` an hour out, which marks the card
as out of date without removing it. Deliberately not a `dismissal-date`: a card
that disappears on a timer while the agent is genuinely still blocked deletes
the one notification this product exists to deliver.

One card per install made that hole smaller rather than larger. A phone left in
a pocket while four agents start work now ends up with ONE unaddressable card
instead of four, because there is one row to claim and every later push either
moves that card or is refused as not the leader — so the single token the app
files when it next opens addresses the single card that exists. The window is
still "until the app runs"; what accumulates inside it no longer scales with the
fleet.

## Runner heartbeat

A paired runner beats: `POST /v1/heartbeat` every five minutes, carrying
nothing but its install id, its build, its own name (the computer's name on a
Mac) and how often it promised to beat. The relay stamps
`daemons.last_seen_at`, `beat_every` and `name` (migration 0015) and pushes
nothing. A runner unpaired on purpose sends one last beat marked `withdrawn`,
which clears `beat_every`, so it leaves the pulse instead of reading as lost.

A phone's widget, which can't see the app's links while the app is suspended,
posts its pulse token to `/v1/pulse` and gets back each beating runner's name,
pairing label, how long ago it was heard, and its promise; the phone decides
what "quiet" is. The phone makes the pulse token once and sends it on every
`/v1/devices` registration, so registrations are idempotent in any order. The
relay keeps only its hash, and the token reads names and ages on its own account
and nothing else. A device registered to another account stays there, and the
answer is 409 `taken` (ov-2150). A runner too
old to beat never appears there, so its silence means nothing. See
docs/superpowers/specs/2026-09-30-runner-heartbeat-design.md.

## Sandbox and production

A locally-signed build has `aps-environment: development` and so holds a
*sandbox* APNs token, which `api.push.apple.com` rejects with `BadDeviceToken`.
`devices.environment` records which service issued the token; NULL means
production, because that is what every device registered before the column
existed must have been.

## Self-hosting

The relay URL is a client setting. This code is in the repo and the secrets are
in `wrangler` bindings, so running your own is a deploy rather than a fork.

## The daemon side, and the one dependency it cost

This section used to be called "what is not built yet", and the thing it said
was missing was the daemon end of all of the above: it needed to POST to
`/v1/notify` with its bearer token, the workspace had no HTTPS client, and
adding `reqwest`/`rustls` was a real decision rather than an oversight — one
line of `Cargo.toml` once made. That was true for the twenty minutes between
`a7cf97d`, which wrote this file, and `529fb26`, which made the decision. It has
been false ever since, and survived four later edits to this file.

The line is `Cargo.toml:54`. `rustls` rather than the platform's TLS, so a Linux
runner does not need OpenSSL headers to build the thing that watches its agents,
and `default-features = false` because nothing else `reqwest` ships is wanted on
this path. `crates/daemon/src/push.rs` posts to `/v1/notify` and
`/v1/notify/retire` with `bearer_auth` and the relay from the pairing file;
`watch.rs` calls the first when an agent starts needing its owner and the second
when a run stops being behind one.

Still true, and the reason to record all this rather than delete it: this is the
workspace's ONLY HTTPS client, and every other network path here is ssh, which
is a subprocess. The alternative considered was shelling out to `curl`, which
needs no dependency and is worse — no timeout control worth the name, no
connection reuse across a night of notifications, and an error surface that is a
string. That argument is the reason not to reach for a subprocess the next time
something here wants to make a request.


Web recovery saves from ov-1009 clients include `expected`: the ciphertext read
before merging, or `null` for a missing copy. The write compares it atomically
and returns 409 `changed` on a race; clients re-read and retry. Omitting the
field keeps the previous unconditional-save behavior for older clients. The
body limit permits two copies (new and expected); each copy keeps its 12 KB
limit. Saved Copies in the web header lets the account owner delete any row
through the existing account-scoped delete route.
