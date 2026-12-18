/// The signed-in routes: registering a device and its Live Activity, and pairing a daemon (`/v1/devices*`, `/v1/daemons`).
///
/// Split out of `index.ts` by route group (ov-1995); `index.ts` still owns the
/// route table and what the other groups share.

import { record } from './analytics'
import { requireAccount } from './session'
import { isEnvironment, type Environment } from './push'
import { TOKEN_UNKNOWN } from './fleet'
import { notifyEventsOf, sha256, json, type Env } from './index'


// MARK: - Signed-in routes

/// Remember where to reach this device.
///
/// Upserted on the push token rather than the device id, because Apple and
/// Google reissue tokens freely — the same phone coming back with a new token
/// is one device, and a row per token would fan a notification out to a pile of
/// dead addresses.
///
/// A body may still carry `keyA`, `signature`, `fingerprint` or `deviceId` from
/// the onboarding ceremony's relay leg, retired on 2026-10-03 (ov-170) because
/// no client ever called it. They are ignored, never refused: refusing them
/// would cost push to whoever sends them and protect nothing.
export async function registerDevice(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account

  const body = await request.json<Registration>()
  if (body.platform !== 'apns' && body.platform !== 'fcm') return json({ error: 'platform' }, 400)
  if (!body.pushToken) return json({ error: 'pushToken' }, 400)

  const environment = readEnvironment(body.environment)
  if (environment instanceof Response) return environment

  // `version`, `environment`, the push-to-start token and the done preference
  // are all optional and all COALESCEd: an App Store build from before a
  // column existed still registers, and — this is the part that
  // bit `version` first — re-registering from that older build must not erase
  // what a newer one reported. For `notify_on_done` the COALESCE is also what
  // keeps an absent field reading as "notify" rather than "off", which is the
  // difference between a deploy that changes nothing for old builds and one
  // that silences them. `label` is assigned rather than coalesced because every build has
  // always sent it, so an absent one is a rename to the default and not an old
  // client.
  //
  // Every column added by a migration has to be named HERE as well. The upsert
  // lists what it updates, so a new column that is not in this list is written
  // on insert and never again: an updated app would re-register with a 200 and
  // stay legacy forever, with nothing on any screen saying why.
  //
  // Two columns are deliberately NOT here: `key_a_fingerprint` and `state`,
  // which only the retired ceremony leg wrote. A new row takes their defaults
  // (NULL, `verified`) and an existing row keeps whatever it has.
  await env.DB.prepare(
    `INSERT INTO devices
       (id, account_id, platform, push_token, label, version, environment,
        live_activity_start_token, notify_on_done, notify_events, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (platform, push_token)
     DO UPDATE SET account_id = excluded.account_id,
                   label = excluded.label,
                   version = COALESCE(excluded.version, devices.version),
                   environment = COALESCE(excluded.environment, devices.environment),
                   live_activity_start_token = COALESCE(
                     excluded.live_activity_start_token, devices.live_activity_start_token),
                   notify_on_done = COALESCE(
                     excluded.notify_on_done, devices.notify_on_done),
                   notify_events = COALESCE(
                     excluded.notify_events, devices.notify_events),
                   -- A device that changes accounts loses the old account's
                   -- pulse token: it read the old account's runners.
                   pulse_hash = CASE
                                  WHEN devices.account_id <> excluded.account_id THEN NULL
                                  ELSE devices.pulse_hash
                                END,
                   updated_at = excluded.updated_at`,
  )
    .bind(
      crypto.randomUUID(),
      account,
      body.platform,
      body.pushToken,
      body.label ?? 'Device',
      typeof body.version === 'string' ? body.version.slice(0, 64) : null,
      environment,
      typeof body.liveActivityStartToken === 'string' && body.liveActivityStartToken
        ? body.liveActivityStartToken
        : null,
      // Only a real boolean says anything. Anything else — absent, null, a
      // string an old or confused client sent — is NULL, which the fan-out
      // reads as "notify".
      typeof body.notifyOnDone === 'boolean' ? (body.notifyOnDone ? 1 : 0) : null,
      // The task classes this device keeps on, or NULL for "the defaults".
      notifyEventsOf(body.notifyEvents),
      Date.now(),
    )
    .run()

  // The phone's pulse token, so its widget can read which runners are
  // beating (`/v1/pulse`). The PHONE makes it, once, and sends it on every
  // registration, so two registrations at launch answered in either order
  // leave the same hash. The relay minting one per registration was a race
  // the phone could lose, filing a token whose hash had already been
  // replaced. Stored after the upsert, on the row the upsert made or kept. A
  // token already on another row (a reinstall under a new push token) moves
  // here: whoever presents it owns it, and the unique index must not 500 the
  // one call push depends on. A registration that sends none leaves it alone.
  const pulseToken = typeof body.pulseToken === 'string' && /^[0-9a-f]{64}$/.test(body.pulseToken)
    ? body.pulseToken
    : null
  if (pulseToken !== null) {
    const hash = await sha256(pulseToken)
    await env.DB.prepare(
      `UPDATE devices SET pulse_hash = NULL
       WHERE pulse_hash = ? AND NOT (platform = ? AND push_token = ?)`,
    )
      .bind(hash, body.platform, body.pushToken)
      .run()
    await env.DB.prepare(
      `UPDATE devices SET pulse_hash = ? WHERE platform = ? AND push_token = ? AND account_id = ?`,
    )
      .bind(hash, body.platform, body.pushToken, account)
      .run()
  }

  await record(env.METRICS, env.ANALYTICS_SALT, 'device_registered', account, {
    platform: body.platform,
  })
  return json({ ok: true })
}

/// What an app sends to register. Everything but the platform and the token is
/// optional, and stays optional: a build shipped before a field existed sends
/// none of it and gets exactly the behavior it always got.
interface Registration {
  platform: string
  pushToken: string
  label?: string
  version?: string
  environment?: unknown
  liveActivityStartToken?: unknown
  /// Whether this device wants to be told a turn ended — the "When an agent
  /// finishes or fails" toggle, sent up so it reaches pushes as well as the
  /// banners the app draws itself.
  ///
  /// Absent means notify. A build that predates the field sends nothing and
  /// keeps the behavior it has; see the COALESCE below and migration 0007.
  notifyOnDone?: unknown
  /// The task notice classes this device wants: any of `decision`, `review`,
  /// `blocked`, `done` and `new` (ov-94). Absent is the defaults, so a build
  /// that predates the field keeps hearing about decisions, reviews and
  /// blocks. An empty list is every class off. See migration 0017.
  notifyEvents?: unknown
  /// The phone's own pulse token, 64 hex characters; anything else is
  /// ignored rather than refused. See migration 0015.
  pulseToken?: unknown
}

/// Remember how to reach the Live Activity this install currently has running.
///
/// Separate from `/v1/devices` because the two tokens have nothing in common
/// but the word: the push-to-start token belongs to the app install and is
/// known at registration, while an update token exists only once an activity is
/// already running and dies with it. The app has to report it after the fact,
/// and there is no moment at which both are known together.
///
/// `updateToken: null` is how the app says the activity is over, and `dismissed`
/// says whether the PERSON ended it — see the sentinel handling below.
export async function registerActivity(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account

  const body = await request.json<{
    terminal?: unknown
    updateToken?: unknown
    environment?: unknown
    dismissed?: unknown
  }>()
  // `terminal` is read no more. The row was keyed on it and is keyed on the
  // install now — see `install_cards` — so the field this route once refused a
  // request for is a field it has nothing to do with.
  //
  // Still ACCEPTED, and still sent by the app, because the two ends of this
  // route are one deployment per channel but not one atomic one: an app talking
  // to a relay that predates the rekey must keep sending it, and this relay must
  // keep taking it from an app that does. Ignoring a field is the only
  // compatible way to retire one.

  const environment = readEnvironment(body.environment)
  if (environment instanceof Response) return environment

  if (body.updateToken === null) {
    // A card the PERSON swiped away is remembered rather than forgotten.
    //
    // Deleting the row was how a dismissed card came back: the daemon pushes a
    // working card about every ten seconds, the next one found nothing running,
    // and it started the card again — for the rest of the run. Swiping something
    // away and having it return within ten seconds is not a card that is hard to
    // dismiss, it is a card that cannot be.
    //
    // The row is kept with the sentinel — there is no card to address any more —
    // and `dismissed_at` set, which `pushActivity` reads as "no card, and the
    // person meant it". A `blocked` push still raises a fresh one, because that
    // is news they have not seen; `done` for the card's leader deletes the row
    // with the run.
    //
    // What the swipe now covers is the whole card rather than one agent, and
    // that is the honest reading of the gesture: there is ONE card, it leads
    // with one agent and counts the rest, and a person swiping it away is
    // refusing that card and not making a statement about a terminal they were
    // never shown an id for. The alert banners are untouched either way — they
    // are a separate push and a separate decision.
    //
    // Only when the app says the person did it. An activity that merely ENDED —
    // the relay's own `end` push, iOS retiring a stale card — deletes the row as
    // before, because there is no refusal to remember there.
    if (body.dismissed === true) {
      await env.DB.prepare(
        `UPDATE install_cards
         SET update_token = ?, dismissed_at = ?, updated_at = ?
         WHERE account_id = ?`,
      )
        .bind(TOKEN_UNKNOWN, Date.now(), Date.now(), account)
        .run()
      return json({ ok: true })
    }
    await env.DB.prepare(`DELETE FROM install_cards WHERE account_id = ?`).bind(account).run()
    // `ok` unconditionally, unlike `revokeOwned`: there may legitimately be no
    // row, because ending an activity from `/v1/notify` already deleted it, and
    // the app reporting the same truth a moment later has not failed at
    // anything.
    return json({ ok: true })
  }
  if (typeof body.updateToken !== 'string' || !body.updateToken) {
    return json({ error: 'updateToken' }, 400)
  }

  // The token is assigned rather than coalesced: APNs issues a new one per
  // activity and the previous one is already dead, so keeping it would leave
  // the relay pushing at an address nothing is listening to.
  //
  // `dismissed_at` is cleared with it. It describes a card the relay could not
  // reach, and a real update token is the end of that: there is a card, it is
  // up, and it can be moved in place from here on.
  //
  // The LEADER is deliberately not touched. It used to be — `blind_status` was
  // set to NULL here — because that column only ever meant "what the card the
  // relay started blind is showing", and an addressable card had no use for it.
  // `leader_terminal` and `leader_status` mean something the relay still needs
  // once it can reach the card: which agent this card is about, so the next
  // push can decide whether it outranks that one. Clearing them here would make
  // every card forget its leader the moment the app came to the foreground.
  //
  // They are NULL only in the insert arm, which is the app filing a token for a
  // card the relay holds no row for — an `end` that raced the app's report, a
  // card left over from an older build. A NULL leader is adopted by the next
  // push; see `pushActivity`.
  await env.DB.prepare(
    `INSERT INTO install_cards
       (id, account_id, update_token, environment, leader_terminal, leader_status, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, ?)
     ON CONFLICT (account_id)
     DO UPDATE SET update_token = excluded.update_token,
                   environment = COALESCE(excluded.environment, install_cards.environment),
                   dismissed_at = NULL,
                   updated_at = excluded.updated_at`,
  )
    .bind(crypto.randomUUID(), account, body.updateToken, environment, Date.now())
    .run()

  return json({ ok: true })
}

/// The APNs environment a request named, or the response to send instead.
///
/// Absent is NULL, which reads as production, because that is what every client
/// built before this field existed is. Anything else is a 400 rather than a
/// fall-through to production: a fall-through is precisely the bug the field
/// was added to fix, and one that a typo could reinstate without a trace.
function readEnvironment(value: unknown): Environment | null | Response {
  if (value === undefined || value === null) return null
  if (isEnvironment(value)) return value
  return json({ error: 'environment' }, 400)
}

/// Issue a machine a token for this account.
///
/// Returned ONCE and stored only as a hash. The phone hands it to the daemon
/// over the ssh channel it already trusts, which is why this can be a plain
/// bearer token rather than something with a key exchange around it.
export async function pairDaemon(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env)
  if (account instanceof Response) return account

  const body = await request.json<{ label?: string; install?: unknown }>()
  const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')

  const now = Date.now()
  const label = body.label ?? 'Machine'
  // Optional, and nothing sends it yet: the app pairs, and the runner's install
  // id reaches this relay on its notices. A pairing that does name one is that
  // runner, and needs no supersede here — `readFleet` keys counts by install,
  // so the old token's count stands until the new token sends its own.
  const install = await installKey(account, body.install)
  // A pairing with no install id, under a label this account already has, is
  // taken to be that runner being paired again: the old row's count is
  // superseded rather than summed beside the new one's for a day. Only the
  // count, and only on rows no install id has claimed. A row that has one is
  // keyed by it, and is some other runner that happens to share the label —
  // every Mac pairs as "This Mac". Its count is left alone.
  if (install === null) {
    await env.DB.prepare(
      `UPDATE daemons SET needs_you = NULL, needs_you_at = NULL, reviews = NULL, pr_reviews = NULL
       WHERE account_id = ? AND label = ? AND install_id IS NULL`,
    )
      .bind(account, label)
      .run()
  }
  await env.DB.prepare(
    `INSERT INTO daemons (id, account_id, token_hash, label, created_at, expires_at, install_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      account,
      await sha256(token),
      label,
      now,
      now + TOKEN_LIFETIME_MS,
      install,
    )
    .run()

  await record(env.METRICS, env.ANALYTICS_SALT, 'daemon_paired', account)
  return json({ token })
}

/// The key a runner's install id is stored and matched under, or NULL for
/// none: `sha256(account + ":" + install)`, and never the id itself.
///
/// The daemon's `install-id` is a UUIDv7, which carries the moment the runner
/// was installed, and the same id paired to two accounts would link them. The
/// relay needs neither, only "these tokens are one runner on this account", so
/// the raw value is hashed on receipt, per account, and nothing else is kept.
///
/// Anything that is not a short token of letters, digits and dashes is treated
/// as absent — the runner is keyed as one too old to send it — rather than
/// refused: the daemon ships separately, and a 400 here would cost it every
/// notice.
export async function installKey(account: string, value: unknown): Promise<string | null> {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(value)) return null
  return await sha256(`${account}:${value}`)
}

/// How long a machine may notify before it must be paired again.
///
/// A year: long enough that re-pairing is rare, short enough that a token
/// nobody is watching stops mattering eventually. Before this, daemon tokens
/// never expired at all, so a single observation was permanent.
export const TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000
