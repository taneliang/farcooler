/// A runner telling its owner that it let in a new key (ov-1948, the ov-1927
/// security review's S-1).
///
/// Whoever deploys the web page can have it ask the passkey for a key of its
/// own choosing. The runner now asks the person to verify each time, but a
/// page words that prompt as it likes. What makes the key visible is this:
/// every new device line and every browser session key on a runner is pushed
/// to the owner's phones, as `directory/notices.ts` already pushes each new
/// device on the account.
///
///     POST /v1/notify/key
///     authorization: Bearer <the runner's daemon token>
///     { "kind": "device" | "session_key",
///       "event": "<this notice's id: [A-Za-z0-9:._-], 1-128 chars>",
///       "label": "<the device's label, as its line says>",
///       "runner": "<optional: Host.runner_id, [A-Za-z0-9-], 1-64 chars>" }
///
///     200 {"ok":true}
///     400 {"error":"kind" | "event" | "body"}
///     401 {"error":"unauthorized"}
///     500 {"error":"relay misconfigured", ...}  as `/v1/notify`
///
/// - **To the account that paired the runner**, every install on it, whatever
///   its notification settings: only the owner can tell their key from one a
///   page added. The token names no other account, so it can reach no other.
/// - **The words are the relay's.** The label goes through `shownLabel`, as a
///   device notice's does, and the runner's name is the relay's own record.
///   Nothing else of the request is shown.
/// - **No throttle of its own.** A stolen daemon token can already put any
///   words on the owner's phone through `/v1/notify` (relay I-1); this route
///   gives it fixed ones. The runner sends one per device and kind a minute
///   (`push::key_notice`).
/// - `runner` is forwarded, never shown: what a tap opens, as `/v1/notify`.

import { json, requireDaemon, type Env } from './index'
import { withoutUnshown } from './directory/common'
import { shownLabel, tellAccount } from './directory/notices'
import { readLimited } from './heartbeat-body'
import { topicMismatch } from './push'

/// The largest body the route reads: three short strings.
export const KEY_NOTICE_BODY_MAX = 4 * 1024

const KINDS = ['device', 'session_key'] as const
type Kind = (typeof KINDS)[number]
const EVENT = /^[A-Za-z0-9:._-]{1,128}$/
const RUNNER_ID = /^[A-Za-z0-9-]{1,64}$/

/// The words for a new key of `kind`, labelled `label`, on the runner named
/// `runner`.
export function keyNotice(kind: Kind, label: string, runner: string): { title: string; subtitle: string } {
  const plain = withoutUnshown(runner).replace(/\s+/g, ' ').trim()
  const where = [...plain].slice(0, 40).join('').trim() || 'a runner'
  const name = shownLabel(label)
  switch (kind) {
    case 'device':
      return {
        title: `A device was added to ${where}`,
        subtitle: `If “${name}” isn’t yours, remove it from Devices in Far Cooler.`,
      }
    case 'session_key':
      return {
        title: `A browser can now connect to ${where} without a passkey`,
        subtitle: `“${name}” keeps a key for 7 days. If that wasn’t you, remove it from Devices in Far Cooler.`,
      }
  }
}

export async function notifyKey(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  const text = await readLimited(request, KEY_NOTICE_BODY_MAX)
  if (text === null) return json({ error: 'body' }, 400)
  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json({ error: 'body' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return json({ error: 'body' }, 400)
  }
  if (typeof body.kind !== 'string' || !(KINDS as readonly string[]).includes(body.kind)) return json({ error: 'kind' }, 400)
  const kind = body.kind as Kind
  if (typeof body.event !== 'string' || !EVENT.test(body.event)) return json({ error: 'event' }, 400)
  const label = typeof body.label === 'string' ? body.label.slice(0, 256) : ''
  const phoneRunner = typeof body.runner === 'string' && RUNNER_ID.test(body.runner) ? body.runner.toLowerCase() : undefined

  const misconfigured = topicMismatch(env)
  if (misconfigured) {
    console.error(`relay misconfigured: ${misconfigured}`)
    return json({ error: 'relay misconfigured', detail: misconfigured }, 500)
  }

  // The runner's name as the owner registered it, or the pairing's label for
  // a token paired the old way.
  const runner = await env.DB.prepare(`SELECT name FROM runners WHERE daemon_id = ? ORDER BY created_at, id LIMIT 1`)
    .bind(daemon.id)
    .first<{ name: string }>()
  const words = keyNotice(kind, label, runner?.name ?? daemon.label ?? '')
  const sending = tellAccount(env, daemon.account_id, words, { kind: 'device', runner: phoneRunner })
  if (ctx) ctx.waitUntil(sending)
  else await sending
  return json({ ok: true })
}
