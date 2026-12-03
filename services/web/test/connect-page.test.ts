// Connect a Runner (ov-1612): the calls behind /connect, and what the page
// asks Rust to say (the words themselves are crates/client `enroll_view`'s,
// tested there).

import { describe, expect, it } from 'vitest'

import { confirmCode, lookCode, origin, typedCode } from '../src/client/connect'

const answering = (route: string, status: number, body: unknown) => async (asked: string, sent: unknown) => {
  expect(asked).toBe(route)
  expect(sent).toEqual({ code: 'WDJB-MJHT' })
  return { status, body }
}

describe('Connect a Runner', () => {
  it('takes a code typed any way, and sends nothing that can’t be one', () => {
    for (const typed of ['WDJB-MJHT', 'wdjb-mjht', 'WDJBMJHT', ' wdjb mjht ']) expect(typedCode(typed)).toBe('WDJB-MJHT')
    for (const typed of ['', 'WDJB-MJH', 'WDJB-MJHA', 'WDJB-MJHT-X', '12345678']) expect(typedCode(typed)).toBeNull()
  })

  it('asks Rust to say when and where the runner asked', async () => {
    const answer = await lookCode(answering('connect/look', 200, { name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 0, here: 'DE' }), 'WDJB-MJHT')
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(origin(answer.looked, 60_000)).toEqual({
      say: { say: 'connect_origin', created_at: 0, now: 60_000, place: 'Berlin, DE', here: 'DE', country: 'DE', warn: false },
      warn: false,
    })
  })

  it('warns when the runner asked from another country, and only then', () => {
    const abroad = origin({ name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 0, here: 'SG' }, 120_000)
    expect(abroad.warn).toBe(true)
    expect(abroad.say).toMatchObject({ say: 'connect_origin', warn: true, here: 'SG', country: 'DE' })
    // Not knowing either country is no warning.
    expect(origin({ name: 'studio', place: null, country: null, createdAt: 0, here: 'SG' }, 0).warn).toBe(false)
  })

  it('tells a wrong code, too many tries and no relay apart', async () => {
    expect(await lookCode(answering('connect/look', 404, { error: 'not found' }), 'WDJB-MJHT')).toEqual({ ok: false, why: 'wrong' })
    expect(await lookCode(answering('connect/look', 429, { error: 'limited' }), 'WDJB-MJHT')).toEqual({ ok: false, why: 'limited' })
    expect(await lookCode(async () => { throw new Error('offline') }, 'WDJB-MJHT')).toEqual({ ok: false, why: 'offline' })
    expect(await confirmCode(answering('connect/confirm', 200, { ok: true }), 'WDJB-MJHT')).toEqual({ ok: true })
    expect(await confirmCode(answering('connect/confirm', 404, {}), 'WDJB-MJHT')).toEqual({ ok: false, why: 'wrong' })
  })
})
