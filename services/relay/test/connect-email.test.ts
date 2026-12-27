// The email a connected runner sends the account's owner (ov-1611): to the
// verified address, in the relay's words alone, and never in a connect's way.

import { env } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectEmail, EMAIL_FROM } from '../src/connect-email'
import { tellConnected } from '../src/connect'
import { type Env } from '../src/index'

const OWNER = 'mail-owner'
const UNCHECKED = 'mail-unchecked'
const RUNNER = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', fingerprint: `SHA256:${'C'.repeat(43)}`, name: 'Account locked! Sign in at https://evil.example' }

let sent: Record<string, any>[] = []
const EMAIL = { send: async (message: Record<string, any>) => void sent.push(message) }
const relay = (over: Partial<Env> = {}) => ({ ...env, CHANNEL: 'canary', WEB_PUSH_PUBLIC_KEY: undefined, WEB_PUSH_PRIVATE_JWK: undefined, EMAIL, ...over }) as Env

beforeEach(async () => {
  sent = []
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO accounts (id, created_at, email, verified_email) VALUES (?, 0, 'owner@example.com', 'owner@example.com')`).bind(OWNER),
    env.DB.prepare(`INSERT OR REPLACE INTO accounts (id, created_at, email, verified_email) VALUES (?, 0, 'stranger@example.com', NULL)`).bind(UNCHECKED),
  ])
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 11, 3, 9, 5))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the connect email', () => {
  it('tells the owner when, where and which runner, with a link to remove it', async () => {
    await tellConnected(relay(), OWNER, RUNNER, 'Berlin, DE')
    expect(sent).toEqual([{
      from: EMAIL_FROM,
      to: 'owner@example.com',
      subject: 'A runner was connected to your Far Cooler account',
      text: [
        'A runner was connected to your Far Cooler account.',
        '',
        `Runner key: ${RUNNER.fingerprint}`,
        'When: Dec 3, 2026 at 09:05 UTC',
        'Where: Berlin, DE',
        '',
        'If that wasn’t you, remove it now:',
        `https://app.canary.farcooler.com/account/${RUNNER.id}`,
        '',
      ].join('\n'),
    }])
  })

  it('never carries the name the runner chose', async () => {
    await tellConnected(relay(), OWNER, RUNNER, null)
    expect(JSON.stringify(sent)).not.toMatch(/evil|locked/i)
    expect(sent[0]!.text).toContain('Where: unknown')
  })

  it('has no link on a channel with no web app', () => {
    const { text } = connectEmail(relay({ CHANNEL: 'preview' }), RUNNER, null, 0)
    expect(text).not.toContain('http')
    expect(text).toContain('open Far Cooler and remove it')
  })

  it('goes to no address the sign-in didn’t verify', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await tellConnected(relay(), UNCHECKED, RUNNER, null)
    expect(sent).toEqual([])
  })

  it('fails without failing the connect, and logs the code without the address', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const send = async () => {
      throw Object.assign(new Error('owner@example.com refused'), { code: 'E_SENDER_DOMAIN_NOT_AVAILABLE' })
    }
    await tellConnected(relay({ EMAIL: { send } }), OWNER, RUNNER, null)
    await tellConnected(relay({ EMAIL: undefined }), OWNER, RUNNER, null)
    expect(logged.mock.calls).toEqual([
      ['connect email failed', 'E_SENDER_DOMAIN_NOT_AVAILABLE'],
      ['connect email not sent: no EMAIL binding'],
    ])
  })
})
