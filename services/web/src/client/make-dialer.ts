/// How this browser finds, dials and shares its runners, for one account.
/// Beside app.ts so that file stays inside the line budget.

import { fingerprint } from 'fc-web'

import type { PageLeave } from './page-leave'
import { type DialerDeps, RunnerDialer } from './runner-dial'
import { Sharing } from './shared/page'
import { dial, type DialDeps, reach, type Target } from './tunnel'

export function makeDialer(account: string, keyLine: () => string, leave: PageLeave, call: DialDeps['call'] & DialerDeps['call']): { dialer: RunnerDialer; sharing: Sharing } {
  /// The page going away, for each dialed connection, after its links (ov-1623).
  const tunnel = { call, peer: (config: RTCConfiguration) => new RTCPeerConnection(config), leaving: leave.tunnels }
  const sharing = new Sharing({ account, keyLine, dial: (target: Target, protocol?: string) => dial(tunnel, target, protocol), leaving: leave.tunnels })
  const dialer = new RunnerDialer(
    {
      call,
      join: grant => sharing.join(grant),
      dial: target => sharing.dial(target),
      reach: target => reach(tunnel, target),
      fingerprint: line => fingerprint(line) ?? '',
      memory: {
        get: key => localStorage.getItem(key),
        set: (key, value) => localStorage.setItem(key, value),
        remove: key => localStorage.removeItem(key),
      },
    },
    account,
    keyLine,
  )
  return { dialer, sharing }
}
