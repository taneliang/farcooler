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

import { WorkflowSessionPort } from './workflow-session'
import init, { accountChangeData, accountChangeProof, accountView, cliName, connectLocal, fingerprint, newWriterKey, approvalAsking, sealApproval, needsYouView, passkeyKeyLine, recoveryView, registrationData, registrationProof, rpId, sessionKeyLine, terminalInputChange, terminalKeyAction, workFailure, workView, boardFailure, reviewFailure, reviewApprovalResult, workspacePageAvailable, glacierAgents, glacierNeeds, glacierRows, glacierRowsFollow, glacierWords, glacierBoard, glacierBoardReads, glacierBoardWords, glacierLandings, glacierLandingsWords, glacierPlan, glacierPlanWords, glacierAge, glacierTicketWords, ticketHits, ticketWords, webShortcuts, type WebRunner } from 'fc-web'

import { approvalFailure, askedAgain, connectFailure, connectSteps, type Fix, fixLabel, localSignedOut, needsYouFailure, restoreFailure, runnerDeferred, runnerStopped, unreachable } from './copy'
import { askForCopy, assertWith, canUsePasskeys, userHandle, type Device, forgetDevice, type Granted, keyStore, loadDevice, makePasskey, type Passkey, readFloor, saveDevice, type Signed, verifyWith } from './device'
import { Fleet } from './fleet'
import { depsOf } from './runner-deps'
import { type BoardView, pageTitle } from './needs'
import { PlanList } from './plan-list'
import { optionLabel, type Space } from './scope'
import { destination, linkedRunner, mountWork, type WorkView } from './work-screen'
import { saveSpace, savedSpace } from './space-picker'
import { ownAddress, placeOn } from './runner-place'
import { forgetPlace, goneRunner, keepPlaceWith, placeToReopen, restoredPage } from './last-place'
import { listCopies, passkeyDevices } from './account-copies'
import { moveUrl } from './url-moves'
import { frame, openSheet } from './glacier-host'
import { keepCopy } from './keep-copy'
import { shell } from './shell/store'
import { useNeedsYouPresenter } from './needs-present'
import { saidOnce } from './notices'
import { onPasskeyDetails, withPasskeyDetail } from './passkey-errors'
import { askToUsePasskey, LATE } from './passkey-prompt'
import { adopt, admittedOthers, setAlsoAllowed, SwitchedPasskey } from './other-passkeys'
import { scan } from './qr'
import { drawUnenrolled, type Unenrolled } from './add-runner'
import { thisDevice } from './device-name'
import { connectScreen } from './connect'
import { loadDoor, openDoor } from './doors'
import { enrollingScreens } from './enrolling'
import type { Asking, Vouch } from './join-session'
import { claimOf, RestoringLogin } from './restore-login'
import { say } from './say'
import { AccountSheet, type AccountView } from './account'
import { DevicesSheet } from './devices'
import { liveRunners } from './live-runners'
import { readLocal, Shortcuts, writeLocal, type Tab } from './shortcuts'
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
import { forAppScreen } from './for-app'
import { FrontLink } from './front-link'
import { installSignOut } from './sign-out'
import { inviteNotice, mountWebPush, stopWebPush } from './web-push'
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
import { b64url, deriveKeys, fromB64url, prfUse, restore, type RestoreDeps, type Restored, type Vault } from './vault'

/// Where focus goes back to when a card closes: the tab's own control, which is
/// the frame's link to that screen.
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
let saidNewer = false
async function checkVersion(): Promise<void> {
  const response = await fetch('/version.json', { cache: 'no-store' }).catch(() => null)
  const deployed = response?.ok ? await response.json().catch(() => null) : null
  if (typeof deployed?.build !== 'string' || deployed.build === __BUILD__) return
  if (saidNewer) return
  saidNewer = true
  shell.notices.say('update', {
    title: 'A newer version of Far Cooler is ready.', sticky: true, // platform copy: this page's own build
    action: { label: 'Restart to Update', run: () => location.reload() }, // platform copy: this page's own build
  })
}

const SCREENS = ['status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work'] as const

function show(screen: typeof SCREENS[number]): void {
  for (const id of SCREENS) $(id).toggleAttribute('hidden', id !== screen)
  if (screen !== 'status') choice.close()
  // The connection's toast is about the work screen's runner, and leaves with it.
  if (screen !== 'work') shell.notices.clear('link')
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

/// Bringing the runners back with a passkey the account already has didn't
/// work: why, and another try. Make a New Passkey is the way to add the
/// browser afresh instead. `alone` asks with no runner dialed first: inside the
/// click, which Safari requires, and whether or not the runner answers.
function restoreScreen(session: Session, migrated: boolean, notice: string, alone = false): void {
  status(
    'Reconnect with your passkey',
    notice,
    { label: 'Use Passkey', run: () => void (alone ? restoreWith : signInRestoring)(session, migrated) },
    () => passkeyScreen(session, migrated),
    'Make a New Passkey',
  )
}

/// Bring the device back with the touch that signs in to its runner, when a
/// pin statement says which runner to dial (restore-login.ts). With none, or a
/// runner that can't be reached, the touch brings the device back alone. The
/// click may be too old to prompt from by then, so that touch gets a click of
/// its own: dialing again would only outlast that one too. At /app it is also
/// alone, since that page saves the runners before it opens one (`enter`).
async function signInRestoring(session: Session, migrated: boolean): Promise<void> {
  const { device, keyLine } = session
  const claim = session.forApp ? null : claimOf(session.pins, device.account, linkedRunner())
  if (!claim) return await restoreWith(session, migrated)
  const login = new RestoringLogin(claim, {
    ask: (ids, uv, challenge) => askToRestore(session, ids, uv, { challenge, verify: !session.vaults.length }),
    restore: ask => restoreFrom(session, ask),
    restored: done => takeRestored(session, done),
  })
  // Only for the dial, in this tab: nothing claimed is saved.
  session.device = { ...device, passkey: claim.passkey, runners: [claim.runner] }
  session.keyLine = keyLineOf(claim.passkey)
  await connectTo(session, claim.runner, undefined, false, login)
  if (login.signed) return
  if (login.done?.ok) return void (session.device.runners?.length ? work(session) : firstScreen(session))
  session.device = device
  session.keyLine = keyLine
  if (login.done) return restoreScreen(session, migrated, restoreFailure(login.done.word))
  // Nothing was asked yet, and the dial failed soon enough to ask from this click.
  if (!login.refused && navigator.userActivation?.isActive) return await restoreWith(session, migrated)
  restoreScreen(session, migrated, restoreFailure(login.refused ? 'declined' : 'not_connected'), true)
}

const askToRestore = (session: Session, ids: Uint8Array[], uv: boolean, login?: { challenge: Uint8Array; verify: boolean }) =>
  askForCopy(rpId(), ids, uv, session.vaults.every(v => session.pins.some(p => p.credential === v.credential)), login)

const restoreFrom = (session: Session, ask: RestoreDeps['ask']) =>
  restore({ ask }, session.device.account, session.user, session.vaults, session.pins, rpId(), readFloor(session.device.account))

/// One touch of the passkey brings the device back: from its sealed copy with
/// PRF, or from the pins it signed without (vault.ts `restore`).
async function restoreWith(session: Session, migrated: boolean): Promise<void> {
  const done = await restoreFrom(session, (ids, uv) => askToRestore(session, ids, uv))
  if (!done.ok) return restoreScreen(session, migrated, restoreFailure(done.word), true)
  await takeRestored(session, done)
  if (session.device.runners?.length) enter(session)
  else void firstScreen(session)
}

/// This browser's device is the one `restore` brought back.
async function takeRestored(session: Session, done: Extract<Restored, { ok: true }>): Promise<void> {
  const { device } = done
  session.device = device
  session.keyLine = keyLineOf(device.passkey as Passkey)
  if (done.vaultKey) session.vault = { key: done.vaultKey, uv: !!device.prfUv }
  await saveDevice(device)
  // A copy is made or brought up to date with what the pins gave.
  if (session.vault) void keepCopy(session, true).catch(e => console.error('sealed-copy', e))
}

/// On to the runners, saving them for the phone app first when opened at /app (for-app.ts, ov-2022).
function enter(session: Session, onward: () => void = () => void work(session)): void {
  if (!session.forApp) return onward()
  session.forApp = false
  const rp = rpId()
  void forAppScreen({
    status, device: () => session.device, call: relayRaw, rpId: rp, now: () => Date.now(), open: onward,
    sign: (passkey, challenge) => signed(session, assertWith(passkey, rp, challenge)),
  })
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
///
/// A browser with no passkey of its own always opens here (ov-2037). The page
/// can't ask whether a synced one is in its password manager, so on an account
/// whose runners a passkey can bring back, the second button uses that one: one
/// touch, with no enrollment.
function passkeyScreen(session: Session, migrated: boolean, notice = ''): void {
  const why = migrated ? 'Far Cooler now signs in to your runners with a passkey instead of a key kept in this site’s storage, so this browser needs adding again. ' : ''
  const held = session.passkeyDevices > 0
  const known = knownPasskeys(session)
  const elsewhere = session.vaults.length > 0 || session.pins.length > 0
  status(
    'Make a passkey for this browser',
    notice ||
      (elsewhere
        ? why + say({ say: 'passkey_here_or_elsewhere', replaces: session.passkeyDevices > known.length })
        : held
        ? `${why}Your account already has a Far Cooler passkey. If this browser’s password manager holds it, a new passkey replaces it there, and your other browsers that use it stop connecting to your runners until you add them again.`  // platform copy: this browser's own passkey in its password manager (ov-1596)
        : `${why}Your passkey stays in this device’s password manager or security key, and Far Cooler never sees it. You’ll touch it once each time this browser connects to a runner.`),
    { label: held && !elsewhere ? 'Make New Passkey' : 'Make Passkey', run: () => void makeAndKeep(session, migrated, known) },  // platform copy: this browser's own passkey in its password manager (ov-1596)
    elsewhere ? () => void signInRestoring(session, migrated) : undefined,
    say({ say: 'use_passkey_elsewhere' }),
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
    { label: 'Use Passkey', run: () => void signInRestoring(session, migrated) },  // platform copy: this browser's own passkey in its password manager (ov-1596)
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

const { firstScreen, runners, letIn, addNew, listUnenrolled, dropSecret, takeAdded } = enrollingScreens<Session>({ $, show, status, relayRaw, deviceName: thisDevice, connecting, register, work, keepCopy, vouch })

// MARK: Vouching for pins

/// The passkey's pin statement for `draft` (vouch.ts), signed in this tab.
function vouch(session: Session, draft: Device, asking?: Promise<Asking | null>): () => Promise<Vouch | null> {
  const rp = rpId()
  return vouchFor(session, draft, rp, (passkey, challenge, verify) => signed(session, assertWith(passkey, rp, challenge, verify)), relayRaw, asking)
}

// MARK: Working

let shortcuts: Shortcuts | null = null
let navigation: WorkspaceHistory | null = null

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

/// The work view: the start dialog, lost terminals and the open terminal's commands.
let workScreen: ReturnType<typeof mountWork> | null = null

/// The Plan's drag dialog, once it has been opened.
let planList: PlanList | null = null

/// What an Open on a Needs you item from the old fleet does.
let openOnPage: ((terminal: string) => void) | null = null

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
  shortcuts?.stop()
  shortcuts = null
  shell.notices.clear('health')
  shell.notices.clear('link')
  planList?.close()
  openOnPage = null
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
  const openable = (id: string) => granted.some(r => r.id === id && r.why === '')
  const reopening = !(added || alone || session.local)
  const back = reopening ? placeToReopen(localStorage, session.device.account, links.here(), openable, restoredPage()) : null
  // The last runner is gone or refuses: say so and offer the chooser; never another runner on its own.
  const gone = reopening && !back ? goneRunner(localStorage, session.device.account, links.here(), openable, restoredPage()) : null
  if (gone) {
    const refusing = granted.find(r => r.id === gone), name = refusing?.label ?? say({ say: 'last_runner' })
    status(refusing ? unreachable(refusing.why, name, refusing.cause) : say({ say: 'runner_gone', name }), say({ say: 'choose_instead' }),
      { label: say({ say: 'add_again' }), run: () => void addAgain(session) }, () => void addNew(session), say({ say: 'add_new_runner' }))
    return void offerRunners(session, null)
  }
  if (back && back.href !== links.here().href) moveUrl(history.state, back, false)
  const wanted = linkedRunner()
  const target = added
    ? granted.find(r => r.id === added && r.why === '')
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

  // Just let in, and They Match said so: straight there (ov-2036).
  if (added) return await connectTo(session, target)
  const shared = alone ? null : await joinShown(session.dialer.join(target), () => connecting(target.label))
  if (shared) return await connectTo(session, target, shared)
  // A reopen goes in with no click: the passkey asked for once, and a browser
  // that won't prompt without one takes the one-line failure and the chooser
  // (ov-1930), never the Connect screen or a second ask.
  if (back) return await connectTo(session, target, undefined, true)

  // A session key opens it with no prompt, so nothing to click for (ov-1899).
  if (await session.keys.live(session, target.id)) return void connectTo(session, target)

  // A button first: the passkey prompt this leads to needs a click (Safari).
  status(
    `Connect to ${target.label}`,
    say({ say: 'touch_to_sign_in' }),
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
function signIn(session: Session, label: string, alive: () => boolean, restoring?: RestoringLogin): (challenge: Uint8Array, verify?: boolean) => Promise<Signed> {
  const passkey = session.device.passkey as Passkey
  const rp = rpId()
  const ask = (challenge: Uint8Array, verify?: boolean) =>
    restoring && !restoring.signed ? restoring.assert(challenge) : signed(session, assertWith(passkey, rp, challenge, verify))
  return async (challenge, verify) => {
    try {
      return await ask(challenge, verify)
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
        return await ask(challenge, verify)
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
const front = new FrontLink({ screenUp: () => !!workScreen, showWork: () => show('work'), reconnect: () => void link?.reconnect() })

/// `restoring` signs the first login with the touch that brings this browser's
/// device back; when that can't be, nothing is said here (`signInRestoring`).
async function connectTo(session: Session, target: Granted, shared?: RunnerConn, quiet = false, restoring?: RestoringLogin): Promise<void> {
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
  const leave = () => {
    reconnector.stop()
    stopNeeds()
  }
  const steps = (fix: Fix) => connectFix(session, target, fix, leave)
  const reconnector = new Reconnector<WebRunner, RunnerConn>({
    ...tunnelDeps,
    dial: () => session.dialer.dial(target),
    connect: async (conn, onLost, automatic) => {
      const runner = await (session.local
        ? connectLocal(conn, session.local.open, onLost, writerKey)
        : session.keys.signIn(session, target, automatic ? quietSignIn(session) : signIn(session, target.label, () => conn.connected(), restoring), (assert, sessionKey) => {
          const signing = signInOver(conn, session.sharing!.key(target), { assert, sessionKey, onLost, writerKey, automatic })
          return restoring ? restoring.over(signing) : signing
        }))
      // The frame reads the Agents list and the Needs you count from the
      // runner in front, and from its replacement after a reconnect.
      frame.connect(runner, target.label, target.id)
      return runner
    },
    resume: async next => {
      for (const view of ticketTerminals) view.resume()
      for (const view of ticketReviews) view.again()
      await screen?.refresh()
    },
    show: view => {
      // A restart keeps the terminal attached: the SSH session is the same one.
      if (view.kind === 'retrying' || (view.kind === 'reconnecting' && view.tunnel === 'dialing')) {
        for (const each of ticketTerminals) each.disconnect()
      }
      const asks = front.show(view, target.label, steps)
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
  const sayHealth = saidOnce(shell.notices, 'health')
  async function refreshRuntimeHealth(): Promise<void> {
    void front.showPath(reconnector, target.label)
    const runner = reconnector.current
    if (!runner || checkingHealth === runner) return
    checkingHealth = runner
    try {
      const said = await runner.runtime_health().catch(() => '')
      if (reconnector.current !== runner) return
      const { words: health, alert }: { words: string; alert: boolean } = said ? JSON.parse(said) : { words: '', alert: false }
      shell.set({ runner: { ...shell.read().runner, runtime: health } })
      // Said once: a toast somebody dismissed doesn't come back until the runner says something else.
      sayHealth(alert ? { title: health, sticky: true, action: { label: 'Show Runner', run: () => openSheet('runner-sheet') } } : null) // platform copy: opens this page's own sheet
    } finally {
      if (checkingHealth === runner) checkingHealth = null
    }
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
  let terminalGone: boolean
  try {
    const why = front.opening()
    const runner = shared ? await reconnector.open(shared, why, true) : (await session.dialer.open(target, conn => reconnector.open(conn, why, quiet), () => connecting(target.label, askedAgain(target.label)))).value
    inventory = await runner.work_inventory()
    // Never at another runner's workspace or terminal, and never at a terminal that is gone (ov-2035).
    const own = ownAddress(target, links.known())
    if (own) moveUrl(null, own, false)
    await links.open(target.id, inventory, runner)
    const placed = placeOn(links.here(), inventory)
    terminalGone = placed.terminalGone
    // The entry's own route would be restored over the address (workspace-history.ts), so it goes too.
    if (placed.url.href !== links.here().href) moveUrl({ depth: (history.state as { depth?: number } | null)?.depth ?? 0 }, placed.url, false)
    const params = placed.url.searchParams
    linkedSpace = params.get('workspace')
    linkedTerminal = params.get('terminal') ?? undefined
    initial = JSON.parse(workView(inventory, JSON.stringify({
      workspace: linkedSpace, terminal: linkedTerminal, worktree: params.get('worktree') ?? undefined, preferredWorkspace: savedSpace(target.id),
    })))
  } catch (e) {
    reconnector.stop()
    shared?.close()
    if (shared) return await work(session, true)
    if (restoring && !restoring.signed) return leave()
    const word = (e as Error).message
    // A browser that won't prompt for a passkey without a click (Safari) refuses a quiet reopen: that is no failure, so the plain Connect screen asks with a click.
    if (quiet && word === 'passkey_declined') {
      leave()
      status(say({ say: 'connect_to_runner', name: target.label }), say({ say: 'touch_to_sign_in' }), { label: 'Connect', run: () => void connectTo(session, target) }, () => void addNew(session), say({ say: 'add_new_runner' }))
      return void offerRunners(session, target, { down: w => cantConnect(session, target, w) })
    }
    cantConnect(session, target, word, leave)
    offerRunners(session, target, { failed: word })
    return
  }

  const toAddRunner = () => { leave(); void addNew(session) }
  const toSetUp = (runner: Unenrolled) => { leave(); void letIn(session, { name: runner.name, grantKey: runner.grantKey, grantId: runner.grantId }) }
  const devices = new DevicesSheet($('devices') as HTMLDialogElement, $, {
    runners: () => liveRunners(session, target, reconnector, beside),
    offline: () => {
      const live = new Set(liveRunners(session, target, reconnector, beside).map(r => r.grant.id))
      return (session.device.runners ?? []).filter(r => r.why === '' && !live.has(r.id)).map(r => r.label)
    },
    asking: code => JSON.parse(approvalAsking(code, session.device.account, session.keyLine)),
    seal: (code, granted) => JSON.parse(sealApproval(code, session.device.account, session.keyLine, JSON.stringify(granted))),
    post: (ceremony, sealed) => relayRaw('ceremony/reply/post', { ceremony, sealed }),
    failure: (error, runner) => approvalFailure(error.message, error.what ?? '', runner),
    scan,
  })
  $('settings-devices').hidden = !!session.local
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
    devices: add => devices.open(add),
  })
  $('side-unenrolled').hidden = true
  void nameRunners(session)
  if (!session.local) void listUnenrolled(session).then(listed => {
    if ($('work').hidden) return
    $('side-unenrolled').hidden = !listed?.length
    drawUnenrolled($('side-unenrolled-list'), listed ?? [], toSetUp, Date.now())
  })
  frontRunner = target.id
  spaces = initial.workspaces
  const fallbackSpace = initial.workspace ?? linkedSpace
  chosenSpace = fallbackSpace
  const workspaceOwner = [session.device.account, target.id]
  const scope = `fc-workspace:${JSON.stringify(workspaceOwner)}`
  const mine = new Fleet(
    drawNeeds,
    (runner, terminal) => {
      if (runner === target.id) openOnPage?.(terminal)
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
  const ticketsOnBoards = new TicketBook(liveRunner, (index, lines) => ticketHits(index, JSON.stringify(lines), chosenSpace))
  const ticketRoute = (hit: Hit) => ({ space: hit.workspace, page: 'board', tab: 'board', boardTask: hit.task }) as const
  // A moment later: the pane says so while the work view may be drawing it.
  const ticketPort: TicketPort = {
    words: JSON.parse(ticketWords()),
    hits: lines => ticketsOnBoards.hits(lines),
    href: hit => workspaceHref(target.id, ticketRoute(hit)).href,
    open: hit => navigation?.navigate(ticketRoute(hit)),
  }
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
      const scroll = `${scope}:terminal:${JSON.stringify(at.terminal)}:raw-scroll`
      const view = mountTicketTerminal(host, at.terminal, {
        current: liveRunner,
        failure: ({ message, code, what }) => workFailure(message, code ?? '', what ?? ''),
        rules: { inputChange: terminalInputChange, keyAction: terminalKeyAction },
        tickets: ticketPort,
        store: at.remember ? { load: () => readLocal(scroll), save: value => writeLocal(scroll, value) } : undefined,
        // A stream that ended with the connection standing: the work view says what became of the terminal.
        ended: () => screen?.streamEnded(at.terminal),
        viewing: reason => queueMicrotask(() => screen?.viewing(at.terminal, reason)),
      }, at)
      ticketTerminals.add(view)
      return () => {
        ticketTerminals.delete(view)
        view.dispose()
      }
    },
    mountChanges: (host, at) => {
      const view = mountTicketReview(host, at, {
        current: liveRunner,
        failure: e => reviewFailure(e.message, e.code ?? '', e.what ?? ''),
        approvalResult: reviewApprovalResult,
        workflow: workflowPort,
        storageKey: scope + ':review:',
      })
      ticketReviews.add(view)
      return () => {
        ticketReviews.delete(view)
        view.dispose()
      }
    },
    openWorktree: worktree => void screen?.startIn(worktree),
    leave: () => commands.run('close_page'),
    listTickets: () => { for (const view of ticketTerminals) view.listTickets() },
    renameTerminal: async (id, name) => await screen?.rename(id, name) ?? null,
    closeTerminal: async id => await screen?.close(id) ?? null,
    // Reattaching keeps the terminal on the page and asks for its stream again.
    recoverTerminal: async id => {
      const done = screen?.recover(id)
      for (const view of ticketTerminals) view.resume()
      return await done ?? null
    },
  })

  let currentWork = initial
  let previous: Route | null = null
  let opener: { element: Element | null; task: string | null } | null = null
  let asked = 0
  const commands = new Shortcuts(scope, $<HTMLDialogElement>('shortcuts'), webShortcuts, () => {
    const route = navigation?.route
    const open = route?.page === 'terminal' ? currentWork.terminals.find(t => t.id === route.terminal) : undefined
    return {
      page: route?.page ?? 'board', workspace: currentWork.workspace !== null,
      start_work: currentWork.create || currentWork.start ? currentWork.labels.open ?? null : null,
      screen: ticketTerminals.size > 0, terminal: open ? { rename: open.rename, close: open.close, recover: open.recover } : null,
    }
  }, view => {
    const keys = (command: { key?: string | null }) => command.key ? view.shortcut_prefix + command.key.toUpperCase() : undefined
    const board = view.actions.find(a => a.id === 'board')!
    shell.command('nav', 'board', { label: board.label, disabled: !board.enabled, keys: keys(board) })
    const help = view.actions.find(a => a.id === 'shortcuts')!
    shell.command('tools', 'shortcuts', { label: help.label, disabled: !help.enabled, keys: keys(help) })
  }, effect => {
    if (effect.kind === 'navigate') showTab(effect.page)
    else if (effect.kind === 'tickets') shell.handlers.listTickets()
    else if (effect.kind === 'close_page') navigation?.leave()
    else if (effect.kind === 'work' && effect.command === 'start_work') shell.handlers.startWork()
    else if (effect.kind === 'work') {
      shell.set({ asked: { what: effect.command === 'rename_terminal' ? 'rename' : effect.command === 'close_terminal' ? 'close' : 'recover', n: ++asked } })
    }
  })
  shortcuts = commands
  shell.handle({ tool: tool => commands.run(tool) })

  const openTerminal = (id: string, space = chosenSpace) => {
    const tab = navigation?.route.tab ?? 'board'
    navigation?.navigate({ space, page: 'terminal', tab, terminal: id })
  }
  openOnPage = id => { if (screen?.hasTerminal(id)) openTerminal(id) }
  shell.handle({
    // One in another workspace (Needs you lists them all) takes the page to that workspace.
    openTerminal: id => openTerminal(id, screen?.hasTerminal(id) ? chosenSpace : shell.read().places[id] ?? chosenSpace),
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

  screen = mountWork({
    runner: target.id,
    current: liveRunner,
    inventory,
    project: workView,
    prefer: () => savedSpace(target.id),
    openTerminal: id => openTerminal(id),
    failure: e => workFailure(e.message, e.code ?? '', e.what ?? ''),
    started: () => {},
    gone: terminal => {
      const route = navigation?.route
      if (route?.page !== 'terminal' || route.terminal !== terminal) return
      const space = spaces.some(each => each.id === route.space) ? route.space : currentWork.workspace
      navigation?.navigate({ space, page: 'board', tab: 'board' }, false, true)
      shell.set({ said: currentWork.labels.gone })
    },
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
      if (historyMode && (view.workspace !== route.space || open && terminal || replace && route.terminal === replace)) {
        const id = open ? terminal?.id : undefined
        navigation?.navigate({ space: view.workspace, page: id ? 'terminal' : route.tab, tab: route.tab, terminal: id }, false, historyMode === 'replaceState')
        return
      }
      presentRepository()
      commands.refresh()
      drawSpaces(new Map())
    },
  })
  workScreen = screen

  // A terminal has a page of its own, or shows on its ticket's (ov-1757), which may have other agents. There is no
  // list of terminals to land on (ov-1760): an old link to one is the Board, or Needs You with no workspace to board.
  const PAGES = ['needs', 'board', 'plan', 'landings', 'ticket', 'terminal']
  const TABS = ['needs', 'board', 'plan']
  const landing = (workspace: boolean): Route['tab'] => workspacePageAvailable('board', workspace, false) ? 'board' : 'needs'
  const resolve = (route: Route): Route => {
    const workspace = spaces.some(space => space.id === route.space)
    const ticket = !!(route.ticket && fleet?.cardsOf(route.ticket.runner)?.deps)
    if (!TABS.includes(route.tab)) route = { ...route, tab: landing(workspace) }
    // A history entry from before the Terminals page went.
    if (!PAGES.includes(route.page)) route = { ...route, page: route.terminal ? 'terminal' : route.tab }
    if (route.page === 'terminal') {
      if (!route.terminal) return { space: route.space, tab: route.tab, page: route.tab, worktree: route.worktree }
      const task = currentWork.tickets?.[route.terminal]
      if (task && workspace) return { space: route.space, page: 'board', tab: 'board', boardTask: task, boardTab: 'terminal', boardAgent: route.terminal }
    }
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
    planList?.close()
    chosenSpace = route.space
    if (changedSpace) {
      if (chosenSpace && spaces.some(space => space.id === chosenSpace)) saveSpace(target.id, chosenSpace)
    }
    const changedTerminal = route.terminal !== cameFrom?.terminal
    const changedWorktree = route.worktree !== cameFrom?.worktree
    shell.set({
      said: '',
      page: route.page,
      // The last terminal's record is not this one's.
      terminal: shell.read().terminal?.id === route.terminal ? shell.read().terminal : null, asked: null,
      gone: shell.read().gone?.id === route.terminal ? shell.read().gone : null,
      card: route.page === 'ticket' && route.ticket
        ? { runner: route.ticket.runner === target.id ? '' : route.ticket.runner, id: route.ticket.id, from: route.tab } : null,
      hrefs: Object.fromEntries((['needs', 'board', 'plan'] as const).map(tab =>
        [tab, workspaceHref(target.id, { space: chosenSpace, page: tab, tab }).href])),
    })
    presentRepository()
    if (changedSpace || changedTerminal || changedWorktree) void screen?.show(route.space, route.terminal, route.worktree)
    else commands.refresh()
    drawSpaces(new Map())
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
  navigation = new WorkspaceHistory(scope, target.id, { space: fallbackSpace, page: 'terminal', tab: 'board', terminal: linkedTerminal }, resolve, renderRoute)
  renderRoute(navigation.route)
  if (terminalGone) shell.set({ said: initial.labels.gone })
  shell.handle({
    pickSpace: space => {
      const tab = navigation?.route.tab ?? 'board'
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

/// Passkey touches are asked one at a time: the connections to the runners
/// behind the one in front wait their turn.
let turn: Promise<void> = Promise.resolve()

/// Connect to a runner behind the one in front, for its Needs You alone: its
/// terminals and plan stay with the runner in front. If it can't be reached the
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

async function addAgain(session: Session): Promise<void> {
  link?.stop()
  link = null
  turn = Promise.resolve()
  stopNeeds()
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
  shell.handle({ showTab, follow: followFrame, openTerminal: terminal => navigation?.navigate({ space: chosenSpace, page: 'terminal', tab: 'board', terminal }) })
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
  window.addEventListener('focus', () => void checkVersion())
  document.addEventListener('keydown', event => {
    if ($('work').hidden || event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog:modal') ||
        event.target instanceof Element && event.target.closest('.xterm, .select-popup, .picker')) return
    shortcuts?.run('close_page')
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
      store: keyStore, line: sessionKeyLine, fingerprint: line => fingerprint(line) ?? '', label: thisDevice, now: () => Date.now(), log: logLine,
      verify: challenge => verifyWith(session.device.passkey as Passkey, rpId(), challenge),
    }),
    vaults: [],
    pins: [],
    passkeyDevices: passkeyDevices(me?.devices),
  }
  signedIn = session
  mountWebPush($<HTMLButtonElement>('web-push'), $('web-push-note'), inviteNotice(shell.notices))
  // Nothing kept here, as after the browser cleared this site's storage: the
  // account's sealed copies, if it has any, bring it back with one touch.
  // And its pin statements: the way back for a passkey without PRF (ov-1597).
  const [vaults, pins] = device.passkey ? [[], []] : await Promise.all([listCopies(relayRaw), listPins(relayRaw).then(p => p ?? [])])
  // The prompt names the account's other passkeys too (other-passkeys.ts).
  setAlsoAllowed({ passkeys: device.passkey ? admittedOthers((await listPins(relayRaw)) ?? [], me?.devices, device.passkey, keyLineOf2) : [] })
  session.vaults = vaults
  session.pins = pins
  watch.done()
  // Opened at /app (ov-2022): said once, and from here on the page is at /.
  session.forApp = location.pathname === '/app'
  if (session.forApp) history.replaceState(history.state, '', '/')
  // A passkey elsewhere may hold runners for the app, so that screen comes before /app's.
  const elsewhere = vaults.length > 0 || pins.length > 0
  if (!device.passkey && elsewhere) passkeyScreen(session, migrated)
  else if (!device.passkey) enter(session, () => passkeyScreen(session, migrated))
  else if (device.runners?.length && loadDoor()?.at !== 'let-in') enter(session)
  else enter(session, () => void firstScreen(session))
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
