/// Signing back in with the touch that brings the runners back (ov-2036).
///
/// A browser that holds the account's synced passkey and nothing else used to
/// ask twice: one touch over a random challenge, to prove which of the public
/// keys the relay names is the passkey's (pins.ts `provenKey`), and one to
/// sign in. The proof needs only a challenge the relay didn't choose, and an
/// SSH login's data is one: the key exchange with the runner makes it. So the
/// page dials first, as the pin statements claim, and the login's own touch is
/// the proof.
///
/// **The claim is only a guess.** Until the touch, nothing a statement says is
/// checked, nothing of it is kept, and the login has only been offered a
/// public key. The signature goes on to the runner only once `restore` has
/// accepted the statements with it, and they give this very runner, at the
/// host key this connection has, to the passkey that answered. A login signed
/// for one host key is worth nothing on another, since that key is in what is
/// signed.
///
/// **A login with no signature proves nothing.** Whoever holds the host key a
/// false statement names can say "logged in" to the public key alone, and then
/// nothing was checked. crates/web refuses such a login (`ssh.rs`), and one
/// that signed nothing here for any reason is let go by `over`, before the page
/// adopts it, shows it, or enrolls a key on it.

import type { Asked, Granted, Passkey, Signed } from './device'
import type { PinRecord, PinStatement } from './pins'
import { b64url, fromB64url, type Restored } from './vault'

/// A runner to dial and the passkey to offer it, as a statement claims.
export interface Claim {
  passkey: Passkey
  runner: Granted
}

/// What the newest statement for `account` that names `wanted` claims, or the
/// newest of all with no `wanted`. Null when none can be read.
export function claimOf(records: PinRecord[], account: string, wanted: string | null): Claim | null {
  let newest: { issued: number; claim: Claim } | null = null
  for (const record of records) {
    try {
      const said = JSON.parse(record.statement) as PinStatement
      const pin = wanted ? said.runners.find(r => r.id === wanted) : said.runners[0]
      if (said.account !== account || said.credential !== record.credential || !pin || typeof said.issued !== 'number') continue
      if (![pin.id, pin.label, pin.user, pin.host_key].every(v => typeof v === 'string' && v !== '')) continue
      if (newest && newest.issued >= said.issued) continue
      const passkey = { id: fromB64url(said.credential), spki: fromB64url(said.spki) }
      newest = { issued: said.issued, claim: { passkey, runner: { id: pin.id, label: pin.label, user: pin.user, host_key: pin.host_key, token: '', why: '' } } }
    } catch {
      // Not one this page can read; `restore` leaves it out too.
    }
  }
  return newest?.claim ?? null
}

/// Whether what the touch proved gives `claim` its login: the same passkey,
/// and the same runner at the same host key.
export function proves(done: Restored, claim: Claim): boolean {
  if (!done.ok || !done.device.passkey) return false
  const { passkey, runners } = done.device
  return (
    b64url(passkey.id) === b64url(claim.passkey.id) &&
    b64url(passkey.spki) === b64url(claim.passkey.spki) &&
    !!runners?.some(r => r.id === claim.runner.id && r.host_key === claim.runner.host_key && r.user === claim.runner.user && r.why === '')
  )
}

export interface RestoringDeps {
  /// The prompt, over the login's `challenge`.
  ask(ids: Uint8Array[], uv: boolean, challenge: Uint8Array): Promise<Asked>
  /// vault.ts `restore`, with `ask` in place of its own prompt.
  restore(ask: (ids: Uint8Array[], uv: boolean) => Promise<Asked>): Promise<Restored>
  /// Takes what it brought back, before the login goes on.
  restored(done: Extract<Restored, { ok: true }>): Promise<void>
}

/// The one touch: a login's assertion that is also the restore's.
export class RestoringLogin {
  /// What `restore` made of the touch, once there was one.
  done: Restored | null = null
  /// Whether the person or the browser turned the last prompt down.
  refused = false
  /// Whether the runner was given the signature. Only then is `claim` proven.
  signed = false

  constructor(readonly claim: Claim, private readonly deps: RestoringDeps) {}

  /// `connecting`'s runner, if this login was proven. One that came up without
  /// the signature is freed, and fails as `unproven`.
  async over<R extends { free(): void }>(connecting: Promise<R>): Promise<R> {
    const runner = await connecting
    if (this.signed) return runner
    runner.free()
    throw new Error('unproven')
  }

  /// Throws `declined` for a prompt that may be asked again, and `unproven`
  /// when the touch is spent and this login isn't its to sign.
  readonly assert = async (challenge: Uint8Array): Promise<Signed> => {
    if (this.done) throw new Error('unproven')
    let answer = null as Asked | null
    const done = await this.deps.restore(async (ids, uv) => (answer = await this.deps.ask(ids, uv, challenge)))
    this.refused = !done.ok && done.word === 'declined'
    if (this.refused) throw new Error('declined')
    this.done = done
    if (done.ok) await this.deps.restored(done)
    if (!answer || !proves(done, this.claim)) throw new Error('unproven')
    this.signed = true
    const { authenticatorData, clientDataJSON, signature } = answer.assertion
    const bytes = (part: Uint8Array) => part.slice().buffer as ArrayBuffer
    return { authenticatorData: bytes(authenticatorData), clientDataJSON: bytes(clientDataJSON), signature: bytes(signature) }
  }
}
