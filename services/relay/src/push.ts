/// Delivering to Apple and Google.
///
/// Both transports live behind one call so that everything above them — and the
/// daemon in particular — never learns which kind of phone it is talking to.
/// The daemon says what happened; where that lands is this file's business.

import type { PlanLead } from './plan-glance'

export interface Payload {
  title: string
  subtitle: string
  /// The terminal to open. Enough to make the notification actionable and
  /// nothing more.
  ///
  /// What comes with it is one composed line at a time — `subtitle` is the
  /// agent's question while it is blocked and its composed signal rung while
  /// it works, redacted and cut to a sidebar's width by the runner before it
  /// ever leaves. Never the transcript itself, never a command line, never raw
  /// output.
  ///
  /// Repeatedly, though, and that is worth knowing: a `working` notice moves
  /// the live card for the whole length of a run, so this interface sees a
  /// slow drip of one agent's headline rather than the two lines a run used to
  /// send. Nothing here is stored or logged — see `notify` in `index.ts` — so
  /// the relay stays a delivery service that cannot leak a conversation it
  /// never held.
  terminal: string
  /// `working`, `blocked` or `done`, and the agent's name.
  ///
  /// Not for display — the title and body already say it in a sentence. These
  /// are for the phone's notification service extension, which folds them into
  /// the snapshot its widgets render so that a lock screen widget agrees with
  /// the banner that just arrived. Optional because a daemon built before them
  /// sends neither, and gets exactly the behavior it always got.
  ///
  /// `status` is no longer only forwarded, and the paragraph above was written
  /// when it was. `androidChannel` DECIDES on it: it is the one field that says
  /// whether a push may break a Focus on an Android phone, so a daemon that
  /// stops sending it does not merely lose a widget's glyph — it drops every
  /// blocked agent back to the quiet channel. `label` and `failed` are still
  /// only ever forwarded, and only to Apple.
  status?: string
  label?: string
  /// Whether the turn behind a `done` ended badly.
  ///
  /// Beside `status` rather than inside it because the relay's own decision —
  /// raise a card, move it, dismiss it — is the same either way: a failed turn
  /// is over exactly as a finished one is. This is only ever forwarded, for the
  /// extension, which has a status word and nothing else to draw a mark from
  /// and would otherwise put a `✓` on an agent that died.
  ///
  /// Optional forever, like the two above: a daemon built before it sends
  /// nothing and gets exactly the behavior it always got.
  failed?: boolean
  /// What the notice is, when it is not about an agent, and the task it names.
  ///
  /// `kind: "decision"` and `task: "bil-7"` for a task waiting on a decision,
  /// which has no terminal to open — so these are what a tap on it opens
  /// instead. Forwarded, never acted on here beyond `androidChannel`, and
  /// absent from an agent's notice exactly as they always were. Neither is
  /// content: a fixed word, and a key the runner minted.
  kind?: string
  task?: string
  /// The runner a decision's task is on, as a phone knows it
  /// (`Host.runner_id`), so a key on two runners opens the right one.
  /// Forwarded as sent, never stored. A UUID the daemon derived from its
  /// install id: it names no person, path or host.
  ///
  /// A task notice (`kind: "task"`, ov-94) carries it too, for the same
  /// reason, and an agent notice (ov-183), so a tap waits for the runner its
  /// pane is on rather than searching every one.
  runner?: string
  /// A task notice's class: `decision`, `review`, `blocked`, `done` or `new`.
  /// Picks the Android channel, and tells the apps which buttons to draw.
  event?: string
  /// The id a newer notice about the same task replaces by: APNs's
  /// `apns-collapse-id` and `thread-id`, FCM's `tag`. Already checked against
  /// `NOTICE_ID` by `notify`; absent when it failed.
  noticeId?: string
  /// `time-sensitive`, `active` or `passive`, a task notice's alone. An
  /// agent notice keeps the time-sensitive level it always had.
  level?: string
  /// A task decision's answer options, for the notification's buttons.
  options?: string[]
}

/// Which of Apple's two push services issued a device's token.
///
/// A build signed locally carries `aps-environment: development`, so APNs gives
/// it a SANDBOX token, and the production service answers a sandbox token with
/// BadDeviceToken. Posting everything to `api.push.apple.com` therefore meant
/// push was dead for every dev-signed build while looking, from the relay's
/// side, like a device that had simply gone away.
export type Environment = 'development' | 'production'

/// Whether a client named an environment the relay knows.
///
/// Used to reject anything else at the routes rather than fall through to
/// production, because falling through reinstates exactly the bug above and
/// does it silently.
export function isEnvironment(value: unknown): value is Environment {
  return value === 'development' || value === 'production'
}

/// Anything that is not 'development' is production, and that includes NULL:
/// every device registered before the column existed was registered by a build
/// that could only have been talking to the production service.
export function apnsHost(environment: string | null | undefined): string {
  return environment === 'development' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
}

/// The suffix a channel's bundle identifier carries. Stable has none.
const CHANNEL_SUFFIX: Record<string, string> = {
  stable: '',
  preview: '.preview',
  canary: '.canary',
  local: '.local',
}

/// Whether this deployment's APNs topic belongs to the channel it was deployed
/// as, and what is wrong when it does not.
///
/// There is one relay per channel and `apns-topic` MUST equal the receiving
/// app's bundle identifier, which differs per channel. A relay deployed as
/// `canary` holding the stable topic therefore reproduces exactly the bug the
/// partition exists to prevent: APNs rejects every push for a token/topic
/// mismatch, and nothing anywhere says so — `sendApns` returns a boolean and
/// the daemon is told only that a notification "failed".
///
/// Six secrets have to be right per environment and this is the one whose
/// wrongness is invisible, so it is worth the twenty lines to make it loud.
///
/// Checked by SUFFIX rather than against a computed identifier: this service
/// does not know what the app is called, and a check that had to be told would
/// be a second copy of the bundle id scheme to keep in step. Asking only
/// whether the shape agrees with the channel catches the real mistake — a topic
/// belonging to the wrong channel — without inventing a dependency.
export function topicMismatch(env: {
  CHANNEL?: string
  APNS_TOPIC?: string
}): string | null {
  const channel = env.CHANNEL
  const topic = env.APNS_TOPIC
  // A deployment that never declared a channel is one made before this check,
  // and every one of those is the stable relay. Nothing to compare it against,
  // and refusing on absence would take push down on the one channel that must
  // never lose it.
  if (!channel || !topic) return null

  const suffix = CHANNEL_SUFFIX[channel]
  if (suffix === undefined) {
    return `CHANNEL is "${channel}", which is not a channel this relay knows.`
  }

  const others = Object.entries(CHANNEL_SUFFIX)
    .filter(([name, value]) => name !== channel && value !== '')
    .map(([, value]) => value)

  if (suffix === '') {
    // Stable's topic is the bare identifier, so the mistake to catch is a topic
    // wearing SOMEBODY ELSE'S suffix.
    const wrong = others.find(other => topic.endsWith(other))
    return wrong
      ? `APNS_TOPIC "${topic}" ends with "${wrong}", but this relay is deployed as stable.`
      : null
  }

  return topic.endsWith(suffix)
    ? null
    : `APNS_TOPIC "${topic}" does not end with "${suffix}", but this relay is deployed as ${channel}.`
}

export async function sendPush(
  env: any,
  platform: string,
  token: string,
  payload: Payload,
  environment: string | null,
): Promise<boolean> {
  return platform === 'apns'
    ? sendApns(env, token, payload, environment)
    : sendFcm(env, token, payload)
}

// MARK: - Apple

async function sendApns(
  env: any,
  token: string,
  payload: Payload,
  environment: string | null,
): Promise<boolean> {
  const jwt = await apnsToken(env)
  const passive = payload.level === 'passive'
  const response = await fetch(`https://${apnsHost(environment)}/3/device/${token}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${jwt}`,
      'apns-topic': env.APNS_TOPIC,
      'apns-push-type': 'alert',
      // Time-sensitive so an agent that is BLOCKED can break a Focus. It has
      // stopped and will stay stopped until answered, which is the definition
      // of the thing this interruption level exists for.
      'apns-priority': passive ? '5' : '10',
      // A newer notice about the same task replaces this one rather than
      // stacking under it (ov-94): the collapse id becomes the delivered
      // request's identifier, which the apps' own local posts use too.
      ...(payload.noticeId ? { 'apns-collapse-id': payload.noticeId } : {}),
    },
    body: JSON.stringify({
      aps: {
        alert: { title: payload.title, body: payload.subtitle },
        // A passive notice lands in the list without a sound.
        ...(passive ? {} : { sound: 'default' }),
        'interruption-level': payload.level ?? 'time-sensitive',
        // One thread per task; an agent's is its terminal, as before.
        'thread-id': payload.noticeId ?? payload.terminal,
        // Without this the notification service extension is never invoked,
        // and the phone's widgets stay on whatever the app last wrote — which
        // on a phone nobody has opened today is nothing at all. It costs the
        // extension roughly thirty milliseconds and changes nothing about how
        // the banner looks.
        'mutable-content': 1,
      },
      // A task is not a pane: no terminal to open, and none for the
      // extension to fold into a widget.
      ...(payload.terminal ? { terminal: payload.terminal } : {}),
      status: payload.status,
      label: payload.label,
      failed: payload.failed,
      ...(payload.kind ? { kind: payload.kind } : {}),
      ...(payload.task ? { task: payload.task } : {}),
      ...(payload.runner ? { runner: payload.runner } : {}),
      ...(payload.event ? { event: payload.event } : {}),
      ...(payload.noticeId ? { noticeId: payload.noticeId } : {}),
      ...(payload.options ? { options: payload.options } : {}),
    }),
  })
  return response.ok
}

// MARK: - Live Activities

/// Everything the lock-screen card can say.
///
/// A contract with the iOS app: these are the stored properties of its
/// `ContentState`, by these names. The app decodes every field leniently and
/// ignores a key it does not know — which is what lets this contract grow
/// without coordinating with a build in the App Store — but a known field under
/// a different name or type is simply lost, and a card missing its headline
/// looks exactly like a relay that sent nothing.
///
/// **The first six fields are the card's HEADLINE**, and they used to be the
/// card's identity. There is one card per app install rather than one per
/// terminal, and the agent it headlines changes over the card's life as
/// different agents block and finish — so `terminal`, `label`, `machine` and
/// `startedAt` all moved here from `ActivityAttributes` below. They had to:
/// attributes are fixed for an activity's whole life and APNs rejects a push
/// that repeats them, so a headline living there could only ever be changed by
/// ending the card and starting another, which is two cards on the lock screen
/// for the moment in between.
///
/// **`rows` is new, and it retires the paragraph that used to be here.** That
/// paragraph said there were no fleet counts on this contract because nothing
/// could write one honestly: the relay stored no fleet, a daemon knows only its
/// own runner, and a count nothing writes is the `line` failure in a shape that
/// is harder to notice. Two of those three facts are unchanged. The one that
/// moved is the relay's — it now accumulates a row per agent from the notices
/// every runner on an account already sends it, which is a thing only it can
/// see. So these numbers have a writer, they are derived from the rows on every
/// push rather than stored anywhere, and the objection they answer is recorded
/// above rather than deleted.
///
/// **Nothing here is required.** An app built before this reads `rows` as a key
/// it has no `CodingKey` for and ignores it, and draws the headline exactly as
/// it did — which is why growing this contract needs no coordination with a
/// build in the App Store. See `AgentActivityAttributes.ContentState`, which
/// decodes every field with `decodeIfPresent` and a default for the same reason.
export interface ActivityState {
  /// The headlining agent's terminal, so a tap on the card opens the pane it is
  /// about. Rebuilt into the card's `widgetURL` on every render, which is what
  /// lets the tap target follow a change of headline.
  terminal: string
  /// The leading agent's name, and the runner it is on. Both plain strings
  /// rather than ids: the widget extension has no connection to look anything
  /// up with.
  ///
  /// `machine` keeps that spelling because the app decodes this payload by
  /// field name. It is **runner** in every word a person reads.
  label: string
  machine: string
  /// The headlining agent's workspace, by name, so the card can say "Billing ·
  /// claude". Absent when the agent is in none, or its runner is older than
  /// the field. See migration 0011.
  workspace?: string
  status: 'working' | 'blocked' | 'done'
  detail: string
  /// When the LEADER's turn began, in Unix milliseconds, so the card can run
  /// its own clock.
  ///
  /// Here rather than in `ActivityAttributes` because it is part of the leader
  /// and the leader changes: a card that kept the first agent's start would
  /// count the second agent's work from the wrong moment. It was on the
  /// attributes precisely because it did NOT change, and that stopped being
  /// true when the card stopped being about one terminal.
  ///
  /// The app still renders it as a native timer, which is the reason it is a
  /// date and not a rendered string: no push per tick, and it keeps counting on
  /// a phone that is off the network.
  ///
  /// A NUMBER on the wire, never a date string. The app's decoder tells Unix
  /// seconds from Unix milliseconds apart by magnitude and reads this field
  /// leniently, so a string does not break the card — it silently costs the
  /// timer, which is a failure nothing reports.
  ///
  /// Optional because a daemon older than the field sends none, and because a
  /// card whose turn clock could not be read should show no timer rather than
  /// a wrong one.
  startedAt?: number
  /// The HEADLINE's open hook ask, so the card can draw Allow and Deny and a
  /// tap can answer it while the app is suspended. Absent when the headline is
  /// not blocked, holds no ask, or its hold has run out. Never on a row.
  ///
  /// `id` is what `terminal.agent_answer` echoes back, `tool` is claude's tool
  /// name ("Bash") when it passed the vocabulary, and `until` is when the
  /// runner's hold ends, in Unix milliseconds. No option name and no command
  /// line: for Bash, the option name IS the command line. See migration 0014.
  ask?: CardAsk
  /// How the HEADLINE's turn ended, on a `done` headline whose runner said:
  /// true for a turn that failed, false for one that finished. Absent
  /// otherwise, and from a relay older than this, which the app reads as "not
  /// told" and answers from its own snapshot (ov-125).
  failed?: boolean

  /// How many agents are in each tier, for the header: `2 need you / 3 to
  /// review · 3 in flight`.
  ///
  /// Three numbers rather than the sentence, because the card composes the
  /// sentence and the Dynamic Island composes a shorter one out of the same
  /// three. A rendered string here would be one surface's wording imposed on
  /// every other, and this contract has already been burned by shipping a
  /// second copy of something — see the note on `detail` in
  /// `AgentActivityAttributes.swift`.
  ///
  /// Over EVERY row the relay holds for the account, not over the rows below. A
  /// header that counted only what fits on the card would say "2 need you"
  /// while three agents were waiting, which is the specific lie `+N more`
  /// exists to prevent.
  blocked?: number
  /// Every `done` agent, failed or not, so an app too old to know
  /// `failedTurns` still counts a failed one somewhere.
  review?: number
  /// The `done` agents whose turn failed: a SUBSET of `review`, which a new app
  /// subtracts and draws as its own clause, "1 failed" (ov-125). Absent when
  /// none did.
  failedTurns?: number
  working?: number
  /// How many things need a person across the account, per runner: each
  /// runner's own count of its asks, blocked agents, decisions and reviews where
  /// it sent one, and its blocked agents where it did not. See `composeFleet`
  /// in `index.ts` and migrations 0010 and 0012.
  ///
  /// **The header's number when present**, and `blocked` when not. It counts
  /// items, and a decision is an item with no agent.
  ///
  /// Absent, never 0, when no machine has sent a count in the last day, which
  /// is every account whose runners all predate the rollup. The app falls back
  /// to `blocked`.
  needsYou?: number
  /// Agents the card has no line for: `rows.length` subtracted from the fleet.
  /// Drawn as `+6 more`, beside the totals below.
  more?: number
  /// The fleet's totals, summed over every row: `+391 −112`.
  ///
  /// Summed here rather than on the phone because the phone does not have every
  /// row — that is the whole reason these exist — and derived on every push
  /// rather than stored, because a stored copy is a second source two writers
  /// can disagree about.
  ///
  /// A row that has measured nothing contributes nothing, which is not the same
  /// as contributing zero: absent counts stay absent all the way down. See
  /// `Notification.insertions` in `index.ts`.
  insertions?: number
  deletions?: number
  commits?: number

  /// One row per agent the card has room to draw, in the order it draws them.
  ///
  /// Blocked first, then to-review, then working; within a tier the
  /// longest-waiting first, so the agent that needs a person never falls off
  /// the bottom. The first row is the headline above, repeated — the card draws
  /// it once, and an app too old to know about `rows` still has it.
  ///
  /// **Bounded by bytes, not only by count.** ActivityKit caps a content state
  /// at 4KB and APNs caps the payload the same way, and a card that exceeds
  /// either is not truncated — it is refused, which looks from every side like a
  /// relay that sent nothing. `ROWS_SHOWN` is the card's own limit and
  /// `STATE_BUDGET` is the one that cannot be argued with; see both in
  /// `index.ts`.
  rows?: ActivityRow[]
  /// The runners on the card that stopped beating (ov-71), by the name each
  /// beats with, else its pairing label. Their working agents are out of
  /// `working` and out of `rows`; the card says it lost touch with them.
  ///
  /// Absent when there are none, and on every card from a relay older than
  /// this, which the app reads as none. See `quietOf` in `index.ts`.
  quiet?: string[]
  /// The board the glance draws (ov-310): its name, its Needs You count, up
  /// to two Now lanes and the lane next up. Absent when no runner has a plan,
  /// and on every card from a relay older than this. See `plan-glance.ts`.
  plan?: PlanLead
}

/// A hook ask as the card carries it. The same object a daemon notice carries
/// as `ask`, validated by `askOf` in `index.ts`.
export interface CardAsk {
  id: string
  tool?: string
  until: number
}

/// One agent's line on the card.
///
/// `auth-refactor  force-push?  +142 −37  4 commits`, and the thirteen buckets
/// under it. Every field is what the relay stored from that agent's own last
/// notice — see migration 0008 — so a row is one runner's word about one agent,
/// carried rather than composed.
export interface ActivityRow {
  /// This row's terminal, so a tap on the row opens the pane it names rather
  /// than the one the card happens to be headlining.
  terminal: string
  label: string
  machine: string
  /// The workspace this agent works in, by name — "Billing" of "Billing ·
  /// claude". Absent for an agent in none and from a runner older than the
  /// field, which the card draws as the bare label it always drew.
  workspace?: string
  status: string
  detail: string
  /// The numbers to the right of the name. Absent where the runner has measured
  /// nothing — a worktree it has not probed, or one with no base to compare
  /// against — and a row with no numbers draws none rather than drawing `+0 −0`
  /// over a measurement nobody made.
  insertions?: number
  deletions?: number
  commits?: number
  /// When this agent's turn began, in Unix milliseconds. Read as a timer, the
  /// same way the headline's is.
  startedAt?: number
  /// When this agent last said anything, in Unix milliseconds. The card draws
  /// `as of 12m` from it for a row that has gone quiet.
  updatedAt?: number
  /// Thirteen buckets, base64 of the wire's 66 bytes — the same encoding
  /// `FleetSnapshot.trace` already carries and `AgentKit.ActivityTrace` already
  /// reads. Absent for an agent with no history the trace can see, which is
  /// deliberately not the same as thirteen quiet buckets.
  trace?: string
  /// Where `trace`'s newest bucket sits in time: its absolute index, in units
  /// of the trace's own width. What lets the card put every row's buckets on
  /// one grid rather than packing each from its newest end. Absent without a
  /// trace, and for a runner too old to send one — which the card reads as
  /// "pack from the newest end", the drawing it had before this existed. See
  /// migration 0009 and `AgentKit.AgentCardLayout`.
  traceAnchor?: number
  /// How this agent's turn ended, on a `done` row whose runner said. Absent
  /// otherwise; see `ActivityState.failed`. Migration 0018.
  failed?: boolean
}

/// What is fixed for the life of an install's card, which is now almost nothing.
///
/// Only a `start` carries these. They are the activity's identity rather than
/// its state, so APNs rejects a push that repeats them on an update or an end —
/// which is why the union below makes it impossible to attach them to one.
export interface ActivityAttributes {
  /// Which SHAPE the card was started in, and the only thing left here.
  ///
  /// `1` is a card started before the per-install restructure: terminal-scoped,
  /// with its leader in the attributes. `2` is per-install, headlining one agent
  /// and counting the rest off the phone's own snapshot. `3` is this one, which
  /// carries a row per agent. The app uses it to decide which card survives when
  /// two are in flight after an upgrade — see `LiveActivities.precedence` — and
  /// it has to be TOLD rather than inferred, because every shape is the same
  /// ActivityKit type under the same `attributes-type` string and the app
  /// decodes an old card's state leniently.
  ///
  /// It is a RANK and not a flag, which is what lets a third shape join without
  /// a second field: higher is a card this build understands better. A v2 card
  /// still renders correctly under a v3 build — `rows` is simply absent — so the
  /// version decides only which one to keep, never whether to draw.
  ///
  /// Matched `AgentActivityAttributes.rowsVersion` in the iOS app, removed in
  /// ov-1547; phones that still run it keep reading this.
  version: number
}

/// The shape this relay starts cards in. See `ActivityAttributes.version`.
export const ACTIVITY_VERSION = 3

interface ActivityBase {
  state: ActivityState
  /// What to show if the activity itself cannot be — a locked Apple Watch, a
  /// device that has never run the app.
  ///
  /// Optional, and leaving it off is not a detail. An activity push carrying an
  /// alert dictionary is PRESENTED to the person; one without it changes the
  /// card in place and makes no sound. Routine progress must be the second kind
  /// — a banner every ten seconds for an agent that is merely busy is the thing
  /// people switch notifications off over, which then costs them the one push
  /// this product exists to deliver.
  ///
  /// **A `start` is the exception, and it is not a preference: iOS discards a
  /// push-to-start activity that carries no alert.** Silently, at HTTP 200, with
  /// nothing anywhere to say so — which is why a card people were meant to see
  /// on every run turned up two or three times in total. `sendLiveActivity`
  /// refuses to send a start without one rather than leaving that to a caller,
  /// because the failure it prevents is invisible from every side.
  ///
  /// What makes that alert legitimate rather than a buzz about one agent
  /// beginning work is WHEN a card starts and WHAT the alert says. A card starts
  /// on `blocked` and the alert is the fleet's own header — "2 need you · 3 in
  /// flight" — which is news about the fleet, and is the case this product
  /// exists to deliver. See `pushActivity` in `index.ts`.
  alert?: { title: string; body: string }
  /// Send at priority 5 whatever the status: news nobody needs interrupting
  /// for, like the quiet-runner sweep's (ov-71). Never on a start.
  routine?: boolean
}

/// When a card that is ending should leave the lock screen.
///
/// `delayed` is what a FINISHED agent gets, and is the default because it is
/// what every end push meant before there was another kind: the last state
/// stays up for `DISMISSAL_DELAY_S` so that somebody who picks the phone up
/// because of the alert beside it has something to read when they get there.
///
/// `immediate` is for a card being RETIRED rather than finished — see
/// `/v1/notify/retire`. There the runner has said it can no longer account for
/// the run behind the card, so there is no last word to leave up, and every
/// second it stays is a second of the lock screen stating something that stopped
/// being true. A minute of "Finished" for an agent whose pane the person closed
/// themselves is not a courtesy, it is the same wrong card for a shorter time.
export type Dismissal = 'delayed' | 'immediate'

export type Activity =
  | (ActivityBase & { event: 'start'; attributes: ActivityAttributes })
  | (ActivityBase & { event: 'update' })
  | (ActivityBase & { event: 'end'; dismissal?: Dismissal })

/// How long the finished state stays up before the card clears itself.
///
/// Without a dismissal date an ended activity sits on the lock screen for up to
/// four hours, which is the state this feature is least useful in and most
/// annoying in. A minute is long enough to be seen by someone picking the phone
/// up because of the alert that went with it.
const DISMISSAL_DELAY_S = 60

/// How long a push-started card may claim to be current.
///
/// There is a real hole under this. When the relay starts a card while the app
/// is not running, nothing reports that activity's update token until the
/// person next opens the app — so the relay has a live card it cannot end. If
/// the agent then finishes, or is answered from the Mac, `done` arrives to find
/// no row and the card sits there saying "Needs You" forever.
///
/// One card per install made that hole SMALLER, which is worth writing down
/// because it was the thing to check. It is one row per install now rather than
/// one per terminal, so a phone left in a pocket while four agents start work
/// ends up with one unaddressable card instead of four: the first push claims
/// the row, every later push finds it and either moves the card or is refused as
/// not the leader, and the single token the app files when it next opens
/// addresses the single card that exists. The blind window is unchanged in
/// LENGTH — it is still "until the app runs" — but what accumulates inside it no
/// longer scales with the fleet.
///
/// A stale date does not dismiss it. It marks the content as out of date so the
/// system can present it as stale rather than as current truth, which is the
/// honest answer: after an hour of silence the relay genuinely does not know
/// whether this is still true.
///
/// NOT a dismissal date. A card that vanishes on a timer while the agent is
/// still blocked deletes the one notification this whole product exists to
/// deliver, which is a worse failure than showing a stale one.
const STALE_AFTER_S = 60 * 60

/// Push a Live Activity, which is a different message to a different topic than
/// the alert push above even though it goes to the same service.
///
/// The token is NOT the device token: a start uses the app install's
/// push-to-start token and an update or end uses the token APNs issued for that
/// one running activity. Sending either to `/3/device/<device token>` is
/// rejected, and so is the reverse.
export async function sendLiveActivity(
  env: any,
  token: string,
  activity: Activity,
  environment: string | null,
): Promise<boolean> {
  // Seconds. APNs drops an activity push whose timestamp is not newer than the
  // last one it saw for that activity, and `Date.now()` puts the first push
  // fifty-odd thousand years ahead — after which every real update is stale
  // and silently discarded.
  const now = Math.floor(Date.now() / 1000)

  const aps: Record<string, unknown> = {
    timestamp: now,
    event: activity.event,
    'content-state': activity.state,
  }
  // Present only when there is something to interrupt for. See `ActivityBase`.
  if (activity.alert) aps.alert = activity.alert
  if (activity.event === 'start') {
    // Refused here rather than trusted to the caller. iOS discards a start with
    // no alert dictionary, silently, after APNs has already answered 200 — so a
    // caller that forgot one would look from every side like a phone that never
    // got the push, which is exactly the bug this check closes. Better to fail
    // where a log can say why.
    if (!activity.alert) {
      console.error('a Live Activity start with no alert is discarded by iOS; not sending it')
      return false
    }
    aps['attributes-type'] = 'AgentActivityAttributes'
    aps.attributes = activity.attributes
    aps['stale-date'] = now + STALE_AFTER_S
  }
  // A card redraws only on a push or at its stale date, so a card carrying an
  // ask goes stale when the runner's hold ends. Otherwise a missed clearing
  // push leaves Allow and Deny drawn for an ask nobody is holding. Floored,
  // because `until` is already early (T0 contract C1) and early is the safe side.
  // Capped at the hour a start carries, so an ask never makes a card look
  // current for longer than a start without one.
  const ask = activity.state.ask
  if (ask && activity.event !== 'end') {
    const cap = typeof aps['stale-date'] === 'number' ? aps['stale-date'] : now + STALE_AFTER_S
    aps['stale-date'] = Math.min(cap, Math.floor(ask.until / 1000))
  }
  if (activity.event === 'end') {
    // `now` rather than an omitted date for a retirement: a dismissal date that
    // has already passed takes the card off the lock screen at once, which is
    // exactly what is being asked for, where omitting the field leaves it there
    // for hours. See `Dismissal`.
    aps['dismissal-date'] = activity.dismissal === 'immediate' ? now : now + DISMISSAL_DELAY_S
  }

  const response = await fetch(`https://${apnsHost(environment)}/3/device/${token}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${await apnsToken(env)}`,
      // The alert topic with a suffix, not a topic of its own. APNs routes on
      // it, and the plain bundle id here is a 400 rather than a delivery.
      'apns-topic': `${env.APNS_TOPIC}.push-type.liveactivity`,
      'apns-push-type': 'liveactivity',
      // Priority 10 consumes the app's Live Activity push budget, and the
      // budget it consumes is the one the ALERT depends on. Routine progress
      // therefore goes out at 5: delivered when convenient, which is the right
      // urgency for a line that will change again in ten seconds.
      //
      // **A start is never routine, whatever its status.** It was going out at 5
      // whenever it happened to carry `working`, and a priority-5 push is one
      // APNs may throttle or hold — so the one push that has to arrive for the
      // card to exist at all was the one being sent at the lower urgency. A card
      // only starts on `blocked` now, so this is belt as well as braces, and it
      // is written as the event rather than the status because that is the fact
      // that makes it true.
      'apns-priority':
        activity.event === 'start' ||
          (!activity.routine && activity.state.status !== 'working')
          ? '10'
          : '5',
    },
    body: JSON.stringify({ aps }),
  })
  return response.ok
}

/// Apple's provider token, cached for its lifetime.
///
/// APNs rejects a token refreshed more often than once every 20 minutes and
/// expires one older than an hour, so this is not merely an optimisation —
/// minting one per notification gets the sender throttled.
let cachedApns: { at: number; jwt: string } | null = null

export async function apnsToken(env: any): Promise<string> {
  if (cachedApns && Date.now() - cachedApns.at < 30 * 60_000) return cachedApns.jwt

  const header = { alg: 'ES256', kid: env.APNS_KEY_ID }
  const claims = { iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) }
  const signing = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToBytes(env.APNS_KEY_P8),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signing),
  )
  const jwt = `${signing}.${base64UrlBytes(new Uint8Array(signature))}`
  cachedApns = { at: Date.now(), jwt }
  return jwt
}

// MARK: - Google

/// The two notification channels the Android app describes, by their ids.
///
/// Android's own constants, in `Notifier`, and this is the only place off that
/// phone that spells them. A coupling worth naming out loud rather than
/// leaving implicit, because the bug it replaces was this same contract broken
/// in silence: `FarCoolerMessagingService` read a `data` key no producer had
/// ever sent under any name, so `CHANNEL_BLOCKED` — the one IMPORTANCE_HIGH
/// channel, the whole reason a phone in a pocket buzzes — was unreachable from
/// the push path for its entire existence, and nothing anywhere said so.
///
/// Both have existed since the Android client's first commit and `Notifier`
/// creates them at launch, which is what makes naming one here safe: FCM drops
/// a notification whose channel the app has not created, and a channel id sent
/// to an app too old to have it would be a push that silently arrives nowhere.
/// A phone cannot hold a push token without having signed in, and signing in
/// runs the launch that creates them.
const CHANNEL_BLOCKED = 'agents.blocked'
const CHANNEL_DONE = 'agents.done'
/// A device added to or removed from the account (ov-550 review L2): its own
/// channel, so muting finished agents doesn't mute it. An app too old to have
/// created it loses this push, which is only a hint: the in-app banner, from
/// `directory/me`, is the record.
const CHANNEL_DEVICES = 'account.devices'

/// Which channel a notice belongs on, by the daemon's own word for it.
///
/// `blocked` is the state that has stopped and stays stopped until somebody
/// answers it, which is what a channel allowed to break a Focus is for.
/// Everything else — including a status this relay has never heard of, and the
/// absent status a daemon too old to send one gives — is news that can wait for
/// the next time the phone is picked up. Deliberately that way round: under-
/// alerting a blocked agent costs a notification that arrives quietly, while
/// over-alerting every finished one is the failure people answer by turning the
/// whole app off, which costs them the blocked ones too.
///
/// Mirrors `NotificationCopy.channelFor`, which makes the same decision for the
/// foreground path from the same word. Two copies because two processes decide
/// it — this one for the notification Firebase draws, that one for the banner
/// the app draws — and they must not disagree about a phone's one lock screen.
///
/// A decision goes on the blocked channel too. It has no status — it is a task,
/// not an agent — but it is the same kind of news: somebody's work has stopped
/// until a person answers it, and it stays stopped (ruling 3 of the workspace
/// UI spec).
///
/// A task notice (ov-94) goes on its class's own channel, `tasks.<event>`, so
/// the phone's per-channel switch and the app's own toggle agree. The five
/// are created by the Android app's `Notifier.createChannels`.
export function androidChannel(status: string | undefined, kind?: string, event?: string): string {
  if (kind === 'task' && event) return `tasks.${event}`
  // A member's stopped login (ov-646) is an account matter too, and like a
  // device notice ignores the agent toggles, so it shares their channel.
  if (kind === 'device' || kind === 'login' || kind === 'approval') return CHANNEL_DEVICES
  // A member's own item waiting on them (ov-633) is a stopped agent's news.
  return status === 'blocked' || kind === 'decision' || kind === 'needs_you' ? CHANNEL_BLOCKED : CHANNEL_DONE
}

async function sendFcm(env: any, token: string, payload: Payload): Promise<boolean> {
  const drawnByApp = payload.kind === 'task' && payload.event === 'decision'
  const account = JSON.parse(env.FCM_SERVICE_ACCOUNT)
  const accessToken = await googleAccessToken(account)
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          // A task decision is data only (ov-94): the app draws that card
          // itself, because only the app can give it answer buttons. The cost
          // is Firebase's: a force-stopped app isn't woken for data, and the
          // decision is on the Needs You screen either way.
          ...(drawnByApp ? {} : { notification: { title: payload.title, body: payload.subtitle } }),
          android: {
            priority: 'HIGH',
            // The half of this that reaches a sleeping phone.
            //
            // This is a `notification` message, so Firebase draws the tray card
            // itself whenever the app is backgrounded or dead and calls
            // `onMessageReceived` only in the foreground — which is the one case
            // the app's own banner already covers. `channel_id` is therefore the
            // only say the relay gets over the notification it most wants to get
            // right, and it overrides the manifest default the SDK falls back to
            // when a message names no channel. Without it every push landed on
            // whichever channel that manifest names, whatever it was about.
            ...(drawnByApp ? {} : {
              notification: {
                channel_id: androidChannel(payload.status, payload.kind, payload.event),
                // One card per task: a newer notice replaces the older one.
                ...(payload.noticeId ? { tag: payload.noticeId } : {}),
              },
            }),
          },
          // And the half that reaches a phone somebody is holding.
          //
          // `status` because the foreground path picks its own channel rather
          // than being handed one, `terminal` so a tapped push opens the pane it
          // is about. Firebase copies both into the launch intent verbatim, so
          // these are the relay's spellings arriving on the phone, not the
          // app's.
          //
          // Neither is content, and that is the whole test for what may go
          // here: this lands on a lock screen and crosses Google's servers. A
          // terminal is a UUID the runner minted and says nothing about the work
          // in the pane; a status is one of three fixed words the daemon chose
          // from. `label` and `failed` are on the payload and are NOT sent —
          // nothing on Android reads either, and the title already carries the
          // agent's name and the word "failed" in a sentence a person can read.
          // Both are strictly less than the agent's own scraped line that
          // `title` and `subtitle` already put on that same lock screen.
          //
          // An absent status stays absent rather than going as `""`. The daemon
          // says it outright — an empty or invented status is worse than none —
          // and a daemon too old to send one must get exactly the behavior it
          // always got.
          //
          // An empty terminal stays absent too (ov-94): a decision or a task
          // notice has none, and Firebase put `terminal=""` into the launch
          // intent, which read as a terminal.
          data: {
            ...(payload.terminal ? { terminal: payload.terminal } : {}),
            ...(payload.status ? { status: payload.status } : {}),
            ...(payload.kind ? { kind: payload.kind } : {}),
            ...(payload.task ? { task: payload.task } : {}),
            ...(payload.runner ? { runner: payload.runner } : {}),
            ...(payload.event ? { event: payload.event } : {}),
            ...(payload.noticeId ? { noticeId: payload.noticeId } : {}),
            // What a data-only card is drawn from. FCM data is strings only,
            // so the options travel as a JSON array.
            ...(drawnByApp ? { title: payload.title, body: payload.subtitle } : {}),
            ...(drawnByApp && payload.options ? { options: JSON.stringify(payload.options) } : {}),
          },
        },
      }),
    },
  )
  return response.ok
}

let cachedGoogle: { at: number; token: string } | null = null

async function googleAccessToken(account: any): Promise<string> {
  if (cachedGoogle && Date.now() - cachedGoogle.at < 30 * 60_000) return cachedGoogle.token

  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const claims = {
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }
  const signing = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToBytes(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signing),
  )
  const assertion = `${signing}.${base64UrlBytes(new Uint8Array(signature))}`

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  })
  const body = await response.json<{ access_token: string }>()
  cachedGoogle = { at: Date.now(), token: body.access_token }
  return body.access_token
}

// MARK: - Encoding

function base64Url(text: string): string {
  return base64UrlBytes(new TextEncoder().encode(text))
}

function base64UrlBytes(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/// A PEM's body, decoded. Both Apple's `.p8` and Google's service-account key
/// arrive this way.
function pemToBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----[A-Z ]+-----/g, '')
    .replaceAll('\n', '')
    .replaceAll('\r', '')
    .trim()
  return Uint8Array.from(atob(body), c => c.charCodeAt(0))
}
