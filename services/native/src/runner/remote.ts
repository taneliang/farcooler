/// A runner somewhere else, reached over WebRTC through the relay (ov-2022,
/// ov-1945's plan item 4). The hidden page makes the connection and runs
/// fc-web's SSH session over it, as a browser tab does; this side decides
/// everything it needs to be told, and holds everything it mustn't:
///
/// - **Which runner, and its pin.** The runner is found as the web client finds
///   it (services/web src/client/runner-dial.ts, over this phone's own
///   directory calls), and each login is handed the pin this phone holds for
///   it (account/phone.ts). With no pin there is no dial.
/// - **The relay.** The page signals through `relay`, which takes its three
///   signaling calls, for the runner being dialed, and answers what the relay
///   did. The sign-in is added here (account/relay.ts), so the page has none.
/// - **The keys.** The page has an SSH login signed by asking for it
///   (signin/bridge-signers.ts), session key first. A runner that wants the
///   passkey gets it when the person pressed something (`ask`); a
///   connection made again by itself stops there and says so. A phone with no
///   secure hardware for a session key keeps none, so every login is that press.
/// - **The next session key.** A login the passkey signed enrolls one with that
///   same signature (ov-1968), so the next seven days need no prompt. An
///   iPhone's notice key goes with it (ov-2075): the page is given its public
///   half, to enroll.
/// - **Needs you, as it is read,** goes to the notifications still showing
///   (notices/shown.ts), which come down once what they name is handled.
///
/// No React Native here: the Node tests and scripts/remote-walk.mjs run it.

import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { type Grant, RunnerDialer } from '@farcooler/web-client/runner-dial'
import type { RunnerConn, Target } from '@farcooler/web-client/tunnel'

import type { Phone, Runner } from '../account/phone'
import type { Answer } from '../account/relay'
import { type DeviceModule, sessionKey } from '../signin/device'
import { type BridgeSigners, bridgeSigners } from '../signin/bridge-signers'
import { fingerprintOf } from '../signin/fingerprint'
import { connectRunner, type Dialed, type LinkCalls } from './link'
import { needsHeard, type NeedsRead } from '../notices/shown'
import type { Host, RunnerSource, SourceStatus } from './source'

/// What the hidden page may ask of this side while a runner is dialed (core/CoreProvider.tsx hands it these).
export interface RemoteHost {
  relay(route: string, body: Record<string, unknown>): Promise<Answer>
  passkeySign: BridgeSigners['passkeySign']
  sessionSign: BridgeSigners['sessionSign']
}

export interface RemoteDeps {
  core: { call(call: LinkCall, arg?: string): Promise<string> }
  phone: Phone
  device: DeviceModule
  call(route: string, body?: unknown): Promise<Answer>
  rpId: string
  /// This phone's name on the runner's list of devices.
  label: string
  /// Which directory runner each pinned one is, kept between dials.
  memory: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
  log?(what: string, detail: object): void
}
type LinkCall = Parameters<LinkCalls['call']>[0]

/// What the page answers a login with.
interface LoggedIn extends Dialed {
  takesSessionKeys: boolean
}

/// The page's signaling calls (services/web src/client/tunnel.ts), and no other route.
const SIGNALING = new Set(['rtc/open', 'rtc/send', 'rtc/poll'])

export interface RemoteRunner extends RemoteHost {
  /// Connect and sign in. `ask`: the person pressed something, so the passkey's sheet may show.
  dial(ask: boolean): Promise<Dialed>
}

export function remoteRunner(id: string, deps: RemoteDeps): RemoteRunner {
  const { core, phone } = deps
  const signers = bridgeSigners(deps.device)
  /// The runner and device this side dialed last: what the page may signal for.
  let dialing: Target | null = null
  const passkey = phone.passkey
  const dialer = new RunnerDialer({
    call: (route, body) => deps.call(route, body),
    async dial(target) {
      dialing = target
      const { conn } = JSON.parse(await core.call('tunnelOpen', JSON.stringify(target))) as { conn: number }
      // The connection is the page's; this stands for it. The dialer only ever closes one.
      return { conn, close: () => void core.call('tunnelClose', JSON.stringify({ conn })).catch(() => {}) } as unknown as RunnerConn
    },
    reach: () => Promise.reject(new Error('signaling')),
    fingerprint: fingerprintOf,
    memory: deps.memory,
  }, phone.account.id, () => passkey?.line ?? '')

  /// The key store's refusal of a software key, noted for the words; whether `e` is one.
  const keyless = (e: unknown): boolean => {
    const is = (e as Error).message === 'no_secure_key'
    if (is) phone.noteKeyless()
    return is
  }
  const needed = (): Error => new Error(phone.keyless ? 'no_secure_key' : 'passkey_needed')

  const login = async (runner: Runner, conn: number, ask: boolean): Promise<LoggedIn> => {
    const had = phone.session(runner.id)
    let session: { alias: string; line: string } | undefined
    let line: string | null = null
    let locked = false
    if (had) {
      // The key store can lose a key the notes still name (the app put back from a backup): a new one would be made in its place, which the runner never enrolled.
      try {
        line = sessionKey(deps.device, had.alias).line
      } catch (e) {
        // A software key, which the key store has just deleted; anything else is a locked phone.
        if (!keyless(e)) locked = true
        else phone.forgetSession(runner.id)
      }
      if (line === had.line) session = { alias: had.alias, line }
      else if (line !== null) phone.forgetSession(runner.id)
    }
    // The key store answers nothing while the phone is locked: tried again, not given up.
    if (locked && !ask) throw new Error('key_locked')
    if (!session && !ask) throw needed()
    const held = signers.open({ rpId: deps.rpId, user: runner.user, passkey: passkey!, session, ask }, { sessionRefused: () => phone.forgetSession(runner.id) })
    try {
      const out = JSON.parse(await core.call('linkLogin', JSON.stringify({
        conn, login: held.id, hostKey: runner.host_key, user: runner.user, keyA: passkey!.line, sessionLine: session?.line,
      }))) as LoggedIn
      phone.sessionWorked(runner.id)
      deps.log?.('runner: login', { passkey: held.signed.passkey, session: held.signed.session })
      if (held.signed.passkey && out.takesSessionKeys) void enroll(runner, out.link, had?.fingerprint ?? '')
      return out
    } catch (e) {
      const word = (e as Error).message
      // A connection that went quiet says nothing about the key.
      if (held.signed.session && !held.signed.passkey && word !== 'no_answer') phone.sessionEnded(runner.id)
      const refused = held.signed.refused
      throw refused && refused !== 'declined' ? new Error(refused) : e
    } finally {
      held.close()
    }
  }

  /// A new session key over `link`, which the passkey just signed in, in place of the one before.
  const enroll = async (runner: Runner, link: number, replaces: string): Promise<void> => {
    // A new key each time: the last one's name and place go to this one.
    phone.forgetSession(runner.id)
    const alias = phone.aliasOf(runner.id)
    let named = ''
    const undo = (): void => {
      phone.forgetSession(runner.id)
      if (named) phone.forgetNoticeKey(named)
    }
    try {
      const key = sessionKey(deps.device, alias)
      named = fingerprintOf(key.line)
      const notifyKey = phone.makeNoticeKey(named, runner.id)
      const { fingerprint, expiresAt } = JSON.parse(await core.call('linkEnroll', JSON.stringify({
        link, line: key.line, label: deps.label, replaces, keyA: passkey!.line, hostKey: runner.host_key, notifyKey,
      }))) as { fingerprint: string; expiresAt: number }
      // Signed out while the runner enrolled it: the key mustn't stay.
      if (!phone.passkey) return undo()
      // The runner names what it seals by the fingerprint it answered: another than the key's is one this phone can't look up.
      phone.keepSession(runner.id, { alias, line: key.line, fingerprint, expiresAt, ...(notifyKey && fingerprint === named ? { notices: true } : {}) })
      deps.log?.('runner: session key', { ok: true, expiresAt })
    } catch (e) {
      keyless(e)
      undo()
      deps.log?.('runner: session key', { ok: false, text: String((e as Error).message ?? e) })
    }
  }

  return {
    passkeySign: signers.passkeySign,
    sessionSign: signers.sessionSign,
    async relay(route, body) {
      const mine = dialing && body?.runner === dialing.runner && (route === 'rtc/poll' || body.device === dialing.device)
      if (!SIGNALING.has(route) || !mine) return { status: 403, body: null }
      return await deps.call(route, body)
    },
    async dial(ask) {
      const runner = phone.runner(id)
      if (!runner?.host_key || !passkey) throw new Error('no_pin')
      // Known before anything is sent: it would only reach the runner to stop at its door.
      if (!ask && !phone.session(id)) throw needed()
      const grant: Grant = { id: runner.id, label: runner.label }
      const { value: { link, workspaces } } = await dialer.open(grant, conn => login(runner, (conn as unknown as { conn: number }).conn, ask))
      return { link, workspaces }
    },
  }
}

/// The words after which dialing again by itself can't help: the person has to do something.
const STOPS = new Set([
  'passkey_needed', 'no_secure_key', 'passkey_declined', 'no_pin', 'no_provider', 'failed', 'exists', 'host_key_changed', 'host_key_unknown', 'key_rejected', 'not_enrolled', 'signed_out',
  'device_unlisted', 'no_sshd', 'runner_too_old',
])

/// Glacier's push link to the account's runner `id`, starting now. `ask`: the
/// person just chose it, so its first dial may show the passkey's sheet.
export function remoteSource(id: string, ask: boolean, deps: RemoteDeps & { host: Host; after(run: () => void, ms: number): () => void; notices?: NeedsRead }): RunnerSource & { again(): void } {
  const transport = new PushTransport({ after: deps.after })
  const remote = remoteRunner(id, deps)
  deps.host.remote = remote
  let asked = ask
  const connection = connectRunner({
    core: deps.core, connect: link => transport.connect(deps.notices ? needsHeard(link, id, deps.notices) : link), after: deps.after, log: deps.log,
    dial() {
      const may = asked
      asked = false
      return remote.dial(may)
    },
    // With no session key, the next dial by itself could only answer that the passkey is needed: it would put that over the reason
    // this one failed, and never reach the runner. So it stops here, on the reason, and Connect tries again.
    stops: why => STOPS.has(why) || !deps.phone.session(id),
  })
  deps.host.events.add(connection.hear)
  return {
    transport,
    address: deps.phone.runner(id)?.label ?? id,
    get status(): SourceStatus { return connection.status },
    get workspace() { return connection.workspace },
    get link() { return connection.link },
    onStatus: listener => connection.onStatus(listener),
    again() {
      asked = true
      connection.again()
    },
    dispose() {
      connection.dispose()
      deps.host.events.delete(connection.hear)
      if (deps.host.remote === remote) deps.host.remote = null
    },
  }
}
