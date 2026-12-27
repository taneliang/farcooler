// Whose phone the comparison code is read off (src/client/copy.ts, ov-778
// R-113). A teammate's browser has no phone of its own that shows the code:
// the teammate who sent the reply does, and the screen names them, so a
// reply from someone else can't borrow "your phone".

import { describe, expect, it } from 'vitest'

import { compareWords, retiredNotice } from '../src/client/copy'

describe('compareWords', () => {
  it('asks about your own phone for your own reply', () => {
    const { title, detail } = compareWords(null)
    expect(title).toBe('Does your other device show this code?')
    expect(detail).toContain('Your other device sent its answer')
    expect(compareWords(null, 'runner', 'carson').title).toBe('Does carson’s terminal show this code?')
  })

  it('names the teammate whose phone sent a teammate’s reply, and asks to check it in person', () => {
    const { title, detail } = compareWords('alice@example.com')
    expect(title).toBe('Does alice@example.com’s phone show this code?')
    expect(detail).toContain('alice@example.com')
    expect(detail).toContain('in person')
    expect(`${title} ${detail}`).not.toMatch(/your phone/i)
  })
})

describe('retiredNotice', () => {
  const listed = (name: string) => ({ name, listed: true })
  const unlisted = (name: string) => ({ name, listed: false })
  const said = 'studio wasn’t added: the other device has an old host key for it.'

  it('sends a runner the account lists to its Set Up, not to Add a New Runner', () => {
    expect(retiredNotice([listed('studio')], 'device')).toBe(`${said} Select Set Up beside studio and run its command there.`)
    const several = retiredNotice([listed('studio'), listed('carson')], 'device')
    expect(several).toBe('studio and carson weren’t added: the other device has old host keys for them. Select Set Up beside studio and carson, one at a time, and run each command on its runner.')
  })

  it('sends a runner the account doesn’t list to Add a New Runner', () => {
    expect(retiredNotice([unlisted('studio')], 'device')).toBe(`${said} Select Add a New Runner and run the command on studio.`)
    expect(retiredNotice([unlisted('studio'), unlisted('carson')], 'device')).toContain('Select Add a New Runner and run the command on each.')
  })

  it('gives each of a listed and an unlisted runner its own way in', () => {
    expect(retiredNotice([listed('studio'), unlisted('carson'), unlisted('a-much-longer-runner-name.local')], 'device')).toBe(
      'studio, carson, and a-much-longer-runner-name.local weren’t added: the other device has old host keys for them. Select Set Up beside studio and run its command there. Select Add a New Runner and run the command on carson and a-much-longer-runner-name.local.',
    )
  })

  it('names no control when the account’s list couldn’t be read', () => {
    expect(retiredNotice([{ name: 'studio', listed: null }], 'device')).toBe(`${said} Set it up in this browser with a command run on it.`)
  })

  it('doesn’t speak of another device for a pasted reply', () => {
    expect(retiredNotice([listed('studio')], 'cli')).toContain('the reply you pasted has an old host key for it')
  })
})
