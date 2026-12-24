/// Sign Out ends this browser's session keys (ov-2144, W-1 of the Dec 24
/// security review).
///
/// Deleting the key here doesn't end it: its line stays on the runner, and a
/// copy of this browser's files taken earlier goes on opening the runner until
/// the key expires. So Sign Out revokes each key on its runner first, over the
/// connection the page has, or one made for this with the key itself. It never
/// asks for the passkey: signing out isn't worth a prompt for each runner.
///
/// - **What counts as ended.** The runner says the key's line is gone, or it
///   is reached, at its pinned host key, and refuses the key.
/// - **What doesn't is named.** The person hears which runners may still take
///   the key, and can try again or sign out anyway (sign-out.ts).
/// - **The keys are read once.** Sign Out deletes them from this browser even
///   when a runner couldn't be reached, so another try uses the copy in memory.

import type { Granted, Signed } from './device'
import type { SessionKey, SessionSigner } from './session-key'

/// What this needs of a connected runner (crates/web `WebRunner`).
export interface Revokes {
  sessionKeys(): Promise<string>
  revokeSessionKey(device: string, fingerprint: string): Promise<void>
}

export interface EndDeps {
  /// Every session key kept here, by runner id, whichever passkey it is under.
  kept(): Promise<[string, SessionKey][]>
  /// The runners this browser lists.
  runners(): Promise<Granted[]>
  /// The connection the page has to a runner, if it is up.
  live(runner: string): Revokes | null
  /// A new connection to `runner` signed in with `key`; `assert` stands in
  /// for the passkey. Null when this page can't dial.
  dial: ((runner: Granted, key: SessionSigner, assert: () => Promise<Signed>) => Promise<{ runner: Revokes; close(): void }>) | null
  /// What a runner that is no longer listed here is called.
  unlisted: string
  now(): number
}

/// How long the page's own connection has to answer before a new one is made.
const LIVE_MS = 4_000
/// How long each runner has in all. They are asked at once.
const RUNNER_MS = 12_000
/// How long this browser's storage has.
const STORE_MS = 2_000

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no_answer')), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

export class EndKeys {
  /// The keys not known to have ended, once they have been read.
  private left: [string, SessionKey][] | null = null

  constructor(private readonly deps: EndDeps) {}

  /// End every key still left. Answers with the names of the runners where
  /// that couldn't be confirmed.
  async run(): Promise<string[]> {
    const listed = await within(this.deps.runners(), STORE_MS).catch((): Granted[] => [])
    try {
      this.left ??= await within(this.deps.kept(), STORE_MS)
    } catch {
      // Which runners have a key can't be told, so none is said to be done.
      const names = listed.filter(r => r.why === '').map(r => r.label)
      return names.length ? [...new Set(names)] : [this.deps.unlisted]
    }
    const ended = await Promise.all(this.left.map(([id, key]) => this.end(id, key, listed.find(r => r.id === id))))
    this.left = this.left.filter((_, at) => !ended[at])
    return [...new Set(this.left.map(([id]) => listed.find(r => r.id === id)?.label ?? this.deps.unlisted))]
  }

  private async end(id: string, key: SessionKey, runner: Granted | undefined): Promise<boolean> {
    if (key.expiresAt <= this.deps.now()) return true
    const over = { yes: false }
    const work = async () => {
      const live = this.deps.live(id)
      if (live && await within(revoke(live, key), LIVE_MS).then(() => true, () => false)) return true
      if (!runner || !this.deps.dial) return false
      // Twice: a runner may close the first login and then refuse the key, as
      // it does to one that went unused too long.
      return await this.overNew(runner, key, over) || !over.yes && await this.overNew(runner, key, over)
    }
    return await within(work(), RUNNER_MS).catch(() => false).finally(() => { over.yes = true })
  }

  /// End `key` over a connection of its own, or learn the runner refuses it.
  private async overNew(runner: Granted, key: SessionKey, over: { yes: boolean }): Promise<boolean> {
    let signed = true
    let refused = false
    const signer: SessionSigner = {
      line: key.line,
      sign: async data => {
        try {
          return await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.key, data as Uint8Array<ArrayBuffer>)
        } catch (e) {
          signed = false
          throw e
        }
      },
    }
    try {
      const made = await this.deps.dial!(runner, signer, async () => {
        // The passkey is asked only once the runner has refused the session
        // key, or this browser couldn't sign with it, which says nothing.
        refused = signed
        throw new Error('passkey_declined')
      })
      try {
        if (over.yes) return false
        await revoke(made.runner, key)
        return true
      } finally {
        made.close()
      }
    } catch {
      return refused
    }
  }
}

/// Take `key`'s line off `runner`. One that isn't there has ended already.
async function revoke(runner: Revokes, key: SessionKey): Promise<void> {
  const rows = JSON.parse(await runner.sessionKeys()) as { clientId: string; fingerprint: string }[]
  const row = rows.find(r => r.fingerprint === key.fingerprint)
  if (row) await runner.revokeSessionKey(row.clientId, row.fingerprint)
}
