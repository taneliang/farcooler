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
/// **A key renewed before its end (ov-2115)** is a new key beside the old one,
/// under the runner's other name, until the runner has enrolled it; then it
/// takes the old one's place. The old key's notice key stays to that key's own
/// end and no longer: a notice sealed to it may still be on its way.
///
/// **A key a runner knows is in this phone's hardware (ov-2167)** has no end
/// there, and `LASTS` here: until it is revoked, refused or signed out.
///
/// No React Native imports: the Node tests run this over fakes.

import { sha256 } from '@noble/hashes/sha2.js'

import type { Device, Granted } from '@farcooler/web-client/device'
import { admits, listPins, type PinFloor, type PinRecord, pinKey, raised, vouchedRunners } from '@farcooler/web-client/pins'
import { isRetired, refused, type Retired, together } from '@farcooler/web-client/retired'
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

/// The end of a key that has none (ov-2167): a time no clock reaches, so an older app put back reads it as a key it may use.
export const LASTS = Number.MAX_SAFE_INTEGER
/// A runner that wouldn't keep the key, or a phone that couldn't prove it, isn't asked again sooner than this.
const PROVE_AGAIN_MS = 6 * 3_600_000
/// What was sealed to a lasting key before it was renewed opens for as long as any other key would have.
const IN_TRANSIT_MS = 7 * 86_400_000

/// A session key a runner enrolled, as this phone notes it. The key itself is the device module's, by `alias`.
export interface SessionRecord {
  alias: string
  line: string
  fingerprint: string
  /// Milliseconds since the epoch, by the runner; `LASTS` for a key it keeps until it is revoked.
  expiresAt: number
  /// When this phone last tried to show the runner that its hardware holds the key.
  proving?: number
  /// The runner seals notices to it: this phone has a notice key by its fingerprint. False: the runner or this phone
  /// couldn't when it was enrolled. Absent on one from before the app wrote it (ov-2160): nothing is sealed to that either.
  notices?: boolean
  /// The key this one was renewed from: what was sealed to it opens until its own end.
  before?: { fingerprint: string; expiresAt: number }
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
const RETIRED = 'fc.retired'
const SESSIONS = 'fc.sessions'
const CHOSEN = 'fc.runner'
const SPACES = 'fc.spaces'
const KEYLESS = 'fc.keyless'
/// Connections in a row that a key's login started and the runner then ended, before the key is left out (session-key.ts).
const ENDED_LIMIT = 2

/// A runner's key and the one that renews it take turns at two names.
const NEXT = '-next'
const bothNames = (alias: string): [string, string] => {
  const first = alias.endsWith(NEXT) ? alias.slice(0, -NEXT.length) : alias
  return [first, first + NEXT]
}

const bytesToHex = (bytes: Uint8Array): string => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')

export class Phone {
  private device: Device | null
  private readonly ended = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private listed: readonly Runner[] = []
  /// By runner, the key it is being asked to enroll in place of the one it has.
  private readonly coming = new Map<string, string>()
  /// The lines of keys made for a login under way, by name, until each is kept or deleted.
  private readonly prepared = new Map<string, string>()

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
    for (const record of Object.values(all.keys as Record<string, SessionRecord>)) for (const name of bothNames(record.alias)) this.forgetKey(name)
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

  /// The workspace this phone was last on, on `runner` (ov-2113). Only a convenience: a phone that can't keep it opens the runner's first.
  space(runner: string): string | null {
    const all = this.parsed(SPACES)
    const id = all?.account === this.account.id && Object.hasOwn(all.on ?? {}, runner) ? all.on[runner] : null
    return typeof id === 'string' ? id : null
  }
  keepSpace(runner: string, workspace: string): void {
    const all = this.parsed(SPACES)
    try {
      this.deps.kept.set(SPACES, JSON.stringify({ account: this.account.id, on: { ...(all?.account === this.account.id ? all.on : null), [runner]: workspace } }))
    } catch {
      // The key store is shut while the phone is locked.
    }
  }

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
      return { account: kept.account, passkey: { id: fromB64(kept.passkey.id), spki: fromB64(kept.passkey.spki) }, runners: kept.runners, pinnedAt: kept.pinnedAt, retired: this.retired() }
    } catch {
      return null
    }
  }

  private floor(): PinFloor {
    const all = this.parsed(FLOOR)
    const mine = all && typeof all === 'object' && Object.hasOwn(all, this.account.id) ? all[this.account.id] : null
    return Object.assign(Object.create(null), mine)
  }

  /// The host keys this phone knows its runners were moved off (retired.ts). Kept
  /// beside the floor, through signing out: the relay may withhold what says so.
  private retired(): Retired | undefined {
    const all = this.parsed(RETIRED)
    const mine = all && typeof all === 'object' && Object.hasOwn(all, this.account.id) ? all[this.account.id] : null
    return isRetired(mine) ? together(mine) : undefined
  }

  private save(device: Device): void {
    // The floor first: a pin is never held that the floor hasn't seen.
    this.deps.kept.set(FLOOR, JSON.stringify({ ...this.parsed(FLOOR), [this.account.id]: raised(this.floor(), device) }))
    const retired = together(this.retired(), device.retired)
    if (retired) this.deps.kept.set(RETIRED, JSON.stringify({ ...this.parsed(RETIRED), [this.account.id]: retired }))
    this.device = { ...device, retired }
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
    }, this.account.id, handle, [], pins, this.deps.rpId, this.floor(), this.retired())
    if (!got.ok) throw new Error(why ?? got.word)
    this.save(got.device)
  }

  /// The passkey's statements read again, with no touch: its key is proven
  /// already, so a runner a browser enrolled since, or a host key it pinned
  /// since, is taken as before, and an older one refused. Nothing is dropped
  /// for a statement the relay didn't send, only for a key one retires
  /// (ov-2156).
  async refresh(): Promise<void> {
    const device = this.device
    if (!device?.passkey) return
    const pins = await this.statements()
    const floor = this.floor()
    const vouched = await vouchedRunners(pins, { account: this.account.id, credential: b64url(device.passkey.id), spki: device.passkey.spki, rpId: this.deps.rpId, floor, retired: device.retired, origins: this.deps.origins })
    if (!vouched || this.device !== device) return
    const pinnedAt = { ...device.pinnedAt }
    const runners: Granted[] = (device.runners ?? []).filter(r => !refused(vouched.retired, r.host_key, pinnedAt[pinKey(r.id, r.host_key)] ?? 0))
    // A retirement is kept even where it drops nothing, for a later refresh with that statement withheld.
    let moved = runners.length !== (device.runners ?? []).length || JSON.stringify(vouched.retired) !== JSON.stringify(device.retired)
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
    if (moved) this.save({ ...device, runners, pinnedAt, retired: vouched.retired })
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

  /// The name for `runner`'s next key: the one of its two that isn't in use. Whatever a renewal cut short left there goes.
  nextAlias(runner: string): string {
    const [first, second] = bothNames(this.aliasOf(runner))
    const next = this.records()[runner]?.alias === first ? second : first
    this.forgetKey(next)
    return next
  }

  /// The key `line`, just made under `alias`, belongs to a login under way.
  prepare(alias: string, line: string): void { this.prepared.set(alias, line) }

  /// Whether `alias` still holds that login's key: a login begun since may have put its own there.
  holds(alias: string, line: string): boolean { return this.prepared.get(alias) === line }

  private records(): Record<string, SessionRecord> {
    const all = this.parsed(SESSIONS)
    return Object.assign(Object.create(null), all?.account === this.account.id ? all.keys : null)
  }

  private keepRecords(keys: Record<string, SessionRecord>): void {
    this.deps.kept.set(SESSIONS, JSON.stringify({ account: this.account.id, keys }))
  }

  /// This phone's key for `runner`, while the runner takes it. One that has ended is deleted.
  session(runner: string): SessionRecord | null {
    this.forgetPast()
    const record = this.records()[runner]
    if (!record) return null
    if (record.expiresAt <= this.deps.now()) {
      this.forgetSession(runner)
      return null
    }
    return (this.ended.get(runner) ?? 0) < ENDED_LIMIT ? record : null
  }

  /// Every key that hasn't ended, with the runner it is for (account/renewal.ts).
  get held(): { runner: Runner; key: SessionRecord }[] {
    const now = this.deps.now()
    const records = this.records()
    return this.listed.flatMap(runner => {
      const key = records[runner.id]
      return key && key.expiresAt > now ? [{ runner, key }] : []
    })
  }

  /// Whether this phone last had no secure hardware for a session key, so each connection takes the passkey.
  get keyless(): boolean { return this.deps.kept.get(KEYLESS) === '1' }
  noteKeyless(): void { this.deps.kept.set(KEYLESS, '1') }

  keepSession(runner: string, record: SessionRecord): void {
    if (this.keyless) this.deps.kept.remove(KEYLESS)
    this.ended.delete(runner)
    this.coming.delete(runner)
    this.prepared.delete(record.alias)
    const records = this.records()
    const old = records[runner]
    let kept = record
    if (old && old.alias !== record.alias) {
      this.forgetKey(old.alias)
      if (old.before) this.forgetNoticeKey(old.before.fingerprint)
      if (old.notices && record.notices) kept = { ...record, before: { fingerprint: old.fingerprint, expiresAt: Math.min(old.expiresAt, this.deps.now() + IN_TRANSIT_MS) } }
      else this.forgetNoticeKey(old.fingerprint)
    }
    this.keepRecords({ ...records, [runner]: kept })
    this.changed()
  }

  /// Whether to show `runner` now that its key `fingerprint` is in this phone's hardware: it ends, and the last try, which this
  /// notes the next of, was long enough ago.
  proves(runner: string, fingerprint: string): boolean {
    const records = this.records()
    const key = records[runner]
    const now = this.deps.now()
    if (!key || key.fingerprint !== fingerprint || key.expiresAt === LASTS) return false
    if (key.proving !== undefined && now >= key.proving && now - key.proving < PROVE_AGAIN_MS) return false
    this.keepRecords({ ...records, [runner]: { ...key, proving: now } })
    return true
  }

  /// `runner` keeps its key `fingerprint` until it is revoked.
  lasts(runner: string, fingerprint: string): void {
    const records = this.records()
    const key = records[runner]
    if (key?.fingerprint !== fingerprint) return
    const { proving: _, ...record } = key
    this.keepRecords({ ...records, [runner]: { ...record, expiresAt: LASTS } })
    this.changed()
  }

  /// `runner` is about to be asked to enroll the key `fingerprint` in place of the one it has, or (null) wasn't.
  /// Until it is kept the relay is told both: the runner seals to the new one from the moment it takes it.
  expect(runner: string, fingerprint: string | null): void {
    if (fingerprint) this.coming.set(runner, fingerprint)
    else if (!this.coming.delete(runner)) return
    this.changed()
  }

  /// The session keys whose notices this phone can open, by fingerprint: what the relay is told (notices/register.ts).
  /// It takes only so many, so the keys in use are first and those they were renewed from last.
  get noticeKeys(): string[] {
    const now = this.deps.now()
    const records = Object.values(this.records()).filter(r => r.notices && r.expiresAt > now)
    const before = records.flatMap(r => r.before && r.before.expiresAt > now ? [r.before.fingerprint] : [])
    return [...records.map(r => r.fingerprint).sort(), ...[...this.coming.values()].sort(), ...before.sort()]
  }

  /// The notice keys of renewed keys that have reached their own end.
  private forgetPast(): void {
    const records = this.records()
    const past = Object.entries(records).filter(([, r]) => r.before && r.before.expiresAt <= this.deps.now())
    if (!past.length) return
    for (const [runner, { before, ...record }] of past) {
      this.forgetNoticeKey(before!.fingerprint)
      records[runner] = record
    }
    this.keepRecords(records)
  }

  /// A key made for a login under way is left to it.
  forgetSession(runner: string): void {
    const { [runner]: gone, ...rest } = this.records()
    // Its own name alone: the old key can end while the one that renews it is being enrolled under the other.
    for (const name of gone ? [gone.alias] : bothNames(this.aliasOf(runner))) if (!this.prepared.has(name)) this.forgetKey(name)
    this.ended.delete(runner)
    if (!gone) return
    this.forgetNoticeKey(gone.fingerprint)
    if (gone.before) this.forgetNoticeKey(gone.before.fingerprint)
    this.keepRecords(rest)
    this.changed()
  }

  /// Whether this is a phone that opens notices at all: an iPhone.
  get opensNotices(): boolean { return typeof this.deps.device.makeNoticeKey === 'function' }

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

  /// Deletes the session key named `alias`, if there is one.
  forgetKey(alias: string): void {
    this.prepared.delete(alias)
    try {
      this.deps.device.forgetSessionKey(alias)
    } catch {
      // Nothing by that name, or no key store at all.
    }
  }

  /// A connection the key's login started, that the runner then ended.
  sessionEnded(runner: string): void { this.ended.set(runner, (this.ended.get(runner) ?? 0) + 1) }
  sessionWorked(runner: string): void { this.ended.delete(runner) }

  /// Everything but the floor and the retired keys, which hold a relay to what
  /// this phone has seen if the account signs in here again.
  forget(): void {
    for (const id of new Set([...Object.keys(this.records()), ...this.listed.map(r => r.id)])) for (const name of bothNames(this.aliasOf(id))) this.forgetKey(name)
    this.forgetNoticeKeys()
    this.coming.clear()
    this.device = null
    this.list()
    for (const key of [PHONE, SESSIONS, CHOSEN, SPACES, KEYLESS]) this.deps.kept.remove(key)
    this.changed()
  }
}
