// What a relay test needs to tell today's apps something: a browser's and an
// iPhone's subscription, and a relay with a Web Push key of its own.

import { env } from 'cloudflare:test'

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const vapid = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair

export const withWebPush = {
  ...env,
  WEB_PUSH_PUBLIC_KEY: base64Url(new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey) as ArrayBuffer)),
  WEB_PUSH_PRIVATE_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)),
}

/// `account`'s iPhone, reached at `token` and holding `keys`.
export async function iphone(account: string, token: string, keys: string[] = []): Promise<void> {
  await env.DB.prepare(`INSERT INTO app_push (token, account_id, environment, keys, updated_at) VALUES (?, ?, 'production', ?, ?)`)
    .bind(token, account, JSON.stringify(keys), Date.now()).run()
}

export const endpointOf = (name: string) => `https://updates.push.services.mozilla.com/wpush/v2/${name}`

/// `account`'s browser `name`.
export async function browser(account: string, name: string): Promise<void> {
  await env.DB.prepare('INSERT INTO web_push (endpoint, account_id) VALUES (?, ?)').bind(endpointOf(name), account).run()
}

/// The retired app's install of `account`'s, which nothing may be sent to.
export async function retired(account: string, token: string, platform = 'apns'): Promise<void> {
  await env.DB.prepare(`INSERT INTO devices (id, account_id, platform, push_token, label, updated_at) VALUES (?, ?, ?, ?, 'Phone', ?)`)
    .bind(crypto.randomUUID(), account, platform, token, Date.now()).run()
}
