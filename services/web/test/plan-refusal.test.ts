// What a change the runner didn't take says on the Plan (copy.ts), at the line it was made on.

import { describe, expect, it } from 'vitest'

import { planRefusal } from '../src/client/copy'

describe('a change the Plan’s runner refused', () => {
  const say = (code: string | undefined, word = 'refused', what?: string) => planRefusal({ word, code, what }, 'studio', 'The Next line')

  it('words each refusal, and never the runner’s code', () => {
    expect(say('not-yours')).toBe('studio says that one is the owner’s call. Ask the owner, or ask the orchestrator to change it.')
    expect(say('scope-denied')).toContain('can only look at studio')
    expect(say('capability-unsupported')).toContain('too old')
    expect(say('not-found')).toContain('isn’t in the plan anymore')
    expect(say('resource-conflict')).toContain('Someone changed this first')
    expect(say('internal')).toBe('studio didn’t take that change. Try again.')
    expect(say(undefined, 'closed')).toContain('The Next line may not have changed')
    for (const code of ['scope-denied', 'not-yours', 'resource-conflict']) expect(say(code)).not.toContain(code)
  })
})
