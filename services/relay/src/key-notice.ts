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
/// - **The words are the relay's**, and the runner's name is its own record. An
///   older runner also sends the device's label, which is not read (ov-2105):
///   Devices shows it.
/// - **No throttle of its own.** A stolen daemon token gets only fixed
///   words out of it, as out of `/v1/notify`. The runner sends one per device and kind a minute
///   (`push::key_notice`).
/// - `runner` is forwarded, never shown: what a tap opens, as `/v1/notify`.

import { json, requireDaemon, type Env } from './index'
import { withoutUnshown } from './directory/common'
import { tellAccount } from './directory/notices'
import { readLimited } from './heartbeat-body'
import { topicMismatch } from './push'

/// The largest body the route reads: a few short strings.
export const KEY_NOTICE_BODY_MAX = 4 * 1024

const KINDS = ['device', 'session_key'] as const
type Kind = (typeof KINDS)[number]
const EVENT = /^[A-Za-z0-9:._-]{1,128}$/
const RUNNER_ID = /^[A-Za-z0-9-]{1,64}$/

/// The words for a new key of `kind` on the runner named `runner`.
export function keyNotice(kind: Kind, runner: string): { title: string; subtitle: string } {
  const plain = withoutUnshown(runner).replace(/\s+/g, ' ').trim()
  const where = [...plain].slice(0, 40).join('').trim() || 'a runner'
  switch (kind) {
    case 'device':
      return {
        title: `A device was added to ${where}`,
        subtitle: 'If you didn’t add it, remove it from Devices in Far Cooler.',
      }
    case 'session_key':
      return {
        title: `A browser can now connect to ${where} without a passkey`,
        subtitle: 'It keeps a key for 7 days. If that wasn’t you, remove it from Devices in Far Cooler.',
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
  const words = keyNotice(kind, runner?.name ?? daemon.label ?? '')
  const sending = tellAccount(env, daemon.account_id, words, { kind: 'device', runner: phoneRunner })
  if (ctx) ctx.waitUntil(sending)
  else await sending
  return json({ ok: true })
}
