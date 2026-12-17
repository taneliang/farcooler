// What the connect screen says of a runner by its check's word (ov-1873).
// The screen itself is test/browser/runner-choice-part.mjs.

import { describe, expect, it, vi } from 'vitest'

vi.mock('fc-web', () => ({ enrollWords: (what: string) => what }))

const { answerOf } = await import('../src/client/runner-choice')

describe('whether a runner answers', () => {
  it.each([
    [null, 'yes'],
    ['busy', 'yes'],
    ['passkey_declined', 'yes'],
    ['passkey_late', 'yes'],
    ['key_rejected', 'yes'],
    ['runner_offline', 'no'],
    ['no_answer', 'no'],
    ['not_enrolled', 'unlisted'],
    // Nothing here is about the runner.
    ['signaling', 'unchecked'],
    ['signed_out', 'unchecked'],
    ['device_unlisted', 'unchecked'],
    ['no_path', 'unchecked'],
  ])('%s: %s', (word, answer) => {
    expect(answerOf(word)).toBe(answer)
  })
})
