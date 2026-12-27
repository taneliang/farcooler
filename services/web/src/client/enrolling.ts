/// The screens that wait for a runner or another device to let this browser
/// in: Open Your Runners in This Browser, Let This Browser Into a runner, Add a
/// New Runner, Approve This Browser From Another Device, the code both sides
/// compare, and a teammate's join (ov-771, ov-1490, ov-1907). What they own is
/// the offer on screen: its reply key, its expiry and the wait for its answer.

import { cliName, fingerprint, freshnessMs, joinCommand, makeOffer, mergeRunnerGrants, newReplySecret, offerIsStale, openCliReply, openReply, unenrolledRunners as unenrolledIn } from 'fc-web'

import { drawInvitations, drawUnenrolled, joinCommandFor, type Unenrolled, uiButton, unenrolledRunners } from './add-runner'
import { declineInvitation, type Invitation, myInvitations } from './invitations'
import { drawOldPaired, oldPairedRunners } from './old-paired'
import { compareWords, JOIN_MISMATCH, joinDetail, joinTitle, MISMATCH, type ReplyFrom, retiredNotice, sealedRefusal } from './copy'
import { type Device, type Granted, saveDevice } from './device'
import { anyHeardToday, clearDoor, type Door, isTarget, loadDoor, saveDoor, type Target } from './doors'
import { approvalSession, askForKey, type Asking, keepKey, letInBy, type Vouch } from './join-session'
import { drawCode } from './qr'
import { pinKey, refused, taking } from './retired'
import { say } from './say'
import { comparisonButtons, type Opened, waitForReply } from './sealed'
import type { SessionKeys } from './session-key'
import { shell, type ShellScreen } from './shell/store'

export interface EnrollingSession {
  device: Device
  keyLine: string
  keys: SessionKeys
  signingOut?: boolean
}

/// What these screens need of the page around them.
export interface EnrollingPage<S extends EnrollingSession> {
  $: <T extends HTMLElement = HTMLElement>(id: string) => T
  show: (screen: ShellScreen) => void
  /// A full-page message with its buttons (app.ts `status`).
  status: (title: string, detail?: string, action?: { label: string; run: () => void }, cancel?: () => void, cancelLabel?: string) => void
  relayRaw: (route: string, body?: unknown) => Promise<{ status: number; body: any }>
  deviceName: () => string
  register: (session: S) => Promise<void>
  work: (session: S) => Promise<void>
  keepCopy: (session: S) => Promise<void>
  /// The words shown while the page signs in to a runner (app.ts).
  connecting: (label: string) => void
  /// Prepare the passkey's pin statement for `draft`, the device as it will be
  /// once a reply is kept (pins.ts, ov-1597). The function it answers asks for
  /// the touch at once, so it must be the first thing a click does, and
  /// resolves once the touch is over, with what it signed; keeping the
  /// statement at the relay goes on behind it. A refused touch keeps nothing,
  /// and the next enrollment's statement covers these runners too. `asking` is
  /// a session key to ask for with the same touch (join-session.ts).
  vouch: (session: S, draft: Device, asking?: Promise<Asking | null>) => () => Promise<Vouch | null>
}

/// The passkey's pin statement for a reply about to be kept (`vouch`), and the
/// time and source keeping it uses, so the device holds what the statement says.
interface Vouched {
  now: number
  /// The runner's own join: it may present a retired key again (retired.ts).
  own: boolean
  from: ReplyFrom
  sign: () => Promise<Vouch | null>
  /// The session key asked for with it, once made.
  asking: Promise<Asking | null>
}

export function enrollingScreens<S extends EnrollingSession>(page: EnrollingPage<S>) {
  const { $, show, status, connecting, relayRaw, deviceName, register, work, keepCopy, vouch } = page

  /// The timer that retires the code on screen when it expires.
  let retiring = 0

  /// The secret half of the reply key behind the code on screen. In memory, and
  /// in this tab's `sessionStorage` so a reload keeps the code answerable; never
  /// in IndexedDB, which outlives the tab. A code whose secret is gone is retired.
  const SECRET = 'fc-reply-secret'
  let replySecret: string | null = null
  function keepSecret(secret: string): void {
    replySecret = secret
    try {
      sessionStorage.setItem(SECRET, secret)
    } catch {}
  }
  function loadSecret(): string | null {
    if (replySecret) return replySecret
    try {
      replySecret = sessionStorage.getItem(SECRET)
    } catch {}
    return replySecret
  }
  function dropSecret(): void {
    replySecret = null
    try {
      sessionStorage.removeItem(SECRET)
    } catch {}
  }

  /// Which wait for a sealed reply is current; a new count cancels the one before.
  let polling = 0
  const stopPolling = () => void ++polling


  /// This browser's offer, still answerable: a stored one past the window, or
  /// one whose secret is gone, is replaced.
  async function freshOffer(session: S): Promise<string> {
    const { device } = session
    if (device.offer && (offerIsStale(device.offerShownAt ?? 0) || !loadSecret())) {
      delete device.offer
      delete device.offerShownAt
    }
    if (!device.offer) {
      const secret = newReplySecret()
      keepSecret(secret)
      device.offer = makeOffer(deviceName(), device.account, session.keyLine, secret)
      device.offerShownAt = Date.now()
      await saveDevice(device)
    }
    return device.offer
  }

  /// Replace the code on screen when it expires.
  function retireWith(session: S, screen: string, again: () => void): void {
    retiring = window.setTimeout(() => {
      if (!$(screen).hidden) again()
    }, Math.max(0, (session.device.offerShownAt ?? 0) + freshnessMs() - Date.now()) + 500)
  }

  /// The account's runners this browser doesn't open, or null when unreadable.
  function listUnenrolled(session: Pick<S, 'device'>) {
    return unenrolledRunners({ call: relayRaw, unenrolled: unenrolledIn }, session.device.account, session.device.runners ?? [])
  }

  /// Which showing of a door is current, so a slow answer for an old one
  /// draws nothing.
  let turn = 0
  /// The runner the door on screen is about, or null for a new one.
  let chosen: Target | null = null
  /// The account's runners this browser didn't open when the door was drawn:
  /// what says whether a reply is from a new runner.
  let known: Unenrolled[] = []
  /// Whether this browser's own code was taken to another browser from the
  /// screen up, so an answer may be that browser's.
  let copied = false

  /// Leave whatever was waiting.
  function quiet(): number {
    clearTimeout(retiring)
    stopPolling()
    return ++turn
  }

  /// A browser with no runner to open starts at a door (ov-1490, ov-1907):
  /// the one this tab was at, or else the runners the account has.
  async function firstScreen(session: S): Promise<void> {
    const door = loadDoor()
    if (door?.at === 'device') return enroll(session)
    if (door?.at === 'new') return addNew(session)
    if (door?.at !== 'let-in') return runners(session)
    for (const grant of session.device.runners ?? []) {
      if (!grant.why && (await isTarget(grant, door.target))) return void work(session)
    }
    return letIn(session, door.target)
  }

  /// Open Your Runners in This Browser: each of the account's runners this
  /// browser can't open, with its own way in. With none, and nothing invited
  /// to, the only door left is a new runner's, or the runners it does open.
  async function runners(session: S): Promise<void> {
    const { device } = session
    const mine = quiet()
    saveDoor({ at: 'runners' })
    if (!device.registered) return register(session)
    status(say({ say: 'checking_runners' }))
    const opens = (device.runners ?? []).filter(r => !r.why).map(r => r.label)
    const [listed, old, invited] = await Promise.all([listUnenrolled(session), oldPairedRunners(relayRaw), myInvitations(relayRaw, opens)])
    if (mine !== turn) return
    if (listed && !listed.length && !old.length && !invited.length) return device.runners?.length ? void work(session) : addNew(session)
    $('unenrolled-failed').hidden = listed !== null
    $('unenrolled').hidden = !listed?.length
    drawUnenrolled($('unenrolled-list'), listed ?? [], runner => void letIn(session, targetOf(runner)), Date.now(), true)
    $('old-paired').hidden = !old.length
    drawOldPaired($('old-paired-list'), old, name => uiButton(say({ say: 'open_here' }), 'secondary', () => void letIn(session, { name })))
    drawInvited(session, invited)
    const add = $<HTMLButtonElement>('runners-add-new')
    // One filled button: a runner that may answer, or else a new one (ov-2036).
    if (anyHeardToday(listed ?? [], Date.now())) delete add.dataset.variant
    else add.dataset.variant = 'primary'
    add.onclick = () => void addNew(session)
    const back = $<HTMLButtonElement>('runners-back')
    back.hidden = !device.runners?.length
    back.onclick = () => void work(session)
    show('runners')
  }

  function drawInvited(session: S, invited: Invitation[]): void {
    $('invitations').hidden = !invited.length
    drawInvitations(
      $('invitations-list'),
      invited,
      invitation => void letIn(session, { name: invitation.name, invited: { by: invitation.invitedBy } }),
      invitation => void declineInvitation(relayRaw, session.device.account, invitation).then(() => runners(session)),
    )
  }

  const targetOf = ({ name, grantKey, grantId }: Unenrolled): Target => ({ name, grantKey, grantId })

  /// Let This Browser Into a runner the account has.
  function letIn(session: S, target: Target, notice = ''): Promise<void> {
    if (chosen?.name !== target.name) copied = false
    saveDoor({ at: 'let-in', target })
    return door(session, target, notice)
  }

  /// Add a New Runner: the only way a computer gets into the account.
  function addNew(session: S, notice = ''): Promise<void> {
    saveDoor({ at: 'new' })
    copied = false
    return door(session, null, notice)
  }

  /// The door on screen again, for a new command.
  const again = (session: S, notice: string) => (chosen ? letIn(session, chosen, notice) : addNew(session, notice))

  /// The one command to run on a computer, then wait for the answer, which the
  /// person compares before it is kept.
  async function door(session: S, target: Target | null, notice: string): Promise<void> {
    const { device } = session
    const mine = quiet()
    chosen = target
    if (!device.registered) return register(session)
    const offer = await freshOffer(session)
    if (mine !== turn) return
    const note = $('join-note')
    const tell = (words: string) => {
      note.textContent = words
      note.hidden = words === ''
    }
    tell(notice)
    const name = target?.name ?? null
    $('door-title').textContent = target ? say({ say: 'let_in_title', name: target.name }) : say({ say: 'add_new_runner' })
    $('door-lead').textContent = !target
      ? say({ say: 'add_new_lead' })
      : target.invited
        ? say({ say: 'invited_lead', name: target.name, by: target.invited.by })
        : say({ say: 'let_in_lead', name: target.name })
    $('door-guard').hidden = true
    $('door-install').hidden = !!target
    $('door-from-terminal').hidden = !target
    $('door-from-terminal').textContent = target ? say({ say: 'from_terminal', name: target.name }) : ''
    // Another browser can let this one in only to a runner of this account.
    $('door-nocommand').hidden = !target || !!target.invited
    $('door-from-browser').textContent = target ? say({ say: 'from_browser', name: target.name }) : ''
    $('door-hint').hidden = !!target
    $('join-where').textContent = say({ say: 'run_command', name })
    $('join-waiting').textContent = say({ say: 'waiting_for', name })
    const command = $('join-command')
    const copy = $<HTMLButtonElement>('join-copy')
    command.textContent = say({ say: 'getting_command' })
    copy.disabled = true
    $('join-fingerprint').textContent = fingerprint(session.keyLine) ?? ''
    $<HTMLButtonElement>('door-copy-code').onclick = event => {
      copied = true
      void copyText(offer, event.currentTarget as HTMLButtonElement)
    }
    $<HTMLButtonElement>('door-show-code').onclick = () => {
      copied = true
      void enroll(session)
    }
    const back = $<HTMLButtonElement>('join-back')
    back.hidden = !target
    back.onclick = () => void runners(session)
    const fromDevice = $<HTMLButtonElement>('join-from-device')
    fromDevice.hidden = true
    fromDevice.onclick = () => void enroll(session)
    show('door')
    retireWith(session, 'door', () => void again(session, say({ say: 'command_expired' })))
    void waitForSealedReply(session, note, 'runner')

    void listUnenrolled(session).then(async listed => {
      if (mine !== turn) return
      known = listed ?? []
      if (target) return
      // Add a New Runner says what the account already has, above step 1.
      const opens = (device.runners ?? []).filter(r => !r.why).map(r => r.label)
      const invited = await myInvitations(relayRaw, opens)
      if (mine !== turn) return
      const have = [...new Set([...known.map(r => r.name), ...opens])]
      const elsewhere = known.length > 0 || invited.length > 0
      $('door-guard').hidden = !have.length && !invited.length
      $('door-have-line').hidden = !have.length
      $('door-have').textContent = have.join(', ')
      $('door-invited-line').hidden = !!have.length
      const open = () => void (elsewhere ? runners(session) : work(session))
      $<HTMLButtonElement>('door-have-open').onclick = open
      back.hidden = !have.length && !invited.length
      back.onclick = open
      // Nothing of the account's to open: another device may still hold some.
      fromDevice.hidden = have.length > 0
    })
    const made = await joinCommandFor({ call: relayRaw, command: joinCommand }, offer).catch(() => null)
    if (mine !== turn) return
    if (!made) {
      command.textContent = ''
      tell(say({ say: 'command_unavailable' }))
      return
    }
    command.textContent = made
    copy.disabled = false
    copy.textContent = say({ say: 'copy_command' })
    copy.onclick = () => void copyText(made, copy)
  }

  async function copyText(text: string, button: HTMLButtonElement): Promise<void> {
    const was = button.textContent
    const ok = await navigator.clipboard.writeText(text).then(() => true, () => false)
    button.textContent = ok ? 'Copied' : say({ say: 'copy_by_hand' })
    window.setTimeout(() => (button.textContent = was), 2000)
  }

  /// The door Approve From Another Device was opened from.
  let cameFrom: Door | null = null

  /// Show this browser's code, and read another device's reply to it.
  ///
  /// A code is answerable for the ceremony's window (two minutes) from when it
  /// went up, as on every other device: the reply leg carries no proof of who
  /// wrote it, and everything a forged reply must echo is printed in the code. So
  /// a stored code past the window is discarded for a new one, a code on screen
  /// is replaced when it expires, and a reply that comes later is refused in
  /// wasm (`openReply`).
  async function enroll(session: S, notice = ''): Promise<void> {
    const { device } = session
    const mine = quiet()
    // Where this was opened from, for Back.
    const from = loadDoor()
    if (from && from.at !== 'device') cameFrom = from
    saveDoor({ at: 'device' })
    if (!device.registered) return register(session)
    const offer = await freshOffer(session)
    if (mine !== turn) return

    drawCode($<HTMLCanvasElement>('offer-code'), offer)
    $('offer-fingerprint').textContent = say({ say: 'own_passkey', fingerprint: fingerprint(session.keyLine) ?? '' })
    const copy = $<HTMLButtonElement>('offer-copy')
    copy.onclick = () => void copyText(offer, copy)
    const note = $('enroll-note')
    note.textContent = notice
    note.hidden = notice === ''
    $('offer-account').textContent = device.account
    $<HTMLTextAreaElement>('cli-offer').value = offer
    const reply = $<HTMLTextAreaElement>('cli-reply')
    reply.value = ''
    $('cli-compare').onclick = () => {
      try {
        const opened = JSON.parse(openCliReply(reply.value, device.offer ?? '', loadSecret() ?? '', device.offerShownAt ?? 0))
        reply.value = ''
        compare(session, opened, [], 'cli')
      } catch (error) {
        note.textContent = sealedRefusal((error as Error).message)
        note.hidden = false
      }
    }
    show('enroll')
    // A reply to the retired code is refused by the same freshness window.
    retireWith(session, 'enroll', () => void enroll(session, say({ say: 'code_expired' })))

    void waitForSealedReply(session, note, 'device')

    const back = $<HTMLButtonElement>('enroll-back')
    back.hidden = !device.runners?.length
    back.onclick = () => {
      stopPolling()
      clearTimeout(retiring)
      void work(session)
    }
    $<HTMLButtonElement>('enroll-door').onclick = () => {
      if (cameFrom?.at === 'let-in') void letIn(session, cameFrom.target)
      else if (cameFrom?.at === 'new') void addNew(session)
      else void runners(session)
    }

    $<HTMLButtonElement>('start-over').onclick = async () => {
      dropSecret()
      delete device.offer
      delete device.offerShownAt
      await saveDevice(device)
      void enroll(session)
    }
  }

  /// Wait for the sealed reply to the code on screen. When one opens, the
  /// person compares its code; nothing is kept before they say it matches.
  function waitForSealedReply(session: S, note: HTMLElement, from: ReplyFrom): void {
    const { device } = session
    const offer = device.offer
    if (!offer) return
    const ceremony = (JSON.parse(offer) as { ceremony: string }).ceremony
    const mine = ++polling
    void waitForReply(
      {
        read: id => relayRaw('ceremony/reply', { ceremony: id }),
        open: answer => JSON.parse(openReply(answer, device.offer ?? '', loadSecret() ?? '', !device.offer, device.offerShownAt ?? 0)) as Opened[],
        now: () => Date.now(),
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        cancelled: () => mine !== polling,
        refused: word => {
          note.textContent = sealedRefusal(word)
          note.hidden = false
        },
      },
      ceremony,
    ).then(async waited => {
      if (waited.kind === 'opened') await arrived(session, waited.opened, waited.others, from)
      else if (waited.kind === 'ended' && mine === polling) {
        // Too late for this code, and so for any reply to it: a new one.
        dropSecret()
        delete device.offer
        delete device.offerShownAt
        await saveDevice(device)
        void (from === 'runner' ? again : enroll)(session, sealedRefusal(waited.word))
      }
    })
  }

  /// Forget the code on screen, so the next command starts a new ceremony and
  /// nothing can approve an answer to this one.
  async function retire(session: S): Promise<void> {
    dropSecret()
    delete session.device.offer
    delete session.device.offerShownAt
    await saveDevice(session.device)
  }

  /// A reply opened. If the command ran on another runner than the one chosen,
  /// say so before any code: nothing is written there until They Match.
  async function arrived(session: S, opened: Opened, others: Opened[], from: ReplyFrom): Promise<void> {
    const ran = opened.runners[0]
    const target = chosen
    if (from !== 'runner' || copied || opened.granted_by || !target || !ran || (await isTarget(ran, target))) return compare(session, opened, others, from)
    const mine = quiet()
    let listed = (session.device.runners ?? []).some(r => r.id === ran.id)
    for (const runner of known) listed ||= await isTarget(ran, targetOf(runner))
    if (mine !== turn) return
    status(
      say({ say: 'other_title', ran: ran.label, chosen: target.name }),
      say({ say: 'other_detail', ran: ran.label, chosen: target.name, listed }),
      { label: say({ say: 'go_back_to', name: target.name }), run: () => void retire(session).then(() => letIn(session, target)) },
      () => {
        chosen = listed ? { name: ran.label, grantId: ran.id } : null
        compare(session, opened, others, from)
      },
      say({ say: 'take_instead', name: ran.label, listed }),
    )
  }

  /// The reply's own code, to match against the phone's before it is kept.
  function compare(session: S, opened: Opened, others: Opened[] = [], from: ReplyFrom = 'device'): void {
    stopPolling()
    clearTimeout(retiring)
    turn++
    // An answer to a door may be another browser's, once its code was taken there.
    const answered = from === 'runner' && copied ? 'device' : from
    const words = compareWords(opened.granted_by, answered, opened.runners[0]?.label)
    $('compare-title').textContent = words.title
    $('compare-detail').textContent = words.detail
    $('compare-code').textContent = opened.code
    // They Match asks for the touch that vouches for the runners (vouch.ts),
    // so the page says so first (ov-1616). A teammate's is asked at Join.
    $('compare-passkey').hidden = !!opened.granted_by || !asksPasskey(session, opened.runners)
    show('compare')
    // Nothing was kept on a mismatch and the code is still unanswered: the QR
    // reply and a later sealed one still work.
    // Another reply from the same read may be the real one (ov-778 R-113): show
    // it before starting over.
    const next = () => {
      if (others.length) compare(session, others[0], others.slice(1), from)
      else if (answered === 'runner') void retire(session).then(() => again(session, JOIN_MISMATCH))
      else void (from === 'runner' ? again : enroll)(session, MISMATCH)
    }
    // Made while the code is on screen, so They Match can ask for the touch
    // with nothing awaited first (Safari).
    const vouched = vouchFor(session, opened, from)
    const buttons = comparisonButtons(opened, taken => keep(session, taken, from, vouched), next)
    const yes = $<HTMLButtonElement>('compare-yes')
    const no = $<HTMLButtonElement>('compare-no')
    yes.disabled = false
    no.disabled = false
    // The first tap answers, so both buttons go dark at once: no second save.
    yes.onclick = () => {
      yes.disabled = true
      no.disabled = true
      void buttons.yes()
    }
    no.onclick = () => {
      yes.disabled = true
      no.disabled = true
      void buttons.no()
    }
  }

  /// The runner to connect to next, once, after it let this browser in.
  let justAdded: string | null = null

  /// Keep what a confirmed reply grants. For a runner that ran the join command,
  /// the match is also the person's approval of it: the relay adds it to the
  /// account only now. A reply that didn't come through a ticket has none to
  /// approve, which the relay says with a 404.
  ///
  /// The passkey vouches for the runners kept, at the click's own touch: for a
  /// teammate's, at Join instead, since the person may still say no.
  ///
  /// That touch comes before the approval, which carries what it signed: the
  /// runner enrolls this browser's session key with it (join-session.ts). The
  /// page then waits for the runner to say it is let in, and connects.
  async function keep(session: S, opened: Opened, from: ReplyFrom, vouched: Vouched): Promise<void> {
    const signing = opened.granted_by ? null : vouched.sign()
    let waiting: Waiting | null = null
    // Every reply but a pasted one may be a command's, which has a ticket.
    if (from !== 'cli' && !opened.granted_by && session.device.offer) {
      const ceremony = (JSON.parse(session.device.offer) as { ceremony: string }).ceremony
      const signed = await signing
      const asking = signed?.prepared.statement.session ? await vouched.asking : null
      const answer = await relayRaw('join/approve', { ceremony, ...(signed && asking && { session: approvalSession(asking, signed) }) }).catch(() => null)
      // The runner lets the browser in only once the relay has this approval.
      // A reply from another browser has no ticket to approve: a 404.
      if (answer?.status !== 200 && from === 'runner' && !(copied && answer?.status === 404)) {
        await retire(session)
        return again(session, say({ say: 'not_in_account' }))
      }
      if (answer?.status === 200) waiting = { ceremony, asking }
    }
    const added = taking(session.device, opened.runners, mergeRunners, vouched.now, vouched.own).runners.find(a => a.why === '' && opened.runners.some(r => r.id === a.id && r.host_key === a.host_key))
    justAdded = added?.id ?? null
    if (waiting && added) connecting(added.label)
    await finishTaken(session, { granted_by: opened.granted_by, runners: opened.runners }, signing, vouched, waiting)
  }

  /// A command that was approved, and the session key asked of it.
  interface Waiting {
    ceremony: string
    asking: Asking | null
  }

  /// A sealed reply whose code the person matched spends the offer.
  async function finishTaken(session: S, taken: { granted_by: string | null; runners: Granted[] }, signing: Promise<Vouch | null> | null, vouched: Vouched, waiting: Waiting | null): Promise<void> {
    const { device } = session
    stopPolling()
    clearTimeout(retiring)
    dropSecret()
    delete device.offer
    delete device.offerShownAt
    await saveDevice(device)
    if (taken.granted_by) {
      confirmJoin(session, taken.granted_by, taken.runners, vouched)
      return
    }
    keepGranted(device, taken.runners, vouched)
    await saveDevice(device)
    await keepCopy(session)
    // One passkey prompt at a time: signing in may ask for the next.
    await signing
    if (waiting) {
      const ends = await letInBy({ call: relayRaw, now: () => Date.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) }, waiting.ceremony)
      if (ends && waiting.asking) await keepKey(session.keys, session, waiting.asking, ends)
    }
    void work(session)
  }

  /// Whether keeping `runners` asks for a touch: the passkey vouches for the
  /// ones this browser can dial (pins.ts `preparePins`).
  function asksPasskey(session: S, runners: Granted[]): boolean {
    return mergeRunners(session.device.runners ?? [], runners).some(r => r.why === '')
  }

  /// Merge a confirmed reply's runners into `device`. One whose key this
  /// browser saw replaced is left out (retired.ts, ov-2156), and said unless
  /// the browser still holds that runner, with its newer key.
  function keepGranted(device: Device, granted: Granted[], vouched: Vouched): void {
    const { left, ...kept } = taking(device, granted, mergeRunners, vouched.now, vouched.own)
    Object.assign(device, kept)
    const gone = left.filter(r => !kept.runners.some(held => held.id === r.id && !refused(kept.retired, held.host_key, kept.pinnedAt[pinKey(held.id, held.host_key)] ?? 0)))
    const mine = ++leftOut
    if (!gone.length) return shell.notices.clear('retired')
    void sayLeftOut(device, gone, vouched.from, mine)
  }

  /// Which reply's left-out runners are being said.
  let leftOut = 0

  /// Say which runners were left out, and the way to each, which depends on
  /// whether the account lists it.
  async function sayLeftOut(device: Device, gone: Granted[], from: ReplyFrom, mine: number): Promise<void> {
    const listed = await listUnenrolled({ device }).catch(() => null)
    const runners = await Promise.all(gone.map(async r => {
      if (!listed) return { name: r.label, listed: null }
      const found = await Promise.all(listed.map(runner => isTarget(r, targetOf(runner))))
      return { name: r.label, listed: found.includes(true) }
    }))
    if (mine !== leftOut) return
    shell.notices.say('retired', { title: retiredNotice(runners, from), sticky: true })
  }

  /// What the passkey will be asked to vouch for once `runners` are kept, and
  /// when and from whom keeping them is.
  ///
  /// A runner that ran the command itself (`from`) can enroll this browser's
  /// session key with that touch (join-session.ts). Nothing else hands it to a
  /// runner, so after another device's approval signing in asks for its own.
  function vouchFor(session: S, { runners, granted_by }: Pick<Opened, 'runners' | 'granted_by'>, from: ReplyFrom): Vouched {
    const { device } = session
    const now = Date.now()
    // An answer to a copied code may be another device's (compare).
    const own = from === 'runner' && !copied && !granted_by
    const added = runners.find(r => r.why === '')
    const asking = from === 'runner' && !granted_by && added && device.offer
      ? askForKey(session.keys, (JSON.parse(device.offer) as { ceremony: string }).ceremony, added).catch(() => null)
      : Promise.resolve(null)
    const { left: _, ...draft } = taking(device, runners, mergeRunners, now, own)
    return { now, own, from, asking, sign: vouch(session, { ...device, ...draft }, asking) }
  }

  function mergeRunners(known: Granted[], added: Granted[]): Granted[] {
    return JSON.parse(mergeRunnerGrants(JSON.stringify(known), JSON.stringify(added)))
  }

  /// Ask before joining another account’s runners.
  function confirmJoin(session: S, from: string, runners: Granted[], vouched: Vouched): void {
    $('join-title').textContent = joinTitle(runners.map(r => r.label))
    $('join-detail').textContent = joinDetail(from)
    const list = $('join-runners')
    list.replaceChildren(
      ...(runners.length > 1
        ? runners.map(r => {
            const item = document.createElement('li')
            item.textContent = r.label
            return item
          })
        : []),
    )
    $('join-passkey').hidden = !asksPasskey(session, runners)
    show('join')
    $<HTMLButtonElement>('join-yes').onclick = async () => {
      const signing = vouched.sign()
      keepGranted(session.device, runners, vouched)
      await saveDevice(session.device)
      await keepCopy(session)
      await signing
      void work(session)
    }
    $<HTMLButtonElement>('join-no').onclick = () => {
      justAdded = null
      void firstScreen(session)
    }
  }

  /// The runner just let into, once: the one to connect to next.
  /// Asked on the way to work, which leaves the doors and their waits.
  function takeAdded(): string | null {
    const added = justAdded
    justAdded = null
    quiet()
    clearDoor()
    return added
  }

  return { firstScreen, runners, letIn, addNew, enroll, listUnenrolled, dropSecret, takeAdded }
}
