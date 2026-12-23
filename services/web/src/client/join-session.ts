/// The first session key on a runner `farcooler join` just added (ov-2036).
///
/// They Match's touch signs this browser's pin statement (pins.ts). That
/// statement also carries the hash of a request for a session key, so one
/// touch is enough: the relay gives request, statement and assertion to the
/// waiting command, and the runner checks the passkey's signature and enrolls
/// the key as it writes this browser's line (crates/daemon
/// `enrollment::join_vouch`). The page then signs in with that key and asks
/// for nothing.
///
/// Nothing here is trusted for more than when to try. If the runner enrolled
/// no key (an older one, a passkey that verified nobody), or the relay can't
/// say, the page connects anyway and the login asks for the passkey.

import type { Granted, Signed } from './device'
import type { Prepared } from './pins'
import type { Fresh, Holder, SessionKeys } from './session-key'
import { b64url } from './vault'

/// crates/daemon `enrollment::join_vouch` reads it.
export const JOIN_SESSION = 'farcooler-join-session-v1'

/// A session key made for a runner, and the request for it as signed.
export interface Asking {
  runner: string
  request: string
  key: Fresh
}

/// What They Match's touch gave: the statement it signed.
export interface Vouch {
  prepared: Prepared
  signed: Signed
}

/// Make a key for `runner` and the request the touch will sign, in `ceremony`.
export async function askForKey(keys: SessionKeys, ceremony: string, runner: Pick<Granted, 'id' | 'host_key'>): Promise<Asking> {
  const { key, label } = await keys.fresh()
  const request = JSON.stringify({ v: JOIN_SESSION, ceremony, host_key: runner.host_key, key: key.line, label, notify_key: key.notifyPoint ?? '' })
  return { runner: runner.id, request, key }
}

/// `join/approve`'s `session`: what the runner needs to check the touch.
export function approvalSession(asking: Asking, { prepared, signed }: Vouch): Record<string, string> {
  const part = (bytes: ArrayBuffer) => b64url(new Uint8Array(bytes))
  return { request: asking.request, statement: prepared.text, authenticatorData: part(signed.authenticatorData), clientDataJSON: part(signed.clientDataJSON), signature: part(signed.signature) }
}

export interface WaitDeps {
  call: (route: string, body: unknown) => Promise<{ status: number; body: any }>
  now(): number
  sleep(ms: number): Promise<void>
}

const EVERY_MS = 700
/// How long a runner that took the approval has to say it wrote the keys. One
/// from before ov-2036 never does, and has written them by then.
const QUIET_MS = 3_000
/// How long a relay that can't say is asked: one from before ov-2036 never can.
const UNKNOWN_MS = 3_000
/// The command asks for the approval each second, so one that hasn't taken it
/// by now isn't running any more.
const GIVE_UP_MS = 20_000

/// Wait until the runner has let this browser in, so that signing in isn't
/// refused, and answer when its session key ends, or null for none.
export async function letInBy({ call, now, sleep }: WaitDeps, ceremony: string): Promise<number | null> {
  const from = now()
  let registered: number | null = null
  let answered = from
  for (;;) {
    const answer = await call('join/state', { ceremony }).catch(() => null)
    const at = now()
    if (answer?.status === 200) {
      answered = at
      const { state, sessionExpiresAt } = answer.body ?? {}
      if (state === 'let_in') return typeof sessionExpiresAt === 'number' ? sessionExpiresAt : null
      if (state === 'registered') registered ??= at
    }
    if (registered !== null && at - registered >= QUIET_MS) return null
    if (at - answered >= UNKNOWN_MS || at - from >= GIVE_UP_MS) return null
    await sleep(EVERY_MS)
  }
}

/// Keep the key the runner enrolled, for the connection that comes next.
export async function keepKey(keys: SessionKeys, holder: Holder, asking: Asking, expiresAt: number): Promise<void> {
  await keys.keep(holder, asking.runner, asking.key, expiresAt).catch(e => console.error('session-key', e))
}
