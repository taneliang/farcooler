// A message's files over the DOM bridge (ov-2112): the native half
// (src/runner/uploads.ts, through src/runner/link.ts) against the hidden
// component's (`Uploads`), with everything between them the JSON text it is on
// a phone. The same against a real runner is reports/ov-2104/src/app-walk.mjs's
// `attach` flow.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { makeBridge } from '../src/core/bridge.ts'
import { bridgedLink } from '../src/runner/link.ts'
import { PIECE_BYTES, Uploads } from '../src/runner/uploads.ts'
import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { initialState, Store } from '@farcooler/glacier-core/store/store'

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(done => setTimeout(done, 0)) }
const bytes = n => new Uint8Array(n).map((_, i) => (i * 31 + (i >> 8)) % 256)
const file = (id, name, data, image = false) => ({ id, name, mime: image ? 'image/png' : '', image, data })
const say = files => ({ action: 'say', terminal: 't', text: 'look', pasted: ['lo'], files })

/// The bridge, and the component's calls as GlacierCore.tsx answers them. `refuse` is what the runner answers a call with.
function component(refuse = {}) {
  const uploads = new Uploads()
  const sent = []
  const longest = { arg: 0 }
  const bridge = makeBridge((id, call, arg) => {
    longest.arg = Math.max(longest.arg, arg.length)
    const { link, ...body } = JSON.parse(arg)
    assert.equal(link, 4)
    const fault = refuse[call]?.(body)
    if (call === 'linkPiece') uploads.add(body)
    if (call === 'linkSend') sent.push(uploads.take(body))
    if (call === 'linkWrite') sent.push(body.write)
    setTimeout(() => bridge.answer({ id, ...(fault ? { error: 'refused', fault } : { out: 'null' }), computeMs: 0 }), 0)
  })
  bridge.ready(1)
  return { bridge, uploads, sent, longest }
}

test('a message arrives with every byte of its files, in order, and nothing is left behind', async () => {
  const { bridge, uploads, sent, longest } = component()
  const write = say([file(1, 'shot.png', bytes(PIECE_BYTES * 2 + 5), true), file(2, 'empty.txt', new Uint8Array()), file(3, 'exact.bin', bytes(PIECE_BYTES))])
  await bridgedLink(bridge, 4).write(write)
  assert.deepEqual(sent, [write])
  assert.equal(uploads.waiting, 0)
  assert.ok(longest.arg < PIECE_BYTES * 1.5, 'no call carries a whole message')
})

test('two messages on their way at once keep their own files', async () => {
  const { bridge, sent } = component()
  const link = bridgedLink(bridge, 4)
  const [a, b] = [say([file(1, 'a', bytes(PIECE_BYTES + 1))]), say([file(1, 'b', bytes(9))])]
  await Promise.all([link.write(a), link.write(b)])
  assert.deepEqual(sent.sort((x, y) => x.files[0].name.localeCompare(y.files[0].name)), [a, b])
})

test('a message with no files goes as it did', async () => {
  const { bridge, sent } = component()
  await bridgedLink(bridge, 4).write({ action: 'say', terminal: 't', text: 'hi', pasted: [] })
  assert.deepEqual(sent, [{ action: 'say', terminal: 't', text: 'hi', pasted: [] }])
  assert.deepEqual(bridge.costs.map(cost => cost.call), ['linkWrite'])
})

test('pieces that stopped half way are forgotten, and the message is not sent', async () => {
  let pieces = 0
  const { bridge, uploads, sent } = component({ linkPiece: ({ data }) => data !== null && ++pieces === 2 ? { code: 'closed' } : undefined })
  await assert.rejects(bridgedLink(bridge, 4).write(say([file(1, 'a', bytes(PIECE_BYTES * 3))])), /refused/)
  await settle()
  assert.deepEqual([pieces, sent.length, uploads.waiting], [2, 0, 0])
})

test('the app holds files to the runner\'s own limits, and a refused send keeps the words and the files', async () => {
  const { bridge } = component({ linkSend: () => ({ code: 'refused', what: 'files_too_large' }) })
  const transport = new PushTransport({ after: () => () => {} })
  transport.connect(bridgedLink(bridge, 4, { images: true, files: true, each: 10, total: 15 }))
  const store = new Store(initialState())
  const actions = new Actions(store, transport)
  const picked = (name, size) => ({ name, type: '', size, arrayBuffer: async () => bytes(size).buffer })
  const draft = () => store.read().ui.drafts.w
  actions.draft('w', { text: 'look' })
  await actions.attach('w', [picked('a', 10), picked('b', 11)])
  assert.deepEqual([draft().text, draft().files.map(f => f.name), draft().notAttached], ['look', ['a'], 'file_too_large'])
  await actions.attach('w', [picked('c', 6)])
  assert.deepEqual([draft().files.length, draft().notAttached], [1, 'files_too_large'])
  assert.equal(await actions.say('t', draft().text, [], draft().files), 'files_too_large')
  assert.deepEqual([draft().text, draft().files.length], ['look', 1])
})

test('the app asks for the camera alone on Android, for +, and says why on an iPhone', () => {
  const { ios, android } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo
  // What expo-image-picker's own manifest and plugin would add.
  assert.ok(android.permissions.includes('android.permission.CAMERA') && !android.blockedPermissions.includes('android.permission.CAMERA'))
  assert.match(ios.infoPlist.NSCameraUsageDescription, /photo you take/)
  for (const name of ['RECORD_AUDIO', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE']) assert.ok(android.blockedPermissions.includes(`android.permission.${name}`), name)
  // Apple refuses an upload whose code could ask for one of these and doesn't say why.
  for (const name of ['PhotoLibrary', 'Camera', 'Microphone']) assert.ok(ios.infoPlist[`NS${name}UsageDescription`], name)
})
