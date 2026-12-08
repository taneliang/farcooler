// What of a message the person pasted (ov-1739): everything else reaches the
// agent as typed.

import { describe, expect, it } from 'vitest'

import { isPaste, Pasted } from '../src/client/chat-pasted'

const at = (start: number, end = start) => ({ start, end })

/// A box typed and pasted into at the cursor, as the page's events say it.
function box() {
  let value = ''
  const pasted = new Pasted()
  const put = (words: string, from: number, to: number, paste: boolean) => {
    value = value.slice(0, from) + words + value.slice(to)
    pasted.edited(value, at(from, to), paste)
  }
  return {
    pasted,
    type: (words: string, from = value.length, to = from) => put(words, from, to, false),
    paste: (words: string, from = value.length, to = from) => put(words, from, to, true),
    value: () => value,
  }
}

describe('what was pasted', () => {
  it('typing alone is never a paste, however long', () => {
    const b = box()
    for (const c of 'a long message\n\n'.repeat(100)) b.type(c)
    expect(b.pasted.standing()).toEqual([])
    expect(b.pasted.save()).toBe('')
  })

  it('a paste is kept as it stands while words are typed around it', () => {
    const b = box()
    b.type('look: ')
    b.paste('error one\nerror two')
    b.type(' thanks')
    b.type('please ', 0)
    expect(b.pasted.standing()).toEqual(['error one\nerror two'])
  })

  it('an edit inside a paste leaves it one, and writing over it forgets it', () => {
    const b = box()
    b.paste('abc def')
    b.type('X', 3)
    expect(b.pasted.standing()).toEqual(['abcX def'])
    b.type('typed instead', 0, b.value().length)
    expect(b.pasted.standing()).toEqual([])
  })

  it('an edit across an end keeps only what was pasted', () => {
    const b = box()
    b.type('before ')
    b.paste('PASTED')
    b.type(' after')
    b.type('', 4, 10)
    expect(b.pasted.standing()).toEqual(['TED'])
  })

  it('the selection settles a paste that repeats the words around it', () => {
    const b = box()
    b.type('aaaa')
    b.paste('aa', 1)
    b.type('Z', 0)
    expect(b.pasted.standing()).toEqual(['aa'])
    expect(b.pasted.save()).toContain('[[2,4]]')
  })

  it('an edit with no selection is read from the text', () => {
    const pasted = new Pasted('')
    pasted.edited('one', undefined, true)
    pasted.edited('one\nprefilled')
    expect(pasted.standing()).toEqual(['one'])
    pasted.edited('')
    expect(pasted.standing()).toEqual([])
  })

  it('a saved draft keeps its pastes, and another text does not take them', () => {
    const b = box()
    b.type('x ')
    b.paste('y\nz')
    expect(new Pasted(b.value(), b.pasted.save()).standing()).toEqual(['y\nz'])
    expect(new Pasted('another draft', b.pasted.save()).standing()).toEqual([])
    expect(new Pasted(b.value(), 'not json').standing()).toEqual([])
  })

  it('only a paste, a drop or a yank brings words in', () => {
    expect(['insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop', 'insertFromYank'].every(isPaste)).toBe(true)
    expect(['insertText', 'insertLineBreak', 'insertReplacementText', 'insertCompositionText', 'historyUndo', ''].some(isPaste)).toBe(false)
  })
})
