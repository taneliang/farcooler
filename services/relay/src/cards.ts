/// Pushing the card: composing it, starting it, refreshing it and ending it.
///
/// Split out of `index.ts` by route group (ov-1995).

import { record } from './analytics'
import { cut } from './bounds'
import { leadPlan } from './plan-glance'
import { ACTIVITY_VERSION, sendLiveActivity, type Activity, type ActivityState } from './push'
import type { Env, Notification, Device } from './index'
import { TOKEN_UNKNOWN, CLAIM_MEMORY_MS, ALERT_TITLE_BUDGET, ALERT_BODY_BUDGET, COALESCE_MS, AgentRow, Fleet, readFleet, rememberAgent, askOnCard, workspace, composeFleet, fleetHeader, withFleet } from './fleet'

/// Put what just happened on the lock screen, if the daemon said enough for it
/// to mean anything.
///
/// Returns without doing a thing unless the daemon named a status this relay
/// understands. An unrecognized one is IGNORED rather than rejected: the daemon
/// ships separately from the relay and will eventually send a status invented
/// after this code was written, and a 400 there would cost the user the alert —
/// the one part of this route that is actually promised.
export async function pushActivity(
  env: Env,
  daemon: { id: string; account_id: string; label: string },
  body: Notification,
  devices: Device[],
): Promise<void> {
  const status = body.status
  if (status !== 'blocked' && status !== 'done' && status !== 'working') return

  // No terminal, no activity. The card leads with one and puts it in the URL a
  // tap opens, and a leader under the empty string is a card that cannot say
  // which agent it is about and cannot be retired by the runner that knows.
  const terminal = body.terminal ?? ''
  if (!terminal) return

  const state: ActivityState = {
    // The leader, which is the card's whole content now that the card is per
    // install. See `ActivityState` in `push.ts` for why these moved off the
    // attributes.
    terminal,
    // The agent's name if the daemon sent one, and the notification's title if
    // it did not. A blank line on the card would be worse than repeating a line
    // the person has already read.
    label: body.label || body.title,
    machine: daemon.label,
    ...(workspace(body.workspace) ? { workspace: workspace(body.workspace)! } : {}),
    status,
    // The daemon's own words when it has any. When it has none, a blocked card
    // still needs to say what it is waiting for — "Needs You" alone does not —
    // but a finished one does not, because the card already reads "Finished"
    // above this line and repeating it is the sort of thing you cannot unsee.
    detail: body.subtitle || (status === 'blocked' ? 'Waiting for your answer' : ''),
    // The leader's turn clock, on EVERY push rather than only the start.
    //
    // It rode the attributes when the card was about one terminal, so it could
    // only ever be sent once; a card whose leader changes has to be able to
    // change the clock with it, or the second agent's work counts from the
    // first agent's start.
    //
    // Type-checked rather than trusted, the same way `version` is elsewhere. The
    // body is whatever a machine posted, and the app decodes this field as a
    // number — a string reads back as nil there and costs the timer silently, so
    // a `null` or a `"1755..."` is dropped here where it is still visible rather
    // than on a lock screen where it is not.
    startedAt: typeof body.startedAt === 'number' ? body.startedAt : undefined,
  }
  // Everything this account has running, with what just happened folded in.
  //
  // Read BEFORE the write so the previous status is still here to compare
  // against: `status_since` must move only when the tier actually moves, and the
  // coalescing below has to know whether this notice is news or arithmetic. One
  // read either way — the card needs every row to compose a header, and the row
  // this notice is about is one of them.
  const now = Date.now()
  const { rows: before, counts, quiet } = await readFleet(env, daemon.account_id, now, daemon.id)
  const prior = before.find(row => row.terminal === terminal)
  // The row the write just produced, handed back rather than read again: it is
  // the same object the statement was bound from, so the card cannot disagree
  // with the column underneath it.
  const mine = await rememberAgent(
    env, daemon.account_id, daemon.id, daemon.label, terminal, status, state, body, prior, now,
  )
  const fleet = composeFleet(
    [...before.filter(row => row.terminal !== terminal), mine],
    counts,
    now,
    quiet,
  )

  // The headline, which is what `leads` used to decide and no longer does.
  //
  // **That function was a GATE and this is a sort.** It answered "may this agent
  // appear on the card at all", and answering no is why one wedged leader could
  // silence a whole fleet: a working agent that was not the leader pushed
  // nothing, so four busy agents behind one stuck one were invisible. With a row
  // each, the only question left is which row goes on top and where a tap lands
  // — the same precedence, blocked over to-review over working and
  // longest-waiting first within a tier, but being wrong now costs a misplaced
  // tap instead of a silent product.
  //
  // The headline is the first row rather than a remembered leader, so it needs
  // nothing carried between requests to be right. `install_cards.leader_*` is
  // still written, because the dismissal escalation below asks what tier the
  // card is currently showing — a different question, about the card rather than
  // about the fleet.
  const headline = fleet.shown[0] ?? mine
  if (headline.terminal !== terminal) {
    state.terminal = headline.terminal
    state.label = headline.label ?? ''
    state.machine = headline.machine ?? ''
    if (headline.workspace) state.workspace = headline.workspace
    else delete state.workspace
    state.status = (headline.status ?? status) as ActivityState['status']
    state.detail = headline.detail ?? ''
    state.startedAt = headline.started_at ?? undefined
  }
  // The headline's own ask, whichever row that is. Set before `withFleet` so
  // the byte budget prices it: it can cost the card a row, never the card.
  const ask = askOnCard(headline, now)
  if (ask) state.ask = ask
  withFleet(state, fleet, await leadPlan(env.DB, daemon.account_id, now))

  // What separates the tiers is the alert, not whether a push goes out at all.
  // An activity push carrying an alert dictionary is PRESENTED — lock screen
  // banner, Apple Watch haptic — and one without it changes the card in place
  // and says nothing. `blocked` has earned that interruption and `done` closes
  // it out; `working` never earns it, at any point in the card's life. A banner
  // every ten seconds for an agent that is merely busy is the notification
  // people switch the app off over, which then costs them the one push this
  // whole product exists to deliver.
  // Cut to the payload's budget, never to a reader's taste. See `ALERT_TITLE_BUDGET`.
  const alert =
    status === 'working'
      ? undefined
      : {
          title: cut(body.title, ALERT_TITLE_BUDGET),
          body: cut(body.subtitle ?? '', ALERT_BODY_BUDGET),
        }

  const running = await env.DB.prepare(
    `SELECT update_token, environment, leader_terminal, leader_status, dismissed_at,
            updated_at, pushed_at
     FROM install_cards WHERE account_id = ?`,
  )
    .bind(daemon.account_id)
    .first<{
      update_token: string
      environment: string | null
      leader_terminal: string | null
      leader_status: string | null
      dismissed_at: number | null
      updated_at: number
      pushed_at: number | null
    }>()

  // Whether the fleet still has anything the card is FOR.
  //
  // This is what ends a card now, and it is a different question from the one
  // `done` used to answer. A `done` from the agent the card was leading with
  // took the whole card down while three other agents were still running,
  // because the card could only ever be about one of them; with a row each, an
  // agent finishing is a row changing tier and the card is still true. So the
  // card lives while anything is blocked or working, and ends when the last of
  // them stops.
  //
  // A `done` row stays in the roster and keeps being counted as "to review" —
  // that is the tier it is in, and it is what the header's middle number means.
  // It just cannot, on its own, keep a card on the lock screen.
  const alive = fleet.all.some(row => row.status === 'blocked' || row.status === 'working')

  if (running) {
    // There is a card, so every status is a change to it in place — including
    // `working`, which is the ordinary case and the reason the card moves at
    // all.
    //
    // Null when the relay started this card itself and the app has not run
    // since. The row proves a card exists; only the app can learn the update
    // token that addresses it, so until then there is genuinely nowhere to send
    // anything. See `TOKEN_UNKNOWN`.
    const address = running.update_token === TOKEN_UNKNOWN ? null : running.update_token

    // Every agent has stopped, so the card has nothing left to be about, and
    // the row goes with it either way: the update token dies with the activity
    // it was issued for, and a row left behind would refuse this install a card
    // for every run that follows. An unaddressed card is left to the
    // `stale-date` its start carried, which is the bounded hole push-to-start
    // has always had — better than a permanent one.
    //
    // The last state stays up for `DISMISSAL_DELAY_S`, so that somebody who
    // picks the phone up because of the alert has the last word to read when
    // they get there.
    if (!alive) {
      if (address) {
        await deliverActivity(env, daemon.account_id, address, running.environment, {
          event: 'end',
          state,
          alert,
        })
      }
      await env.DB.prepare(`DELETE FROM install_cards WHERE account_id = ?`)
        .bind(daemon.account_id)
        .run()
      return
    }

    if (!address) {
      // The card cannot be moved, and there is no longer any such thing as a
      // blind card showing the WRONG tier.
      //
      // There used to be, and correcting it was the whole of this branch: a
      // silent `working` start claimed the row, the `blocked` push that followed
      // found a card it could not address, and the lock screen read "Working"
      // beside a banner saying the agent needed an answer. A second card was
      // started to say the true thing and the first was left to expire.
      //
      // A card only starts on `blocked` now, and `startCard` records the
      // headline it started with — which is always the blocked agent, because
      // blocked sorts first. So a blind card is already showing the only tier
      // that can raise one, and the correction it needed has nothing left to
      // correct. What remains here are the three cases where the relay may raise
      // a card it has none for: a new question after a dismissal, a dismissal
      // that has outlived its card, and a claim that has outlived its own
      // credibility.

      // The person swiped the card away and an agent has since blocked.
      //
      // A dismissal is a refusal of what the card was SAYING, not of everything
      // this fleet will ever say, and a question nobody has answered is news
      // they have not seen. So a fresh card goes up — and `startCard`'s conflict
      // arm clears `dismissed_at` on the way, which is what keeps this to
      // exactly one card per dismissal: the next blocked push finds nothing
      // dismissed here and falls through.
      //
      // `working` never takes this path. It is the silent tier, it has no news
      // to correct, and re-raising a card the person swiped away is the thing
      // that made a dismissed card come back within ten seconds.
      if (status === 'blocked' && running.dismissed_at !== null) {
        await startCard(env, daemon, devices, headline.terminal, state, startAlert(fleet, body))
        return
      }

      // A claim that has aged out. See `CLAIM_MEMORY_MS`.
      //
      // `install_cards.updated_at` was written in four places and read in none,
      // so a row whose card never appeared held this install's one slot for
      // good: the relay believed in a card nothing could see and refused to
      // start another. This is the read that column was missing. The row is
      // deleted rather than ignored, because ignoring it would leave the same
      // dead claim there for the next push to trip over.
      if (now - running.updated_at >= CLAIM_MEMORY_MS) {
        await env.DB.prepare(`DELETE FROM install_cards WHERE account_id = ?`)
          .bind(daemon.account_id)
          .run()
        if (status === 'blocked') {
          await startCard(env, daemon, devices, headline.terminal, state, startAlert(fleet, body))
        }
      }
      return
    }

    // Volume moved and nothing else did, and something moved recently enough.
    //
    // The card is already stored — `rememberAgent` ran above — so what is held
    // here is the PUSH and never the state: the next notice inside ten seconds
    // carries these numbers along with whatever it is about, and a card ten
    // seconds behind on `+142 −37` is the trade `COALESCE_MS` names. A tier
    // change is never held, which is why `blocked` and `done` are news by
    // definition and a first sighting of an agent is too.
    const news = !prior || prior.status !== status || status !== 'working'
    if (!news && running.pushed_at !== null && now - running.pushed_at < COALESCE_MS) return

    await deliverActivity(env, daemon.account_id, address, running.environment, {
      event: 'update',
      state,
      alert,
    })

    // Who the card is headlining, and when it was last pushed.
    //
    // `pushed_at` moves on every push because that is what the coalescing clock
    // means; `updated_at` moves only when the headline actually changes, because
    // that one is the age of the row's claim and a card being refreshed is not a
    // claim being re-made. Two clocks, two readers, and neither can be derived
    // from the other — see migration 0008.
    const moved =
      running.leader_terminal !== headline.terminal || running.leader_status !== state.status
    // And which runners it named as quiet, so the sweep pushes only a change.
    await env.DB.prepare(
      `UPDATE install_cards
       SET leader_terminal = ?, leader_status = ?, pushed_at = ?, updated_at = ?, quiet = ?
       WHERE account_id = ?`,
    )
      .bind(
        headline.terminal,
        state.status,
        now,
        moved ? now : running.updated_at,
        JSON.stringify(fleet.quiet),
        daemon.account_id,
      )
      .run()
    return
  }

  // **A card starts on `blocked` and on nothing else.**
  //
  // It used to start on `working` too, silently, so that the card followed a
  // whole run rather than appearing once something had gone wrong. That start
  // could not carry an alert — a banner every time any agent picked up work is
  // the notification people switch the app off over — and **iOS discards a
  // push-to-start activity with no alert dictionary.** Silently, at HTTP 200.
  // So the silent start was not a quieter card, it was no card: the feature
  // people were meant to see on every run turned up two or three times in total.
  //
  // Starting on `blocked` used to look expensive, because it meant giving up the
  // busy-agent card. With a row per agent it costs nothing of the sort: once the
  // card exists it shows every agent, working ones included, so the only case
  // given up is work happening with nobody needed — which is exactly the case
  // that could never have started silently anyway.
  //
  // And at `blocked` there is a real alert to carry. It is the fleet's own
  // header — "2 need you · 3 in flight" — which is news about the fleet rather
  // than a buzz about one agent beginning work, and news is what Apple is asking
  // for when it requires a start to alert.
  if (status !== 'blocked') return

  await startCard(env, daemon, devices, headline.terminal, state, startAlert(fleet, body))
}

/// What a start puts on the lock screen beside the card it raises.
///
/// The header, and under it whatever the blocked agent is asking. iOS requires a
/// start to alert — see `ActivityBase.alert` — so this is not decoration, it is
/// the difference between a card and nothing; and what it says is what makes the
/// requirement legitimate rather than something to work around.
///
/// The header rather than the notice's own title, which is the whole ruling. "2
/// need you · 3 in flight" is a statement about the fleet that a person is
/// entitled to be interrupted by. "claude started working" is not, and that is
/// the banner this alert would have been if the card still started on `working`.
function startAlert(fleet: Fleet, body: Notification): { title: string; body: string } {
  return { title: fleetHeader(fleet), body: cut(body.subtitle ?? '', ALERT_BODY_BUDGET) }
}

/// Move the card to say what the fleet says now, without an alert and without a
/// notice about any one agent.
///
/// For the notices that change the count and nothing else: a decision, whose
/// interruption is its own alert push, and a count, which interrupts nobody.
/// Answering a decision or a chat ask changes no terminal, so without this the
/// lock screen would go on counting a question somebody had already answered
/// until an unrelated agent happened to speak.
///
/// Deliberately narrower than `pushActivity`. It never starts a card — a card
/// starts on a blocked agent, with the alert iOS requires — and never ends one,
/// since only an agent's own notice can change whether anything is still
/// running. It moves a card the relay can address, and otherwise does nothing.
/// It is not held by `COALESCE_MS` either: the count is the card's headline
/// number, and the runner already debounces the notices that carry it.
///
/// `worth`, when given, is asked of the headline before anything is pushed,
/// so a caller whose change may not reach the card can skip the push.
///
/// `routine` sends it at APNs priority 5 whatever the headline says: the
/// sweep's pushes carry no alert and nothing time-critical, and priority 10
/// spends the budget a blocked alert depends on (`apns-priority` in
/// `push.ts`).
export async function refreshCard(
  env: Env,
  account: string,
  worth?: (headline: AgentRow) => boolean,
  routine = false,
): Promise<void> {
  const running = await env.DB.prepare(
    `SELECT update_token, environment, leader_terminal, leader_status, updated_at
     FROM install_cards WHERE account_id = ?`,
  )
    .bind(account)
    .first<{
      update_token: string
      environment: string | null
      leader_terminal: string | null
      leader_status: string | null
      updated_at: number
    }>()
  if (!running || running.update_token === TOKEN_UNKNOWN) return

  const now = Date.now()
  const { rows, counts, quiet } = await readFleet(env, account, now)
  const fleet = composeFleet(rows, counts, now, quiet)
  // The same headline `pushActivity` would draw: the first row that speaks,
  // and failing that the first row at all — quiet rows still hold a card up,
  // and its count is the one number that must not freeze. A card with no rows
  // has nothing to headline, and the next agent notice will either give it one
  // or take it down.
  const headline = fleet.shown[0] ?? fleet.all[0]
  if (!headline) {
    // Nothing to headline, so nothing to push; but the card has now said
    // everything it can about quiet runners, and recording that is what stops
    // the sweep reading this fleet again every five minutes for good.
    await env.DB.prepare(`UPDATE install_cards SET quiet = ? WHERE account_id = ?`)
      .bind(JSON.stringify(fleet.quiet), account)
      .run()
    return
  }
  if (worth && !worth(headline)) return

  const state: ActivityState = {
    terminal: headline.terminal,
    label: headline.label ?? '',
    machine: headline.machine ?? '',
    ...(headline.workspace ? { workspace: headline.workspace } : {}),
    status: headline.status as ActivityState['status'],
    detail: headline.detail ?? '',
    startedAt: headline.started_at ?? undefined,
  }
  // Before `withFleet`, as in `pushActivity`.
  const ask = askOnCard(headline, now)
  if (ask) state.ask = ask
  withFleet(state, fleet, await leadPlan(env.DB, account, now))

  await deliverActivity(env, account, running.update_token, running.environment, {
    event: 'update',
    state,
    ...(routine ? { routine: true } : {}),
  })
  // The headline it now shows, remembered the way `pushActivity` remembers
  // it: the dismissal rule reads `leader_status` to know what the card says,
  // and `updated_at` moves only when the headline does.
  const moved =
    running.leader_terminal !== headline.terminal || running.leader_status !== state.status
  await env.DB.prepare(
    `UPDATE install_cards
     SET leader_terminal = ?, leader_status = ?, pushed_at = ?, updated_at = ?, quiet = ?
     WHERE account_id = ?`,
  )
    .bind(
      headline.terminal,
      state.status,
      now,
      moved ? now : running.updated_at,
      JSON.stringify(fleet.quiet),
      account,
    )
    .run()
}

/// Move every card whose runners went quiet, or came back, since it was last
/// pushed (ov-71). The cron trigger's whole job.
///
/// **Why a sweep.** A runner that stops sends nothing, so nothing a runner
/// sends can say it stopped: with one runner, no push would ever arrive. The
/// widget asks the relay on its own timeline (`/v1/pulse`); a Live Activity
/// can't ask anything and redraws only when pushed, so the relay has to notice
/// the silence itself, on a clock. A Live Activity push goes straight to the
/// card, so the reason the widget design rejected a relay-side sweep —
/// background pushes are throttled, never reach a force-quit app, and don't run
/// the notification extension — doesn't apply here.
///
/// **An update, never an end.** A card that vanished when its runner went
/// quiet could take a blocked agent's question with it, which is the one thing
/// this product exists to deliver (`STALE_AFTER_S` in `push.ts` makes the same
/// argument); and a card can only be started again by a blocked notice.
///
/// Only cards the relay can address and nobody swiped away, and only when the
/// quiet runners differ from what the card last said (`install_cards.quiet`),
/// so a runner that goes quiet costs one push and one that comes back another.
/// No alert: it interrupts nobody. Each card is its own try, so one account's
/// failure can't stall the rest.
export async function sweepQuiet(env: Env): Promise<void> {
  const cards = await env.DB.prepare(
    // Only accounts with a runner that beats, or a card still naming one:
    // everyone else has nothing a sweep could change, and reading their
    // fleets every five minutes would be load for nothing (review m2).
    `SELECT account_id, quiet FROM install_cards
     WHERE update_token != ? AND dismissed_at IS NULL
       AND (COALESCE(quiet, '[]') != '[]'
            OR EXISTS (SELECT 1 FROM daemons
                       WHERE daemons.account_id = install_cards.account_id
                         AND beat_every IS NOT NULL))`,
  )
    .bind(TOKEN_UNKNOWN)
    .all<{ account_id: string; quiet: string | null }>()
  for (const card of cards.results ?? []) {
    try {
      const { quiet } = await readFleet(env, card.account_id, Date.now(), undefined, false)
      if (JSON.stringify(quiet.names) === (card.quiet ?? '[]')) continue
      await refreshCard(env, card.account_id, undefined, true)
    } catch (error) {
      console.error(error)
    }
  }
}

/// Raise a card from the outside, and remember that it is up.
///
/// This is the reason the push-to-start token is stored at all: the agent starts
/// working, or blocks, while the phone is in a pocket, and there is nothing
/// awake on the device to start a card.
///
/// **The alert is not optional and never was.** iOS discards a push-to-start
/// activity that carries no alert dictionary, silently, after APNs has already
/// answered 200 — so the silent `working` start this function used to make was
/// not a quieter card, it was no card at all, and that is why people saw this
/// feature two or three times rather than on every run. The parameter is
/// required here and `sendLiveActivity` refuses a start without one, because a
/// caller that forgot would look from every side like a phone that never got the
/// push.
///
/// A card starts on `blocked` only, and the alert it carries is the fleet's own
/// header. See the end of `pushActivity`, which is where that is decided and
/// argued.
async function startCard(
  env: Env,
  daemon: { account_id: string },
  devices: Device[],
  terminal: string,
  state: ActivityState,
  alert: { title: string; body: string },
): Promise<void> {
  const starters = devices.filter(
    (device): device is Device & { live_activity_start_token: string } =>
      device.platform === 'apns' && !!device.live_activity_start_token,
  )
  // Nothing on the account can raise a card, so nothing was started and there is
  // nothing to remember. Claiming the row here would refuse a card for the rest
  // of the run to a phone that registers its push-to-start token a minute from
  // now.
  if (starters.length === 0) return

  // Push FIRST, and claim the slot only for a start APNs accepted.
  //
  // This was the other way round, and the reasoning for that has expired rather
  // than been overruled. It claimed first because a push that throws is
  // ambiguous, and because forgetting a start that really happened meant the
  // next `working` push ten seconds later started another card, forever. That
  // second half is what made it worth the cost — and `working` does not start
  // cards any more. A card starts on `blocked`, which is rare and is a person
  // waiting, so the stream of retries the pre-claim was defending against no
  // longer exists.
  //
  // What the pre-claim cost, meanwhile, was not hypothetical: a start iOS
  // discarded — every one of them, until this commit, because none carried an
  // alert — still left a row holding this install's only card slot with
  // `update_token = ''`. The relay then believed in a card nobody could see and
  // refused to start another, permanently. `CLAIM_MEMORY_MS` is the second net
  // under that, for the case a push is accepted and still never renders.
  let started = false
  for (const device of starters) {
    const ok = await deliverActivity(
      env,
      daemon.account_id,
      device.live_activity_start_token,
      device.environment,
      {
        event: 'start',
        state,
        alert,
        // Everything the card is ABOUT now travels in the state above, which is
        // the whole point of the restructure: attributes are fixed for an
        // activity's life, so a leader living here could never change. What is
        // left is the card's shape, which genuinely cannot.
        attributes: { version: ACTIVITY_VERSION },
      },
    )
    started = started || ok
  }
  // Nothing was raised, so there is nothing to remember. Claiming the slot for a
  // card that was refused is exactly the bug above.
  if (!started) return

  // The conflict arm's job is the escalation: it records the headline the new
  // card is showing and clears the dismissal that card has just superseded,
  // which is what keeps one swipe to exactly one replacement. Without that
  // clearing, `dismissed_at` stays set and the NEXT blocked push raises a second
  // card, and the one after that a third.
  //
  // The `WHERE` narrows it to a row still holding the sentinel — the row this
  // start actually claimed. The app can file a real update token while these
  // pushes are in flight, which is exactly what happens when the phone comes to
  // the foreground because of the alert they carry, and a row that has been
  // re-addressed since is no longer the one being started: it keeps what the app
  // filed and both of its clocks, rather than being re-stamped by a start that
  // filing has already overtaken.
  //
  // It is NOT what saves the address itself. `update_token` is not in the SET
  // list, so the arm could never have written the sentinel over a real token —
  // this comment claimed it could until 2026-09-07, and the claim was checked by
  // nothing because the whole arm was unreachable from the suite.
  //
  // `environment` stays NULL because nothing knows it yet: the start goes to
  // every phone on the account, and whichever one's app runs next reports its
  // own environment alongside the token it files.
  await env.DB.prepare(
    `INSERT INTO install_cards
       (id, account_id, update_token, environment, leader_terminal, leader_status,
        updated_at, pushed_at, quiet)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id)
     DO UPDATE SET leader_terminal = excluded.leader_terminal,
                   leader_status = excluded.leader_status,
                   dismissed_at = NULL,
                   updated_at = excluded.updated_at,
                   pushed_at = excluded.pushed_at,
                   quiet = excluded.quiet
     WHERE install_cards.update_token = ?`,
  )
    .bind(
      crypto.randomUUID(),
      daemon.account_id,
      TOKEN_UNKNOWN,
      null,
      terminal,
      state.status,
      Date.now(),
      Date.now(),
      // The quiet runners the start named, so the sweep says only a change.
      JSON.stringify(state.quiet ?? []),
      TOKEN_UNKNOWN,
    )
    .run()
}

/// One activity push, counted.
///
/// A separate event name from the alert's on purpose: these fail for reasons
/// the alert does not — an update token that outlived its activity, a payload
/// the app cannot decode — and folding them into `notification_failed` would
/// make the delivery rate that actually matters look worse than it is.
export async function deliverActivity(
  env: Env,
  account: string,
  token: string,
  environment: string | null,
  activity: Activity,
): Promise<boolean> {
  const ok = await sendLiveActivity(env, token, activity, environment)
  await record(
    env.METRICS,
    env.ANALYTICS_SALT,
    ok ? 'activity_sent' : 'activity_failed',
    account,
    { platform: 'apns', ok },
  )
  // Whether APNs took it, which `startCard` needs and nothing else does: the
  // card slot is claimed only for a start that was actually accepted.
  return ok
}
