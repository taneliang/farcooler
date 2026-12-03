/// A passkey's signed statements of each runner's host key (ov-1597,
/// reports/ov-1589.md §3).
///
/// When a browser keeps a runner from an enrollment whose codes the person
/// compared, its passkey signs a statement of that runner's id, label, login
/// user and host key (services/web `src/client/pins.ts`). This relay keeps it,
/// so a second browser holding the same synced passkey, whose provider doesn't
/// sync PRF and so can't open the sealed copy (web-vault.ts), still gets the
/// runners and their pins back with one touch.
///
/// This relay is not trusted for those pins. The page proves the passkey's
/// public key with a fresh signature over a challenge of its own, and uses a
/// statement only if that key signed it, for this account and that passkey.
/// So the relay can withhold a statement, which costs an enrollment, or hand
/// back an older one; it can't forge or swap a pin. The statements are in the
/// clear: they need integrity, not secrecy.
///
/// Two routes, for the signed-in account only:
///
/// - `GET /v1/web/pins` answers `{pins: [{id, credential, statement,
///   authenticatorData, clientDataJSON, signature}]}`, newest first.
/// - `POST /v1/web/pins/save {credential, statement, authenticatorData,
///   clientDataJSON, signature, replaces}` keeps one statement, after deleting
///   the account's statements named in `replaces` under the same credential
///   (those the new one covers, or that don't verify). At most `PINS_MAX` per
///   account; past that, 409 `full`, and nothing is dropped to make room, as
///   for the sealed copies (web-vault.ts).
///
/// This adds no way to enroll: a statement only repeats what a browser kept
/// from a compared code, and a runner admits only the lines its own CLI or a
/// phone wrote.

import { readLimited } from './heartbeat-body'
import { json, type Env } from './index'
import { requireAccount } from './session'
import { CREDENTIAL_MAX } from './web-vault'

export const PINS_PATH = '/v1/web/pins'
export const PINS_SAVE_PATH = '/v1/web/pins/save'

/// The longest statement: a runner's pin is about 200 characters, so 16 KB
/// holds some 80 runners.
export const STATEMENT_MAX = 16_384

/// The assertion's parts, as base64url. Authenticator data is 37 bytes plus
/// any extensions; client data is a short JSON object; an ES256 signature is
/// at most 72 bytes.
export const AUTH_DATA_MAX = 1024
export const CLIENT_DATA_MAX = 2048
export const SIGNATURE_MAX = 128

/// How many statements one account keeps. A browser's statement covers every
/// runner it holds and replaces its earlier ones, so this is about one per
/// passkey and browser.
export const PINS_MAX = 16

const PIN_VERSION = 'farcooler-pin-v1'
const BASE64URL = /^[A-Za-z0-9_-]+$/
const NO_STORE = { 'cache-control': 'no-store' }

/// The route, or `null` for another path, so `fetch` goes on.
export async function webPins(request: Request, env: Env, pathname: string): Promise<Response | null> {
  if (pathname === PINS_SAVE_PATH) return request.method === 'POST' ? await savePin(request, env) : json({ error: 'method' }, 405)
  if (pathname !== PINS_PATH) return null
  return request.method === 'GET' ? await readPins(request, env) : json({ error: 'method' }, 405)
}

async function readPins(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account
  const rows = await env.DB.prepare(
    `SELECT id, credential, statement, authenticator_data, client_data, signature FROM web_pins WHERE account_id = ? ORDER BY created_at DESC`,
  )
    .bind(account)
    .all<{ id: string; credential: string; statement: string; authenticator_data: string; client_data: string; signature: string }>()
  const pins = rows.results.map(row => ({
    id: row.id,
    credential: row.credential,
    statement: row.statement,
    authenticatorData: row.authenticator_data,
    clientDataJSON: row.client_data,
    signature: row.signature,
  }))
  return json({ pins }, 200, NO_STORE)
}

async function savePin(request: Request, env: Env): Promise<Response> {
  const account = await requireAccount(request, env, env.CEREMONY_REPLY_LIMIT)
  if (account instanceof Response) return account

  const text = await readLimited(request, 2 * STATEMENT_MAX + CREDENTIAL_MAX + AUTH_DATA_MAX + CLIENT_DATA_MAX + SIGNATURE_MAX + PINS_MAX * 64 + 512)
  if (text === null) return json({ error: 'too large' }, 413)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json({ error: 'body' }, 400)
  }
  const { credential, statement, authenticatorData, clientDataJSON, signature, replaces } = (body ?? {}) as Record<string, unknown>
  const b64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && BASE64URL.test(v)
  if (!b64(credential, CREDENTIAL_MAX)) return json({ error: 'credential' }, 400)
  if (typeof statement !== 'string') return json({ error: 'statement' }, 400)
  if (statement.length > STATEMENT_MAX) return json({ error: 'too large' }, 413)
  if (!b64(authenticatorData, AUTH_DATA_MAX) || !b64(clientDataJSON, CLIENT_DATA_MAX) || !b64(signature, SIGNATURE_MAX)) return json({ error: 'assertion' }, 400)
  const replaced = replaces === undefined ? [] : replaces
  if (!Array.isArray(replaced) || replaced.length > PINS_MAX || !replaced.every(id => b64(id, 64))) return json({ error: 'replaces' }, 400)

  // Only the page can check the signature. This only refuses what can't be a
  // statement for this passkey, so a page with a bug doesn't fill the account.
  let parsed: { v?: unknown; credential?: unknown; runners?: unknown }
  try {
    parsed = JSON.parse(statement)
  } catch {
    return json({ error: 'statement' }, 400)
  }
  if (parsed?.v !== PIN_VERSION || parsed.credential !== credential || !Array.isArray(parsed.runners)) return json({ error: 'statement' }, 400)

  const id = await digest(statement)
  const deletes = replaced.map(old =>
    env.DB.prepare(`DELETE FROM web_pins WHERE account_id = ? AND credential = ? AND id = ?`).bind(account, credential, old as string),
  )
  // A statement already kept is kept again; a new one only while the account
  // keeps fewer than PINS_MAX.
  const insert = env.DB.prepare(
    `INSERT INTO web_pins (account_id, id, credential, statement, authenticator_data, client_data, signature, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE EXISTS (SELECT 1 FROM web_pins WHERE account_id = ?1 AND id = ?2)
        OR (SELECT COUNT(*) FROM web_pins WHERE account_id = ?1) < ?9
     ON CONFLICT (account_id, id) DO NOTHING`,
  ).bind(account, id, credential, statement, authenticatorData, clientDataJSON, signature, Date.now(), PINS_MAX)
  const results = await env.DB.batch([...deletes, insert])
  if (!results[results.length - 1].meta.changes) {
    const held = await env.DB.prepare(`SELECT 1 FROM web_pins WHERE account_id = ? AND id = ?`).bind(account, id).first()
    if (!held) return json({ error: 'full' }, 409)
  }
  return json({ ok: true, id })
}

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
