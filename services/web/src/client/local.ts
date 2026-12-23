/// This computer's own core, in a page `farcooler web` serves (ov-1471).
///
/// The bridge serves this same build from `http://127.0.0.1:<port>` and marks
/// the page with `<meta name="farcooler-local">`. There is no account, relay,
/// passkey or SSH: the page trades the launch token the command opened it
/// with (`#launch=…`, in the fragment, so no server logs it) for a session
/// token, keeps that in this origin's storage, and offers it with every
/// WebSocket. Each WebSocket at `/wire` is one channel to the daemon, which
/// crates/web's `connectLocal` runs the ordinary session over.
///
/// Everything past the connection is the hosted page's own code: the
/// reconnector, the panes and their replay, the writer lease.

import { THIS_COMPUTER } from './copy'
import type { Granted } from './device'
import type { RunnerDialer } from './runner-dial'
import type { Session } from './session'
import { SessionKeys } from './session-key'
import type { RunnerConn } from './tunnel'

/// Where the session token is kept: this origin's storage. A page on this
/// same origin can read it, and while no bridge holds the port another OS
/// user can serve one, so the token is good only for the bridge run that gave
/// it, and each run serves on a port no earlier run did (crates/cli's
/// local_web.rs).
export const SESSION_KEY = 'fc-local-session'
/// The subprotocol the bridge speaks; the token rides beside it.
export const PROTOCOL = 'farcooler.v1'

/// The runner label the bridge put in the page, or null for a hosted page.
export function localLabel(doc: Pick<Document, 'querySelector'>): string | null {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="farcooler-local"]')
  return meta ? meta.content || THIS_COMPUTER : null
}

export interface SessionDeps {
  fetch(url: string, init: RequestInit): Promise<{ status: number; json(): Promise<any> }>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /// The page's address, and a way to drop the fragment from it.
  location: { hash: string; pathname: string; search: string }
  replace(url: string): void
}

async function ask(deps: SessionDeps, body: Record<string, string>): Promise<string | null> {
  const answer = await deps.fetch('/local/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (answer?.status !== 200) return null
  const token = (await answer.json().catch(() => null))?.session
  return typeof token === 'string' && token ? token : null
}

/// The page's session token: a launch token traded for a new one, or the one
/// kept from a reload in this same bridge run. Null when neither is.
export async function localSession(deps: SessionDeps): Promise<string | null> {
  const launch = /^#launch=([0-9a-f]{16,128})$/.exec(deps.location.hash)?.[1]
  if (launch) {
    // Off the address before anything else: a used token is no use, and the
    // address is what gets copied and bookmarked.
    deps.replace(deps.location.pathname + deps.location.search)
    const token = await ask(deps, { launch })
    if (token) {
      try {
        deps.storage.setItem(SESSION_KEY, token)
      } catch {}
      return token
    }
  }
  let kept: string | null = null
  try {
    kept = deps.storage.getItem(SESSION_KEY)
  } catch {}
  if (!kept) return null
  const still = await ask(deps, { session: kept })
  if (!still) {
    try {
      deps.storage.removeItem(SESSION_KEY)
    } catch {}
  }
  return still
}

/// What `openWire` needs of a WebSocket.
export interface Socket {
  binaryType: string
  readyState: number
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: ((e: unknown) => void) | null
  onerror: ((e: unknown) => void) | null
  send(data: Uint8Array): void
  close(): void
}

/// One channel to the core: a WebSocket to `url`, shaped as a tunnel's
/// connection is for crates/web. Fails with `core_offline` when the bridge
/// doesn't take it.
export function openWire(url: string, token: string, make: (url: string, protocols: string[]) => Socket): Promise<RunnerConn> {
  return new Promise((resolve, reject) => {
    const socket = make(url, [PROTOCOL, `fc.${token}`])
    socket.binaryType = 'arraybuffer'
    const queue: Uint8Array[] = []
    let waiting: ((bytes: Uint8Array | null) => void) | null = null
    let over = false
    let heardAt = Date.now()
    const conn: RunnerConn = {
      read() {
        const next = queue.shift()
        if (next) return Promise.resolve(next)
        return over ? Promise.resolve(null) : new Promise(done => (waiting = done))
      },
      write(bytes) {
        if (socket.readyState === 1) socket.send(bytes)
      },
      close() {
        socket.close()
      },
      // Loopback: there is no other path, so nothing to move. A socket still
      // open needs no restart; a closed one can't be moved, and `closed` has
      // the page dial afresh (reconnect.ts's UNMOVABLE).
      restart: () => (socket.readyState === 1 ? Promise.resolve() : Promise.reject(new Error('closed'))),
      connected: () => socket.readyState === 1,
      // A lost loopback socket closes, and the read's null reports it; there
      // is no ICE to say so sooner.
      watch: () => {},
      quietMs: () => Date.now() - heardAt,
      path: async () => 'direct',
    }
    socket.onmessage = e => {
      heardAt = Date.now()
      const bytes = new Uint8Array(e.data as ArrayBuffer)
      if (!waiting) return void queue.push(bytes)
      const take = waiting
      waiting = null
      take(bytes)
    }
    socket.onclose = () => {
      over = true
      waiting?.(null)
      waiting = null
      reject(new Error('core_offline'))
    }
    socket.onerror = () => {}
    socket.onopen = () => resolve(conn)
  })
}

/// The page's session for a local core: one runner, this computer, whose
/// dial is a WebSocket. Nothing in it names an account or a passkey.
export function localSessionFor(label: string, open: () => Promise<RunnerConn>): Session {
  const runner: Granted = { id: 'local', label, user: '', host_key: '', token: '', why: '' }
  const dialer = {
    dial: () => open(),
    async open<T>(_grant: unknown, use: (conn: RunnerConn) => Promise<T>) {
      const conn = await open()
      try {
        return { value: await use(conn), conn }
      } catch (e) {
        conn.close()
        throw e
      }
    },
    connected() {},
  } as unknown as RunnerDialer
  return {
    device: { account: 'local', runners: [runner] },
    keyLine: '',
    email: '',
    user: new Uint8Array(),
    dialer,
    // No SSH here, so no key to keep.
    keys: new SessionKeys({ store: { get: async () => undefined, put: async () => {}, remove: async () => {} }, line: () => '', fingerprint: () => '', label: () => '', now: () => Date.now(), log() {}, verify: async () => { throw new Error('declined') } }),
    vaults: [],
    pins: [],
    passkeyDevices: 0,
    local: { open },
  }
}
