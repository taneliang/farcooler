// What the page keeps of a passkey prompt the browser refused (ov-1903,
// src/client/passkey-errors.ts): the exception itself, for the failure's
// Details and the runner's log, where it used to keep only `declined`.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { assertWith, type Passkey, verifyWith } from '../src/client/device'
import { endWord, onPasskeyDetails, passkeyDetails, withPasskeyDetail } from '../src/client/passkey-errors'

const passkey: Passkey = { id: new Uint8Array([1, 2, 3]), spki: new Uint8Array() }
const answer = { rawId: new Uint8Array([1, 2, 3]).buffer, response: { authenticatorData: new ArrayBuffer(37), clientDataJSON: new ArrayBuffer(2), signature: new ArrayBuffer(2) } }

function browser(get: () => Promise<unknown>, isActive = true) {
  vi.stubGlobal('navigator', { credentials: { get }, userActivation: { isActive } })
}
const sign = () => assertWith(passkey, 'app.example', new Uint8Array(1))

afterEach(async () => {
  browser(async () => answer)
  await sign()
  vi.unstubAllGlobals()
})

describe('a refused passkey prompt', () => {
  it('keeps the exception’s name and message, and still reads as declined', async () => {
    const said: string[] = []
    onPasskeyDetails(details => said.push(details))
    browser(() => Promise.reject(new DOMException('This request has been cancelled by the user.', 'NotAllowedError')))
    await expect(sign()).rejects.toThrow('declined')
    expect(passkeyDetails()).toContain('NotAllowedError: This request has been cancelled by the user. [0.0 s, uv discouraged, PRF, after a tap]')
    expect(said.at(-1)).toBe(passkeyDetails())
    expect(endWord()).toBe('passkey-NotAllowedError')
    expect(withPasskeyDetail('passkey_declined', 'It didn’t work.')).toContain('It didn’t work. NotAllowedError')
    expect(withPasskeyDetail('no_path', 'No path.')).toBe('No path.')
  })

  it('says so when the browser gave no message, as iOS does for a cancelled sheet', async () => {
    browser(() => Promise.reject(new DOMException('', 'NotAllowedError')), false)
    await expect(sign()).rejects.toThrow('declined')
    expect(passkeyDetails()).toMatch(/^NotAllowedError: \(no message\) \[0\.0 s, uv discouraged.*, with no recent tap\]$/)
  })

  it('keeps each one, of any kind of prompt, until a passkey answers', async () => {
    browser(() => Promise.reject(new DOMException('a', 'SecurityError')))
    await expect(sign()).rejects.toThrow('failed')
    browser(() => Promise.reject(new DOMException('b', 'DataError')))
    await expect(verifyWith(passkey, 'app.example', new Uint8Array(1))).rejects.toThrow('failed')
    expect(passkeyDetails().split('\n')).toHaveLength(2)
    // The runner's log takes known names alone.
    expect(endWord()).toBe('passkey-other')
    browser(async () => answer)
    await sign()
    expect(passkeyDetails()).toBe('')
    expect(endWord()).toBeUndefined()
  })
})
