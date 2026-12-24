/// Sends what the phone kept (log.ts) to the runner in use, over its own
/// connection (ov-2103): the session the hidden page holds, and nothing else.
/// App.tsx starts it for a runner the owner's passkey pinned, never for one a
/// link opened. The core asks that runner whose this phone is first, and sends
/// nothing unless it is the runner's owner's
/// (crates/client/src/session/crash_report.rs).
///
/// Everything waiting goes when a connection opens. While it stays open a new
/// one goes at once; one the runner has had already waits for the next
/// connection, so an error in a loop isn't a call each time round.
///
/// Only type imports and log.ts: the Node tests run it.

import type { SourceStatus } from '../runner/source'
import { type FaultLog, type Item, MAX_TIMES } from './log'

export interface SendDeps {
  core: { call(call: 'linkCrash', arg: string): Promise<string> }
  source: { readonly status: SourceStatus; readonly link: number | null; onStatus(listener: () => void): () => void }
}

/// A runner's ticket key, and nothing else it might answer.
const TICKET = /^[a-z][a-z0-9]{0,15}-\d{1,9}$/i

/// Returns what stops it.
export function sendFaults(log: FaultLog, { core, source }: SendDeps): () => void {
  /// The connection everything waiting has gone to, and the one that would take no more.
  let flushed = -1
  let ended = -1
  let busy = false
  let over = false

  const next = (link: number): Item | undefined => log.waiting.find(item => item.sent === 0 || flushed !== link)

  const run = async (): Promise<void> => {
    const { link } = source
    if (busy || over || link === null || link === ended || source.status.state !== 'live') return
    busy = true
    try {
      for (let item = next(link); item && !over && source.link === link; item = next(link)) {
        const { report, times, sent } = item
        try {
          const got = JSON.parse(await core.call('linkCrash', JSON.stringify({ link, report: { ...report, times: Math.min(times - sent, MAX_TIMES) } }))) as { task?: unknown }
          log.sent(report, times, typeof got.task === 'string' && TICKET.test(got.task) ? got.task : '')
        } catch (e) {
          // Refused for what it is, by the runner or by the core, which it always will be. Anything else is the
          // connection's, a runner too old, or someone else's runner: kept for another.
          const { message, code } = e as Error & { code?: string }
          if (code !== 'invalid-argument' && message !== 'protocol') {
            ended = link
            break
          }
          log.refuse(report)
        }
      }
      if (ended !== link && source.link === link) flushed = link
    } finally {
      busy = false
    }
    // Another connection may have opened meanwhile.
    if (source.link !== link) void run()
  }

  const stops = [source.onStatus(() => void run()), log.onChange(() => void run())]
  void run()
  return () => {
    over = true
    for (const stop of stops) stop()
  }
}
