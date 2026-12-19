/// The runner's channels, held on the native side (ov-1964). The session
/// itself (crates/web's, in fc-web) runs in the hidden DOM component, as it
/// runs in a browser tab; each channel it opens is a WebSocket here, and its
/// bytes cross the DOM bridge as base64.
///
/// Why the socket isn't in the WebView: `farcooler web` (crates/cli's
/// local_web.rs) takes a WebSocket only from its own origin,
/// `http://127.0.0.1:<port>`, and a DOM component's page is a file:// URL in a
/// release build. React Native's WebSocket says the origin of the address it
/// dials (OkHttp on Android, and the header given here everywhere), which is
/// that one. A runner reached over WebRTC and SSH needs no such header: that
/// channel is the page's own (RTCPeerConnection), once the app can sign in
/// (ov-1945's plan, items 6 and 7).
///
/// No imports: the Node tests load this file as it is.

/// What a channel needs of a WebSocket (React Native's, or Node's in the tests).
export interface Socket {
  binaryType: string
  readyState: number
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: ((e: unknown) => void) | null
  onerror: ((e: unknown) => void) | null
  send(data: ArrayBuffer | Uint8Array): void
  close(): void
}

/// Where the channels go: the bridge's `/wire`, the session token beside the
/// subprotocol (services/web/src/client/local.ts's `openWire`), and the
/// origin the bridge takes.
export interface WireAt {
  url: string
  token: string
  origin: string
}

/// The subprotocol `farcooler web` speaks (local.ts's PROTOCOL).
export const PROTOCOL = 'farcooler.v1'

export interface Wires {
  /// The component's `wireOpen`: resolves true once the socket is open, false if the bridge refused it.
  open(id: number): Promise<boolean>
  /// The component's `wireSend`: the bytes, as base64.
  send(id: number, data: string): void
  /// The component's `wireClose`.
  close(id: number): void
  /// Every channel, closed (the connection is done with).
  closeAll(): void
  /// Bytes in and out, over every channel.
  readonly bytes: { in: number; out: number }
}

/// `toPage(id, data)` hands the component one message from the runner, as
/// base64; `toPage(id, null)` says the channel closed.
export function makeWires(at: () => WireAt | null, make: (url: string, protocols: string[], origin: string) => Socket, toPage: (id: number, data: string | null) => void): Wires {
  const sockets = new Map<number, Socket>()
  const bytes = { in: 0, out: 0 }
  const wires: Wires = {
    open(id) {
      const where = at()
      if (!where) return Promise.resolve(false)
      return new Promise(resolve => {
        const socket = make(where.url, [PROTOCOL, `fc.${where.token}`], where.origin)
        socket.binaryType = 'arraybuffer'
        sockets.set(id, socket)
        let opened = false
        socket.onopen = () => {
          opened = true
          resolve(true)
        }
        socket.onmessage = e => {
          const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : typeof e.data === 'string' ? new TextEncoder().encode(e.data) : new Uint8Array(e.data as ArrayBufferLike)
          bytes.in += data.length
          toPage(id, toBase64(data))
        }
        socket.onclose = () => {
          sockets.delete(id)
          if (opened) toPage(id, null)
          else resolve(false)
        }
        socket.onerror = () => {}
      })
    },
    send(id, data) {
      const socket = sockets.get(id)
      if (socket?.readyState !== 1) return
      const raw = fromBase64(data)
      bytes.out += raw.length
      socket.send(raw.buffer as ArrayBuffer)
    },
    close(id) {
      sockets.get(id)?.close()
    },
    closeAll() {
      for (const socket of sockets.values()) socket.close()
    },
    bytes,
  }
  return wires
}

/// Base64 by `btoa` over a binary string, a chunk at a time (Hermes has `btoa`, and no Buffer).
export function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

export function fromBase64(data: string): Uint8Array {
  const text = atob(data)
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

/// A launch address, as `farcooler web` prints it (`http://127.0.0.1:<port>/#launch=<token>`), or null.
export function launchOf(address: string): { origin: string; launch: string } | null {
  const m = /^(http:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?#launch=([0-9a-f]{16,128})$/.exec(address.trim())
  return m ? { origin: m[1].replace('localhost', '127.0.0.1'), launch: m[2] } : null
}

/// The launch token traded for a session token (`POST /local/session`, local.ts's `localSession`), and where the
/// channels go. The bridge takes the POST only from its own origin, so the request says it.
export async function localWire(address: string, fetcher: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>): Promise<WireAt> {
  const at = launchOf(address)
  if (!at) throw new Error(`not a launch address: ${address}`)
  const answer = await fetcher(`${at.origin}/local/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: at.origin },
    body: JSON.stringify({ launch: at.launch }),
  })
  if (answer.status !== 200) throw new Error(`the bridge refused the launch token (${answer.status})`)
  const token = (await answer.json() as { session?: unknown })?.session
  if (typeof token !== 'string' || !token) throw new Error('the bridge gave no session')
  return { url: `${at.origin.replace(/^http/, 'ws')}/wire`, token, origin: at.origin }
}
