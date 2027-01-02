// The room round a message box's words (ov-2385), which a long press a few points off them fell on: an iPhone's own WordsRoom.swift and
// TakenFiles.swift, on the stand-in UIKit (mac-chain/UIKit.swift). It says what they do when UIKit asks, and not that it does:
// that is FrameTests.swift's testTheBoxPastes, on a Simulator. What the app does with what they say is here too.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { load } from './load.mjs'
import { plain } from './mac-chain/plain.mjs'

const swiftc = process.platform === 'linux' && process.env.FC_SWIFTC
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-room-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

test('a press anywhere round the words is theirs, and a picture pasted is a file and no words', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler on Linux', timeout: 120_000 }, () => {
  for (const name of ['WordsRoom.swift', 'TakenFiles.swift']) writeFileSync(join(scratch, name), 'import Foundation\n' + plain(name, false))
  // Only Keys.swift has this, which isn't compiled here.
  writeFileSync(join(scratch, 'Missing.swift'), 'extension UIResponder { func fcFindFirst(_ sender: Any?) {} }\n')
  const program = join(scratch, 'room'), files = join(scratch, 'files')
  mkdirSync(files)
  execFileSync(swiftc, ['-swift-version', '5', '-suppress-warnings', '-module-name', 'room', '-o', program, ...['WordsRoom.swift', 'TakenFiles.swift', 'Missing.swift'].map(name => join(scratch, name)), join(import.meta.dirname, 'mac-chain/UIKit.swift'), join(import.meta.dirname, 'words-room/main.swift')], { stdio: 'inherit' })
  const said = Object.fromEntries(execFileSync(program, [files], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } }).trim().split('\n').map(line => { const at = line.indexOf(': '); return [line.slice(0, at), line.slice(at + 2)] }))
  assert.deepEqual(said, {
    'a press on the words': 'true', 'a press on the padding over them': 'true', 'a press on under': 'true', 'a press on before': 'true',
    'a press outside': 'true', 'a press with the words off': 'true',
    'a picture': 'nothing; ["one.png image/png"] kept 0 unreadable',
    'an iPhone\'s photo': 'nothing; ["two.jpg image/jpeg"] kept 0 unreadable',
    // All of one paste are said together, in their order.
    'three, one broken': 'nothing, nothing, nothing; ["two.jpg image/jpeg", "one.png image/png"] kept 1 unreadable',
    'one that is none': 'nothing; [] kept 1 unreadable', 'one that is gone': 'nothing; [] kept 1 unreadable',
    words: 'the words; ', 'a link': 'the words; ', 'words with a picture in them': 'the words; ',
    'words, and a picture': 'the words, nothing; ["one.png image/png"] kept 0 unreadable',
    'taking none': 'true true true', 'taking again': 'true', gone: 'true true',
  })
})

/// `useTake` with a store that keeps what it is told.
function taking({ attach = async () => {} } = {}) {
  const done = []
  let refs, at
  const { useTake } = load('src/screens/taken.ts', {
    react: { useRef: value => refs[at] ? refs[at++] : (refs[at++] = { current: value }) },
    '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({ actions: { attach: async (key, files) => { done.push(`${key} has ${files.map(file => file.name)}`); await attach() }, draft: (key, { notAttached }) => done.push(`${key} says ${notAttached}`) } }) },
    './pick': { picked: (uri, name) => ({ name, drop: () => done.push(`${name} let go`) }) },
  })
  refs = []
  return { done, draw: key => { at = 0; return useTake(key) } }
}

test('what is pasted waits beside the newest draft, its copies go, and what can\'t be read is said', async () => {
  const { done, draw } = taking(), a = { uri: 'file:///a', name: 'a.png', type: 'image/png', size: 1 }
  const take = draw('w1')
  assert.equal(draw('w2'), take, 'it is the same one always')
  await take([a], 1)
  assert.deepEqual(done.splice(0), ['w2 has a.png', 'w2 says unreadable', 'a.png let go'])
  await take([], 1)
  assert.deepEqual(done, ['w2 says unreadable'])
  const fails = taking({ attach: async () => { throw new Error('no') } })
  await fails.draw('w')([a], 0)
  assert.deepEqual(fails.done, ['w has a.png', 'w says unreadable', 'a.png let go'])
})
