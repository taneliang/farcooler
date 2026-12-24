/// The connected runners the Devices sheet (devices.ts) reads and changes.
/// Kept beside app.ts so that file stays inside the line budget.

import { rpId, type WebRunner } from 'fc-web'

import { type Granted, keptSessionKeys, type Passkey, readDevice, verifyWith } from './device'
import type { LiveRunner, SessionKeyRow } from './devices'
import { EndKeys } from './end-keys'
import type { Reconnector } from './reconnect'
import type { Session } from './session'
import { signInOver } from './shared/page'
import type { RunnerConn } from './tunnel'
import words from '../../../../crates/client/src/testdata/recovery-view.json'

/// Every runner connected now that this browser can change, the one in front
/// first. `beside` holds the connections to the ones behind it, by runner id.
export function liveRunners(session: Session, front: Granted, rec: Reconnector<WebRunner, RunnerConn>, beside: ReadonlyMap<string, Reconnector<WebRunner, RunnerConn>>): LiveRunner[] {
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

/// What Sign Out ends this browser's session keys with (end-keys.ts): over
/// `linkTo`'s connection when it is up, or one signed in with the key itself.
/// With no session, on a page that couldn't start, it can only name runners.
export function sessionKeyEnder(session: Session | null, linkTo: (runner: string) => Reconnector<WebRunner, RunnerConn> | null | undefined): EndKeys {
  return new EndKeys({
    kept: keptSessionKeys,
    runners: async () => (session ? session.device : await readDevice())?.runners ?? [],
    live: id => {
      const rec = linkTo(id)
      return rec?.current && !rec.hasLost(rec.current) ? rec.current : null
    },
    dial: session?.sharing ? async (grant, sessionKey, assert) => {
      const { value: runner, conn } = await session.dialer.open(grant, conn => signInOver(conn, session.sharing!.key(grant), { assert, sessionKey, onLost: () => {}, automatic: true }))
      return { runner, close: () => { runner.free(); conn.close() } }
    } : null,
    unlisted: words.keysUnlisted,
    now: () => Date.now(),
  })
}
