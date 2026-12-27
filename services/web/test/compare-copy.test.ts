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
  it('names the other device as the one with the old key, for one runner and for several', () => {
    expect(retiredNotice(['studio'], 'device')).toBe('studio wasn’t added: the other device has an old host key for it. Select Add a New Runner and run the command on studio.')
    expect(retiredNotice(['studio', 'carson'], 'device')).toBe('studio and carson weren’t added: the other device has old host keys for them. Select Add a New Runner and run the command on each.')
    expect(retiredNotice(['studio', 'carson', 'a-much-longer-runner-name.local'], 'device')).toContain('studio, carson, and a-much-longer-runner-name.local weren’t added')
  })

  it('doesn’t speak of another device for a pasted reply', () => {
    expect(retiredNotice(['studio'], 'cli')).toContain('the reply you pasted has an old host key for it')
  })
})
