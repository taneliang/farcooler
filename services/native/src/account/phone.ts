/// What this phone holds to reach the account's runners (ov-2022): the passkey
/// it signs in with, each runner's pinned host key, the floor under those pins,
/// and one session key per runner. All of it is kept on the native side, in
/// the Keychain or Keystore (relay.ts `Kept`); the hidden page is handed one
/// runner's pin for one dial.
///
/// **Where a pin comes from (ov-2026's C-2).** Only from a statement the
/// owner's own passkey signed, when a browser enrolled and the person compared
/// codes. The relay keeps the statements and is believed about none of them:
/// one touch over a challenge made here proves which key is the passkey's, and
/// a statement counts only under that key (services/web src/client/pins.ts,
/// `vault.ts` `restore`: the same code a new browser runs). A pin older than
/// the newest this phone has held is refused (`PinFloor`). Nothing is learned
/// from a runner on first use, and a runner with no pin isn't dialed.
///
/// **One session key per runner (C-6),** under a name made from the account and
/// the runner. It is deleted when the runner refuses it, when it ends, and,
/// every one, on sign-out. An iPhone's notice key (ov-2075), which opens what
/// that runner seals for its notifications, is made and deleted with it.
///
/// No React Native imports: the Node tests run this over fakes.

import { sha256 } from '@noble/hashes/sha2.js'

import type { Device, Granted } from '@farcooler/web-client/device'
import { admits, listPins, type PinFloor, type PinRecord, pinKey, raised, vouchedRunners } from '@farcooler/web-client/pins'
import { userHandle } from '@farcooler/web-client/user-handle'
import { b64url, restore } from '@farcooler/web-client/vault'

import { type DeviceModule, refusal } from '../signin/device'
import { assertionOf, fromB64, getRequest, passkeyLine, toB64 } from '../signin/webauthn'
import type { Account, Answer, Kept } from './relay'

export interface Runner {
  id: string
  label: string
  user: string
  host_key: string
}

/// A session key a runner enrolled, as this phone notes it. The key itself is the device module's, by `alias`.
export interface SessionRecord {
  alias: string
  line: string
  fingerprint: string
  /// Milliseconds since the epoch, by the runner.
  expiresAt: number
  /// The runner seals notices to it: this phone has a notice key by its fingerprint.
  notices?: boolean
}

export interface PhoneDeps {
  kept: Kept
  device: DeviceModule
  call(route: string, body?: unknown): Promise<Answer>
  random(n: number): Uint8Array
  now(): number
  rpId: string
  /// Where a passkey may sign, for a test's own list; pins.ts's otherwise.
  origins?: string[]
}

const PHONE = 'fc.phone'
const FLOOR = 'fc.pin-floor'
const SESSIONS = 'fc.sessions'
const CHOSEN = 'fc.runner'
const KEYLESS = 'fc.keyless'
/// Connections in a row that a key's login started and the runner then ended, before the key is left out (session-key.ts).
const ENDED_LIMIT = 2

const bytesToHex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')

export class Phone {
  private device: Device | null
  private readonly ended = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private listed: readonly Runner[] = []

  constructor(private readonly deps: PhoneDeps, readonly account: Account) {
    this.leaveOther()
    this.device = this.read()
    this.list()
    // The keys that ended since, of runners that may never be dialed again.
    for (const runner of Object.keys(this.records())) this.session(runner)
  }

  /// Another account was signed in here, and its sign-in ended without a sign-out: its keys go.
  private leaveOther(): void {
    const all = this.parsed(SESSIONS)
    if (!all?.keys || all.account === this.account.id) return
    for (const record of Object.values(all.keys as Record<string, SessionRecord>)) this.forgetKey(record.alias)
    this.forgetNoticeKeys()
    this.deps.kept.remove(SESSIONS)
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /// The runners the passkey vouches for, each with its pin. A new list only when it changed.
  get runners(): readonly Runner[] { return this.listed }

  runner(id: string): Runner | null { return this.listed.find(r => r.id === id) ?? null }

  /// The passkey, once a touch has proven it: its credential id, and the line the runners know it by.
  get passkey(): { id: Uint8Array; line: string } | null {
    const passkey = this.device?.passkey
    return passkey ? { id: passkey.id, line: passkeyLine(passkey.spki, this.deps.rpId, 'farcooler-web') } : null
  }

  /// The runner the app opens on.
  get chosen(): string | null {
    const id = this.deps.kept.get(CHOSEN)
    return id && this.runner(id) ? id : null
  }
  choose(id: string): void { this.deps.kept.set(CHOSEN, id) }

  private parsed(key: string): any {
    try {
      return JSON.parse(this.deps.kept.get(key) ?? 'null')
    } catch {
      return null
    }
  }

  private read(): Device | null {
    const kept = this.parsed(PHONE)
    if (!kept || kept.account !== this.account.id) return null
    try {
      return { account: kept.account, passkey: { id: fromB64(kept.passkey.id), spki: fromB64(kept.passkey.spki) }, runners: kept.runners, pinnedAt: kept.pinnedAt }
    } catch {
      return null
    }
  }

  private floor(): PinFloor {
    const all = this.parsed(FLOOR)
    const mine = all && typeof all === 'object' && Object.hasOwn(all, this.account.id) ? all[this.account.id] : null
    return Object.assign(Object.create(null), mine)
  }

  private save(device: Device): void {
    // The floor first: a pin is never held that the floor hasn't seen.
    this.deps.kept.set(FLOOR, JSON.stringify({ ...this.parsed(FLOOR), [this.account.id]: raised(this.floor(), device) }))
    this.device = device
    this.deps.kept.set(PHONE, JSON.stringify({
      account: device.account, passkey: { id: toB64(device.passkey!.id), spki: toB64(device.passkey!.spki) }, runners: device.runners, pinnedAt: device.pinnedAt,
    }))
    this.list()
    this.changed()
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private list(): void {
    this.listed = (this.device?.runners ?? []).filter(r => !!r.host_key).map(({ id, label, user, host_key }) => ({ id, label, user, host_key }))
  }

  /// One touch of the account's passkey, for the runners it vouches for and
  /// their pins. Rejects with `declined`, `unreachable`, `not_found` (no
  /// browser has saved any), `other_account`, `unverified`, `no_provider` or `failed`.
  async usePasskey(): Promise<void> {
    const pins = await this.statements()
    if (!pins.length) throw new Error('not_found')
    const handle = await userHandle(this.account.id)
    let why: string | null = null
    const got = await restore({
      origins: this.deps.origins,
      ask: async ids => {
        const challenge = this.deps.random(32)
        if (challenge.length !== 32) throw new Error('failed')
        try {
          const { id, userHandle: handle, ...assertion } = assertionOf(await this.deps.device.passkeyGet(getRequest({ rpId: this.deps.rpId, challenge, allow: ids, verify: true })))
          return { id, userHandle: handle, prf: null, challenge, assertion }
        } catch (e) {
          why = refusal(e).message
          throw new Error(why)
        }
      },
    }, this.account.id, handle, [], pins, this.deps.rpId, this.floor())
    if (!got.ok) throw new Error(why ?? got.word)
    this.save(got.device)
  }

  /// The passkey's statements read again, with no touch: its key is proven
  /// already, so a runner a browser enrolled since, or a host key it pinned
  /// since, is taken as before, and an older one refused. Nothing is dropped
  /// for a statement the relay didn't send.
  async refresh(): Promise<void> {
    const device = this.device
    if (!device?.passkey) return
    const pins = await this.statements()
    const floor = this.floor()
    const vouched = await vouchedRunners(pins, { account: this.account.id, credential: b64url(device.passkey.id), spki: device.passkey.spki, rpId: this.deps.rpId, floor, origins: this.deps.origins })
    if (!vouched || this.device !== device) return
    const runners: Granted[] = [...device.runners ?? []]
    const pinnedAt = { ...device.pinnedAt }
    let moved = false
    for (const runner of vouched.runners) {
      const key = pinKey(runner.id, runner.host_key)
      const at = runners.findIndex(r => r.id === runner.id)
      const held = runners[at]
      if (held && held.host_key === runner.host_key && held.label === runner.label && held.user === runner.user) continue
      if (!admits(floor, runner.id, runner.host_key, vouched.pinnedAt[key] ?? 0)) continue
      if (at < 0) runners.push(runner)
      else runners[at] = runner
      pinnedAt[key] = vouched.pinnedAt[key] ?? 0
      moved = true
    }
    if (moved) this.save({ ...device, runners, pinnedAt })
  }

  private async statements(): Promise<PinRecord[]> {
    const pins = await listPins((route, body) => this.deps.call(route, body))
    if (!pins) throw new Error('unreachable')
    return pins
  }

  // MARK: Session keys

  aliasOf(runner: string): string {
    return `fc-session-${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([this.account.id, runner])))).slice(0, 32)}`
  }

  private records(): Record<string, SessionRecord> {
    const all = this.parsed(SESSIONS)
    return Object.assign(Object.create(null), all?.account === this.account.id ? all.keys : null)
  }

  private keepRecords(keys: Record<string, SessionRecord>): void {
    this.deps.kept.set(SESSIONS, JSON.stringify({ account: this.account.id, keys }))
  }

  /// This phone's key for `runner`, while the runner takes it. One that has ended is deleted.
  session(runner: string): SessionRecord | null {
    const record = this.records()[runner]
    if (!record) return null
    if (record.expiresAt <= this.deps.now()) {
      this.forgetSession(runner)
      return null
    }
    return (this.ended.get(runner) ?? 0) < ENDED_LIMIT ? record : null
  }

  /// Whether this phone last had no secure hardware for a session key, so each connection takes the passkey.
  get keyless(): boolean { return this.deps.kept.get(KEYLESS) === '1' }
  noteKeyless(): void { this.deps.kept.set(KEYLESS, '1') }

  keepSession(runner: string, record: SessionRecord): void {
    if (this.keyless) this.deps.kept.remove(KEYLESS)
    this.ended.delete(runner)
    this.keepRecords({ ...this.records(), [runner]: record })
    this.changed()
  }

  /// The session keys whose notices this phone can open, by fingerprint: what the relay is told (notices/register.ts).
  get noticeKeys(): string[] {
    return Object.values(this.records()).filter(r => r.notices && r.expiresAt > this.deps.now()).map(r => r.fingerprint).sort()
  }

  forgetSession(runner: string): void {
    this.forgetKey(this.aliasOf(runner))
    this.ended.delete(runner)
    const { [runner]: gone, ...rest } = this.records()
    if (!gone) return
    this.forgetNoticeKey(gone.fingerprint)
    this.keepRecords(rest)
    this.changed()
  }

  /// A key for the notices `runner` will seal beside its session key `fingerprint`: the point to enroll,
  /// or '' where this phone can make none, and its notifications then say only the relay's fixed words.
  makeNoticeKey(fingerprint: string, runner: string): string {
    try {
      return this.deps.device.makeNoticeKey?.(fingerprint, runner) ?? ''
    } catch {
      return ''
    }
  }

  forgetNoticeKey(fingerprint: string): void {
    try {
      this.deps.device.forgetNoticeKey?.(fingerprint)
    } catch {
      // No key store at all.
    }
  }

  private forgetNoticeKeys(): void {
    try {
      this.deps.device.forgetNoticeKeys?.()
    } catch {
      // As above.
    }
  }

  private forgetKey(alias: string): void {
    try {
      this.deps.device.forgetSessionKey(alias)
    } catch {
      // Nothing by that name, or no key store at all.
    }
  }

  /// A connection the key's login started, that the runner then ended.
  sessionEnded(runner: string): void { this.ended.set(runner, (this.ended.get(runner) ?? 0) + 1) }
  sessionWorked(runner: string): void { this.ended.delete(runner) }

  /// Everything but the floor, which holds a relay to what this phone has seen
  /// if the account signs in here again.
  forget(): void {
    for (const id of new Set([...Object.keys(this.records()), ...this.listed.map(r => r.id)])) this.forgetKey(this.aliasOf(id))
    this.forgetNoticeKeys()
    this.device = null
    this.list()
    for (const key of [PHONE, SESSIONS, CHOSEN, KEYLESS]) this.deps.kept.remove(key)
    this.changed()
  }
}
