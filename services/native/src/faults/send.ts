/// Sends what the phone kept (log.ts) to the runner in use, over its own
/// connection (ov-2103): the session the hidden page holds, and nothing else.
/// wiring/faults.ts starts it for a runner the owner's passkey pinned, never for one a
/// link opened. The core asks that runner whose this phone is first, and sends
/// nothing unless it is the runner's owner's
/// (crates/client/src/session/crash_report.rs).
///
/// Everything waiting goes when a connection opens. While it stays open a new
/// one goes at once; one the runner has had already waits for the next
/// connection, so an error in a loop isn't a call each time round, not even one
/// that happens again during its own call.
///
/// An answer can be lost after the runner counted the report. So a send keeps its
/// id until it is answered (log.ts `begin`), and the runner counts an id once.
///
/// No React Native imports: the Node tests run it.

import type { SourceStatus } from '../runner/source'
import { type FaultLog, type Item, keyOf } from './log'

export interface SendDeps {
  core: { call(call: 'linkCrash', arg: string): Promise<string> }
  source: { readonly status: SourceStatus; readonly link: number | null; onStatus(listener: () => void): () => void }
}

/// A runner's ticket key, and nothing else it might answer.
const TICKET = /^[a-z][a-z0-9]{0,15}-\d{1,9}$/i

/// Returns what stops it.
export function sendFaults(log: FaultLog, { core, source }: SendDeps): () => void {
  /// The connection in use, what was waiting when it opened, and what it has been told of; and the one that would take no more.
  let opened = -1
  let due = new Set<string>()
  let told = new Set<string>()
  let ended = -1
  let busy = false
  let over = false

  const next = (): Item | undefined => log.waiting.find(item => {
    const key = keyOf(item.report)
    return !told.has(key) && (item.sent === 0 || due.has(key))
  })

  const run = async (): Promise<void> => {
    const { link } = source
    if (busy || over || link === null || link === ended || source.status.state !== 'live') return
    busy = true
    if (link !== opened) {
      opened = link
      due = new Set(log.waiting.map(item => keyOf(item.report)))
      told = new Set()
    }
    try {
      for (let item = next(); item && !over && source.link === link; item = next()) {
        const { report, send: unanswered } = item
        try {
          const send = log.begin(item)
          const got = JSON.parse(await core.call('linkCrash', JSON.stringify({ link, report: { ...report, times: send.times, send_id: send.id } }))) as { task?: unknown }
          // A send left from another connection says nothing of what is new since, which goes next.
          if (!unanswered) told.add(keyOf(report))
          log.sent(report, send, typeof got.task === 'string' && TICKET.test(got.task) ? got.task : '')
        } catch (e) {
          // Refused for what it is, by the runner or by the core before it (crash_report.rs `payload_of`), which it
          // always will be. Anything else may pass: a lost or slow answer, one that can't be read, a runner too old
          // or someone else's. Kept for another connection.
          if ((e as { code?: string }).code !== 'invalid-argument') {
            ended = link
            break
          }
          log.refuse(report)
        }
      }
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
