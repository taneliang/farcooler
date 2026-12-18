/// The client shell (ov-764, plan-763 slice 1): enroll this browser with the
/// owner's phone, then open one of a runner's terminals.
///
/// 1. Both wasm modules load at boot — never lazily, because a deploy replaces
///    every hashed file and an open tab must not ask for one that's gone.
/// 2. A browser with no runners shows today's v2 offer as a QR code. The phone
///    runs its existing ceremony on it, and the browser reads the phone's reply
///    sealed through the relay. crates/web accepts it with the ceremony's own
///    rules and keeps each runner's host key.
/// 3. A browser with runners dials the first one it can over a WebRTC data
///    channel signaled through the relay (tunnel.ts), SSHes in with that host
///    key pinned, lists its terminals and attaches the one picked.
///
/// The SSH key is a passkey (ov-767). Safari shows a passkey prompt only
/// from a click, so every prompt here follows a button: Make Passkey, then
/// Register This Browser before the code, Connect before a sign-in that needs
/// one, and Use Passkey if the browser refused to prompt because that click
/// was too long ago (the dial and the SSH handshake come between). A touch
/// enrolls a session key on the runner it opened (session-key.ts, ov-1899),
/// which signs in there with no click and no touch for seven days.
///
/// Every value from the network goes into the page through `textContent`,
/// never markup: the CSP's Trusted Types (`require-trusted-types-for
/// 'script'`) refuse an HTML string sink outright.

import { openWorkflow, installWorkflowPort } from './workflow-view'
import { openEngine } from './engine-view'
import { WorkflowSessionPort } from './workflow-session'
import init, { accountChangeData, accountChangeProof, accountView, cliName, connectLocal, newWriterKey, approvalAsking, sealApproval, needsYouView, passkeyKeyLine, planView, recoveryView, registrationData, registrationProof, rpId, sessionKeyLine, workFailure, workView, boardFailure, reviewFailure, reviewApprovalResult, workspaceLayout, workspacePageAvailable, glacierAgents, glacierNeeds, glacierRows, glacierRowsFollow, glacierWords, glacierBoard, glacierBoardReads, glacierBoardWords, glacierLandings, glacierLandingsWords, glacierPlan, glacierPlanWords, glacierAge, glacierTicketWords, engineWords, ticketHits, ticketWords, type WebRunner } from 'fc-web'

import { approvalFailure, askedAgain, connectFailure, connectSteps, type Fix, fixLabel, localSignedOut, needsYouFailure, restoreFailure, runnerDeferred, runnerStopped, unreachable } from './copy'
import { askForCopy, assertWith, canUsePasskeys, userHandle, type Device, forgetDevice, type Granted, keyStore, loadDevice, makePasskey, type Passkey, saveDevice, type Signed, verifyWith } from './device'
import { Fleet, type RunnerDeps } from './fleet'
import { type BoardView, pageTitle } from './needs'
import { PlanList } from './plan-list'
import { optionLabel, type Space } from './scope'
import { destination, linkedRunner, mountWork, type WorkView } from './work-screen'
import { openChanges } from './changes-view'
import { saveSpace, savedSpace } from './space-picker'
import { forgetPlace, goneRunner, keepPlaceWith, placeToReopen, restoredPage } from './last-place'
import { listCopies, passkeyDevices } from './account-copies'
import { moveUrl } from './url-moves'
import { frame } from './glacier-host'
import { keepCopy } from './keep-copy'
import { shell } from './shell/store'
import { useNeedsYouPresenter } from './needs-present'
import { useConversationWords } from './chat-copy'
import { onPasskeyDetails, withPasskeyDetail } from './passkey-errors'
import { askToUsePasskey, LATE } from './passkey-prompt'
import { adopt, admittedOthers, setAlsoAllowed, SwitchedPasskey } from './other-passkeys'
import { scan } from './qr'
import { drawUnenrolled, type Unenrolled } from './add-runner'
import { thisDevice } from './device-name'
import { connectScreen } from './connect'
import { loadDoor, openDoor } from './doors'
import { enrollingScreens } from './enrolling'
import { say } from './say'
import { AccountSheet, type AccountView } from './account'
import { DevicesSheet, type LiveRunner, type SessionKeyRow } from './devices'
import { type Budget, MAX_LIVE_PANES } from './panes'
import { readLocal, WorkspaceLayout, writeLocal, type Tab } from './workspace-layout'
import { WorkspacePanes } from './workspace-panes'
import { TicketBook, type Hit } from './ticket-book'
import type { TicketPort } from './ticket-cards'
import { mountTicketReview } from './ticket-review'
import { mountTicketTerminal, type TicketTerminal } from './ticket-terminal'
import { links } from './readable-links'
import { workspaceHref, WorkspaceHistory, type Route } from './workspace-history'
import { listPins } from './pins'
import { registerDevice } from './sealed'
import { registerScreen } from './register-screen'
import { Reconnector, recheckOnReturn } from './reconnect'
import { pageLeave, type PageLeave } from './page-leave'
import { FrontLink } from './front-link'
import { installSignOut } from './sign-out'
import { mountWebPush, stopWebPush } from './web-push'
import { relayCopy, relayRaw as requestRelay } from './relay-client'
import { type RecoveryPresenter, type RecoveryView, SavedCopies } from './saved-copies'
import { StartWatch } from './start'
import type { RunnerConn } from './tunnel'
import { makeDialer } from './make-dialer'
import { joinShown, signInOver } from './shared/page'
import { RunnerChoice } from './runner-choice'
import { connectHelp } from './connect-help'
import type { Session } from './session'
import { SessionKeys } from './session-key'
import { localLabel, localSession, localSessionFor, openWire, type Socket } from './local'
import { vouch as vouchFor } from './vouch'
import { b64url, deriveKeys, fromB64url, prfUse, restore, type Vault } from './vault'

/// Where focus goes back to when a card closes: the tab's own control, which is
/// the frame's link to that screen, or the Terminals button the old pages keep.
const frameLink = (tab: string): HTMLElement | null =>
  document.getElementById(`show-${tab}`) ?? document.querySelector<HTMLElement>(`.g-sb-group a[href*="view=${tab}"], .g-tabbar a[href*="view=${tab}"]`)
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

let isSigningOut = () => false

function relayRaw(route: string, body: unknown = {}, keepalive = false) {
  return requestRelay(route, body, () => !isSigningOut(), keepalive)
}

async function relay(route: string, body: unknown = {}): Promise<any> {
  const answer = await relayRaw(route, body)
  return answer.status >= 200 && answer.status < 300 ? answer.body : null
}

/// Never reloads on its own: a reload mid-keystroke would lose what was typed.
async function checkVersion(): Promise<void> {
  const response = await fetch('/version.json', { cache: 'no-store' }).catch(() => null)
  const deployed = response?.ok ? await response.json().catch(() => null) : null
  if (typeof deployed?.build !== 'string' || deployed.build === __BUILD__) return
  $('update').removeAttribute('hidden')
}

const SCREENS = ['status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work'] as const

function show(screen: typeof SCREENS[number]): void {
  for (const id of SCREENS) $(id).toggleAttribute('hidden', id !== screen)
  if (screen !== 'status') choice.close()
  shell.set({ screen })
}

/// The runners under the connect screen, with whether each answers.
const choice = new RunnerChoice($)

/// A full-page message, with at most one button, and a quiet second one
/// (Cancel unless `cancelLabel` says otherwise) when `cancel` is given.
function status(title: string, detail = '', action?: { label: string; run: () => void }, cancel?: () => void, cancelLabel = 'Cancel'): void {
  choice.close()
  $('status-title').textContent = title
  $('status-detail').textContent = detail
  const button = $<HTMLButtonElement>('status-action')
  button.hidden = !action
  button.onclick = action ? () => action.run() : null
  if (action) button.textContent = action.label
  const quit = $<HTMLButtonElement>('status-cancel')
  quit.hidden = !cancel
  quit.onclick = cancel ? () => cancel() : null
  quit.textContent = cancelLabel
  show('status')
}

/// What the browser said of each failed passkey prompt, under the failure.
onPasskeyDetails(details => {
  for (const each of document.querySelectorAll<HTMLElement>('.passkey-details')) {
    each.hidden = !details
    each.querySelector('p')!.textContent = details
  }
})

const connecting = (label: string, detail = '') => status(`Connecting to ${label}…`, detail)

/// The page's one `pagehide` listener for its links and their connections.
let leavingPage: PageLeave | null = null
const pageLeaving = () => (leavingPage ??= pageLeave(window))

// MARK: The sealed copy

/// Sign with the passkey, and take the PRF output the same touch gave
/// (vault.ts) before the signature goes on, so the sealed copy's key is ready
/// for whatever the signature leads to.
async function signed(session: Session, signing: Promise<Signed>): Promise<Signed> {
  let answer: Signed
  try {
    answer = await signing
  } catch (e) {
    // The passkey that answered is this browser's from now on; this login
    // offered the old one's key, so it ends and the next one signs.
    if (e instanceof SwitchedPasskey) await adopt(session, e.passkey, keyLineOf2, saveDevice)
    throw e
  }
  await notePrf(session, answer).catch(e => console.error('Far Cooler couldn’t use the passkey’s PRF output', e))
  return answer
}

/// What one assertion's PRF output gives this tab: the sealed copy's key. An
/// output whose verification flag differs from the one this device uses may
/// be another output, so it is ignored.
async function notePrf(session: Session, answer: Signed): Promise<void> {
  const prf = answer.prf
  const { device } = session
  const use = prfUse(device, prf ?? null)
  if (!prf || !use.use) return
  const keys = await deriveKeys(prf.output)
  device.prfUv = prf.uv
  session.vault = { key: keys.vaultKey, uv: prf.uv }
  await saveDevice(device)
  // Not awaited: this runs inside an SSH login, which mustn't wait on the relay.
  void keepCopy(session, true).catch(e => console.error('Far Cooler couldn’t keep the sealed copy', e))
}

/// A browser with nothing kept, on an account with sealed copies: one touch
/// of the passkey brings the runners back, with no enrollment. Make a New
/// Passkey is the way to add the browser afresh instead.
function restoreScreen(session: Session, migrated: boolean, notice = ''): void {
  status(
    'Reconnect with your passkey',
    notice || 'Far Cooler keeps your runners for your passkey. Touch your passkey once to use them here, with no need to add this browser again.',
    { label: 'Use Passkey', run: () => void restoreWith(session, migrated) },
    () => passkeyScreen(session, migrated),
    'Make a New Passkey',
  )
}

/// One touch of the passkey brings the device back: from its sealed copy with
/// PRF, or from the pins it signed without (vault.ts `restore`).
async function restoreWith(session: Session, migrated: boolean): Promise<void> {
  const done = await restore(
    { ask: (ids, uv) => askForCopy(rpId(), ids, uv, session.vaults.every(v => session.pins.some(p => p.credential === v.credential))) },
    session.device.account,
    session.user,
    session.vaults,
    session.pins,
    rpId(),
  )
  if (!done.ok) return restoreScreen(session, migrated, restoreFailure(done.word))
  const { device } = done
  session.device = device
  session.keyLine = keyLineOf(device.passkey as Passkey)
  if (done.vaultKey) session.vault = { key: done.vaultKey, uv: !!device.prfUv }
  await saveDevice(device)
  // A copy is made or brought up to date with what the pins gave.
  if (session.vault) void keepCopy(session, true).catch(e => console.error('sealed-copy', e))
  if (device.runners?.length) void work(session)
  else void firstScreen(session)
}

// MARK: The passkey

/// Ask for this browser's passkey, from a button.
///
/// A passkey made here under this account's user handle replaces any the
/// browser's password manager already holds for it, and a synced one is then
/// gone from every browser using it, with each runner line enrolled for it
/// (ov-1596). So Make Passkey never names a passkey the page knows by id
/// (`exists` instead), and when the account has one it can't name, the screen
/// says what a new one replaces before the person chooses it.
function passkeyScreen(session: Session, migrated: boolean, notice = ''): void {
  const why = migrated ? 'Far Cooler now signs in to your runners with a passkey instead of a key kept in this site’s storage, so this browser needs adding again. ' : ''
  const held = session.passkeyDevices > 0
  status(
    'Make a passkey for this browser',
    notice ||
      (held
        ? `${why}Your account already has a Far Cooler passkey. If this browser’s password manager holds it, a new passkey replaces it there, and your other browsers that use it stop connecting to your runners until you add them again.`  // platform copy: this browser's own passkey in its password manager (ov-1596)
        : `${why}Your passkey stays in this device’s password manager or security key, and Far Cooler never sees it. You’ll touch it once each time this browser connects to a runner.`),
    { label: held ? 'Make New Passkey' : 'Make Passkey', run: () => void makeAndKeep(session, migrated, knownPasskeys(session)) },  // platform copy: this browser's own passkey in its password manager (ov-1596)
    session.vaults.length || session.pins.length ? () => restoreScreen(session, migrated) : undefined,
    'Use Existing Passkey',  // platform copy: this browser's own passkey in its password manager (ov-1596)
  )
}

/// The account's passkeys this page can name: those with a sealed copy or a
/// pin statement.
function knownPasskeys(session: Session): Uint8Array[] {
  const ids: Uint8Array[] = []
  for (const credential of new Set([...session.vaults.map(v => v.credential), ...session.pins.map(p => p.credential)])) {
    try {
      ids.push(fromB64url(credential))
    } catch {
      // Not an id this page can name; the relay checks its shape on save.
    }
  }
  return ids
}

/// Make the passkey, excluding `exclude`, and keep it.
async function makeAndKeep(session: Session, migrated: boolean, exclude: Uint8Array[]): Promise<void> {
  let passkey: Passkey
  try {
    passkey = await makePasskey(rpId(), session.user, session.email, exclude)
  } catch (e) {
    const word = (e as Error).message
    if (word === 'exists') return existsScreen(session, migrated)
    return passkeyScreen(
      session,
      migrated,
      word === 'declined'
        ? 'Far Cooler didn’t get a passkey. Select Make Passkey and follow your browser’s prompt.'
        : 'This browser couldn’t make a passkey Far Cooler can use. Use a current version of Chrome, Safari, Edge or Firefox.',
    )
  }
  session.device.passkey = passkey
  await saveDevice(session.device)
  session.keyLine = keyLineOf(passkey)
  void firstScreen(session)
}

/// The browser refused a new passkey because it already holds the account's:
/// use that one. Replacing it is offered, behind a screen that says what it
/// breaks, for a passkey that no longer works.
function existsScreen(session: Session, migrated: boolean): void {
  status(
    'This browser already has your passkey',  // platform copy: this browser's own passkey in its password manager (ov-1596)
    'Your password manager already holds your Far Cooler passkey. Use it here, and your other browsers keep working. A new passkey would replace it, and every browser that uses it would stop connecting to your runners.',  // platform copy: this browser's own passkey in its password manager (ov-1596)
    { label: 'Use Passkey', run: () => void restoreWith(session, migrated) },  // platform copy: this browser's own passkey in its password manager (ov-1596)
    () => replaceScreen(session, migrated),
    'Replace Passkey',  // platform copy: this browser's own passkey in its password manager (ov-1596)
  )
}

/// The one way to replace a passkey the page knows: asked, after saying what
/// it costs.
function replaceScreen(session: Session, migrated: boolean): void {
  status(
    'Replace your passkey?',  // platform copy: this browser's own passkey in its password manager (ov-1596)
    'Your password manager keeps one Far Cooler passkey for this account, and a new one takes its place. Your other browsers that use it stop connecting to your runners, and you’ll need to add each browser to your runners again.',  // platform copy: this browser's own passkey in its password manager (ov-1596)
    { label: 'Replace Passkey', run: () => void makeAndKeep(session, migrated, []) },  // platform copy: this browser's own passkey in its password manager (ov-1596)
    () => existsScreen(session, migrated),
  )
}

function keyLineOf(passkey: Passkey): string {
  return passkeyKeyLine(passkey.spki, 'farcooler-web')
}

const keyLineOf2 = (spki: Uint8Array) => passkeyKeyLine(spki, 'farcooler-web')

// MARK: Registering

/// Put this browser's passkey on the account's device list, where it is one
/// of the account's devices at once (ov-771, ov-1601). One touch, asked only
/// from the button on the page that says so (register-screen.ts, ov-1616).
async function register(session: Session): Promise<void> {
  const { device } = session
  const passkey = device.passkey as Passkey
  const rp = rpId()
  registerScreen({
    status,
    attempt: () => registerDevice(
      {
        call: relayRaw,
        sign: data => signed(session, assertWith(passkey, rp, data)),
        data: registrationData,
        proof: (account, challenge, keyLine, signed) =>
          registrationProof(account, challenge, keyLine, new Uint8Array(signed.authenticatorData), new Uint8Array(signed.clientDataJSON), new Uint8Array(signed.signature)),
      },
      device.account,
      session.keyLine,
      thisDevice(),
    ),
    registered: async () => {
      device.registered = true
      await saveDevice(device)
      await keepCopy(session)
      void firstScreen(session)
    },
  })
}

// MARK: Enrolling

const { firstScreen, runners, letIn, addNew, listUnenrolled, dropSecret, takeAdded } = enrollingScreens<Session>({ $, show, status, relayRaw, deviceName: thisDevice, register, work, keepCopy, vouch })

// MARK: Vouching for pins

/// The passkey's pin statement for `draft` (vouch.ts), signed in this tab.
function vouch(session: Session, draft: Device): () => Promise<void> {
  const rp = rpId()
  return vouchFor(session, draft, rp, (passkey, challenge) => signed(session, assertWith(passkey, rp, challenge)), relayRaw)
}

// MARK: Working

/// The terminals on the page, so a second visit to `work` replaces them.
let panes: WorkspacePanes | null = null
let layout: WorkspaceLayout | null = null
let navigation: WorkspaceHistory | null = null
/// What each runner's sshd has shown it will hold, kept for the session.
const paneBudgets = new Map<string, Budget>()

// MARK: Needs You

/// How often the page refreshes the runner's health and the workspace
/// inventory while visible. Needs You is not on it: Glacier's screen hears the
/// runner's `needs_you_changed` (ov-1755).
const POLL_MS = 5000

/// Every enrolled runner's Needs You on the page, read again every few seconds.
let fleet: Fleet | null = null
let boardTimer = 0
/// The connections made to the runners other than the one in front, which
/// carry Needs You and nothing else (ov-861).
let others: Reconnector<WebRunner, RunnerConn>[] = []
/// What a runner's note button does, by runner id.
const retries = new Map<string, () => void>()

/// The terminal buttons by id, which is what an Open on an item can go to.
let workScreen: ReturnType<typeof mountWork> | null = null

/// The workspace workflow sheet, preserving the panes behind it.
let workflowSheet: ReturnType<typeof openWorkflow> | null = null
/// The workspace's Engine view, the same way.
let engineSheet: ReturnType<typeof openEngine> | null = null
/// The Plan's drag dialog, once it has been opened.
let planList: PlanList | null = null

/// What the plan does to the panes of the runner in front: open a terminal,
/// and leave words in the orchestrator's message box.
let paneControls: { open(terminal: string): boolean } | null = null

function showTab(tab: Tab): void {
  navigation?.navigate({ space: chosenSpace, page: tab, tab })
}

/// The frame moved to `screen` (glacier/shell): put the old page that stands
/// for it in the page slot. The frame's navigator already wrote the history
/// entry, so this replaces it (`WorkspaceHistory.navigate`, `replace`). Landings
/// is Glacier's own page (ov-1759), routed so that Back and a reload return to it.
/// A terminal has no screen: the page the history restored keeps it.
function followFrame(screen: string, ticket: string | null, tab: string | null, agent: string | null): void {
  if (!navigation) return
  // The workspace the frame's URL names: on Back or Forward across a workspace switch the frame moves before the
  // page has picked that workspace, and the one still picked would overwrite the entry (ov-1778).
  // Moving, even where no old route changes (the phone's home screen): a command started before opens nothing.
  workScreen?.moved()
  const space = links.here().searchParams.get('workspace') ?? chosenSpace
  if (screen === 'landings') return navigation.navigate({ space, page: 'landings', tab: 'board' }, false, true)
  if (screen === 'needs' || screen === 'plan') navigation.navigate({ space, page: screen, tab: screen }, false, true)
  else if (screen === 'board') navigation.navigate({ space, page: 'board', tab: 'board', boardTask: ticket ?? undefined, boardTab: tab ?? undefined, boardAgent: agent ?? undefined }, false, true)
}


/// The workspaces of the runner in front, the one showing, and the last view
/// the board gave (so a pick redraws without waiting for a poll).
let spaces: Space[] = []
let chosenSpace: string | null = null
let frontRunner = ''

/// The sidebar's workspace picker (shell.tsx): each workspace by name, with
/// how many items wait in it.
function drawSpaces(waiting: Map<string, number>): void {
  shell.set({ spaces: spaces.map(space => ({ id: space.id, label: optionLabel(space, waiting.get(space.id) ?? 0) })), space: chosenSpace })
}

/// The fleet's view. Needs you is Glacier's screen now (ov-1755), read from
/// each runner's events, so nothing here draws the list or counts it (the
/// frame's sidebar and tab title do). What the fleet still says is what is
/// wrong with a runner it dials (unreachable, waiting for Connect), as notes
/// on that screen, and which answers a card offers.
function drawNeeds(view: BoardView): void {
  frame.notes((view.runners ?? []).map(note => ({
    runner: note.runner, text: note.text, action: note.retry,
    run: note.retry ? () => retries.get(note.runner)?.() : undefined,
  })))
}

/// Open a ticket that isn't on a board this page shows: one on a runner behind the front one, or with no workspace
/// here to open it in.
function openCard(runner: string, task: { id: string; key: string; title: string }): void {
  if (fleet?.cardsOf(runner)?.deps && navigation) {
    const { space, tab } = navigation.route
    navigation.navigate({ space, tab, page: 'ticket', ticket: { runner, ...task } }, true)
  }
}

function stopNeeds(): void {
  ;($('devices') as HTMLDialogElement).close()
  workScreen?.dispose()
  workScreen = null
  navigation?.stop()
  navigation = null
  layout?.stop()
  layout = null
  engineSheet?.close()
  engineSheet = null
  workflowSheet?.close()
  workflowSheet = null
  installWorkflowPort(() => null)
  planList?.close()
  paneControls = null
  clearInterval(boardTimer)
  fleet?.stop()
  fleet = null
  for (const rec of others) rec.stop()
  others = []
  beside.clear()
  retries.clear()
  spaces = []
  chosenSpace = null
  document.title = pageTitle(0)
  shell.reset()
  installShellHandlers()
}

/// The start screen, or straight to the runner when a tab here is signed in to
/// it already (ov-1898). `alone` never looks for one.
async function work(session: Session, alone = false): Promise<void> {
  const granted = session.device.runners ?? []
  const added = takeAdded()
  if (!added && !await linkNames(session)) return
  // A reopened page (names resolved first, for a restored tab's readable address) with no runner named goes where this browser last was (ov-1930).
  const openable = (id: string) => runners.some(r => r.id === id && r.why === '')
  const reopening = !(added || alone || session.local)
  const back = reopening ? placeToReopen(localStorage, session.device.account, links.here(), openable, restoredPage()) : null
  // The last runner is gone or refuses: say so and offer the chooser; never another runner on its own.
  const gone = reopening && !back ? goneRunner(localStorage, session.device.account, links.here(), openable, restoredPage()) : null
  if (gone) {
    const refusing = runners.find(r => r.id === gone)
    const name = refusing?.label ?? 'The runner you used last'
    status(refusing ? unreachable(refusing.why, name, refusing.cause) : `${name} is no longer available to this browser`, 'Choose a runner to open instead.',
      { label: 'Add Again', run: () => void addAgain(session) }, () => void addRunner(session), say({ say: 'add_runner' }))
    offerRunners(session, null)
    return
  }
  if (back && back.href !== links.here().href) moveUrl(history.state, back, false)
  const wanted = linkedRunner()
  const target = added
    ? granted.find(r => r.id === added.id && r.why === '')
    : wanted ? granted.find(r => r.id === wanted && r.why === '') : granted.find(r => r.why === '')
  if (wanted && !target) {
    status('This runner is unavailable', 'Open this link in a browser paired with the runner.',
      { label: 'Add Again', run: () => void addAgain(session) }, () => void addNew(session), say({ say: 'add_new_runner' }))
    offerRunners(session, null)
    return
  }
  if (!target) {
    const first = granted[0]
    status(
      'No runner here can be opened from a browser yet',
      first ? unreachable(first.why, first.label, first.cause) : 'No runner was granted to this browser.',
      { label: 'Add Again', run: () => void addAgain(session) },
      () => void addNew(session),
      say({ say: 'add_new_runner' }),
    )
    offerRunners(session, null)
    return
  }

  const shared = alone || added ? null : await joinShown(session.dialer.join(target), () => connecting(target.label))
  if (shared) return await connectTo(session, target, shared)
  // A reopen goes in with no click: the passkey asked for once, and a browser
  // that won't prompt without one takes the one-line failure and the chooser
  // (ov-1930), never the Connect screen or a second ask.
  if (back) return await connectTo(session, target, undefined, true)

  // A session key opens it with no prompt, so nothing to click for (ov-1899).
  if (!added && await session.keys.live(session, target.id)) return void connectTo(session, target)

  // A button first: the passkey prompt this leads to needs a click (Safari).
  const connectToIt = `Connect to ${target.label}`
  // Just let in: what that did, with the way on and the way to the others.
  if (added) {
    return status(
      say({ say: added.isNew ? 'added_title' : 'let_in_done', runner: target.label }),
      say({ say: 'added_detail' }),
      { label: connectToIt, run: () => void connectTo(session, target) },
      () => void work(session),
      say({ say: 'all_runners' }),
    )
  }
  status(
    connectToIt,
    'You’ll touch your passkey to sign in.',
    { label: 'Connect', run: () => void connectTo(session, target) },
    () => void addNew(session),
    say({ say: 'add_new_runner' }),
  )
  offerRunners(session, target, { down: word => cantConnect(session, target, word) })
}

const { offerRunners, connectFix, cantConnect, linkNames, nameRunners } = connectHelp<Session>({
  status, choice, listUnenrolled, connectTo, letIn, addAgain, signOut, work,
})

/// The passkey's signature over the SSH login's data: asked for straight
/// away, which Chrome, Edge and Firefox allow whenever, and Safari while the
/// Connect click still counts. If the browser refused to prompt (Safari, once
/// the dial and the handshake outlasted that click) or the person dismissed
/// the prompt, a Use Passkey button asks again, with the call made inside its
/// click, until Cancel or its window closes (`askToUsePasskey`). Either way
/// one touch signs.
///
/// `alive` says whether the runner still waits. If it doesn't, that click dials
/// again instead of spending a touch on a login that is gone (ov-1900).
function signIn(session: Session, label: string, alive: () => boolean): (challenge: Uint8Array, verify?: boolean) => Promise<Signed> {
  const passkey = session.device.passkey as Passkey
  const rp = rpId()
  return async (challenge, verify) => {
    try {
      return await signed(session, assertWith(passkey, rp, challenge, verify))
    } catch (e) {
      if ((e as Error).message !== 'declined') throw e
    }
    return await askToUsePasskey(
      (use, cancel) =>
        status(
          `Sign in to ${label}`,
          'Select Use Passkey, then touch your passkey.',
          {
            label: 'Use Passkey',
            run: () => {
              connecting(label)
              use()
            },
          },
          () => {
            connecting(label)
            cancel()
          },
        ),
      async () => {
        if (!alive()) throw new Error(LATE)
        return await signed(session, assertWith(passkey, rp, challenge, verify))
      },
    )
  }
}

const logLine = (line: string) => console.info(line)

/// What every reconnector here asks of a tunnel (tunnel.ts, ov-1653).
const tunnelDeps = {
  discard: (conn: RunnerConn, why?: string) => conn.close(why),
  restart: (conn: RunnerConn) => conn.restart(),
  watch: (conn: RunnerConn, trouble: () => void) => conn.watch(trouble),
  connected: (conn: RunnerConn) => conn.connected(),
  quiet: (conn: RunnerConn) => conn.quietMs(),
  wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
}

/// Sign in with no click behind it, for a reconnect the page makes by itself
/// (ov-1653): the passkey is asked for once, and a browser that prompts only
/// inside a click (Safari) refuses, which is `passkey_declined`, and the page
/// offers Reconnect. Never the Use Passkey screen: that would take the
/// terminal off the screen for a prompt nobody asked for.
function quietSignIn(session: Session): (challenge: Uint8Array, verify?: boolean) => Promise<Signed> {
  const passkey = session.device.passkey as Passkey
  const rp = rpId()
  return async (challenge, verify) => await signed(session, assertWith(passkey, rp, challenge, verify))
}

/// The connection on the page, so a tab coming back or the browser coming
/// online can ask whether it still answers (ov-772).
let link: Reconnector<WebRunner, RunnerConn> | null = null

/// What the page says about that connection (front-link.ts).
const front = new FrontLink({ screenUp: () => !!panes, showWork: () => show('work'), reconnect: () => void link?.reconnect() })

async function connectTo(session: Session, target: Granted, shared?: RunnerConn, quiet = false): Promise<void> {
  // The page has one link to the runner in front: one still open is let go,
  // and the runner is told it was replaced, not left to find it silent.
  link?.stop('replaced')
  link = null
  connecting(target.label)
  let screen: ReturnType<typeof mountWork> | undefined
  let mineFleet: Fleet | null = null
  // The terminal on a ticket's Terminal tab, and the review on its Changes tab, while open: attached and read again after a reconnect.
  const ticketTerminals = new Set<TicketTerminal>()
  const ticketReviews = new Set<{ again(): void }>()
  const writerKey = newWriterKey()
  const budget = paneBudgets.get(target.id) ?? { max: MAX_LIVE_PANES }
  budget.beside = 0
  paneBudgets.set(target.id, budget)
  let mountedPanes: WorkspacePanes | null = null
  const leave = () => {
    reconnector.stop()
    panes?.dispose()
    panes = null
    stopNeeds()
  }
  const steps = (fix: Fix) => connectFix(session, target, fix, leave)
  const reconnector = new Reconnector<WebRunner, RunnerConn>({
    ...tunnelDeps,
    dial: () => session.dialer.dial(target),
    connect: async (conn, onLost, automatic) => {
      const runner = await (session.local
        ? connectLocal(conn, session.local.open, onLost, writerKey)
        : session.keys.signIn(session, target, automatic ? quietSignIn(session) : signIn(session, target.label, () => conn.connected()), (assert, sessionKey) =>
          signInOver(conn, session.sharing!.key(target), {
            assert, sessionKey, onLost, writerKey, automatic,
            onPanes: max => {
              budget.share = max
              mountedPanes?.fit()
            },
          })))
      // The frame reads the Agents list and the Needs you count from the
      // runner in front, and from its replacement after a reconnect.
      frame.connect(runner, target.label)
      return runner
    },
    resume: async next => {
      await panes?.resume(next)
      for (const view of ticketTerminals) view.resume()
      for (const view of ticketReviews) view.again()
      await screen?.refresh()
    },
    show: view => {
      // A restart keeps the panes attached: the SSH session is the same one.
      if (view.kind === 'retrying' || (view.kind === 'reconnecting' && view.tunnel === 'dialing')) {
        panes?.disconnect()
        for (const each of ticketTerminals) each.disconnect()
      }
      const asks = front.show(view, target.label, steps)
      const live = view.kind === 'up' || view.kind === 'resuming'
      engineSheet?.connection(live)
      workflowSheet?.connection(live)
      // Its list is read as soon as the connection is up, and set aside once
      // the page can't bring it back by itself.
      if (view.kind === 'up') {
        mineFleet?.up(target.id)
        void refreshRuntimeHealth()
      } else if (asks) mineFleet?.unreachable(target.id, needsYouFailure('closed', target.label))
    },
    now: () => Date.now(),
    log: logLine,
  })
  let checkingHealth: WebRunner | null = null
  async function refreshRuntimeHealth(): Promise<void> {
    void front.showPath(reconnector, target.label)
    const runner = reconnector.current
    if (!runner || checkingHealth === runner) return
    checkingHealth = runner
    try {
      const health = await runner.runtime_health().catch(() => '')
      if (reconnector.current === runner) shell.set({ runner: { ...shell.read().runner, runtime: health } })
    } finally {
      if (checkingHealth === runner) checkingHealth = null
    }
  }
  /// A pane's stream ended: said so unless the whole connection did, which
  /// the notice above the terminal already says.
  const ended = (from: WebRunner, id: string) => {
    // Asked a moment later: the loss reaches the page as the pane's end and as
    // `onLost`, in either order. The reconnector remembers the loss.
    setTimeout(() => {
      if (!reconnector.hasLost(from) && reconnector.current === from) {
        screen?.streamEnded(id)
      }
    }, 100)
  }
  const workflowPort = new WorkflowSessionPort(() => {
    const current = reconnector.current
    return current ? { account: session.device.account, host: target.id, session: current } : null
  }, localStorage)
  link = reconnector
  front.path = null
  let inventory: string
  let initial: WorkView
  let linkedSpace: string | null
  let linkedTerminal: string | undefined
  try {
    const why = front.opening()
    const runner = shared ? await reconnector.open(shared, why, true) : (await session.dialer.open(target, conn => reconnector.open(conn, why, quiet), () => connecting(target.label, askedAgain(target.label)))).value
    inventory = await runner.work_inventory()
    const params = await links.open(target.id, inventory, runner)
    linkedSpace = params.get('workspace')
    linkedTerminal = params.get('terminal') ?? undefined
    initial = JSON.parse(workView(inventory, JSON.stringify({
      workspace: linkedSpace, terminal: linkedTerminal, worktree: params.get('worktree') ?? undefined, preferredWorkspace: savedSpace(target.id),
    })))
  } catch (e) {
    reconnector.stop()
    shared?.close()
    if (shared) return await work(session, true)
    const word = (e as Error).message
    // A browser that won't prompt for a passkey without a click (Safari) refuses a quiet reopen: that is no failure, so the plain Connect screen asks with a click.
    if (quiet && word === 'passkey_declined') {
      leave()
      status(`Connect to ${target.label}`, 'You’ll touch your passkey to sign in.', { label: 'Connect', run: () => void connectTo(session, target) },
        () => void addRunner(session), say({ say: 'add_runner' }))
      offerRunners(session, target, { down: w => cantConnect(session, target, w) })
      return
    }
    cantConnect(session, target, word, leave)
    offerRunners(session, target, { failed: word })
    return
  }

  const toAddRunner = () => { leave(); void addNew(session) }
  const toSetUp = (runner: Unenrolled) => { leave(); void letIn(session, { name: runner.name, grantKey: runner.grantKey, grantId: runner.grantId }) }
  const devices = new DevicesSheet($('devices') as HTMLDialogElement, $, {
    runners: () => liveRunners(session, target, reconnector),
    offline: () => {
      const live = new Set(liveRunners(session, target, reconnector).map(r => r.grant.id))
      return (session.device.runners ?? []).filter(r => r.why === '' && !live.has(r.id)).map(r => r.label)
    },
    asking: code => JSON.parse(approvalAsking(code, session.device.account, session.keyLine)),
    seal: (code, granted) => JSON.parse(sealApproval(code, session.device.account, session.keyLine, JSON.stringify(granted))),
    post: (ceremony, sealed) => relayRaw('ceremony/reply/post', { ceremony, sealed }),
    failure: (error, runner) => approvalFailure(error.message, error.what ?? '', runner),
    scan,
  })
  $('settings-devices').hidden = !!session.local
  const list = $('terminal-list')
  show('work')
  keepPlace(session.device.account, target.id)

  stopNeeds()
  shell.set({
    runner: { ...shell.read().runner, id: target.id, label: target.label },
    runners: (session.device.runners ?? []).map(r => ({ id: r.id, label: r.label, disabled: Boolean(r.why) })),
  })
  shell.handle({
    pickRunner: id => location.assign(destination(id, null)),
    addRunner: toAddRunner,
    devices: () => devices.open(),
  })
  $('side-unenrolled').hidden = true
  void nameRunners(session)
  if (!session.local) void listUnenrolled(session).then(listed => {
    if ($('work').hidden) return
    $('side-unenrolled').hidden = !listed?.length
    drawUnenrolled($('side-unenrolled-list'), listed ?? [], toSetUp, Date.now())
  })
  installWorkflowPort(id => id === target.id && reconnector.current ? workflowPort : null)
  frontRunner = target.id
  spaces = initial.workspaces
  const fallbackSpace = initial.workspace ?? linkedSpace
  chosenSpace = fallbackSpace
  const workspaceOwner = [session.device.account, target.id]
  const scope = `fc-workspace:${JSON.stringify(workspaceOwner)}`
  const returning = history.state?.workspaceScope === scope
  const mine = new Fleet(
    drawNeeds,
    (runner, terminal) => {
      if (runner === target.id) paneControls?.open(terminal)
    },
    (runner, terminal) => runner === target.id && !!screen?.hasTerminal(terminal),
  )
  mineFleet = mine
  fleet = mine
  for (const r of session.device.runners ?? []) {
    if (r.id === target.id) mine.add(r.id, r.label, depsOf(reconnector))
    else if (r.why !== '') mine.addUnreachable(r.id, r.label, unreachable(r.why, r.label, r.cause))
    else joinRunner(session, r, mine, !front.cameBack(scope))
  }
  const liveRunner = () => {
    const current = reconnector.current
    return current && !reconnector.hasLost(current) ? current : null
  }
  panes?.dispose()
  const ticketsOnBoards = new TicketBook(liveRunner, (index, lines) => ticketHits(index, JSON.stringify(lines), chosenSpace))
  const ticketRoute = (hit: Hit) => ({ space: hit.workspace, page: 'board', tab: 'board', boardTask: hit.task }) as const
  // A moment later: the pane says so while the work view may be drawing it.
  const ticketPort: TicketPort = {
    words: JSON.parse(ticketWords()),
    hits: lines => ticketsOnBoards.hits(lines),
    href: hit => workspaceHref(target.id, ticketRoute(hit)).href,
    open: hit => navigation?.navigate(ticketRoute(hit)),
  }
  const mounted = new WorkspacePanes(scope, target.label, budget, () => reconnector.current, ended,
    (id, reason) => queueMicrotask(() => screen?.viewing(id, reason)), ticketPort)
  panes = mountedPanes = mounted
  shell.handle({
    reorder: () => {
      const workspace = chosenSpace
      const label = liveRunner()?.boardOrderLabel()
      if (!workspace || !label) return
      const runner = () => {
        const link = liveRunner()
        if (!link) throw new Error('closed')
        return link
      }
      planList ??= new PlanList($('plan-list') as HTMLDialogElement, $,
        ticket => shell.handlers.openTicket({ runner: '', workspace: chosenSpace, ...ticket }))
      planList.openOrder(label, target.label, () => runner().boardOrder(workspace), (task, anchor, after) => runner().reorderTask(task, anchor, after))
    },
    mountTerminal: (host, at) => {
      // Its channel comes out of the panes' (ov-1898), before it asks for one.
      budget.beside = ticketTerminals.size + 1
      mounted.fit()
      const view = mountTicketTerminal(host, at.terminal, {
        current: liveRunner,
        failure: ({ message, code, what }) => workFailure(message, code ?? '', what ?? ''),
        tickets: ticketPort,
      }, at)
      ticketTerminals.add(view)
      return () => {
        ticketTerminals.delete(view)
        budget.beside = ticketTerminals.size
        view.dispose()
      }
    },
    mountChanges: (host, at) => {
      const view = mountTicketReview(host, at, {
        current: liveRunner,
        failure: e => reviewFailure(e.message, e.code ?? '', e.what ?? ''),
        approvalResult: reviewApprovalResult,
        workflow: workflowPort,
        openWorkflow: () => controller.run('workflow'),
        storageKey: scope + ':review:',
      })
      ticketReviews.add(view)
      return () => {
        ticketReviews.delete(view)
        view.dispose()
      }
    },
    openWorktree: worktree => navigation?.navigate({ space: chosenSpace, page: 'terminals', tab: 'terminals', worktree }),
    leave: () => controller.run('close_page'),
  })

  let currentWork = initial
  let inventoryWorkspace: string | null | undefined
  let firstRender = true
  let focusedSlot: 'main' | 'side' = 'main'
  let pendingTerminal: { id: string; slot?: 'main' | 'side' } | undefined
  const orchestrator = () => currentWork.workspace === chosenSpace ? currentWork.orchestrator ?? null : null
  let pendingScroll: { page: keyof typeof scrollIds; position: number } | null = null
  let previous: Route | null = null
  let opener: { element: Element | null; task: string | null } | null = null
  const scrollIds = { needs: 'needs' } as const
  const scrollKey = (page: keyof typeof scrollIds) => `${scope}:scroll:${JSON.stringify([chosenSpace, page])}`
  const restoreScroll = (page: keyof typeof scrollIds) => {
    if (pendingScroll?.page !== page || navigation?.route.page !== page) return
    const element = $(scrollIds[page])
    if (element.scrollHeight <= element.clientHeight) return
    element.scrollTop = pendingScroll.position
    pendingScroll = null
  }
  for (const [page, id] of Object.entries(scrollIds)) {
    const element = $(id)
    element.onscroll = () => {
      if (pendingScroll?.page === page || navigation?.route.page !== page || element.scrollHeight <= element.clientHeight) return
      writeLocal(scrollKey(page as keyof typeof scrollIds), String(element.scrollTop))
    }
  }

  const controller = new WorkspaceLayout(scope, target.label, workspaceLayout, (view, intent) => {
    mounted.render(view, intent === 'open' || view.effect.kind === 'refresh_pane')
    shell.set({ split: Boolean(view.side) })
    const keys = (command: { key?: string | null }) => command.key ? view.shortcut_prefix + command.key.toUpperCase() : undefined
    const board = view.actions.find(a => a.id === 'board')!
    shell.command('nav', 'board', { label: board.label, disabled: !board.enabled, keys: keys(board) })
    for (const tool of ['orchestrator', 'engine', 'workflow', 'commands'] as const) {
      const command = view.actions.find(a => a.id === tool)!
      shell.command('tools', tool, { label: command.label, disabled: !command.enabled, keys: keys(command) })
    }
    for (const [id, action] of [
      ['view-conversation', 'conversation'], ['side-conversation', 'conversation'],
      ['view-terminal', 'raw_terminal'], ['side-terminal', 'raw_terminal'], ['close-split', 'close_split'],
    ] as const) {
      const command = view.actions.find(a => a.id === action)!
      const button = $<HTMLButtonElement>(id)
      button.textContent = command.label
      if (command.key) button.setAttribute('aria-keyshortcuts', view.shortcut_prefix + command.key.toUpperCase())
      else button.removeAttribute('aria-keyshortcuts')
    }
    list.hidden = navigation?.route.page !== 'terminals' && !view.side
    focusedSlot = view.focus
    const selected = view[view.focus]?.terminal
    if (selected && !pendingTerminal) screen?.focusTerminal(selected)
    if (!selected) $('terminal-manage').hidden = true
  }, effect => {
    if (effect.kind === 'focus') mounted.focus(effect.slot, false)
    else if (effect.kind === 'navigate') {
      if (effect.page === 'engine' || effect.page === 'workflow') {
        if (navigation && navigation.route.page !== effect.page) {
          navigation.navigate({ space: chosenSpace, page: effect.page, tab: navigation.route.tab }, true)
        }
      } else showTab(effect.page)
    } else if (effect.kind === 'tickets') mounted.listTickets(effect.slot)
    else if (effect.kind === 'close_page') navigation?.leave()
    else if (effect.kind === 'work' && effect.command === 'start_work') shell.handlers.startWork()
    else if (effect.kind === 'work') $(({
      rename_terminal: 'terminal-rename', close_terminal: 'terminal-close', recover_terminal: 'terminal-recover',
    } as const)[effect.command as 'rename_terminal' | 'close_terminal' | 'recover_terminal']).click()
  })
  layout = controller
  shell.handle({ tool: tool => controller.run(tool) })
  $('close-split').onclick = () => controller.run('close_split')
  for (const [id, action, slot] of [
    ['view-conversation', 'conversation', 'main'], ['view-terminal', 'raw_terminal', 'main'],
    ['side-conversation', 'conversation', 'side'], ['side-terminal', 'raw_terminal', 'side'],
  ] as const) {
    $(id).onclick = () => { controller.run(action, slot); mounted.focus(slot, true) }
  }

  const openTerminal = (id: string, fromPage: boolean) => {
    if (!screen?.hasTerminal(id) || !navigation) return false
    const route = navigation.route
    // The focused pane takes it only while the page shows terminals: from the Board or another screen, the one picked
    // becomes the page (ov-1778), not a pane beside a Board left on show.
    const slot = fromPage || route.page !== 'terminals' ? 'main' : focusedSlot
    const next = slot === 'main'
      ? { space: chosenSpace, page: 'terminals', tab: 'terminals', terminal: id, slot } as const
      : { ...route, terminal: id, slot }
    if (route.page === next.page && route.terminal === id && route.slot === slot) {
      pendingTerminal = { id, slot }
      void screen.show(chosenSpace, id)
    } else navigation.navigate(next)
    return true
  }
  paneControls = { open: id => openTerminal(id, true) }
  // The frame's Agents list opens a terminal where the old Terminals list did (ov-1778): in the focused pane, so a
  // split's second pane takes the one picked.
  // One in another workspace (Needs you lists them all) takes the page to that workspace.
  shell.handle({
    openTerminal: id => {
      if (!openTerminal(id, false)) navigation?.navigate({ space: shell.read().places[id] ?? chosenSpace, page: 'terminals', tab: 'terminals', terminal: id })
    },
    // The Board reads a ticket by its id, and only from the board it is on. A ticket on a runner behind the one in
    // front, or one that names no workspace here, opens as its card, read from the runner it is on.
    openTicket: ({ runner, workspace, task, key, title, tab }) => {
      if (!runner && spaces.some(space => space.id === workspace)) {
        navigation?.navigate({ space: workspace, page: 'board', tab: 'board', boardTask: task, boardTab: tab })
      } else openCard(runner || target.id, { id: task, key, title })
    },
  })

  /// The page header's breadcrumb names the workspace's repository.
  const presentRepository = () => {
    const repository = currentWork.repositories.find(r => r.id === currentWork.repository)
    shell.set({ repository: currentWork.workspace === chosenSpace ? repository?.label ?? '' : '' })
    // No orchestrator and no terminals in the workspace is the frame's first run (ov-1751); while the workspace loads,
    // the last answer stands.
    if (currentWork.workspace === chosenSpace) shell.set({ orchestrator: currentWork.orchestrator != null, hasTerminals: currentWork.terminals.length > 0 })
  }

  const presentLayout = (page: Route['page']) => {
    controller.contextFor(chosenSpace, page, currentWork, orchestrator())
  }

  screen = mountWork({
    runner: target.id,
    current: liveRunner,
    inventory,
    project: workView,
    review: worktree => {
      const runner = liveRunner()
      if (runner) void openChanges(runner, worktree, $<HTMLDialogElement>('work-changes'), error => {
        const { code, what } = error as Error & { code?: string; what?: string }
        return workFailure(error.message, code ?? '', what ?? '')
      })
    },
    prefer: () => savedSpace(target.id),
    navigation: {
      workspace: space => navigation?.navigate({ space, page: 'terminals', tab: 'terminals' }),
      terminal: id => { openTerminal(id, false) },
    },
    failure: e => workFailure(e.message, e.code ?? '', e.what ?? ''),
    started: () => {},
    note: words => {
      const note = $('work-status')
      note.textContent = words
      note.hidden = !words
    },
    select: (view, terminal, open, replace, historyMode) => {
      const route = navigation?.route
      if (!route) return
      spaces = view.workspaces
      currentWork = view
      if (replace) mounted.forget(replace)
      if (historyMode && (view.workspace !== route.space || open && terminal || replace && route.terminal === replace)) {
        navigation?.navigate({
          space: view.workspace, page: 'terminals', tab: 'terminals', terminal: open ? terminal?.id : undefined,
          slot: open && historyMode === 'replaceState' ? focusedSlot : 'main',
        }, false, historyMode === 'replaceState')
        return
      }
      inventoryWorkspace = route.space
      presentRepository()
      presentLayout(route.page)
      const pending = pendingTerminal
      pendingTerminal = undefined
      if (pending) {
        controller.open(pending.id, pending.slot)
        if (route.page === 'terminals') mounted.focus(focusedSlot, true)
      } else if (open && terminal) controller.open(terminal.id, focusedSlot)
      if (firstRender) {
        firstRender = false
        if (route.page === 'terminals') mounted.restoreFocus(true)
      }
      drawSpaces(new Map())
    },
  })
  workScreen = screen

  // ov-1778: there is no Terminals page under Glacier's frame. Its route with no terminal named (the old landing,
  // every old `#page=terminals` link, a workspace switch) is the Board, or Needs You with no workspace to board;
  // a terminal named, or a worktree to start in, still shows on it.
  const landing = (workspace: boolean): Route['tab'] => workspacePageAvailable('board', workspace, false) ? 'board' : 'needs'
  const resolve = (route: Route): Route => {
    const workspace = spaces.some(space => space.id === route.space)
    const ticket = !!(route.ticket && fleet?.cardsOf(route.ticket.runner)?.deps)
    // An agent's terminal shows on its ticket's page (ov-1757), which may have other agents; a split's second pane still holds any.
    const task = route.page === 'terminals' && route.terminal && route.slot !== 'side' ? currentWork.tickets?.[route.terminal] : undefined
    if (task && workspace) return { space: route.space, page: 'board', tab: 'board', boardTask: task, boardTab: 'terminal', boardAgent: route.terminal }
    if (route.tab === 'terminals') route = { ...route, tab: landing(workspace) }
    if (route.page === 'terminals' && !route.terminal && !route.worktree) return { space: route.space, tab: route.tab, page: route.tab }
    if (workspacePageAvailable(route.page, workspace, ticket)) return route
    const tab = workspacePageAvailable(route.tab, workspace, false) ? route.tab : landing(workspace)
    return { space: route.space, tab, page: tab }
  }
  const renderRoute = (route: Route) => {
    const changedSpace = previous === null || chosenSpace !== route.space
    const cameFrom = previous
    if (route.page === 'ticket' && cameFrom?.page !== 'ticket') {
      const element = document.activeElement
      opener = { element, task: element?.closest('[data-task]')?.getAttribute('data-task') ?? null }
    }
    previous = route
    // Every route change, not only the ones that reach `show` below (ov-1808).
    screen?.moved()
    engineSheet?.close()
    engineSheet = null
    workflowSheet?.close()
    workflowSheet = null
    planList?.close()
    chosenSpace = route.space
    const scrollPage = route.page in scrollIds ? route.page as keyof typeof scrollIds : null
    const position = scrollPage ? Number(readLocal(scrollKey(scrollPage))) : 0
    pendingScroll = scrollPage && position ? { page: scrollPage, position } : null
    if (changedSpace) {
      if (chosenSpace && spaces.some(space => space.id === chosenSpace)) saveSpace(target.id, chosenSpace)
    }
    const changedTerminal = route.terminal !== cameFrom?.terminal || route.slot !== cameFrom?.slot
    const changedWorktree = route.worktree !== cameFrom?.worktree
    const opensPane = route.page === 'terminals' || route.slot === 'side'
    pendingTerminal = opensPane && route.terminal && (changedSpace || changedTerminal) && !(cameFrom === null && returning)
      ? { id: route.terminal, slot: route.slot ?? 'main' } : undefined
    $('needs').hidden = route.page !== 'needs'
    $('pane').hidden = route.page !== 'terminals'
    if (scrollPage) $(scrollIds[scrollPage]).scrollTop = 0
    shell.set({
      page: route.page,
      card: route.page === 'ticket' && route.ticket
        ? { runner: route.ticket.runner === target.id ? '' : route.ticket.runner, id: route.ticket.id, from: route.tab } : null,
      hrefs: Object.fromEntries((['terminals', 'needs', 'board', 'plan'] as const).map(tab =>
        [tab, workspaceHref(target.id, { space: chosenSpace, page: tab, tab }).href])),
    })
    presentRepository()
    if (changedSpace || pendingTerminal || changedWorktree) void screen?.show(route.space, pendingTerminal?.id, route.worktree)
    else if (inventoryWorkspace === route.space) presentLayout(route.page)
    drawSpaces(new Map())
    if (route.page === 'engine' && chosenSpace) {
      engineSheet = openEngine($<HTMLDialogElement>('engine'), () => reconnector.current, chosenSpace,
        JSON.parse(engineWords()) as Record<string, string>,
        () => controller.run('close_page'), () => controller.run('workflow'))
    }
    if (route.page === 'workflow' && chosenSpace) {
      workflowSheet = openWorkflow($<HTMLDialogElement>('workflow-runs'), target.id, chosenSpace,
        `${scope}:workflow:${JSON.stringify(chosenSpace)}`, () => controller.run('close_page'))
    }
    if (scrollPage) restoreScroll(scrollPage)
    if (cameFrom?.page === 'ticket' && route.page !== 'ticket') {
      const task = opener?.task ? `[data-task="${CSS.escape(opener.task)}"]` : null
      const sameCard = task ? [...document.querySelectorAll<HTMLButtonElement>('button')].find(el => el.closest(task) && el.getClientRects().length) : null
      // A screen of the frame's is drawn anew, so the list the card was opened from is another element now (Needs you).
      const entry = [...document.querySelectorAll<HTMLElement>('#g-page [data-entry]')].find(el => el.getClientRects().length)
      const back = opener?.element instanceof HTMLElement && opener.element.getClientRects().length ? opener.element : sameCard ?? entry ?? frameLink(route.tab)
      back?.focus({ preventScroll: true })
      opener = null
    }
  }
  navigation = new WorkspaceHistory(scope, target.id, { space: fallbackSpace, page: 'terminals', tab: 'terminals', terminal: linkedTerminal }, resolve, renderRoute)
  renderRoute(navigation.route)
  shell.handle({
    pickSpace: space => {
      const tab = navigation?.route.tab ?? 'terminals'
      navigation?.navigate({ space, page: tab, tab })
    },
  })
  mine.up(target.id)
  boardTimer = window.setInterval(() => {
    if (document.visibilityState !== 'visible') return
    frame.tick()
    void refreshRuntimeHealth()
    void screen?.refresh()
  }, POLL_MS)
}

/// What reads and answers for the runner `rec` is connected to.
function depsOf(rec: Reconnector<WebRunner, RunnerConn>): RunnerDeps {
  const live = (): WebRunner => {
    const current = rec.current
    if (!current) throw new Error('closed')
    return current
  }
  return {
    list: async () => await live().needsYou(),
    ask: async (terminal, ask, option) => await live().answer(terminal, ask, option),
    decide: async (task, body) => await live().answerDecision(task, body),
    task: async id => await live().task(id),
    note: async (id, body) => await live().addNote(id, body),
  }
}

/// Passkey touches are asked one at a time: the connections to the runners
/// behind the one in front wait their turn.
let turn: Promise<void> = Promise.resolve()

/// Connect to a runner behind the one in front, for its Needs You alone: its
/// panes and plan stay with the runner in front. If it can't be reached the
/// list says so and offers Connect (or Reconnect, once it has been up), whose
/// click is also what Safari wants before it prompts for a passkey.
function joinRunner(session: Session, target: Granted, into: Fleet, automatically: boolean): void {
  let everUp = false
  const rp = rpId()
  const rec = new Reconnector<WebRunner, RunnerConn>({
    ...tunnelDeps,
    dial: () => session.dialer.dial(target),
    connect: async (conn, onLost, automatic) => {
      const assert = (challenge: Uint8Array, verify?: boolean) => signed(session, assertWith(session.device.passkey as Passkey, rp, challenge, verify)).catch((e: Error) => {
        throw new Error(e.message === 'declined' ? 'passkey_declined' : e.message)
      })
      const runner = await session.keys.signIn(session, target, assert, (assert, sessionKey) =>
        signInOver(conn, session.sharing!.key(target), { assert, sessionKey, onLost, automatic }))
      // The frame's Needs you count includes this runner's asks.
      frame.join(target.id, runner, target.label)
      return runner
    },
    resume: async () => {},
    show: view => {
      if (view.kind === 'up') {
        everUp = true
        into.up(target.id)
      } else if (view.kind === 'resuming') {
        // Moving to a new network: its list stays as it is meanwhile.
      } else if (view.kind === 'connecting' || view.kind === 'retrying') into.connecting(target.id)
      else if (view.kind === 'failed') into.unreachable(target.id, withPasskeyDetail(view.word, connectFailure(view.word, target.label)), 'Reconnect')
      else into.unreachable(target.id, runnerStopped(target.label), 'Reconnect')
    },
    now: () => Date.now(),
    log: logLine,
  })
  into.add(target.id, target.label, depsOf(rec))
  others.push(rec)
  beside.set(target.id, rec)
  const attempt = async (shared?: RunnerConn) => {
    into.connecting(target.id)
    try {
      if (shared) await rec.open(shared, 'beside', true).catch(e => { shared.close(); throw e })
      else await session.dialer.open(target, conn => rec.open(conn, 'beside'))
    } catch (e) {
      into.unreachable(target.id, withPasskeyDetail((e as Error).message, connectFailure((e as Error).message, target.label)), 'Connect')
    }
  }
  retries.set(target.id, () => void (everUp ? rec.reconnect() : attempt()))
  if (automatically) return void (turn = turn.then(() => attempt()))
  into.unreachable(target.id, runnerDeferred(target.label), 'Connect')
  // One a tab here is signed in to costs no touch, nor does one with a session key.
  void session.dialer.join(target).then(async conn => {
    if (conn) return await attempt(conn)
    if (await session.keys.live(session, target.id) && !everUp && others.includes(rec)) await attempt()
  }).catch(() => {})
}

/// The tab is back or the browser is online: ask the runner now
/// rather than wait out the probe interval, or move the connection when the
/// page may be on another network (`recheckOnReturn`'s `moved`).
function recheckLink(moved: boolean): void {
  void link?.recheck(moved)
  for (const rec of others) void rec.recheck(moved)
}

/// The connections to the runners behind the one in front, by runner id, for
/// the Devices sheet.
const beside = new Map<string, Reconnector<WebRunner, RunnerConn>>()

/// Every runner connected now that this browser can change, the one in front
/// first.
function liveRunners(session: Session, front: Granted, rec: Reconnector<WebRunner, RunnerConn>): LiveRunner[] {
  const passkey = session.device.passkey as Passkey
  const rp = rpId()
  const verify = async (challenge: Uint8Array) => await verifyWith(passkey, rp, challenge)
  const all: [Granted, Reconnector<WebRunner, RunnerConn>][] = [[front, rec]]
  for (const grant of session.device.runners ?? []) {
    const other = beside.get(grant.id)
    if (grant.id !== front.id && other) all.push([grant, other])
  }
  return all.flatMap(([grant, from]) => {
    const live = () => {
      const current = from.current
      if (!current || from.hasLost(current)) throw new Error('closed')
      return current
    }
    if (!from.current || from.hasLost(from.current)) return []
    return [{
      grant,
      devices: async () => JSON.parse(await live().devices(session.keyLine)),
      approve: (code: string) => live().approveBrowser(code, session.device.account, session.keyLine, grant.host_key, verify),
      remove: (clientId: string) => live().removeDevice(clientId, session.keyLine, grant.host_key, verify),
      sessionKeys: async () => await Promise.all((JSON.parse(await live().sessionKeys()) as Omit<SessionKeyRow, 'here'>[])
        .map(async row => ({ ...row, here: await session.keys.here(session, grant.id, row.fingerprint) }))),
      revokeKey: async (row: SessionKeyRow) => {
        await live().revokeSessionKey(row.clientId, row.fingerprint)
        await session.keys.revoked(session, grant.id, row.fingerprint)
      },
    }]
  })
}

async function addAgain(session: Session): Promise<void> {
  link?.stop()
  link = null
  turn = Promise.resolve()
  stopNeeds()
  panes?.dispose()
  panes = null
  dropSecret()
  delete session.device.runners
  delete session.device.offer
  delete session.device.offerShownAt
  await saveDevice(session.device)
  await keepCopy(session)
  void runners(session)
}

// MARK: Boot

/// Sign Out stops queued copies, forgets local runners, and reports an
/// unconfirmed shared-copy delete before leaving the page.
function signOutForgets(session: () => Session | null): void {
  const form = document.querySelector<HTMLFormElement>('form[action="/sign-out"]')
  if (!form) return
  isSigningOut = installSignOut(form, $<HTMLDialogElement>('sign-out'), {
    session,
    call: relayCopy,
    forget: () => Promise.allSettled([forgetPlace(localStorage), forgetDevice(), stopWebPush(), signedIn?.sharing?.signOut()]),
    dropSecret,
    leaving: () => {
      link?.signingOut()
      for (const rec of others) rec.signingOut()
    },
  })
}

/// The runner in front, kept with the address each time either changes (ov-1930).
const keepPlace = keepPlaceWith(localStorage, () => isSigningOut(), () => links.here(), told => links.watch(told))

/// The session boot made, for Sign Out.
let signedIn: Session | null = null

/// Sign Out and Start Again, from the start screen: the header's Sign Out.
function signOut(): void {
  document.querySelector<HTMLFormElement>('form[action="/sign-out"]')?.requestSubmit()
}

const reload = { label: 'Reload', run: () => location.reload() }

let webLoading: ReturnType<typeof init> | undefined
const loadWeb = () => webLoading ??= init({ module_or_path: __WASM__.web })

/// What the shell's controls do before a runner is connected and after one
/// goes: show a view, nothing else.
function installShellHandlers(): void {
  shell.handle({ showTab, follow: followFrame, openTerminal: terminal => navigation?.navigate({ space: chosenSpace, page: 'terminals', tab: 'terminals', terminal }) })
}

async function boot(): Promise<void> {
  frame.mount($('shell'), {
    projections: { agents: glacierAgents, needs: glacierNeeds, rows: glacierRows, rowsFollow: glacierRowsFollow, board: glacierBoard, reads: glacierBoardReads, landings: glacierLandings, plan: glacierPlan, failure: workFailure, ticketFailure: boardFailure },
    words: glacierWords,
    board: { words: glacierBoardWords, age: glacierAge },
    ticket: { words: glacierTicketWords },
    landings: { words: glacierLandingsWords },
    plan: { words: glacierPlanWords },
  })
  installShellHandlers()
  $('reload').addEventListener('click', () => location.reload())
  window.addEventListener('focus', () => void checkVersion())
  document.addEventListener('keydown', event => {
    if ($('work').hidden || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog:modal') ||
        event.target instanceof Element && event.target.closest('.xterm, .chat-input, .select-popup, .picker')) return
    layout?.run('close_page')
  })
  recheckOnReturn(window, document, recheckLink)
  // Leaving the page tells each runner, so its link ends now in the page's
  // word, not 30 s on as a silent socket-close (ov-1623).
  pageLeaving().links(() => {
    link?.leave()
    for (const rec of others) rec.leave()
  })
  const presentRecovery: RecoveryPresenter = async (count, current) => {
    await loadWeb()
    return JSON.parse(recoveryView(count, current)) as RecoveryView
  }
  const copies = new SavedCopies($('saved-copies') as HTMLDialogElement, relayCopy, () => {
    const passkey = signedIn?.device.passkey
    return passkey ? b64url(passkey.id) : undefined
  }, presentRecovery)
  $('show-saved-copies').addEventListener('click', () => void copies.open())
  // The Account sheet (ov-1549): each change signed by this browser's
  // passkey with the person verified, which the relay checks.
  const account = new AccountSheet($('account') as HTMLDialogElement, {
    call: relayRaw,
    sign: async data => {
      const passkey = signedIn?.device.passkey
      if (!passkey) throw new Error('declined')
      return await verifyWith(passkey, rpId(), data)
    },
    present: (overview, here, now) => JSON.parse(accountView(overview, here, now)) as AccountView,
    data: accountChangeData,
    proof: (who, challenge, keyLine, action, subject, signed) =>
      accountChangeProof(who, challenge, keyLine, action, subject, new Uint8Array(signed.authenticatorData), new Uint8Array(signed.clientDataJSON), new Uint8Array(signed.signature)),
    who: () => (signedIn?.device.passkey && signedIn.keyLine ? { account: signedIn.device.account, keyLine: signedIn.keyLine } : null),
    // The Worker cleared this browser's session with the answer.
    signedOut: () => setTimeout(() => location.assign('/'), 1500),
  })
  $('show-account').addEventListener('click', () => void loadWeb().then(() => account.open()))
  signOutForgets(() => signedIn)
  $('copy-note-close').addEventListener('click', () => ($('copy-note').hidden = true))

  // Nothing below has a deadline of its own, so the screen says which step
  // the start is on, counts the seconds, and offers a way forward when it is
  // slow (start.ts, ov-869).
  const watch = new StartWatch(screen => status(screen.title, screen.detail, screen.slow ? reload : undefined, screen.slow ? signOut : undefined, 'Sign Out and Start Again'))
  try {
    await start(watch)
  } catch (error) {
    console.error('Far Cooler couldn’t start', error)
    watch.done()
    status('Far Cooler couldn’t start in this browser', 'Reload the page to try again.', reload, signOut, 'Sign Out and Start Again')
  }
}

async function start(watch: StartWatch): Promise<void> {
  /// A screen of its own, which ends the start screen.
  const fail = (title: string, detail: string, action?: { label: string; run: () => void }) => {
    watch.done()
    status(title, detail, action)
  }
  // The module downloads while the account is checked: after a deploy it is
  // the longest wait, and it doesn't depend on who is signed in.
  const loading = loadWeb()
  loading.catch(() => {})
  useNeedsYouPresenter(needsYouView)
  useConversationWords(planView)
  const local = localLabel(document)
  if (local !== null) return await startLocal(watch, local, loading)

  // Which account is signed in decides which device this browser may use, so
  // nothing starts without it.
  watch.at('account')
  const me = await relay('directory/me').catch(() => null)
  const account = typeof me?.user?.id === 'string' && me.user.id ? (me.user.id as string) : null
  if (typeof me?.user?.email === 'string') $('who').textContent = me.user.email
  if (!account) return fail('Far Cooler couldn’t check your account', 'Reload the page to try again.', reload)

  watch.at('load')
  try {
    await loading
  } catch {
    return fail('Far Cooler couldn’t start in this browser', 'Reload the page to try again.', reload)
  }

  // Opened at /connect (ov-1612): the code `farcooler runner connect` printed
  // needs only a session. Letting this browser in afterwards is a door, which
  // starts at /. Nothing is read from the address but its path, so a
  // link can't fill in a code.
  if (location.pathname === '/connect') {
    watch.done()
    connectScreen({ $, show, call: relayRaw, cli: cliName(), now: () => Date.now(), letIn: runner => openDoor(runner), say })
    return
  }

  if (!canUsePasskeys()) return fail('This browser can’t use passkeys', 'Far Cooler signs in to your runners with a passkey. Use a current version of Chrome, Safari, Edge or Firefox.')
  watch.at('settings')
  let kept: { device: Device; migrated: boolean }
  try {
    kept = await loadDevice(account)
  } catch {
    return fail('This browser can’t keep Far Cooler’s settings', 'Far Cooler keeps this browser’s runners in this site’s storage. Allow site data for this site, then reload.')
  }
  const { device, migrated } = kept
  const email = typeof me?.user?.email === 'string' ? (me.user.email as string) : ''
  const session: Session = {
    device,
    keyLine: device.passkey ? keyLineOf(device.passkey) : '',
    email,
    user: await userHandle(account),
    ...makeDialer(account, () => session.keyLine, pageLeaving(), relayRaw),
    keys: new SessionKeys({
      store: keyStore, line: sessionKeyLine, label: thisDevice, now: () => Date.now(), log: logLine,
      verify: challenge => verifyWith(session.device.passkey as Passkey, rpId(), challenge),
    }),
    vaults: [],
    pins: [],
    passkeyDevices: passkeyDevices(me?.devices),
  }
  signedIn = session
  mountWebPush($<HTMLButtonElement>('web-push'), $('web-push-note'), {
    box: $('notify-invite'),
    words: $('notify-words'),
    accept: $<HTMLButtonElement>('notify-on'),
    dismiss: $<HTMLButtonElement>('notify-later'),
  })
  // Nothing kept here, as after the browser cleared this site's storage: the
  // account's sealed copies, if it has any, bring it back with one touch.
  // And its pin statements: the way back for a passkey without PRF (ov-1597).
  const [vaults, pins] = device.passkey ? [[], []] : await Promise.all([listCopies(relayRaw), listPins(relayRaw).then(p => p ?? [])])
  // The prompt names the account's other passkeys too (other-passkeys.ts).
  setAlsoAllowed({ passkeys: device.passkey ? admittedOthers((await listPins(relayRaw)) ?? [], me?.devices, device.passkey, keyLineOf2) : [] })
  session.vaults = vaults
  session.pins = pins
  watch.done()
  if (!device.passkey && (vaults.length || pins.length)) restoreScreen(session, migrated)
  else if (!device.passkey) passkeyScreen(session, migrated)
  else if (device.runners?.length && loadDoor()?.at !== 'let-in') void work(session)
  else void firstScreen(session)
}

/// This computer's own core, from a page `farcooler web` served (local.ts).
async function startLocal(watch: StartWatch, label: string, loading: Promise<unknown>): Promise<void> {
  for (const id of ['show-account', 'show-saved-copies', 'sign-out-form']) $(id).hidden = true
  watch.at('load')
  const token = await localSession({ fetch: (url, init) => fetch(url, init), storage: localStorage, location, replace: url => history.replaceState(history.state, '', url) })
  try {
    await loading
  } catch {
    watch.done()
    return status('Far Cooler couldn’t start in this browser', 'Reload the page to try again.', reload)
  }
  watch.done()
  if (!token) {
    const words = localSignedOut(label)
    return status(words.title, words.detail)
  }
  const wire = `ws://${location.host}/wire`
  const session = localSessionFor(label, () => openWire(wire, token, (url, protocols) => new WebSocket(url, protocols) as unknown as Socket))
  signedIn = session
  shell.set({ local: true })
  void connectTo(session, session.device.runners![0])
}

void boot()
