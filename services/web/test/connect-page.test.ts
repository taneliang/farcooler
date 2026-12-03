// Connect a Runner (ov-1612): the words and the calls behind /connect.

import { describe, expect, it } from 'vitest'

import { addBrowserWords, confirmCode, doesWords, lookCode, originWords, refusedWords, typedCode } from '../src/client/connect'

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

  it('names the runner, where it asked from and when', async () => {
    const answer = await lookCode(answering('connect/look', 200, { name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 0, here: 'DE' }), 'WDJB-MJHT')
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(originWords(answer.looked, 60_000)).toEqual({ text: 'Requested 1 minute ago from Berlin, DE.', warn: false })
    expect(originWords(answer.looked, 10_000).text).toBe('Requested just now from Berlin, DE.')
  })

  it('warns, plainly, when the runner asked from another country', () => {
    const origin = originWords({ name: 'studio', place: 'Berlin, DE', country: 'DE', createdAt: 0, here: 'SG' }, 120_000)
    expect(origin.warn).toBe(true)
    expect(origin.text).toBe('Requested 2 minutes ago from Berlin, DE. You’re in SG, not DE. If you didn’t run the command on a computer there yourself, don’t connect it.')
    // Not knowing either country is no warning.
    expect(originWords({ name: 'studio', place: null, country: null, createdAt: 0, here: 'SG' }, 0).warn).toBe(false)
  })

  it('says what connecting lets the runner do, before the button', () => {
    expect(doesWords('studio')).toBe(
      'studio will be able to send notifications to your phone and this browser, and will show in your runners. Only connect a runner you started connecting yourself, in the last few minutes.',
    )
  })

  it('tells a wrong code, too many tries and no relay apart', async () => {
    expect(await lookCode(answering('connect/look', 404, { error: 'not found' }), 'WDJB-MJHT')).toEqual({ ok: false, why: 'wrong' })
    expect(await lookCode(answering('connect/look', 429, { error: 'limited' }), 'WDJB-MJHT')).toEqual({ ok: false, why: 'limited' })
    expect(await lookCode(async () => { throw new Error('offline') }, 'WDJB-MJHT')).toEqual({ ok: false, why: 'offline' })
    expect(await confirmCode(answering('connect/confirm', 200, { ok: true }), 'WDJB-MJHT')).toEqual({ ok: true })
    expect(await confirmCode(answering('connect/confirm', 404, {}), 'WDJB-MJHT')).toEqual({ ok: false, why: 'wrong' })
    expect(refusedWords('wrong', 'farcooler-canary')).toBe('That code didn’t work. It may have expired or been used. Run `farcooler-canary runner connect` again for a new one.')
  })

  it('says how to add this browser, and why it is a step of its own', () => {
    const words = addBrowserWords('studio')
    expect(words).toContain('doesn’t let any browser in')
    expect(words).toContain('Only a command run on the runner itself can')
    expect(words).toContain('select Add This Browser and run the command it shows on the runner')
    // A long name is said once.
    expect(words.split('studio').length).toBe(2)
  })
})
