/// The relay's routes.
///
/// Three groups, and the asymmetry between them is the whole security model.
/// Signing in exchanges a WorkOS code for a session. Registering a device and
/// pairing a machine are done BY A SIGNED-IN PERSON. The `/v1/notify` pair is
/// done by a machine holding a token that person issued — so a machine can only
/// ever notify the account that paired it, and only ever take down that
/// account's cards. Neither of the two names a destination; see `/v1/notify`.
///
/// The apps hold a WorkOS client id, which is public by design, and never an API
/// key. The code exchange happens here because that is the one step that needs
/// the secret, and a secret in a repo that is about to be open source — or in an
/// app bundle anyone can unzip — is not a secret.

import { record, type Metrics } from './analytics'
import { withinRate } from './auth-limit'
import { cut, quietAfterMs, ROW_RETENTION_MS, WORKSPACE_BUDGET } from './bounds'
import { listAccount, revokeOwned } from './account'
import { accountWeb, ACCOUNT_WEB_PREFIX } from './account-web'
import { ceremonyReply, sweepCeremonyReplies } from './ceremony-reply'
import { join, JOIN_PREFIX } from './join'
import { connect, CONNECT_PREFIX } from './connect'
import { webPins } from './web-pins'
import { webVault } from './web-vault'
import { rtc, RTC_PREFIX } from './signal'
import { directory, DIRECTORY_PREFIX } from './directory'
import { takeInventory } from './directory/inventory'
import { grantKey, retireOldTokens, runnerAccount, runnerKey as directoryInstallKey, stampGrantKey } from './directory/runners'
import { HEARTBEAT_BEAT_MAX, HEARTBEAT_INVENTORY_MAX, HEARTBEAT_READ_MAX, readLimited } from './heartbeat-body'
import { keepsEvent } from './event-classes'
import { notifyMember } from './member-notice'
import { notifyKey } from './key-notice'
import { leadPlan, storePlan } from './plan-glance'
import { pulseTurns } from './pulse-turns'
import { pruneSessionsSeen } from './session-prune'
import { recordDailyActiveRunners } from './usage-counts'
import { type Machine } from './needs-total'
import { configureWebPush, forget, forgetNeeds, listNotices, sealedOf, wakeFor } from './web-push'
import { configureAppPush, wakeOwner } from './app-push'
import { type PasskeyConfig } from './sshsig'
import { signOutEverywhere } from './signout'
import {
  sendPush,
  topicMismatch,
} from './push'

import { exchangeCode, refreshSession, logout } from './auth-routes'
import { registerDevice, registerActivity, pairDaemon, installKey } from './device-routes'
import { TOKEN_UNKNOWN, readFleet, rememberAsk, numeric } from './fleet'
import { pushActivity, refreshCard, sweepQuiet, deliverActivity } from './cards'

export type { Machine }

/// The Durable Object class each runner's signaling lives in (`signal.ts`).
/// Exported from the entry module because that is where Cloudflare looks.
export { Signal } from './signal'

export { cut, quietAfterMs, ROW_RETENTION_MS, WORKSPACE_BUDGET }

// What the route groups moved out of this file still answer to here (ov-1995).
export { installKey, TOKEN_LIFETIME_MS } from './device-routes'
export { STATE_BUDGET, ALERT_TITLE_BUDGET, ALERT_BODY_BUDGET, TRACE_ANCHOR_SLACK_S, quietOf, countsOf, traceAnchor, composeFleet, type AgentRow } from './fleet'
export { sweepQuiet } from './cards'

export interface Env extends PasskeyConfig {
  DB: D1Database
  /// Cloudflare's rate-limiting binding, guarding the two routes that spend the
  /// relay's WorkOS API key on an anonymous caller's behalf. Optional in the
  /// type so a `wrangler dev` without the binding still runs — see `withinRate`,
  /// which fails OPEN for exactly that reason and says so.
  AUTH_LIMIT?: RateLimit
  /// A secret shared with the web client's Worker and the site's (each one's
  /// `VISITOR_SECRET`). Their calls all come from Cloudflare's addresses, so
  /// keyed on the address their every visitor would share one `AUTH_LIMIT`
  /// bucket; with this set they name each visitor and sign the name, and the
  /// limit keys on that instead (`visitorKey`, ov-811). Unset, every caller is
  /// keyed on its address.
  VISITOR_SECRET?: string
  /// Throttles `directory/devices/challenge` per account (ov-549): each mint is
  /// three D1 writes, and a session alone shouldn't be able to loop on it.
  /// Fails open when absent, like `AUTH_LIMIT`.
  DEVICE_CHALLENGE_LIMIT?: RateLimit
  /// Throttles `directory/me` per account (ov-815), before its D1 reads: the
  /// web client's Worker calls it on every page load and API call. Fails open
  /// when absent, like `AUTH_LIMIT`.
  DIRECTORY_ME_LIMIT?: RateLimit
  /// Throttles both sealed ceremony-reply routes per account (ov-769). Fails open when absent.
  CEREMONY_REPLY_LIMIT?: RateLimit
  METRICS: Metrics
  WORKOS_CLIENT_ID: string
  /// The `iss` this environment's tokens must carry. Required, not optional:
  /// a missing issuer would have to mean "accept any", and one relay per
  /// channel is precisely the arrangement where the token from the WorkOS
  /// environment next door verifies against nothing else. Set in wrangler.toml
  /// per environment.
  WORKOS_ISSUER: string
  WORKOS_API_KEY: string
  ANALYTICS_SALT?: string
  APNS_KEY_P8: string
  APNS_KEY_ID: string
  APNS_TEAM_ID: string
  APNS_TOPIC: string
  /// Which channel this deployment IS, so it can check that the APNs topic
  /// above belongs to it. Set per environment in wrangler.toml; absent on a
  /// deployment made before this check, which is only ever the stable one.
  CHANNEL?: string
  FCM_SERVICE_ACCOUNT: string
  WEB_PUSH_PUBLIC_KEY?: string
  WEB_PUSH_PRIVATE_JWK?: string
  /// `"1"` to give a team's admins the Key A of each member's devices in
  /// `teams/members`, which turns on the teammate rule's key match (ov-549,
  /// ruling R-72). Off, unset. See the README.
  DEVICE_KEYS_ENFORCED?: string
  /// One Durable Object per runner: its WebRTC signaling (ov-1534, `signal.ts`).
  SIGNAL: DurableObjectNamespace
  /// The Cloudflare TURN key's id, a var, and its API token, a secret. Both
  /// set by the orchestrator, never by a build. Either absent, sessions get
  /// STUN only and are told so (`turn.ts`).
  TURN_KEY_ID?: string
  TURN_KEY_API_TOKEN?: string
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    try {
      // The sealed ceremony reply (ov-769) takes a GET, so it goes first.
      const reply = await ceremonyReply(request, env, url.pathname)
      if (reply) return reply
      // So does a browser's sealed copy (ov-779).
      const vault = await webVault(request, env, url.pathname)
      if (vault) return vault
      // And the passkey's pin statements (ov-1597).
      const pins = await webPins(request, env, url.pathname)
      if (pins) return pins
      // WebRTC signaling (ov-1534): the runner's WebSocket is a GET, so it too
      // goes before the POST check. `signal.ts` says who may call what.
      if (url.pathname.startsWith(RTC_PREFIX)) return await rtc(request, env, url.pathname)
      if (request.method !== 'POST') return json({ error: 'method' }, 405)
      // The unauthenticated routes, throttled before they do any work.
      //
      // These three are the only ones anyone can call without a credential, and
      // two of them spend the relay's WorkOS API key per request: unlimited,
      // they are a way to exhaust the upstream rate limit and deny sign-in to
      // every real user, at no cost to the caller. Everything below them
      // requires a session or a daemon token and is throttled by having to have
      // one.
      if (url.pathname.startsWith('/v1/auth/') && !(await withinRate(request, env))) {
        return json({ error: 'slow down' }, 429)
      }

      // A runner joining its owner's account (ov-1490): `join.ts` says which
      // of these need a session, and throttles the rest.
      if (url.pathname.startsWith(JOIN_PREFIX)) return await join(request, env, url.pathname, ctx)
      // A runner connecting to an account by a typed code (ov-1612):
      // `connect.ts` says which routes need a session, and throttles the rest.
      if (url.pathname.startsWith(CONNECT_PREFIX)) return await connect(request, env, url.pathname, ctx)
      // The web app's account page (ov-1549): `account-web.ts`.
      if (url.pathname.startsWith(ACCOUNT_WEB_PREFIX)) return await accountWeb(request, env, url.pathname)

      switch (url.pathname) {
        case '/v1/auth/token':
          return await exchangeCode(request, env)
        case '/v1/auth/refresh':
          return await refreshSession(request, env)
        case '/v1/auth/logout':
          return await logout(request, env)
        case '/v1/devices':
          return await registerDevice(request, env)
        case '/v1/devices/activity':
          return await registerActivity(request, env)
        case '/v1/account':
          return await listAccount(request, env)
        case '/v1/account/web-push/key':
        case '/v1/account/web-push/add':
        case '/v1/account/web-push/remove':
          return await configureWebPush(request, env, url.pathname.split('/').at(-1)!)
        case '/v1/account/apns/add':
        case '/v1/account/apns/remove':
          return await configureAppPush(request, env, url.pathname.split('/').at(-1)!)
        case '/v1/account/notices':
          return await listNotices(request, env)
        case '/v1/account/signout-all':
          return await signOutEverywhere(request, env)
        case '/v1/devices/revoke':
          return await revokeOwned(request, env, 'devices')
        case '/v1/runner/account':
          return await runnerAccount(request, env)
        case '/v1/daemons':
          return await pairDaemon(request, env)
        case '/v1/daemons/revoke':
          return await revokeOwned(request, env, 'daemons')
        case '/v1/notify':
          return await notify(request, env, ctx)
        case '/v1/notify/member':
          return await notifyMember(request, env, ctx)
        case '/v1/notify/key':
          return await notifyKey(request, env, ctx)
        case '/v1/notify/retire':
          return await retireActivities(request, env)
        case '/v1/heartbeat':
          return await heartbeat(request, env)
        case '/v1/pulse':
          return await pulse(request, env)
        default:
          // The team directory (ov-487): `directory/index.ts`.
          if (url.pathname.startsWith(DIRECTORY_PREFIX)) return await directory(request, env, url.pathname)
          return json({ error: 'not found' }, 404)
      }
    } catch (error) {
      // Never the message: an error from D1 or WorkOS can carry a query or a
      // token fragment, and this response goes to whoever asked.
      console.error(error)
      return json({ error: 'internal' }, 500)
    }
  },

  /// The cron trigger, every five minutes (`[triggers]` in wrangler.toml).
  /// See `sweepQuiet`.
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await sweepQuiet(env)
    await Promise.all([pruneSessionsSeen(env), sweepCeremonyReplies(env), recordDailyActiveRunners(env)])
  },
}

// MARK: - The machine route

/// Notify the account that paired this daemon.
///
/// The request carries NO destination. That is the point: the daemon says what
/// happened, and the relay decides who hears about it, so a stolen daemon token
/// is worth exactly one thing — notifying the phone of the person it was stolen
/// from.
///
/// The body is deliberately thin, and thin means one composed line at a time:
/// `subtitle` is the agent's question while it is blocked and its composed
/// signal rung while it works, redacted and cut to a sidebar's width by the
/// runner before it is sent. Never the transcript, never a command line, never
/// raw output.
///
/// It arrives repeatedly, which is newer than it looks. A `working` notice
/// moves the live card for the whole length of a run — every ten seconds at
/// most — where a run used to send about two notices in total. So the relay
/// sees a slow drip of one agent's headline. That is still not something it
/// holds: this route persists `version` and nothing else off the body,
/// `install_cards` keeps delivery metadata, and the top-level catch refuses
/// to log a body at all. The rule stands — the relay has no business holding a
/// conversation's contents in transit — but it is a rule about a stream now,
/// not about two lines.
///
/// `status` and `label` are the newest fields and, like every field added here,
/// optional forever: a daemon built before them sends neither and gets exactly
/// the behavior it always got, which is the alert push and nothing else.
export interface Notification {
  title: string
  subtitle?: string
  terminal?: string
  version?: string
  status?: string
  label?: string
  /// Whether the turn behind a `done` ended badly. Forwarded to the
  /// notification service extension's mark, and stored on the agent's row so
  /// the card can draw it — see `failedOf` and migration 0018. Never decides
  /// whether or how anything is sent.
  failed?: boolean
  /// When the turn began, in Unix milliseconds, for the card's own clock.
  ///
  /// A timestamp is not content: it says WHEN something started and nothing
  /// about what it is, so it does not widen what this relay holds in transit —
  /// which is the rule the thin body above exists to keep.
  ///
  /// Only a `start` can carry it onward. Attributes are an activity's identity
  /// and APNs rejects a push that repeats them, so this reaches the phone on
  /// the card's first push or not at all.
  startedAt?: number
  /// This agent's diff against its base, and the commits inside its trace's
  /// window. **The first numbers this body has ever carried.**
  ///
  /// The card grew a row per agent — `auth-refactor  force-push?  +142 −37
  /// 4 commits` — and the relay is the only place that can compose one. A fleet
  /// spans several runners, each with its own daemon pushing independently, so
  /// no daemon sees the whole fleet and none can total it; this worker sees
  /// every runner's notices for one account. That is why these arrive here and
  /// why the relay keeps them, which is a change to the rule stated above and
  /// is stated as one: see `rememberAgent`, and the columns migration 0008 adds.
  ///
  /// A count is not content. It says how MUCH happened and nothing about what,
  /// which is strictly less than the composed line `subtitle` already carries
  /// across this same wire.
  ///
  /// **Absent is not zero, and this is the field that has to hold that line.** A
  /// worktree nobody has probed and one with no base to compare against have
  /// both said nothing; the daemon omits the key rather than sending a
  /// confident zero, the column stays NULL, and the row draws no numbers.
  /// `undefined` here must therefore never be coerced to 0 on its way to the
  /// database — see `numeric`.
  insertions?: number
  deletions?: number
  commits?: number
  /// The thirteen buckets under the row, base64 of the wire's 66 bytes.
  ///
  /// Stored and forwarded as the string it arrives as. Nothing in this service
  /// decodes it: it is 88 characters of opaque history whose only reader is the
  /// widget, and a relay that parsed it would be a third copy of an encoding
  /// that already has two ends — `farcooler_core::trace::Trace::encode` and
  /// `AgentKit.ActivityTrace`.
  trace?: string
  /// Where `trace`'s newest bucket sits in time: its absolute index, the Unix
  /// second it began divided by the trace's own width. See
  /// `farcooler_core::trace::Trace::anchor`.
  ///
  /// **The reason `trace` can stay opaque.** The blob is a shape and says how
  /// much, never when; the card needs the when to put several rows on one axis.
  /// So the daemon sends it here, as a number beside the blob, and this service
  /// stores and forwards it without looking inside either — see
  /// `traceAnchor()`, and migration 0009.
  ///
  /// Meaningless without the trace it came with, since the index is in units of
  /// that trace's width. The two are stored and carried forward together.
  traceAnchor?: number
  /// What this notice is. Absent on an agent notice, which is every notice a
  /// runner sent before the needs-you rollup and still the common one.
  ///
  ///   - `"decision"`: a task entered Needs Decision. It alerts, carries the
  ///     task's key in `task`, and has NO `terminal` — so it writes no roster
  ///     row, since rows are one per `(account, terminal)`.
  ///   - `"count"`: `needsYou` and nothing else, sent when the runner's count
  ///     moved and no other notice carried it. It alerts nothing and moves the
  ///     card in place.
  ///
  /// A kind this relay does not know is kept for its count and otherwise
  /// ignored, for the reason an unknown `status` is: the daemon ships
  /// separately, and a 400 for a word invented later would cost more than it
  /// protects.
  kind?: string
  /// This runner's needs-you count at the moment of sending: asks, blocked
  /// agents, decisions and reviews, computed by the daemon from the same list
  /// its RPC returns. Overwrites this machine's last count and never adds to
  /// it; see migration 0010 and `readFleet`.
  ///
  /// Absent is not zero here either. A runner too old to send it leaves the
  /// machine's last count, or none, where it was — see `numeric`.
  needsYou?: number
  /// How many of this runner's worktrees have a diff that moved since anyone
  /// reviewed it, at the moment of sending: what the app's `reviewsWaiting`
  /// counts, and what the card's "to review" says (ov-181). Sent beside
  /// `needsYou`, overwrites this runner's last one and is summed over runners
  /// (migration 0019).
  ///
  /// Absent is not zero. A runner too old to send it, or one that could not
  /// read its inbox, leaves the last one, or none, and the card counts that
  /// runner's `done` rows instead — see `composeFleet`.
  reviews?: number
  /// How many of `needsYou`'s items are pull requests asking this runner's gh
  /// login for review (ov-590): a count, never which, as the relay sees no
  /// repository, title, URL or login. Inside `needsYou`, so an older relay
  /// still reads the right total; `totalOf` takes the MAX over runners.
  /// Absent from an older runner, whose whole `needsYou` is summed.
  prReviews?: number
  /// The task a decision notice is about, by its key (`bil-7`). Forwarded to
  /// the phone so a tap can open the task; never stored.
  task?: string
  /// The runner a decision's task is on, as a phone knows it
  /// (`Host.runner_id`). Forwarded to the phone beside `task`, so a key that
  /// is on two runners opens the right one; never stored.
  runner?: string
  /// The workspace the notice's agent or task belongs to, by name, or absent.
  /// The alert's title already leads with it; this is for the card's rows.
  workspace?: string
  /// The runner's install id: its `install-id` file, stable across re-pairing
  /// and distinct per runner even when every Mac is labeled "This Mac". Keys
  /// this token's needs-you count; see migration 0013. Absent from a daemon
  /// older than it, which is keyed by token and label as before.
  install?: string
  /// The terminal's open hook ask: `{ id, tool?, until }`, the opaque
  /// `hook-ask-` id, claude's tool name and the hold's end in Unix ms. On a
  /// `blocked` agent notice, and on a `kind: "ask"` notice, which says the
  /// ask changed while the agent stayed blocked. Absent means no ask is open.
  /// Never an option name or a command line. Validated by `askOf`; anything
  /// that fails is no ask, never a 400. See migration 0014.
  ask?: unknown

  /// On a `kind: "task"` notice (ov-94): the id every platform replaces by,
  /// `t:<runner id>:<task key>`, and the thread it files under. Anything not
  /// matching `NOTICE_ID` is sent with no collapse id rather than refused.
  noticeId?: unknown
  /// The task notice's class: `decision`, `review`, `blocked`, `done` or
  /// `new`. Each device hears only the classes it kept on (`notify_events`).
  /// A class this relay doesn't know alerts nobody.
  event?: unknown
  /// How hard the alert interrupts: `time-sensitive`, `active` or `passive`.
  /// Absent or unknown is the class's own default (`levelOf`).
  level?: unknown
  /// A task decision's answer options, for the notification's buttons. At
  /// most three of at most forty characters; never on an agent's ask, whose
  /// option names can be a command line.
  options?: unknown
  /// `false` on an agent notice whose task notice carries the alert: card
  /// only, no banner. Absent or anything else alerts as before.
  alert?: unknown
  /// What to wake browsers for, when no other field says: see `wakeFor`.
  web?: unknown
  /// What that wake is about, sealed to the owner's browsers (ov-1926):
  /// kept as `sealedOf` reads it, never readable here.
  sealed?: unknown
  /// On a count notice (ov-310): each board with a plan. See `plan-glance.ts`.
  plan?: unknown
}

export interface Device {
  platform: string
  push_token: string
  environment: string | null
  live_activity_start_token: string | null
  /// 0 when this device has turned "When an agent finishes or fails" off. 1 or
  /// NULL both mean notify — NULL is every row that predates migration 0007 and
  /// every build too old to send the field.
  notify_on_done: number | null
  /// The task classes this device wants, comma-separated; NULL is
  /// `DEFAULT_TASK_EVENTS`. See migration 0017.
  notify_events: string | null
}

/// The five classes a task notice can be, in the order the apps list them.
export const TASK_EVENTS = ['decision', 'review', 'blocked', 'done', 'new'] as const

/// What a device that never said hears: a decision, a review and a block.
/// Done and New Task are off until someone turns them on.
export const DEFAULT_TASK_EVENTS: readonly string[] = ['decision', 'review', 'blocked']

/// The shape a notice id must have to become an `apns-collapse-id` (64 bytes
/// at most) and an FCM tag.
const NOTICE_ID = /^[A-Za-z0-9:._-]{1,64}$/

/// The longest option a notification button carries, and how many.
const OPTION_MAX = 40
const OPTIONS_MAX = 3

/// A registration's `notifyEvents` as the column stores it: the known classes
/// it names, in canonical order, comma-joined. `''` for an empty list, which
/// is every class off. NULL for anything that isn't a list, which the upsert
/// reads as "say nothing" and keeps what was there.
export function notifyEventsOf(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null
  return TASK_EVENTS.filter(event => raw.includes(event)).join(',')
}

/// Whether `device` wants a task notice of class `event`.
function wantsEvent(device: Device, event: string): boolean {
  return keepsEvent(device.notify_events, event)
}

/// A known class, or undefined.
function eventOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && (TASK_EVENTS as readonly string[]).includes(raw) ? raw : undefined
}

/// The interruption level for a task notice: the daemon's word when it is one
/// of the three, else the class's own default.
function levelOf(raw: unknown, event: string | undefined): string {
  if (raw === 'time-sensitive' || raw === 'active' || raw === 'passive') return raw
  if (event === 'decision') return 'time-sensitive'
  if (event === 'review' || event === 'blocked') return 'active'
  return 'passive'
}

/// A decision's options as they may cross: strings of 1 to 40 characters, the
/// first three. Anything else is dropped, not refused.
function optionsOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const kept = raw
    .filter((o): o is string => typeof o === 'string' && o.trim() !== '' && o.length <= OPTION_MAX)
    .slice(0, OPTIONS_MAX)
  return kept.length > 0 ? kept : undefined
}

/// The machine holding this token, or the response to send instead.
///
/// The daemon half of `requireAccount`, and deliberately shaped the same way:
/// the two credentials in this service are not interchangeable — a session says
/// WHO, a daemon token says WHICH MACHINE, and it names an account only because
/// a signed-in person once paired it. Every route that trusts a machine goes
/// through here, so there is one place that decides what a machine is.
///
/// Expiry checked in the WHERE clause, not after: a token that has run out is a
/// token that does not exist. NULL means a pairing issued before expiries
/// existed, which keeps working — logging those machines out to introduce a
/// policy would break a feature people had just set up.
///
/// `label` comes along because it is the machine's name, which is one of the
/// three things a Live Activity's card says.
export async function requireDaemon(
  request: Request,
  env: Env,
): Promise<{ id: string; account_id: string; label: string } | Response> {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return json({ error: 'unauthorized' }, 401)

  const daemon = await env.DB.prepare(
    `SELECT id, account_id, label FROM daemons
     WHERE token_hash = ? AND (expires_at IS NULL OR expires_at > ?)`,
  )
    .bind(await sha256(token), Date.now())
    .first<{ id: string; account_id: string; label: string }>()
  if (!daemon) return json({ error: 'unauthorized' }, 401)
  return daemon
}

async function notify(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  const body = await request.json<Notification>()
  // An agent notice or a decision is an alert, and an alert with no title is a
  // banner iOS may draw blank. A count has nothing to say to a person, and a
  // kind this relay has never heard of is not going to be shown to one.
  const kind = typeof body.kind === 'string' ? body.kind : undefined
  const alerts = kind === undefined || kind === 'decision' || kind === 'task'
  if (alerts && !body.title) return json({ error: 'title' }, 400)
  // A task notice's class, id, level and options (ov-94). Each is checked
  // here and dropped when it fails, never refused: the daemon ships apart.
  // A decision with no `event` is a runner older than ov-94, and alerts as it
  // always has. Only `kind: "task"` is a task notice: the dual-sent decision
  // that carried the notice's fields is no longer read (ov-108).
  const taskLike = kind === 'task'
  const event = taskLike ? eventOf(body.event) : undefined
  const noticeId = taskLike && typeof body.noticeId === 'string' && NOTICE_ID.test(body.noticeId)
    ? body.noticeId
    : undefined
  const options = event === 'decision' ? optionsOf(body.options) : undefined

  // A misconfigured deployment, said out loud rather than delivered as silence.
  //
  // `apns-topic` must equal the receiving app's bundle id and each channel has
  // its own, so a relay deployed as one channel holding another's topic has
  // every push rejected by APNs — with `sendApns` returning false and the
  // daemon told only that a notification "failed". This is the one secret whose
  // wrongness is invisible, and it is invisible on the path people are least
  // likely to be watching.
  //
  // 500, not 400: nothing is wrong with what the machine asked for. Refused
  // before any device is read, because delivering to none of them and calling
  // it a delivery is the failure being prevented.
  const misconfigured = topicMismatch(env)
  if (misconfigured) {
    console.error(`relay misconfigured: ${misconfigured}`)
    return json({ error: 'relay misconfigured', detail: misconfigured }, 500)
  }

  // This machine's count, before anything reads the sum: the card this notice
  // moves has to carry the count this notice brought.
  //
  // Overwritten, never added to. The count is a reading of what is waiting on
  // this runner now, so the newest one is the whole truth about this machine
  // and the one before it is simply out of date. A notice that carries no
  // count — a runner older than the rollup, or a value that is not a count —
  // leaves the last one where it was.
  const needsYou = numeric(body.needsYou)
  const reviews = numeric(body.reviews)
  const prReviews = numeric(body.prReviews)
  // Which runner this token is, stamped before the count so the count is read
  // as that runner's. Written only when it changes, which is once per token.
  const install = await installKey(daemon.account_id, body.install)
  if (install !== null) {
    await env.DB.prepare(
      `UPDATE daemons SET install_id = ? WHERE id = ? AND install_id IS NOT ?`,
    )
      .bind(install, daemon.id, install)
      .run()
  }
  // What this token last said, read before it is overwritten, so a notice can
  // tell a count that moved from one told again. See below. Of every kind: an
  // agent's working or done notice is often the first to bring a lower count,
  // and `forgetNeeds` must see that drop (ov-1926).
  const was = needsYou !== null
    ? await env.DB.prepare(`SELECT needs_you, reviews, pr_reviews FROM daemons WHERE id = ?`)
        .bind(daemon.id)
        .first<{ needs_you: number | null; reviews: number | null; pr_reviews: number | null }>()
    : null
  const told = was?.needs_you ?? null
  // A review count that moved is news on its own: it changes the card's "to
  // review" and no needs-you item (ov-181).
  // So is a moved pull-request count: another runner's maximum may change the
  // card's total though this runner's own total did not (ov-590).
  const reviewsMoved = was !== null &&
    ((reviews !== null && reviews !== was.reviews) || prReviews !== was.pr_reviews)
  if (needsYou !== null) {
    await env.DB.prepare(
      `UPDATE daemons SET needs_you = ?, needs_you_at = ?, reviews = COALESCE(?, reviews),
       pr_reviews = ? WHERE id = ?`,
    )
      .bind(needsYou, Date.now(), reviews, prReviews, daemon.id)
      .run()
    // Before any wake below, which brings this runner's fresh summary.
    await forgetNeeds(env, daemon.account_id, install, told, needsYou)
    // Re-pairing replaces, never adds. Every other token of this install is
    // this runner under an older pairing, and this count is its whole truth
    // now. `readFleet` already keeps only the newest per install; this stops
    // the table holding a count nobody will read.
    if (install !== null) {
      await env.DB.prepare(
        `UPDATE daemons SET needs_you = NULL, needs_you_at = NULL, reviews = NULL, pr_reviews = NULL
         WHERE account_id = ? AND install_id = ? AND id != ?`,
      )
        .bind(daemon.account_id, install, daemon.id)
        .run()
    }
  }
  const leadMoved = await storePlan(env.DB, daemon, install, body.plan)

  const devices = await env.DB.prepare(
    `SELECT platform, push_token, environment, live_activity_start_token, notify_on_done,
            notify_events
     FROM devices WHERE account_id = ?`,
  )
    .bind(daemon.account_id)
    .all<Device>()

  // A working state moves the card and nothing else — it may even create the
  // card, but it never sends an alert push. The rule that a working agent must
  // not buzz is unchanged; only the card is new — and an agent being busy is the
  // normal case, so a banner for it is a banner people switch off, taking the
  // blocked and done ones with it.
  //
  // `delivered` therefore stays 0 for a working notify, which the daemon treats
  // as a success: the 200 is what it checks, not the count. The same is now true
  // of a `done` notify where every device has opted out, and for the same
  // reason — nothing is wrong, nobody wanted to hear it.
  let delivered = 0
  // `alert: false` is an agent notice whose task notice carries the banner
  // (ov-94): the card below still moves, nothing buzzes. A task notice of a
  // class this relay doesn't know buzzes nobody either.
  const quiet = body.alert === false || (taskLike && event === undefined)
  // Sent beside the rest, and waited for at the end: the runner logs the result.
  const wake = wakeFor(body, kind, event, quiet)
  if (body.web === 'main_green') await forget(env, daemon.account_id, 'main_red', install)
  const sealed = sealedOf(body.sealed)
  let woken = wake && wakeOwner(env, daemon.account_id, wake, sealed, install).catch(() => null)
  if (woken) ctx?.waitUntil(woken)
  if (alerts && body.status !== 'working' && !quiet) {
    for (const device of devices.results ?? []) {
      // "When an agent finishes or fails", off. Per device inside the loop and
      // not per request outside it, because one account can hold devices that
      // disagree: a phone that should stay quiet and a watch that should not.
      //
      // Only on `done`. A `blocked` agent has stopped and is waiting, which is
      // the other toggle's business and the reason this product exists — reading
      // this column on any other branch would take failures away from someone
      // who only silenced the endings.
      if (!taskLike && body.status === 'done' && device.notify_on_done === 0) continue
      // A task notice goes only where its class is on.
      if (taskLike && !wantsEvent(device, event!)) continue
      const ok = await sendPush(
        env,
        device.platform,
        device.push_token,
        {
          title: body.title,
          subtitle: body.subtitle ?? '',
          terminal: kind === 'task' ? '' : body.terminal ?? '',
          status: kind === 'task' ? undefined : body.status,
          label: body.label,
          failed: body.failed,
          kind,
          task: typeof body.task === 'string' ? body.task.slice(0, 64) : undefined,
          // A decision's, a task notice's and an agent's (ov-183), and only
          // if it looks like a runner id: the heartbeat's own test, so a stray
          // value is no id rather than a 400.
          runner: typeof body.runner === 'string'
            && /^[A-Za-z0-9-]{1,64}$/.test(body.runner)
            ? body.runner.toLowerCase()
            : undefined,
          event,
          noticeId,
          level: taskLike ? levelOf(body.level, event) : undefined,
          options,
        },
        device.environment,
      )
      if (ok) delivered += 1
      await record(
        env.METRICS,
        env.ANALYTICS_SALT,
        ok ? 'notification_sent' : 'notification_failed',
        daemon.account_id,
        { platform: device.platform, ok },
      )
    }
  }

  // The lock screen comes second, and never at the alert's expense.
  //
  // After the loop above so that a Live Activity push cannot delay or displace
  // the alert, and swallowed so that a dead activity token cannot turn a
  // notification that WAS delivered into a 500 — the daemon would retry it, and
  // the user would be interrupted twice for one event.
  //
  // Every device, including one that just had its alert skipped. `done` is the
  // only thing that has ever taken a live card down — see `watch.rs` — so a
  // device that silenced the banner and kept the card would be left with a lock
  // screen reading "Working" over an agent that stopped ten minutes ago. Skip
  // the alert, never the card.
  //
  // Only an agent notice is ABOUT an agent, so only one can write a row or
  // start a card. Every other kind changes the count and nothing else, and the
  // card, if one is up, is moved in place to say so — silently, because a
  // decision's interruption is the alert above and a count has none.
  try {
    if (kind === undefined) {
      await pushActivity(env, daemon, body, devices.results ?? [])
    } else if (taskLike) {
      // A task notice moves the card only when the count it brings is news:
      // every refresh is a priority-10 push to every device, and most task
      // notices change nothing the card shows.
      if ((needsYou !== null && needsYou !== told) || reviewsMoved) await refreshCard(env, daemon.account_id)
    } else if (kind === 'ask') {
      // The card moves only when the notice changed what it shows: the
      // header's count, or the headline's own ask. Every refresh is a
      // priority-10 push drawn from the budget the alerts depend on, and the
      // daemon stamps a count on every notice, told again or not.
      const changed = await rememberAsk(env, daemon, install, body)
      if (changed !== null && body.ask && body.alert !== false) {
        woken = wakeOwner(env, daemon.account_id, 'needs_you', sealed, install).catch(() => null)
        ctx?.waitUntil(woken)
      }
      const counted = (needsYou !== null && needsYou !== told) || reviewsMoved
      if (counted || changed !== null) {
        await refreshCard(env, daemon.account_id, headline =>
          counted || headline.terminal === changed)
      }
    } else if (kind !== 'count' || leadMoved || (needsYou !== null && needsYou !== told) || reviewsMoved) {
      // A count that moved nothing the card shows pushes nothing (ov-310 M3).
      await refreshCard(env, daemon.account_id)
    }
  } catch (error) {
    console.error('live activity push failed', error)
  }

  // Version alongside last-seen, and from the same request, because a machine
  // that notifies is a machine that is running — which is exactly when what it
  // is running is worth recording.
  await env.DB.prepare(
    `UPDATE daemons SET last_seen_at = ?, version = COALESCE(?, version) WHERE id = ?`,
  )
    .bind(
      Date.now(),
      typeof body.version === 'string' ? body.version.slice(0, 64) : null,
      daemon.id,
    )
    .run()

  const web = await woken
  return json(web ? { delivered, web } : { delivered })
}

// MARK: - The runner heartbeat (ov-53)

/// How often a runner may promise to beat, in seconds.
///
/// A promise is what `/v1/pulse` hands a widget to judge silence by, so one
/// the relay can't hold a runner to is clamped rather than refused: a beat
/// every second would be a D1 write every second, and a beat every day would
/// let a runner stopped since breakfast read as live. The shipped daemon says
/// 300; see `push::BEAT_EVERY`.
const BEAT_EVERY_MIN_S = 60
const BEAT_EVERY_MAX_S = 60 * 60

/// A runner saying it's alive, and nothing else.
///
/// The daemon token authenticates it exactly as `/v1/notify` does, and it
/// lands on the same `last_seen_at` a notice stamps. What it adds is the
/// promise, `beat_every`, which is what tells a runner that beats and went
/// quiet from one too old ever to beat (migration 0015). No push, no card, no
/// roster row: a beat is a write to one row.
async function heartbeat(request: Request, env: Env): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  // Bounded (ov-510). A beat is a name and a few numbers; the key inventory
  // rides on it, and the daemon cuts that to 256 KB however much text a file
  // holds. The read stops at `HEARTBEAT_READ_MAX` whatever the headers say.
  // An inventory over its own limit is dropped and the beat still lands: a
  // list too big to take must not take the runner offline. A beat that is big
  // without it is refused.
  const text = await readLimited(request, HEARTBEAT_READ_MAX)
  if (text === null) return json({ error: 'too large' }, 413)
  let body: {
    beatEvery?: unknown
    install?: unknown
    version?: unknown
    name?: unknown
    runner?: unknown
    withdrawn?: unknown
    inventory?: unknown
  }
  try {
    body = JSON.parse(text)
  } catch {
    return json({ error: 'body' }, 400)
  }
  if (!body || typeof body !== 'object') return json({ error: 'body' }, 400)
  const { inventory: reported, ...beatOnly } = body
  if (JSON.stringify(beatOnly).length > HEARTBEAT_BEAT_MAX) return json({ error: 'too large' }, 413)
  if (JSON.stringify(reported ?? null).length > HEARTBEAT_INVENTORY_MAX) body.inventory = undefined

  // Unpaired on purpose: the runner is fine and is no longer to be reported
  // on. `beat_every` back to NULL takes it out of the pulse, so the widget
  // says nothing about it rather than "lost touch". A withdrawal that never
  // arrives costs a day of "lost touch" at most: the pulse drops a runner
  // silent for `ROW_RETENTION_MS`.
  if (body.withdrawn === true) {
    // Every pairing of this runner, not only the token that asked (ov-77).
    // A runner paired twice leaves a stale row under its old token, still
    // promising a beat and long silent; the pulse takes the newest beating row
    // per install, so that one would win and read "lost touch" for a day.
    // The runner is the install the daemon names in the withdrawal, hashed
    // with this account like every install id, or failing that the one this
    // token's row already holds (an older daemon names none). Scoped to the
    // account either way. A token that never beat and names nothing withdraws
    // its own row alone.
    const named = await installKey(daemon.account_id, body.install)
    await env.DB.prepare(
      `UPDATE daemons SET beat_every = NULL, plan = NULL, plan_at = NULL
       WHERE id = ?1 OR (account_id = ?2 AND install_id IS NOT NULL
         AND (install_id = ?3
              OR install_id = (SELECT install_id FROM daemons WHERE id = ?1)))`,
    )
      .bind(daemon.id, daemon.account_id, named)
      .run()
    // Nor will it ever say that what it sealed was handled (ov-1926).
    await env.DB.prepare(
      `DELETE FROM account_notices WHERE account_id = ?2 AND (source = ?3 OR source = (SELECT install_id FROM daemons WHERE id = ?1))`,
    )
      .bind(daemon.id, daemon.account_id, named)
      .run()
    return json({ ok: true })
  }

  const promised = typeof body.beatEvery === 'number' && Number.isFinite(body.beatEvery)
    ? Math.round(body.beatEvery)
    : 300
  const beatEvery = Math.min(BEAT_EVERY_MAX_S, Math.max(BEAT_EVERY_MIN_S, promised))
  // The install id keys the runner, as on a notice, so two tokens of one
  // runner are one runner in the pulse too. Rewritten on every beat, and
  // COALESCEd so a beat without one never erases it.
  const install = await installKey(daemon.account_id, body.install)
  // Which runner, as a phone knows it (`Host.runner_id`), hashed with the
  // account like the install id: the pulse hands the hash to a watch, which
  // hashes its own agents' runner ids to match (ov-71).
  const runnerKey = typeof body.runner === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(body.runner)
    ? await sha256(`runner:${daemon.account_id}:${body.runner.toLowerCase()}`)
    : null
  // What the runner calls itself, which the phone prefers to the pairing
  // label. Trimmed and cut to 64 characters; an empty or absent one keeps
  // the last.
  const name = typeof body.name === 'string' && body.name.trim()
    ? [...body.name.trim()].slice(0, 64).join('')
    : null

  await env.DB.prepare(
    `UPDATE daemons SET last_seen_at = ?, beat_every = ?,
                        install_id = COALESCE(?, install_id),
                        runner_key = COALESCE(?, runner_key),
                        name = COALESCE(?, name),
                        version = COALESCE(?, version)
     WHERE id = ?`,
  )
    .bind(
      Date.now(),
      beatEvery,
      install,
      runnerKey,
      name,
      typeof body.version === 'string' ? body.version.slice(0, 64) : null,
      daemon.id,
    )
    .run()
  // A new directory token has beaten, so it is installed: retire the old-way
  // tokens its register or claim noted (ov-529). Never the beat's failure.
  await retireOldTokens(env, daemon, body.install).catch(error => console.error('old tokens', error))
  // Which runner row a browser's grant is (migration 0041, ov-1719): rows
  // from before it learn their key here. Never the beat's failure.
  if (typeof body.install === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(body.install)) {
    const raw = body.install
    await (async () => stampGrantKey(env, daemon.id, await grantKey(raw), await directoryInstallKey(raw)).run())()
      .catch(error => console.error('grant key', error))
  }
  // The keys on the runner (ov-510), for the runner this token belongs to and
  // no other. `inventory: "send"` asks for the list a hash alone didn't cover.
  // Never the beat's failure: it has already landed.
  const inventory = await takeInventory(env, daemon.id, body.inventory).catch(error => {
    console.error('inventory', error)
    return undefined
  })
  return json(inventory ? { ok: true, inventory } : { ok: true })
}

/// Which of an account's runners are beating, what each calls itself, and how
/// long ago each was heard.
///
/// Read by a phone's widget, which can't see the app's links while the app is
/// suspended, with the device's pulse token (see `registerDevice`). It reads
/// names and ages on its own account, and each finished agent's outcome
/// (`turns`, `pulseTurns`), and nothing else.
///
/// **An age, not a timestamp**, so the phone's clock never enters it: the
/// relay's clock stamped the beat and the relay's clock measures from it.
///
/// Only runners that promised a beat (`beat_every` set): a runner too old to
/// beat is silent by construction, and the widget keeps today's hedge for it;
/// so is one withdrawn on purpose (`/v1/heartbeat` with `withdrawn`).
/// One entry per runner, by install id where it sent one, and the newest beat
/// among its tokens. A runner silent for `ROW_RETENTION_MS` is left out, the
/// age at which the relay forgets its roster rows as well.
///
/// Whether a runner is quiet is the phone's call, not this route's:
/// `RunnerPulse.quietAfter` in AgentKit. The relay states the same rule once
/// more, `quietAfterMs`, only for the Live Activity, which can't ask.
async function pulse(request: Request, env: Env): Promise<Response> {
  const header = request.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return json({ error: 'unauthorized' }, 401)
  const device = await env.DB.prepare(`SELECT account_id FROM devices WHERE pulse_hash = ?`)
    .bind(await sha256(token))
    .first<{ account_id: string }>()
  if (!device) return json({ error: 'unauthorized' }, 401)

  const now = Date.now()
  const beating = await env.DB.prepare(
    `SELECT id, label, name, install_id, runner_key, last_seen_at, beat_every FROM daemons
     WHERE account_id = ? AND beat_every IS NOT NULL AND last_seen_at >= ?
       AND (expires_at IS NULL OR expires_at > ?)`,
  )
    .bind(device.account_id, now - ROW_RETENTION_MS, now)
    .all<{
      id: string
      label: string
      name: string | null
      install_id: string | null
      runner_key: string | null
      last_seen_at: number
      beat_every: number
    }>()

  const newest = new Map<
    string,
    {
      label: string
      name: string | null
      runner_key: string | null
      last_seen_at: number
      beat_every: number
    }
  >()
  for (const row of beating.results ?? []) {
    const runner = row.install_id !== null ? `install:${row.install_id}` : `daemon:${row.id}`
    const held = newest.get(runner)
    if (!held || row.last_seen_at > held.last_seen_at) newest.set(runner, row)
  }
  const plan = await leadPlan(env.DB, device.account_id, now)
  return json({
    ...(plan ? { plan } : {}),
    turns: await pulseTurns(env.DB, device.account_id),
    runners: [...newest.values()]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(row => ({
        label: row.label,
        name: row.name,
        heardAgo: Math.max(0, now - row.last_seen_at),
        beatEvery: row.beat_every,
        // Which runner, as a key only this account can make. See `heartbeat`.
        runner: row.runner_key,
      })),
  })
}

/// How many terminals one retirement request may name.
///
/// A runner sweeps its whole fleet the first time it can account for each
/// terminal after starting, so the largest honest request is one id per pane on
/// the machine. A hundred is several times the biggest fleet anyone runs and
/// still small enough that this route cannot become a way to make the worker
/// spend a minute reading one caller's body.
///
/// It is a bound and not a truncation the caller has to notice: the runner sends
/// its sweep in requests of this size — see `push::RETIRE_BATCH` — so a fleet
/// past the bound arrives as two requests rather than as a card nobody mentions
/// again. That agreement matters more than it did: there is one card now, so a
/// sweep whose ids were silently cut past this bound could drop the ONE id that
/// names its leader rather than one of many.
///
/// It no longer has anything to do with D1's hundred-parameter statement limit,
/// which is what bounded it when this route ran a query per named terminal. The
/// query is now one read of one row and the ids are matched in memory.
const RETIRE_LIMIT = 100

/// Take down the card if the run behind it has ended.
///
/// The counterpart to `/v1/notify`, under the same path because it carries the
/// same credential and no other route does: a machine token, which names an
/// account and nothing else. It is a different VERB on the same table — notify
/// says what happened, this says what is no longer happening — and it exists
/// because only one side of this pair knows each half of the answer. The relay
/// knows which card is up, in `install_cards`; only the runner knows whether
/// there is still a run behind one, and a card whose run has gone has nobody
/// left to end it.
///
/// Two ways that used to happen, both of which left a card on the lock screen
/// reading "Waiting for your answer" for an agent that was not waiting:
///
///   - the terminal went away while its card was up. `Watcher::sample` drops
///     the state it holds for a terminal that has left the fleet, and the
///     transition that would have sent `done` can no longer be observed, because
///     there is nothing left to observe it on.
///   - the daemon restarted. Its map of what each terminal was doing is rebuilt
///     empty, so the SAME transition never happens: the agent that was blocked
///     before the restart is simply the agent it first sees, and a first sighting
///     is not a change. Every runner update orphaned every card that was up.
///
/// **The runner still names TERMINALS, and that has not changed with the card.**
/// It names them because it is the side that knows whether a run is still behind
/// one, and it has no idea which of them the card is currently about. What
/// changed is the answer: with one card per install there is exactly one
/// terminal in this list that can take a card down — the one the card is
/// LEADING with. Naming any of the others is naming a terminal this card was
/// never about, and ending it would clear the lock screen of an agent that is
/// still running because a different agent stopped.
///
/// That is also what preserves the two behaviors built on this route:
///
///   - the four orphan paths from the sweep above all name the terminal whose
///     run has gone. If the card was leading with it, it comes down; if it was
///     not, the card was already about somebody else and is still true.
///   - `Done` for an agent the person is demonstrably watching retires rather
///     than notifies, so that suppressing its alert does not leave "Working"
///     sitting over a stopped agent. Same rule, same outcome: if that agent led
///     the card the card goes, and if it did not, the card belongs to another
///     agent and stays. The next `working` push from any surviving agent starts
///     a fresh card within a tick either way.
///
/// Silent, and that is the point of not folding it into `/v1/notify`. Nothing
/// here alerts: no device push goes out, and the activity push carries no alert
/// dictionary. A card coming down is not news — the person either closed the
/// pane themselves or updated their runner — and a buzz per orphaned card on a
/// restart would be this feature interrupting somebody to announce its own
/// housekeeping.
///
/// A card it cannot ADDRESS is deleted and left to the `stale-date` its start
/// carried, exactly as `done` does, and for the same reason: an update token
/// exists only once the app has run and reported it, and no amount of asking
/// makes one out of a card that has never been addressable. The row goes either
/// way, because the row's whole meaning is "a card the relay believes is up" —
/// and keeping one for a card nothing can reach would refuse this install a card
/// for every run that followed.
async function retireActivities(request: Request, env: Env): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  const body = await request.json<{ terminals?: unknown }>()
  // A 400 rather than a shrug, unlike the unknown `status` in `pushActivity`:
  // there is no forward-compatibility story to protect here, because a request
  // that names no terminals is asking for nothing at all.
  if (!Array.isArray(body.terminals)) return json({ error: 'terminals' }, 400)
  const terminals = body.terminals
    .filter((terminal): terminal is string => typeof terminal === 'string' && terminal !== '')
    .slice(0, RETIRE_LIMIT)
  if (terminals.length === 0) return json({ retired: 0 })

  // The runs behind these terminals are over, so their rows leave the roster.
  //
  // This has to happen whether or not a card comes down. A row nothing retires
  // would go on being counted in the header — "3 in flight" over a runner that
  // restarted an hour ago — until `ROW_RETENTION_MS` forgot it, and the whole
  // reason this route exists is that only the runner knows a run has ended.
  //
  // Scoped to the account the token names, the same as every read a machine can
  // reach: a runner says which terminals, never whose. Two runners cannot mint
  // the same UUID, but the account clause is what makes that a fact about this
  // query rather than a fact about UUIDs.
  // In chunks, because D1 refuses a statement with more than a hundred bound
  // parameters and `RETIRE_LIMIT` is a hundred on its own. That limit is the one
  // this route used to iterate around and stopped needing when it became a
  // single-row read; it is back for this DELETE, so it is honored explicitly
  // rather than being a thing the largest honest sweep discovers in production.
  const PARAMETERS = 90
  for (let at = 0; at < terminals.length; at += PARAMETERS) {
    const chunk = terminals.slice(at, at + PARAMETERS)
    await env.DB.prepare(
      `DELETE FROM live_activities
       WHERE account_id = ? AND terminal IN (${chunk.map(() => '?').join(',')})`,
    )
      .bind(daemon.account_id, ...chunk)
      .run()
  }

  const running = await env.DB.prepare(
    `SELECT update_token, environment, leader_terminal FROM install_cards
     WHERE account_id = ?`,
  )
    .bind(daemon.account_id)
    .first<{ update_token: string; environment: string | null; leader_terminal: string | null }>()
  if (!running) return json({ retired: 0 })

  // **What ends a card is an empty fleet, not a named leader.**
  //
  // It used to be the leader's name in this list, because a card could only be
  // about one agent and losing that agent lost the card. With a row each, a
  // retired terminal is a row leaving the roster — already done above — and the
  // card is still true about everybody else. So the card comes down when there
  // is nobody left for it to be about, and the sweep of a runner that restarted
  // no longer clears the lock screen of three agents on another runner that did
  // not.
  //
  // A card whose HEADLINE was retired while others are still running is left
  // where it is rather than re-composed here. It is naming an agent that has
  // stopped, for as long as it takes any surviving agent to push — ten seconds
  // at most, since a working agent refreshes its card on that clock. Silently
  // re-pushing here would mean this route composing a card state, which is the
  // one thing it has never done: it says what is no longer happening, and
  // `/v1/notify` says what is.
  const { rows: left } = await readFleet(env, daemon.account_id, Date.now())
  if (left.some(row => row.status === 'blocked' || row.status === 'working')) {
    return json({ retired: 0 })
  }

  if (running.update_token !== TOKEN_UNKNOWN) {
    await deliverActivity(env, daemon.account_id, running.update_token, running.environment, {
      event: 'end',
      // Nothing to say, because nothing is being reported: the card comes down
      // at once — see `Dismissal` — so this state exists only because the app's
      // `ContentState` has to decode, and a detail line would be a sentence
      // about a run the runner has just said it cannot account for. The leader's
      // own fields go out empty for the same reason: there is no leader left to
      // name, and the card is gone before anything could be read off it.
      state: { terminal: '', label: '', machine: '', status: 'done', detail: '' },
      dismissal: 'immediate',
    })
  }
  await env.DB.prepare(`DELETE FROM install_cards WHERE account_id = ?`)
    .bind(daemon.account_id)
    .run()

  // What was actually taken down, not what was asked about. A runner sweeps
  // every terminal it cannot account for and at most one of them is the card's
  // leader, so this is 0 or 1 where it used to be a tally — which is the number
  // worth logging either way.
  return json({ retired: 1 })
}

// MARK: - Helpers

export { requireAccount, requireSession } from './session'

export { visitorKey } from './auth-limit'

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export function json(body: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extra },
  })
}
