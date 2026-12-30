/// Where the native screens' Glacier reads from (ov-1964): a real runner, by
/// the launch address `farcooler web` prints, through Glacier's own
/// `PushTransport` (link.ts); with no address, the fixture runner (../runner.ts),
/// which the tests and the device checks use.
///
/// The app is given the address as `farcooler-spike://runner?at=<address>`
/// (wiring/connection.ts), and asks the owner first (choice.ts). The launch token is good once, so it is traded for the bridge
/// run's session token at once, and every channel after (a redial too) offers
/// that.
///
/// No React Native here: the Node walk (scripts/runner-walk.mjs) runs this
/// same code against a real runner.

import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { connectRunner, type LinkCalls, type Presence, type Space, type Status } from './link'
import type { Devices } from './devices'
import type { RemoteHost } from './remote'
import { localWire, type WireAt, type Wires } from './wire'

/// The runner side of the core's provider (core/CoreProvider.tsx's `RunnerHost`).
export interface Host {
  at: WireAt | null
  readonly wires: Wires
  readonly events: Set<(link: number, json: string) => void>
  /// What the page may ask for while it is on a runner somewhere else (remote.ts).
  remote: RemoteHost | null
}

export type SourceStatus = Status | { state: 'signing-in' } | { state: 'refused'; why: string }

export interface RunnerSource {
  readonly transport: PushTransport
  /// The launch address, or a remote runner's name.
  readonly address: string
  readonly status: SourceStatus
  /// The workspace on show, as the connection keeps it (link.ts): a runner lost for a moment leaves its Board up.
  readonly workspace: string | null
  /// The runner's workspaces, and another of them put on show (link.ts).
  readonly workspaces: readonly Space[]
  show(workspace: string): void
  /// Whether the runner has `workspace`, which it is asked if it hasn't named it (link.ts).
  name(workspace: string, once?: boolean): Promise<boolean>
  /// The session a ticket's embedded pages ask (pages.ts), null while there is none.
  readonly link: number | null
  onStatus(listener: () => void): () => void
  /// Try a connection that waits for the person (`stopped`), now that they asked.
  again?(): void
  /// Renew this phone's key for the runner, now that the person asked (remote.ts). Rejects with the word for why it couldn't.
  renew?(): Promise<void>
  /// Signing out: the runner lets go of this phone's key for it (remote.ts). Never rejects.
  leave?(): Promise<void>
  /// Who can reach the account's runner, and ending that (devices.ts).
  readonly devices?: Devices
  dispose(): void
}

export interface SourceDeps {
  core: LinkCalls
  host: Host
  fetch: Parameters<typeof localWire>[1]
  after(run: () => void, ms: number): () => void
  presence?: Presence
  log?(what: string, detail: object): void
}

const NONE: readonly Space[] = []

/// Glacier's push link to the runner at `address`, starting now. An address is one run of `farcooler web`, so its
/// workspace is kept only while this is.
export function runnerSource(address: string, deps: SourceDeps): RunnerSource {
  const transport = new PushTransport({ after: deps.after })
  const listeners = new Set<() => void>()
  let status: SourceStatus = { state: 'signing-in' }
  const set = (next: SourceStatus): void => {
    status = next
    for (const listener of [...listeners]) listener()
  }
  let connection: ReturnType<typeof connectRunner> | null = null
  let over = false
  const hear = (link: number, json: string): void => connection?.hear(link, json)
  deps.host.events.add(hear)

  void localWire(address, deps.fetch).then(at => {
    if (over) return
    deps.host.at = at
    connection = connectRunner({ core: deps.core, connect: link => transport.connect(link), after: deps.after, presence: deps.presence, log: deps.log })
    set(connection.status)
    connection.onStatus(() => set(connection!.status))
  }, e => {
    deps.log?.('runner: sign-in', { ok: false, text: String((e as Error).message ?? e) })
    set({ state: 'refused', why: String((e as Error).message ?? e) })
  })

  return {
    transport,
    address,
    get status() { return status },
    get workspace() { return connection?.workspace ?? null },
    get workspaces() { return connection?.workspaces ?? NONE },
    show: workspace => connection?.show(workspace),
    name: async (workspace, once) => { if (!connection) throw new Error('closed'); return await connection.name(workspace, once) },
    get link() { return connection?.link ?? null },
    onStatus(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      over = true
      connection?.dispose()
      deps.host.events.delete(hear)
      deps.host.wires.closeAll()
      deps.host.at = null
    },
  }
}

/// The address in an app link (`farcooler-spike://runner?at=…`), or null. On
/// the web (react-native-web, scripts/nav-walk.mjs) the link is the page's
/// own address, with the screen as its path: `http://…/needs?at=…`.
export function addressOf(url: string | null): string | null {
  if (!url) return null
  const m = /^[a-z-]+:\/\/(?:runner|[^/?#]+\/[a-z-]*)\?at=([^&#]+)/.exec(url)
  if (!m) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}
