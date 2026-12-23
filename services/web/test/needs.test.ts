// What a refused answer says, and an item's age (src/client/needs-present.ts, needs.ts).

import { describe, expect, it } from 'vitest'

import { needsYouBehind } from '../src/client/copy'
import { age } from '../src/client/needs'
import { answerRefusal } from '../src/client/needs-present'

describe('the words', () => {
  it('says how long, and nothing when the runner didn’t say', () => {
    const now = 1_000_000_000
    expect(age(null, now)).toBe('')
    expect(age(now - 5_000, now)).toBe('Just now')
    expect(age(now - 4 * 60_000, now)).toBe('4 min')
    expect(age(now - 3 * 3_600_000, now)).toBe('3 hr')
    expect(age(now - 50 * 3_600_000, now)).toBe('2 d')
    expect(age(now + 5_000, now)).toBe('Just now')
  })

  it('words each refusal as the phones do, and never with the runner’s own words', () => {
    const say = (f: Parameters<typeof answerRefusal>[0]) => answerRefusal(f, 'studio', 'claude')
    expect(say({ word: 'refused', code: 'resource-conflict', what: 'not_held' })).toBe('Someone already answered this.')
    expect(say({ word: 'refused', code: 'resource-conflict', what: 'not_delivered' })).toBe('Couldn’t reach claude. Try again.')
    expect(say({ word: 'refused', code: 'resource-conflict', what: 'unconfirmed' })).toBe('Sent, but claude hasn’t moved on yet. Check the terminal before answering again.')
    expect(say({ word: 'refused', code: 'resource-conflict', what: 'too_soon' })).toBe('An answer was just sent. Check the terminal before answering again.')
    expect(say({ word: 'refused', code: 'resource-conflict', what: 'not_on_yes' })).toBe('The prompt’s cursor didn’t reach your answer, so nothing was confirmed. Answer it in the terminal.')
    expect(say({ word: 'refused', code: 'capability-unsupported' })).toBe('Far Cooler on studio is too old for this. Update it there, then try again.')
    expect(say({ word: 'refused', code: 'something-new' })).toBe('studio didn’t take your answer. Try again.')
    expect(say({ word: 'protocol' })).toBe('Your answer may not have reached the runner. Try again.')
    expect(say({ word: 'closed' })).toBe('studio didn’t answer. Your answer may not have arrived. Check the terminal, then try again.')
  })

  it('says the list may be behind while the runner in front reconnects', () => {
    expect(needsYouBehind('studio')).toContain('reconnecting')
  })
})
