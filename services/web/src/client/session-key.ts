/// This browser's session keys (ov-1899): one per runner, so that connecting
/// again needs no passkey touch for seven days.
///
/// - **The passkey starts it.** Signing in with the passkey costs one touch,
///   and on that connection this browser makes a P-256 key and the runner
///   enrolls it (crates/daemon `enrollment::session_keys`). The touch is only
///   for that login, so each runner costs one of its own.
/// - **The person approves it** (ov-1948, the ov-1927 review's S-1). The
///   runner enrolls the key only with the passkey's signature over that
///   request, the person verified. A page that only has a touch adds no key,
///   and each one that is added is pushed to the owner's phone.
/// - **One prompt does both** (ov-1968). A sign-in here asks the passkey to
///   verify the person (`assert(challenge, true)`: uv preferred), and that
///   assertion goes with the enrollment as its signature: the runner takes a
///   verified login once, for the one key the login named (ov-2148). So the
///   next key is made before every login, and its line goes to `connect`,
///   which puts its fingerprint in what the passkey signs; a login that
///   needed no touch drops it. Only when the login didn't verify anybody (an
///   authenticator that can't), or the runner won't take it (one from before
///   ov-1968), is the person asked again over the request (`deps.verify`).
/// - **The key can't be read.** WebCrypto makes it non-extractable, so script
///   here may sign with it and never copy it out. It is kept in IndexedDB beside
///   the passkey's record, and goes with it (`forgetDevice`).
/// - **A copy of this browser's files is a copy of the key** (ov-2144).
///   Non-extractable binds script, not the disk: IndexedDB keeps the key in the
///   browser's profile, with nothing of the device's hardware around it. So
///   whoever copies that profile can open the runner from anywhere, with no
///   touch, until the key ends, and deleting it here ends nothing. It ends on
///   the runner: seven days after the touch, once nobody has used it for 3 days
///   (crates/fence `SESSION_KEY_IDLE_SECS`; a copy in use counts as use), when
///   it is revoked under Devices, or at Sign Out, which revokes it on each
///   runner it can reach and names the others (end-keys.ts).
/// - **It never renews itself.** The runner decides when it ends. An expired
///   one isn't offered, and one the runner refuses falls back to the passkey on
///   the same connection; either way the touch enrolls the next.
/// - **One that went idle ends the login it signed** (ov-2144). sshd still takes
///   it, so it is the daemon that ends that login and takes the line out. The
///   page connects again by itself (`keyEnded`), and that login is asked for
///   the passkey, as for any refused key.
///
/// - **A notice key goes with it** (ov-1926). Beside the session key this
///   browser makes a P-256 ECDH key, non-extractable too, and the runner
///   seals what each Web Push is about to it (crates/daemon
///   `push::notice_seal`). It is kept in the same record, so the service
///   worker (web-push-worker.ts) can open those and nothing else can, and it
///   ends with the session key.
///
/// - **`farcooler join` enrolls the first** (ov-2036). They Match's touch signs
///   the request, so the runner takes the key before this browser's first
///   login, which then needs no touch either (join-session.ts).
///
/// A runner that doesn't offer `session_keys`, or a browser that can't keep
/// one, costs a touch each time, as before.

import type { Granted, Signed } from './device'

export interface SessionKey {
  /// The relay's `user.id` and the passkey's line it was enrolled under. For
  /// any other, it isn't this browser's to use.
  account: string
  passkey: string
  /// Its OpenSSH public key line.
  line: string
  fingerprint: string
  /// Milliseconds since the epoch, by the runner.
  expiresAt: number
  key: CryptoKey
  /// The notice key's private half (ECDH), when this browser could make one,
  /// and its public point as enrolled (base64url), which the seal covers.
  notify?: CryptoKey
  notifyPoint?: string
}

export interface KeyStore {
  get(runner: string): Promise<SessionKey | undefined>
  put(runner: string, key: SessionKey): Promise<unknown>
  remove(runner: string): Promise<unknown>
}

/// What this needs of the page's session.
export interface Holder {
  device: { account: string }
  keyLine: string
  signingOut?: boolean
}

/// What this needs of a connected runner (crates/web `WebRunner`).
export interface Enrolls {
  readonly takesSessionKeys: boolean
  enrollSessionKey(line: string, label: string, replaces: string, keyA: string, hostKey: string, verify: Assert, login: Signed | null, notifyKey: string): Promise<string>
}

/// The passkey's signature over `challenge`; with `verify`, asked to verify
/// the person too (a face, fingerprint or PIN), where it can.
type Assert = (challenge: Uint8Array, verify?: boolean) => Promise<Signed>

/// A session key as a login is offered it.
export interface SessionSigner {
  /// Its OpenSSH public key line.
  line: string
  /// Signs `data`: r, then s.
  sign(data: Uint8Array): Promise<ArrayBuffer>
}

export interface Deps {
  store: KeyStore
  /// crates/web `sessionKeyLine`.
  line(point: Uint8Array): string
  /// crates/web `fingerprint`: a key line's `SHA256:` fingerprint.
  fingerprint(line: string): string
  /// This browser's name for itself.
  label(): string
  /// The passkey's signature over `challenge`, the person verified: what the
  /// runner asks of a new key (device.ts `verifyWith`).
  verify: Assert
  now(): number
  log(line: string): void
}

const P256 = Object.freeze({ name: 'ECDSA', namedCurve: 'P-256' })
const ECDH = Object.freeze({ name: 'ECDH', namedCurve: 'P-256' })

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

/// A notice key, or none where this browser can't make one: its runner then
/// seals nothing to it and the worker shows the generic line.
async function noticeKey(): Promise<{ key: CryptoKey; point: string } | null> {
  try {
    const pair = (await crypto.subtle.generateKey(ECDH, false, ['deriveBits'])) as CryptoKeyPair
    return { key: pair.privateKey, point: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)) }
  } catch {
    return null
  }
}

/// A key just made here, that no runner has enrolled yet.
export interface Fresh {
  line: string
  key: CryptoKey
  notify?: CryptoKey
  notifyPoint?: string
}

/// After this many connections in a row that its login started and the runner
/// then ended, a key is left out of the next: whatever is wrong with its line,
/// the passkey gets in. So it is also how often a sign-in is worth making again
/// at once (`keyEnded`). The first may be a key that went idle, whose line the
/// runner is taking out: the second login finds it gone and asks the passkey,
/// or, if it came too soon, the third offers no key.
export const ENDED_LIMIT = 2

/// The words for a login the runner ended, rather than one it answered.
const ENDED = Object.freeze(['closed', 'exec_failed', 'handshake_failed'])

/// Whether a sign-in failed because the runner ended a login the session key
/// signed, with no passkey asked: signing in again gets to the passkey.
export const keyEnded = (e: unknown): boolean => (e as { keyEnded?: boolean }).keyEnded === true

export class SessionKeys {
  private readonly ended = new Map<string, number>()

  constructor(private readonly deps: Deps) {}

  /// This browser's key for `runner`, if it has one that hasn't expired.
  async live(holder: Holder, runner: string): Promise<SessionKey | null> {
    return this.usable(runner, await this.kept(holder, runner))
  }

  private usable(runner: string, kept: SessionKey | null): SessionKey | null {
    return kept && kept.expiresAt > this.deps.now() && (this.ended.get(runner) ?? 0) < ENDED_LIMIT ? kept : null
  }

  private async kept(holder: Holder, runner: string): Promise<SessionKey | null> {
    const kept = await this.deps.store.get(runner).catch(() => undefined)
    return kept && kept.account === holder.device.account && kept.passkey === holder.keyLine ? kept : null
  }

  /// Sign in to `target` with its session key, or with the passkey through
  /// `assert`, which enrolls a new one. `connect` makes the connection,
  /// with the session key to try first, and the line of the key a touch would
  /// enroll, for the login to name. It may join a login another tab made,
  /// which signs nothing: that tab enrolls the key, if a touch made it.
  async signIn<R extends Enrolls>(holder: Holder, target: Pick<Granted, 'id' | 'label' | 'host_key'>, assert: Assert, connect: (assert: Assert, sessionKey?: SessionSigner, enrolls?: string) => Promise<R>): Promise<R> {
    const had = await this.kept(holder, target.id)
    const key = this.usable(target.id, had)
    let signed = false
    let asked = false
    let login: Signed | null = null
    const sign = (data: Uint8Array) => {
      signed = true
      return crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key!.key, data as Uint8Array<ArrayBuffer>)
    }
    // The touch that signs in also stands for the key it enrolls (ov-1968), so it asks for the person.
    const touch: Assert = async challenge => {
      asked = true
      login = await assert(challenge, true)
      return login
    }
    // Named by the login whether or not a touch turns out to sign it: sshd holds a connection to its first name.
    const next = await this.fresh().catch(() => null)
    let runner: R
    try {
      runner = await connect(touch, key ? { line: key.line, sign } : undefined, next?.key.line)
    } catch (e) {
      // A tunnel that went quiet says nothing about the key.
      const word = (e as Error).message
      if (!signed || asked || word === 'no_answer') throw e
      this.ended.set(target.id, (this.ended.get(target.id) ?? 0) + 1)
      throw ENDED.includes(word) ? Object.assign(e as Error, { keyEnded: true }) : e
    }
    this.ended.delete(target.id)
    // The passkey is asked last, so a touch that got in is what signed.
    if (asked && runner.takesSessionKeys && !holder.signingOut) void this.renew(holder, target, runner, had, login, next)
    return runner
  }

  /// Enroll `next`, the key its login named, over `runner`, which the passkey signed in. `had` is
  /// the key kept as that began, which this one takes the place of. `login`
  /// is the assertion that signed it in, the key's signature if it verified
  /// the person.
  private async renew(holder: Holder, target: Pick<Granted, 'id' | 'host_key'>, runner: Enrolls, had: SessionKey | null, login: Signed | null, next: { key: Fresh; label: string } | null): Promise<void> {
    const id = target.id
    try {
      const kept = await this.kept(holder, id)
      // Another tab of this browser enrolled one meanwhile.
      if (kept && kept.fingerprint !== had?.fingerprint) return
      const { key: made, label } = next ?? await this.fresh()
      const { fingerprint, expiresAt } = JSON.parse(await runner.enrollSessionKey(made.line, label, kept?.fingerprint ?? '', holder.keyLine, target.host_key, this.deps.verify, login, made.notifyPoint ?? '')) as { fingerprint: string; expiresAt: number }
      await this.put(holder, id, made, fingerprint, expiresAt)
    } catch (e) {
      const word = (e as Error).message
      this.deps.log(`session-key-not-enrolled:${word}`)
    }
  }

  /// A new key, and this browser's name for itself to enroll it by.
  async fresh(): Promise<{ key: Fresh; label: string }> {
    const pair = (await crypto.subtle.generateKey(P256, false, ['sign'])) as CryptoKeyPair
    const line = this.deps.line(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer))
    const notice = await noticeKey()
    return { key: { line, key: pair.privateKey, ...notice ? { notify: notice.key, notifyPoint: notice.point } : {} }, label: this.deps.label() }
  }

  /// `runner` enrolled `made` as it let this browser in (join-session.ts).
  async keep(holder: Holder, runner: string, made: Fresh, expiresAt: number): Promise<void> {
    this.ended.delete(runner)
    await this.put(holder, runner, made, this.deps.fingerprint(made.line), expiresAt)
  }

  private async put(holder: Holder, runner: string, made: Fresh, fingerprint: string, expiresAt: number): Promise<void> {
    // Signing out deletes this browser's keys; one made meanwhile mustn't stay.
    if (holder.signingOut) return
    await this.deps.store.put(runner, { account: holder.device.account, passkey: holder.keyLine, fingerprint, expiresAt, ...made })
  }

  /// Whether `fingerprint` is the key this browser holds for `runner`.
  async here(holder: Holder, runner: string, fingerprint: string): Promise<boolean> {
    return (await this.kept(holder, runner))?.fingerprint === fingerprint
  }

  /// `fingerprint` was revoked on `runner`: if it is this browser's, it goes.
  async revoked(holder: Holder, runner: string, fingerprint: string): Promise<void> {
    if (await this.here(holder, runner, fingerprint)) await this.deps.store.remove(runner).catch(() => {})
  }
}
