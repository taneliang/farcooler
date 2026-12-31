// What goes with a message and what a thread draws (ov-1895): which files the
// runner's limits let wait, why one is refused, how a picture is fetched and
// kept, and the half-written message a reload gives back.

import { describe, expect, it } from 'vitest'

import { recallDrafts } from '../src/client/glacier/app'
import { isPlain, parseMarkdown } from '../src/client/glacier/components/prose/markdown'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import type { Write } from '@farcooler/glacier-core/protocol/transport'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { admit, MOST } from '@farcooler/glacier-core/sync/attach'
import { Files } from '@farcooler/glacier-core/sync/files'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const limits = { images: true, files: true, each: 10, total: 25 }
const picked = (name: string, size: number, image = false) => ({ name, mime: image ? 'image/png' : 'text/plain', image, data: new Uint8Array(size) })

describe('admit', () => {
  it('keeps what fits, in order, and says the first reason one did not', () => {
    const { files, refused } = admit([], [picked('a', 10), picked('b', 11), picked('c', 10, true), picked('d', 10), picked('e', 10)], limits)
    expect(files.map(f => f.name)).toEqual(['a', 'c', 'd'])
    expect(refused).toBe('file_too_large')
    expect(new Set(files.map(f => f.id)).size).toBe(3)
  })

  it('counts images and files apart, as the runner does', () => {
    const ten = admit([], Array.from({ length: MOST + 1 }, (_, i) => picked(`i${i}`, 1, true)), limits)
    expect([ten.files.length, ten.refused]).toEqual([MOST, 'images'])
    expect(admit(ten.files, [picked('f', 1)], limits).refused).toBeNull()
    expect(admit([], [picked('a', 10), picked('b', 10), picked('c', 6)], limits).refused).toBe('files_too_large')
  })

  it('a runner that takes images only says it is too old for a file', () => {
    const { files, refused } = admit([], [picked('a', 1), picked('b', 1, true)], { ...limits, files: false })
    expect([files.map(f => f.name), refused]).toEqual([['b'], 'runner_too_old'])
  })
})

describe('attach and say', () => {
  it('a file that cannot be read is said, and the rest wait', async () => {
    const store = new Store(initialState())
    const actions = new Actions(store, new MemoryRunner())
    const gone = { name: 'gone', type: '', arrayBuffer: () => Promise.reject(new Error('NotFoundError')) } as unknown as File
    await actions.attach('w', [gone, new File(['hi'], 'a.txt', { type: 'text/plain' })])
    const draft = () => store.read().ui.drafts.w
    expect(draft().files?.map(f => [f.name, f.image, f.data.length])).toEqual([['a.txt', false, 2]])
    expect(draft().notAttached).toBe('unreadable')
    actions.detach('w', draft().files![0].id)
    expect([draft().files, draft().notAttached]).toEqual([[], null])
  })

  it('a file the runner would not take is refused with its reason, unread, and the words and the rest stay', async () => {
    const store = new Store(initialState())
    const runner = new MemoryRunner()
    runner.limits = () => limits
    const actions = new Actions(store, runner)
    actions.draft('w', { text: 'look at this' })
    let read = 0
    const video = { name: 'a.mov', type: 'video/quicktime', size: 11, arrayBuffer: async () => { read++; return new ArrayBuffer(11) } }
    await actions.attach('w', [video, new File(['hi'], 'a.txt', { type: 'text/plain' })])
    const draft = store.read().ui.drafts.w
    expect([read, draft.text, draft.notAttached, draft.files?.map(f => f.name)]).toEqual([0, 'look at this', 'file_too_large', ['a.txt']])
  })

  it('a message in place of words left in the box carries them to the runner, or that they could not be read (ov-2235)', async () => {
    const calls: unknown[] = []
    const link = runnerLink({
      subscribe() {}, terminals: async () => '[]', needsYou: async () => '{}', compose: async () => true,
      composeOver: async (...args: unknown[]) => { calls.push(args); return true }, boxDraft: async () => 'theirs',
    } as unknown as LinkedRunner, {} as never)
    expect(await link.boxDraft!('t')).toBe('theirs')
    await link.write({ action: 'say', terminal: 't', text: 'mine', pasted: [], over: { expected: 'theirs' }, key: 'k' })
    await link.write({ action: 'say', terminal: 't', text: 'mine', pasted: [], over: { expected: null } })
    expect(calls).toEqual([['t', 'mine', [], [], [], 'theirs', 'k'], ['t', 'mine', [], [], [], undefined, undefined]])
  })

  it('a message in place of words left in the box is made again under its own key when the link took its answer (ov-2235)', async () => {
    const runner = Object.assign(new MemoryRunner(), { linked: () => runner, relinked: async () => {} })
    runner.limits = () => ({ ...limits, once: true, over: true })
    const tried: Write[] = []
    runner.onWrite = async write => { if (tried.push(write) === 1) throw new Error('closed'); return null }
    const waited: boolean[] = []
    expect(await new Actions(new Store(initialState()), runner).say('t', 'mine', [], [], undefined, on => waited.push(on), { expected: 'theirs' })).toBeNull()
    expect(tried).toHaveLength(2)
    expect(tried[1]).toEqual(tried[0])
    expect(tried[0]).toMatchObject({ text: 'mine', over: { expected: 'theirs' }, key: expect.any(String) })
    expect(waited.at(-1)).toBe(false)
  })

  it('a refusal with no word of its own is said by its code (ov-2235)', async () => {
    const runner = new MemoryRunner()
    runner.onWrite = async () => { throw Object.assign(new Error('refused'), { code: 'scope-denied', what: '' }) }
    expect(await new Actions(new Store(initialState()), runner).say('t', 'hi')).toBe('scope-denied')
  })

  it('a refusal is the runner\'s own word when it gave one', async () => {
    const runner = new MemoryRunner()
    const actions = new Actions(new Store(initialState()), runner)
    expect(await actions.say('t', 'hi')).toBeNull()
    expect(runner.writes).toEqual([{ action: 'say', terminal: 't', text: 'hi', pasted: [], key: expect.any(String) }])
    runner.onWrite = async () => { throw Object.assign(new Error('refused'), { what: 'images_too_large' }) }
    expect(await actions.say('t', 'hi')).toBe('images_too_large')
    runner.onWrite = async () => { throw new Error('closed') }
    expect(await actions.say('t', 'hi')).toBe('closed')
  })
})

describe('Files', () => {
  const file = (index: number, mime = 'image/png'): RowFile => ({ from: 'file', row: 'r', index, name: `${index}`, mime, size: '', image: true, auto: true, fetchable: true })
  const settle = () => new Promise(done => setTimeout(done, 0))
  function slow() {
    const runner = new MemoryRunner()
    for (let i = 0; i < 8; i++) runner.files.set(`file r#${i}`, new Uint8Array([i]))
    const waiting: (() => void)[] = []
    runner.onFile = () => new Promise(done => waiting.push(done))
    return { runner, files: new Files(runner), release: async () => { waiting.splice(0).forEach(go => go()); await settle() } }
  }
  const here = () => new AbortController()

  it('asks for a picture once however many rows draw it, and keeps it', async () => {
    const { runner, files, release } = slow()
    const both = Promise.all([files.picture('t', file(0), here().signal), files.picture('t', file(0), here().signal)])
    await release()
    const [one, two] = await both
    expect(one).toBe(two)
    expect(files.held('t', file(0))).toBe(one)
    await files.picture('t', file(0), here().signal)
    expect(runner.fetched).toEqual(['file r#0'])
    files.forget('t', file(0))
    expect(files.held('t', file(0))).toBeNull()
  })

  it('has three on their way at most, and does not ask for one nobody draws any more', async () => {
    const { runner, files, release } = slow()
    const going = [0, 1, 2].map(i => files.picture('t', file(i), here().signal))
    const away = here()
    const unwanted = files.picture('t', file(3), away.signal).catch(error => error.message)
    const last = files.picture('t', file(4), here().signal)
    await settle()
    expect(runner.fetched.length).toBe(3)
    away.abort()
    await release()
    await Promise.all(going)
    expect(await unwanted).toBe('gone')
    await release()
    await last
    expect(runner.fetched).toEqual(['file r#0', 'file r#1', 'file r#2', 'file r#4'])
  })

  it('what is not a type it draws, and anything downloaded, is an octet stream', async () => {
    const { files, release } = slow()
    const svg = files.picture('t', file(0, 'image/svg+xml'), here().signal)
    const saved = files.download('t', file(1))
    await settle()
    await release()
    expect([(await svg).blob.type, (await saved).type]).toEqual(['application/octet-stream', 'application/octet-stream'])
  })
})

describe('runnerLink, files', () => {
  const asked: unknown[] = []
  const runner = {
    compose: async (...args: unknown[]) => { asked.push(['compose', ...args]); return false },
    composeImages: async (...args: unknown[]) => { asked.push(['composeImages', ...args]); return false },
    composeLimits: () => '{"images":true,"files":true,"each":5,"total":9}',
    agentFile: async (...args: unknown[]) => { asked.push(['agentFile', ...args]); return new Uint8Array([1]) },
    agentImage: async (...args: unknown[]) => { asked.push(['agentImage', ...args]); return new Uint8Array([2]) },
  } as unknown as LinkedRunner
  const link = runnerLink(runner, {} as never)

  it('a message with files goes as images and files; one without goes as it did', async () => {
    const data = new Uint8Array([1, 2])
    await link.write!({ action: 'say', terminal: 't', text: 'hi', pasted: ['h'] })
    await link.write!({ action: 'say', terminal: 't', text: 'see', pasted: [], files: [
      { id: 1, name: 'a.png', mime: 'image/png', image: true, data }, { id: 2, name: 'b.md', mime: 'text/markdown', image: false, data }] })
    expect(asked.splice(0)).toEqual([
      ['compose', 't', 'hi', ['h'], undefined],
      ['composeImages', 't', 'see', [{ mime: 'image/png', data }], [], [{ name: 'b.md', data }], undefined],
    ])
    expect(link.limits!()).toEqual({ images: true, files: true, each: 5, total: 9 })
  })

  it('a file is read by its row and place, from where it came', async () => {
    const at = { row: 'r', index: 2, name: '', mime: '', size: '', image: true, auto: true, fetchable: true }
    await link.file!('t', { from: 'file', ...at })
    await link.file!('t', { from: 'image', ...at })
    expect(asked.splice(0)).toEqual([['agentFile', 't', 'r', 2], ['agentImage', 't', 'r', 2]])
    const old = runnerLink({} as LinkedRunner, {} as never)
    await expect(old.file!('t', { from: 'file', ...at })).rejects.toThrow('unsupported')
    expect(old.limits!()).toBeNull()
  })
})

describe('recallDrafts', () => {
  const storage = (value: string | null) => ({ getItem: () => value, setItem: () => {} })
  it('gives back the words and what of them was pasted, and nothing that does not fit them', () => {
    const drafts = recallDrafts(storage(JSON.stringify({
      w: { text: 'one two', pasted: [{ start: 4, end: 7 }, { start: 5, end: 99 }, { start: -1, end: 2 }, null] },
      empty: { text: '' }, odd: 7, none: null,
    })))
    expect(drafts).toEqual({ w: { text: 'one two', pasted: [{ start: 4, end: 7 }], sending: false, notSent: false } })
  })
  it('is empty for storage that is blocked, or not ours', () => {
    expect(recallDrafts(null)).toEqual({})
    expect(recallDrafts(storage('{'))).toEqual({})
    expect(recallDrafts({ getItem: () => { throw new Error('blocked') }, setItem: () => {} })).toEqual({})
  })
})

describe('isPlain', () => {
  it('is only ever a line the parser reads as one paragraph of those words', () => {
    const marks = ['a', 'é', '1', ' ', '  ', '\t', '\n', '\\', '`', '*', '**', '_', '[', ']', '(', ')', '<b>', '&amp;', '!', '#', '|', '~~', '-', '+', '=', '.', ':', '1.', '\0', '\r', '\u00a0', 'http://a.b']
    let plain = 0
    for (const a of marks) for (const b of marks) for (const c of marks) for (const text of [`${a}${b}${c}`, `word${a}${b}x${c}`, `x ${a} ${b}${c}`]) {
      if (!isPlain(text)) continue
      plain++
      const tokens = parseMarkdown(text)
      expect([text, tokens.map(t => t.type), tokens[1].children?.map(t => [t.type, t.content])]).toEqual([text, ['paragraph_open', 'inline', 'paragraph_close'], [['text', text]]])
    }
    expect(plain).toBeGreaterThan(1000)
  })

  it('takes a sentence, and leaves Markdown to the parser', () => {
    expect(isPlain('Two tickets landed overnight, and one needs you.')).toBe(true)
    for (const text of ['', 'a **b**', '- a', '1. a', 'a\nb', 'see [it](https://a.b)', 'ends in `code`', 'a ']) expect(isPlain(text)).toBe(false)
  })
})
