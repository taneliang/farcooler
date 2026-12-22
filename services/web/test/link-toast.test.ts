// The front connection's toast (src/client/front-link.ts): a passkey the
// browser refused is said with what the browser said (ov-1903), as the banner
// it replaced did. And a read that fails over and over is said once
// (src/client/notices.ts `saidOnce`).

import { afterEach, describe, expect, it, vi } from 'vitest'

// The core's words for the connection are the core's tests' to check.
vi.mock('fc-web', () => ({
  runnerHealth: (_: string, view: string) => JSON.stringify({ state: 'Disconnected', title: 'Reconnect to studio', detail: 'Your passkey is needed.', action: JSON.parse(view).kind === 'up' ? null : 'Reconnect' }),
}))

const { FrontLink } = await import('../src/client/front-link')
const { noting } = await import('../src/client/passkey-errors')
const { Notices, saidOnce } = await import('../src/client/notices')
const { shell } = await import('../src/client/shell/store')

const refuse = (message: string) => noting('uv discouraged, PRF', () => Promise.reject(new DOMException(message, 'NotAllowedError'))).catch(() => {})
const front = () => new FrontLink({ screenUp: () => true, showWork: () => {}, reconnect: () => {} })
const toast = () => shell.notices.read().get('link')

afterEach(async () => {
  await noting('', async () => {})
  shell.notices.clear('link')
})

describe('the connection’s toast after a refused passkey', () => {
  it.each([
    ['a Reconnect that failed', { kind: 'failed', word: 'passkey_declined' }],
    ['a page that stopped at the passkey by itself', { kind: 'reconnecting', tunnel: 'ready', stuck: { why: 'passkey' } }],
  ] as const)('says what the browser said, for %s', async (_, view) => {
    const link = front()
    await refuse('The user cancelled.')
    link.show(view, 'studio')
    expect(toast()?.title).toMatch(/^Reconnect to studio\. .+ NotAllowedError: The user cancelled\. \[0\.0 s, uv discouraged, PRF/)

    // Refused again, another way: the same view, said again.
    const heard = vi.fn()
    const stop = shell.notices.subscribe(heard)
    await refuse('The document is not focused.')
    link.show(view, 'studio')
    link.show(view, 'studio')
    stop()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(toast()?.title).toContain('NotAllowedError: The document is not focused.')
    expect(toast()?.title).not.toContain('cancelled')
  })

  it.each([
    ['another failure', { kind: 'failed', word: 'no_path' }],
    ['a page that gave up', { kind: 'reconnecting', tunnel: 'ready', stuck: { why: 'gave_up', seconds: 60 } }],
  ] as const)('leaves it out of %s', async (_, view) => {
    await refuse('The user cancelled.')
    front().show(view, 'studio')
    expect(toast()?.title).toContain('Reconnect to studio')
    expect(toast()?.title).not.toContain('NotAllowedError')
  })
})

describe('a notice said once', () => {
  it('stays dismissed through the same failure, and is said again for new words or after a success', () => {
    const notices = new Notices()
    const say = saidOnce(notices, 'work')
    const title = () => notices.read().get('work')?.title
    say({ title: 'No answer.' })
    expect(title()).toBe('No answer.')
    // The toast's Dismiss (shell.tsx `NoticeToasts`), then the next poll fails too.
    notices.clear('work')
    say({ title: 'No answer.' })
    expect(title()).toBeUndefined()
    say({ title: 'Access removed.' })
    expect(title()).toBe('Access removed.')
    say(null)
    expect(title()).toBeUndefined()
    say({ title: 'Access removed.' })
    expect(title()).toBe('Access removed.')
  })
})
