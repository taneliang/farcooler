// Every word a failed connection can arrive as has its own sentence
// (src/client/copy.ts, ov-852): the general one is for a word nobody has met.
// The words are crates/web's WebError::word and the dial's words
// (src/client/tunnel.ts and runner-dial.ts, ov-1536).

import { describe, expect, it } from 'vitest'

import { connectFailure, connectSteps, fixLabel } from '../src/client/copy'

const GENERAL = connectFailure('a word nobody has met', 'Cosmo')

const WEB_ERROR_WORDS = [
  'host_key_changed', 'host_key_unknown', 'key_rejected', 'handshake_failed', 'bad_key', 'passkey_declined', 'passkey_late',
  'exec_failed', 'protocol', 'runner_too_old', 'refused', 'closed', 'no_answer', 'timed_out',
]
const DIAL_WORDS = [
  'not_enrolled', 'runner_offline', 'busy', 'signed_out', 'signaling', 'no_answer', 'no_path', 'no_relay', 'no_sshd',
  'device_unlisted', 'io',
]

describe('connectFailure', () => {
  it('gives every real reason a sentence of its own, not the general one', () => {
    for (const word of [...WEB_ERROR_WORDS, ...DIAL_WORDS]) {
      const said = connectFailure(word, 'Cosmo')
      expect(said, word).not.toBe(GENERAL)
    }
  })

  it('never says the same thing for two different reasons', () => {
    const words = [...new Set([...WEB_ERROR_WORDS, ...DIAL_WORDS])]
    expect(new Set(words.map(w => connectFailure(w, 'Cosmo'))).size).toBe(words.length)
  })

  it('never names the transport', () => {
    for (const word of DIAL_WORDS) expect(connectFailure(word, 'Cosmo'), word).not.toMatch(/tunnel|rendezvous|WebRTC|ICE|TURN/)
  })

  it('keeps the general sentence for a word it does not know', () => {
    expect(GENERAL).toBe('The connection to Cosmo didn’t work. Try again.')
  })

  it.each([
    ['io', 'broke'],
    ['runner_offline', 'isn’t connected'],
    ['no_path', 'network'],
    ['no_relay', 'relay'],
    ['no_sshd', 'SSH'],
    ['handshake_failed', 'signing in'],
    ['exec_failed', 'channel'],
    ['protocol', 'couldn’t read'],
    ['refused', 'refused'],
    ['closed', 'closed'],
  ])('%s says what happened, and to whom', (word, phrase) => {
    expect(connectFailure(word, 'Cosmo')).toContain(phrase)
    expect(connectFailure(word, 'Cosmo')).toContain('Cosmo')
  })
})

// ov-1719: every can't-connect screen offers the step that fixes it, beside
// a second way on, never Connect alone.
describe('connectSteps', () => {
  it('offers two different steps for every word, and Let This Browser In or Add Again among them', () => {
    for (const word of [...WEB_ERROR_WORDS, ...DIAL_WORDS, 'a word nobody has met']) {
      const [fix, other] = connectSteps(word)
      expect(fix, word).not.toBe(other)
      if (word !== 'signed_out' && word !== 'device_unlisted') {
        expect([fix, other].some(s => s === 'let_in' || s === 'add_again'), word).toBe(true)
      }
    }
  })

  it('leads with the step each sentence names', () => {
    for (const word of [...WEB_ERROR_WORDS, ...DIAL_WORDS]) {
      const [fix] = connectSteps(word)
      const said = connectFailure(word, 'Cosmo')
      if (fix === 'let_in') expect(said, word).toContain('Let This Browser In')
      if (fix === 'add_again') expect(said.toLowerCase(), word).toContain('add this browser again')
      if (fix === 'sign_out') expect(said, word).toContain('Sign out')
      if (fix === 'reload') expect(said, word).toContain('Reload')
    }
  })

  it('adds this browser again when the runner’s host key moved, and lets it in when it doesn’t list this browser', () => {
    expect(connectSteps('host_key_changed')).toEqual(['add_again', 'retry'])
    expect(connectSteps('not_enrolled')).toEqual(['let_in', 'retry'])
    expect(connectSteps('runner_offline')).toEqual(['retry', 'let_in'])
    expect(fixLabel('retry')).toBe('Try Again')
    expect(fixLabel('let_in')).toBe('Let This Browser In')
  })
})
