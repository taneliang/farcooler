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
///   same signature (ov-1968), so the next seven days need no prompt. The key
///   is made first, since the login names it (ov-2148), and one that no
///   passkey signed for is deleted. An iPhone's notice key goes with it
///   (ov-2075): the page is given its public half, to enroll.
/// - **A key renewed before its end** (ov-2115), when the person presses Renew.
///   The key can't renew itself, so a second connection logs in with the
///   passkey alone and enrolls the next key in place of the last; the screens
///   move to it, and until the runner answers the old key still works. The
///   relay hears of the new key first, so no notice sealed to it is passed over.
///   A key enrolled before the app read notices gets its notice key this way too
///   (ov-2160), and no other: the runner takes one only under the passkey's own
///   signature, since a page with a connection of the session key's could name a
///   key of its own and go on reading what is sealed to it (crates/daemon `step_up`).
/// - **A key that lasts** (ov-2167). Once a key is enrolled, and on each
///   connection by one that still ends, the phone's own module says what shows
///   that its hardware holds the key, and the runner then keeps it until it is
///   revoked. Nobody is asked anything, and nothing waits for it: a key it
///   fails for ends in its seven days, and is renewed as before.
/// - **A device or a key taken off the runner** (ov-2206, devices.ts), when the
///   person says so. The passkey signs for the one device they were asked about.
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
import { clientIdOf, fingerprintOf, loginName } from '../signin/fingerprint'
import { devicesOf, type Devices } from './devices'
import { connectRunner, type ConnectionDeps, type Dialed, type LinkCalls, type Presence } from './link'
import { needsHeard, type NeedsRead } from '../notices/shown'
import type { Host, RunnerSource, SourceStatus } from './source'

/// What the hidden page may ask of this side while a runner is dialed (core/CoreProvider.tsx hands it these).
export interface RemoteHost {
  relay(route: string, body: Record<string, unknown>): Promise<Answer>
  passkeySign: BridgeSigners['passkeySign']
  sessionSign: BridgeSigners['sessionSign']
  removalSign: BridgeSigners['removalSign']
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
  /// The runner refused this phone's key, or the account no longer lists it: what the app kept of its lists goes (ov-2207).
  refused?(): void
  /// The relay has been told which keys' notices this phone opens now (notices/register.ts). Never rejects.
  told?(): Promise<void>
  log?(what: string, detail: object): void
}
type LinkCall = Parameters<LinkCalls['call']>[0]

/// What the page answers a login with.
interface LoggedIn extends Dialed {
  takesSessionKeys: boolean
  /// Whether it seals notices to a key enrolled beside one.
  takesNoticeKeys: boolean
  /// Whether it keeps a phone's key until it is revoked. Absent from a page older than this.
  takesPhoneKeys?: boolean
}

/// A key made for the runner to enroll next, or why this phone has none.
type Next = { alias: string } & ({ line: string } | { error: unknown })

/// The page's signaling calls (services/web src/client/tunnel.ts), and no other route.
const SIGNALING = new Set(['rtc/open', 'rtc/send', 'rtc/poll'])

export interface RemoteRunner extends RemoteHost {
  /// Connect and sign in. `ask`: the person pressed something, so the passkey's sheet may show.
  dial(ask: boolean): Promise<Dialed>
  /// Take device `clientId` off the runner over `link`, now that the person said so: the passkey's sheet asks them to verify.
  remove(link: number, clientId: string): Promise<void>
  /// Connect with the passkey alone, at the person's press, for a new key in place of the one this phone has. `kept`
  /// settles once the runner has enrolled it and this phone holds it, or rejects with the word for why not: the
  /// old key then stands. The runner ends the old key's connections as it enrolls, so take this one before that.
  /// `drop` instead, if it can't be taken: the new key goes.
  renew(): Promise<Dialed & { kept(): Promise<void>; drop(): void }>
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

  const makeNext = (runner: Runner): Next => {
    const alias = phone.nextAlias(runner.id)
    try {
      const { line } = sessionKey(deps.device, alias, phone.account.id)
      phone.prepare(alias, line)
      return { alias, line }
    } catch (error) {
      keyless(error)
      return { alias, error }
    }
  }
  /// Whether a login begun since took `next`'s place in the key store, or a sign-out emptied it.
  const overtaken = (next: Next): boolean => 'line' in next && !phone.holds(next.alias, next.line)
  /// `next` wasn't enrolled: it goes, and never another login's key by the same name.
  const drop = (next: Next | null): void => {
    if (next && 'line' in next && !overtaken(next)) phone.forgetKey(next.alias)
  }
  const lineOf = (next: Next): string => {
    if ('error' in next) throw next.error
    return next.line
  }

  const login = async (runner: Runner, conn: number, ask: boolean, renews = false): Promise<LoggedIn & { next: Next | null }> => {
    const had = renews ? null : phone.session(runner.id)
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
    // Only a login the passkey may sign has a key to name.
    const next = ask ? makeNext(runner) : null
    const enrolls = next && 'line' in next ? next.line : undefined
    const held = signers.open({ rpId: deps.rpId, user: enrolls ? loginName(runner.user, enrolls) : runner.user, passkey: passkey!, session, ask }, {
      // Only the key that was refused: one renewed since is another, which the runner holds.
      sessionRefused: () => {
        if (phone.session(runner.id)?.line !== session?.line) return
        phone.forgetSession(runner.id)
        deps.refused?.()
      },
    })
    try {
      const out = JSON.parse(await core.call('linkLogin', JSON.stringify({
        conn, login: held.id, hostKey: runner.host_key, user: runner.user, keyA: passkey!.line, sessionLine: session?.line, enrolls,
      }))) as LoggedIn
      phone.sessionWorked(runner.id)
      deps.log?.('runner: login', { passkey: held.signed.passkey, session: held.signed.session })
      if (!renews) {
        if (next && held.signed.passkey && out.takesSessionKeys) void enroll(runner, out, next, had?.fingerprint ?? '')
        else drop(next)
        if (had && held.signed.session && !held.signed.passkey) void prove(runner, out, had)
      }
      return { ...out, next }
    } catch (e) {
      drop(next)
      const word = (e as Error).message
      // A connection that went quiet says nothing about the key.
      if (held.signed.session && !held.signed.passkey && word !== 'no_answer' && phone.session(runner.id)?.line === session?.line) phone.sessionEnded(runner.id)
      const refused = held.signed.refused
      throw refused && refused !== 'declined' ? new Error(refused) : e
    } finally {
      held.close()
    }
  }

  /// Have the runner keep `key` until it is revoked, if it does that and this phone can show where the key is. Never rejects.
  const prove = async (runner: Runner, { link, takesPhoneKeys }: LoggedIn, key: { alias: string; fingerprint: string }): Promise<void> => {
    const { device } = deps
    if (!takesPhoneKeys || !device.provePhoneKey) return
    try {
      if (!phone.proves(runner.id, key.fingerprint)) return
      const proof = await device.provePhoneKey(key.alias, phone.account.id)
      await core.call('linkKeep', JSON.stringify({ link, fingerprint: key.fingerprint, proof }))
      phone.lasts(runner.id, key.fingerprint)
      deps.log?.('runner: phone key', { ok: true })
    } catch (e) {
      deps.log?.('runner: phone key', { ok: false, text: String((e as Error).message ?? e) })
    }
  }

  /// `next` over `link`, which the passkey just signed in for it, in place of the one before.
  const enroll = async (runner: Runner, out: LoggedIn, next: Next, replaces: string): Promise<void> => {
    const { link, takesNoticeKeys } = out
    if (overtaken(next)) return
    // A new key each time: the last one's place goes to this one.
    const { alias } = next
    phone.forgetSession(runner.id)
    let named = ''
    const undo = (): void => {
      drop(next)
      if (named) phone.forgetNoticeKey(named)
    }
    try {
      const line = lineOf(next)
      named = fingerprintOf(line)
      const notifyKey = takesNoticeKeys ? phone.makeNoticeKey(named, runner.id) : ''
      const { fingerprint, expiresAt } = JSON.parse(await core.call('linkEnroll', JSON.stringify({
        link, line, label: deps.label, replaces, keyA: passkey!.line, hostKey: runner.host_key, notifyKey,
      }))) as { fingerprint: string; expiresAt: number }
      // Signed out while the runner enrolled it, or another login has the key's place: it mustn't be kept.
      if (!phone.passkey || overtaken(next)) return undo()
      // The runner names what it seals by the fingerprint it answered: another than the key's is one this phone can't look up.
      phone.keepSession(runner.id, { alias, line, fingerprint, expiresAt, notices: !!notifyKey && fingerprint === named })
      deps.log?.('runner: session key', { ok: true, expiresAt })
      void prove(runner, out, { alias, fingerprint })
    } catch (e) {
      keyless(e)
      undo()
      deps.log?.('runner: session key', { ok: false, text: String((e as Error).message ?? e) })
    }
  }

  /// `next` over `link`, beside the one this phone has until the runner has put it in that one's place.
  const renewKey = async (runner: Runner, out: LoggedIn, next: Next): Promise<void> => {
    const { link, takesNoticeKeys } = out
    const { alias } = next
    let named = ''
    try {
      const line = lineOf(next)
      named = fingerprintOf(line)
      const notifyKey = takesNoticeKeys ? phone.makeNoticeKey(named, runner.id) : ''
      if (notifyKey) {
        phone.expect(runner.id, named)
        await deps.told?.()
      }
      // Signed out meanwhile: nothing more is enrolled.
      if (!phone.passkey) throw new Error('signed_out')
      if (overtaken(next)) throw new Error('closed')
      const { fingerprint, expiresAt } = JSON.parse(await core.call('linkEnroll', JSON.stringify({
        link, line, label: deps.label, replaces: phone.session(runner.id)?.fingerprint ?? '', keyA: passkey!.line, hostKey: runner.host_key, notifyKey,
      }))) as { fingerprint: string; expiresAt: number }
      if (!phone.passkey) throw new Error('signed_out')
      if (overtaken(next)) throw new Error('closed')
      phone.keepSession(runner.id, { alias, line, fingerprint, expiresAt, notices: !!notifyKey && fingerprint === named })
      deps.log?.('runner: session key', { ok: true, expiresAt, renewed: true })
      void prove(runner, out, { alias, fingerprint })
    } catch (e) {
      keyless(e)
      drop(next)
      if (named) phone.forgetNoticeKey(named)
      phone.expect(runner.id, null)
      deps.log?.('runner: session key', { ok: false, text: String((e as Error).message ?? e), renewed: true })
      throw e
    }
  }

  /// Removed on the web, the phone keeps its pin: only the directory says the runner is gone. One that can't be read
  /// says nothing.
  const unlisted = async (grant: Grant): Promise<void> => {
    if (!(await dialer.listed(grant).catch(() => true))) deps.refused?.()
  }

  /// The runner's pin, its passkey and a connection to it, signed in by `login`.
  const open = async <T extends LoggedIn>(by: (runner: Runner, conn: number) => Promise<T>): Promise<{ runner: Runner; value: T }> => {
    const runner = phone.runner(id)
    if (!runner?.host_key || !passkey) throw new Error('no_pin')
    const grant: Grant = { id: runner.id, label: runner.label }
    const { value } = await dialer.open(grant, conn => by(runner, (conn as unknown as { conn: number }).conn)).catch(async (e: unknown) => {
      await unlisted(grant)
      throw e
    })
    return { runner, value }
  }

  return {
    passkeySign: signers.passkeySign,
    sessionSign: signers.sessionSign,
    removalSign: signers.removalSign,
    async remove(link, clientId) {
      const runner = phone.runner(id)
      if (!runner?.host_key || !passkey) throw new Error('no_pin')
      const removal = signers.openRemoval({ rpId: deps.rpId, credential: passkey.id, hostKey: runner.host_key, own: clientIdOf(passkey.line), device: clientId })
      try {
        await core.call('linkRemove', JSON.stringify({ link, removal: removal.id, clientId, keyA: passkey.line, hostKey: runner.host_key }))
      } catch (e) {
        throw removal.refused ? new Error(removal.refused) : e
      } finally {
        removal.close()
      }
    },
    async relay(route, body) {
      const mine = dialing && body?.runner === dialing.runner && (route === 'rtc/poll' || body.device === dialing.device)
      if (!SIGNALING.has(route) || !mine) return { status: 403, body: null }
      return await deps.call(route, body)
    },
    async dial(ask) {
      // Known before anything is signaled: it would only reach the runner to stop at its door. The directory is still
      // asked, or a removed runner's kept lists would stay for as long as no key was made (ov-2207).
      const runner = phone.runner(id)
      if (!ask && runner?.host_key && passkey && !phone.session(id)) {
        await unlisted({ id: runner.id, label: runner.label })
        throw needed()
      }
      const { value: { link, workspaces, limits } } = await open((runner, conn) => login(runner, conn, ask))
      return { link, workspaces, limits }
    },
    async renew() {
      const { runner, value } = await open((runner, conn) => login(runner, conn, true, true))
      const { link, workspaces, limits, takesSessionKeys, next } = value
      return {
        link, workspaces, limits, drop: () => drop(next),
        async kept() {
          if (!takesSessionKeys) {
            drop(next)
            throw new Error('runner_too_old')
          }
          // A renewal always makes one: it is the person's press.
          await renewKey(runner, value, next!)
        },
      }
    },
  }
}

/// The words after which dialing again by itself can't help: the person has to do something.
const STOPS = new Set([
  'passkey_needed', 'no_secure_key', 'passkey_declined', 'no_pin', 'no_provider', 'failed', 'exists', 'host_key_changed', 'host_key_unknown', 'key_rejected', 'not_enrolled', 'signed_out',
  'device_unlisted', 'no_sshd', 'runner_too_old',
])

/// How long a renewal waits for the relay to hear of the new key.
const TOLD_MS = 5000
/// How long a sign-out waits for the runner to let go of this phone's key.
const LEAVE_MS = 3000

/// Glacier's push link to the account's runner `id`, starting now. `ask`: the
/// person just chose it, so its first dial may show the passkey's sheet.
/// `renews`: they chose to renew its key, so that dial takes the passkey for a new one.
export function remoteSource(id: string, ask: boolean, deps: RemoteDeps & { host: Host; after(run: () => void, ms: number): () => void; presence?: Presence; notices?: NeedsRead; renews?: boolean; before?: ConnectionDeps['before'] }): RunnerSource & { again(): void; renew(): Promise<void>; leave(): Promise<void>; readonly devices: Devices } {
  const transport = new PushTransport({ after: deps.after })
  const { told } = deps
  // A relay that doesn't answer holds no renewal up: it is told again the next time anything is.
  const remote = remoteRunner(id, { ...deps, told: told && (() => new Promise(done => { deps.after(done, TOLD_MS); void told().then(done, () => done()) })) })
  deps.host.remote = remote
  let asked = ask
  let renews = deps.renews === true
  let asking = 0
  const connection = connectRunner({
    core: deps.core, connect: link => transport.connect(deps.notices ? needsHeard(link, id, deps.notices) : link), after: deps.after, presence: deps.presence, log: deps.log,
    async dial() {
      const may = asked
      asked = false
      if (!renews && !may) return await remote.dial(false)
      asking += 1
      try {
        if (!renews) return await remote.dial(true)
        renews = false
        const dialed = await remote.renew()
        // One that isn't enrolled is still on offer.
        void dialed.kept().catch(() => {})
        return dialed
      } finally {
        asking -= 1
      }
    },
    asking: () => asking > 0,
    // With no session key, the next dial by itself could only answer that the passkey is needed: it would put that over the reason
    // this one failed, and never reach the runner. So it stops here, on the reason, and Connect tries again.
    stops: why => STOPS.has(why) || !deps.phone.session(id),
    remembered: { get: () => deps.phone.space(id), set: workspace => deps.phone.keepSpace(id, workspace) },
    before: deps.before,
  })
  deps.host.events.add(connection.hear)
  let renewing: Promise<void> | null = null
  const renew = async (): Promise<void> => {
    let renewed: Awaited<ReturnType<typeof remote.renew>> | undefined
    try {
      await connection.swap(async () => renewed = await remote.renew())
    } catch (e) {
      renewed?.drop()
      throw e
    }
    await renewed!.kept()
  }
  return {
    transport,
    address: deps.phone.runner(id)?.label ?? id,
    get status(): SourceStatus { return connection.status },
    get workspace() { return connection.workspace },
    get workspaces() { return connection.workspaces },
    show: workspace => connection.show(workspace),
    name: (workspace, once) => connection.name(workspace, once),
    get link() { return connection.link },
    onStatus: listener => connection.onStatus(listener),
    again() {
      asked = true
      connection.again()
    },
    devices: devicesOf({
      core: deps.core, link: () => connection.link, remove: remote.remove,
      keyA: () => deps.phone.passkey?.line ?? '', mine: () => deps.phone.session(id)?.fingerprint ?? null,
    }),
    renew: () => renewing ??= renew().finally(() => { renewing = null }),
    /// Signing out: a key that lasts would leave its line on the runner for good. Never rejects, and never waits long.
    async leave() {
      const { link } = connection
      const key = deps.phone.session(id)
      if (link === null || !key) return
      const gone = deps.core.call('linkForget', JSON.stringify({ link, fingerprint: key.fingerprint })).then(() => {}, () => {})
      await Promise.race([gone, new Promise<void>(done => { deps.after(done, LEAVE_MS) })])
    },
    dispose() {
      connection.dispose()
      deps.host.events.delete(connection.hear)
      if (deps.host.remote === remote) deps.host.remote = null
    },
  }
}
