// Pictures in a conversation (ov-2205), the parts with no screen: what bytes the app draws at all, a file's way over the
// DOM bridge, how long its copy on the phone is kept, where a reply's pictures go, and the sums of the zoom. The rows
// themselves are drawn and scrolled in Chrome by pictures-page.test.mjs.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { Files } from '@farcooler/glacier-core/sync/files'
import { makeBridge } from '../src/core/bridge.ts'
import { localPicture, lookOf, pictureKeeper } from '../src/local-picture.ts'
import { blocks, placed, quoteEnd } from '../src/prose.ts'
import { Downloads } from '../src/runner/downloads.ts'
import { bridgedLink } from '../src/runner/link.ts'
import { PIECE_BYTES } from '../src/runner/uploads.ts'
import { drawnSize, fingersOf, fitted, moved, tapped, within, zoomed } from '../src/screens/zoom.ts'

const text = said => [...said].map(each => each.charCodeAt(0))
const be = (n, size) => Array.from({ length: size }, (_, i) => (n / 256 ** (size - 1 - i)) & 255)
const le = (n, size) => be(n, size).reverse()
const png = (width, height, more = 0) => new Uint8Array([0x89, ...text('PNG\r\n\x1a\n'), ...be(13, 4), ...text('IHDR'), ...be(width, 4), ...be(height, 4), 8, 6, 0, 0, 0, ...Array(more).fill(7)])
const frame = (mark, width, height) => [0xff, mark, ...be(17, 2), 8, ...be(height, 2), ...be(width, 2), 3]
const exif = (order, little = true) => {
  const n = little ? le : be
  const body = [...text('Exif\0\0'), ...text(little ? 'II' : 'MM'), ...n(42, 2), ...n(8, 4), ...n(1, 2), ...n(0x0112, 2), ...n(3, 2), ...n(1, 4), ...n(order, 2), 0, 0]
  return [0xff, 0xe1, ...be(body.length + 2, 2), ...body]
}
const jpeg = (...parts) => new Uint8Array([0xff, 0xd8, ...parts.flat()])
const webp = (kind, body) => new Uint8Array([...text('RIFF'), ...le(100, 4), ...text('WEBP'), ...text(kind), ...le(body.length, 4), ...body])

test('a picture is one by its own first bytes, with its size as it is drawn', () => {
  assert.deepEqual(lookOf(png(1290, 2796)), { kind: 'png', width: 1290, height: 2796 })
  assert.deepEqual(lookOf(new Uint8Array([...text('GIF89a'), ...le(320, 2), ...le(200, 2), 0, 0])), { kind: 'gif', width: 320, height: 200 })
  assert.deepEqual(lookOf(webp('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(640, 2), ...le(480, 2)])), { kind: 'webp', width: 640, height: 480 })
  assert.deepEqual(lookOf(webp('VP8L', [0x2f, ...le((640 - 1) | ((480 - 1) << 14), 4)])), { kind: 'webp', width: 640, height: 480 })
  assert.deepEqual(lookOf(webp('VP8X', [0, 0, 0, 0, ...le(639, 3), ...le(479, 3)])), { kind: 'webp', width: 640, height: 480 })
  assert.deepEqual(lookOf(jpeg([0xff, 0xe0, 0, 4, 1, 1], [0xff, 0xc4, 0, 3, 9], [0xff, ...frame(0xc2, 400, 300)])), { kind: 'jpg', width: 400, height: 300 })
})

test('a photo taken upright is as tall as it is drawn, not as it is stored', () => {
  for (const little of [true, false]) {
    assert.deepEqual(lookOf(jpeg(exif(6, little), frame(0xc0, 4032, 3024))), { kind: 'jpg', width: 3024, height: 4032 })
    assert.deepEqual(lookOf(jpeg(exif(3, little), frame(0xc0, 4032, 3024))), { kind: 'jpg', width: 4032, height: 3024 })
  }
})

test('nothing else is drawn: another kind under a picture\'s name, one cut short, and one too large for a phone', async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x"/></svg>')
  const none = [svg, new Uint8Array(), new Uint8Array(200), png(10, 10).slice(0, 20), png(0, 10), png(60_000, 60_000), jpeg([0xff, 0xe0, 0xff, 0xff]), jpeg([0xff, 0xda, 0, 2]), new Uint8Array([...text('%PDF-1.7 and more of it')])]
  for (const bytes of none) assert.equal(lookOf(bytes), null)
  let saved = 0
  await assert.rejects(localPicture(svg, async () => { saved++; return { uri: '', remove() {} } }), /not a picture/)
  assert.equal(saved, 0)
  // Every length of a real one either says what it is or nothing, and none throws.
  for (const whole of [png(9, 9), jpeg(exif(6), frame(0xc0, 9, 9)), webp('VP8X', [0, 0, 0, 0, 8, 0, 0, 8, 0, 0])]) for (let n = 0; n <= whole.length; n++) lookOf(whole.subarray(0, n))
})

/// The bridge, and the component's two calls as GlacierCore.tsx answers them, over a runner's files.
function component(files, refuse = () => false) {
  const downloads = new Downloads()
  const asked = []
  let longest = 0
  const bridge = makeBridge((id, call, arg) => {
    const { link, ...body } = JSON.parse(arg)
    assert.equal(link, 4)
    asked.push([call, body])
    let out
    try {
      if (refuse(call, body)) throw new Error('closed')
      if (call === 'linkFile') {
        const bytes = files[`${body.file.row}#${body.file.index}`]
        if (!bytes) throw new Error('refused')
        out = JSON.stringify(downloads.add(bytes))
      } else out = JSON.stringify(downloads.take(body))
    } catch (error) {
      return void setTimeout(() => bridge.answer({ id, error: error.message, computeMs: 0 }), 0)
    }
    longest = Math.max(longest, out.length)
    setTimeout(() => bridge.answer({ id, out, computeMs: 0 }), 0)
  })
  bridge.ready(1)
  const transport = new PushTransport({ after: () => () => {} })
  transport.connect(bridgedLink(bridge, 4))
  return { transport, downloads, asked, longest: () => longest }
}
const file = (index, more = {}) => ({ from: 'file', row: 'r', index, name: '../../x.png', mime: 'image/png', size: '9 KB', image: true, auto: true, fetchable: true, src: 'https://evil.example/x.png', ...more })
const bytes = n => new Uint8Array(n).map((_, i) => (i * 31 + (i >> 8)) % 256)

test('a file arrives over the bridge with every byte, in pieces, and nothing is left behind', async () => {
  const files = { 'r#0': bytes(PIECE_BYTES * 2 + 5), 'r#1': bytes(PIECE_BYTES), 'r#2': new Uint8Array(), 'r#3': bytes(7) }
  const { transport, downloads, asked, longest } = component(files)
  const got = await Promise.all([0, 1, 2, 3].map(i => transport.file('t', file(i))))
  got.forEach((each, i) => assert.deepEqual(each, files[`r#${i}`]))
  assert.equal(downloads.waiting, 0)
  assert.ok(longest() < PIECE_BYTES * 1.5, 'no answer carries a whole file')
  // The runner is told a row and a place, and nothing that an agent wrote.
  assert.deepEqual(asked.filter(([call]) => call === 'linkFile')[0][1], { terminal: 't', file: { from: 'file', row: 'r', index: 0 } })
})

test('one that stops half way is refused and forgotten, as is one the runner refuses', async () => {
  let pieces = 0
  const { transport, downloads } = component({ 'r#0': bytes(PIECE_BYTES * 3) }, (call, { at }) => call === 'linkFilePiece' && at !== null && ++pieces === 2)
  await assert.rejects(transport.file('t', file(0)), /closed/)
  await assert.rejects(transport.file('t', file(9)), /refused/)
  await new Promise(done => setTimeout(done, 5))
  assert.equal(downloads.waiting, 0)
})

/// The phone's folder of pictures.
function phone() {
  const on = new Set()
  let n = 0
  return { on, save: async (_, kind) => { const uri = `${++n}.${kind}`; on.add(uri); return { uri, remove: () => on.delete(uri) } } }
}

test('a picture\'s file is kept for the next time, and goes with the connection once nothing draws it', async () => {
  const { on, save } = phone()
  const runner = new MemoryRunner()
  runner.files.set('file r#0', png(9, 9)).set('file r#1', png(8, 8))
  const files = new Files(runner, pictureKeeper(save))
  const here = new AbortController().signal
  const { blob } = await files.picture('t', file(0), here)
  await files.picture('t', file(1), here)
  assert.equal(files.held('t', file(0)).blob, blob)
  const free = blob.hold()
  files.dispose()
  assert.deepEqual([...on], ['1.png'], 'the one that is open stays')
  free()
  free()
  assert.deepEqual([...on], [])
  assert.equal(blob.hold(), null, 'and says that it has gone')
  await files.picture('t', file(1), here)
  assert.deepEqual([...on], [], 'one that comes after the end isn\'t kept')
})

test('the oldest files go as more come, and one whose bytes are no picture isn\'t kept', async () => {
  const { on, save } = phone()
  const runner = new MemoryRunner()
  for (let i = 0; i < 4; i++) runner.files.set(`file r#${i}`, png(9, 9, 30 * 1024 * 1024))
  runner.files.set('file r#9', bytes(50))
  const files = new Files(runner, pictureKeeper(save))
  const here = new AbortController().signal
  for (let i = 0; i < 4; i++) await files.picture('t', file(i), here)
  assert.deepEqual([...on], ['3.png', '4.png'])
  files.forget('t', file(3))
  assert.deepEqual([...on], ['3.png'])
  await assert.rejects(files.picture('t', file(9), here), /not a picture/)
  assert.equal(files.held('t', file(9)), null)
})

const drawn = (reply, files) => {
  const { parts, left } = placed(blocks(reply), files)
  return [parts.map(part => part.kind === 'picture' ? `[${part.file.name}|${part.alt}]` : `${part.kind}: ${part.kind === 'code' ? part.text : part.spans.map(span => span.text).join('')}`), left.map(each => each.name)]
}
const sent = (name, src, more = {}) => file(0, { name, src, ...more })

test('a reply\'s picture is where the reply names it, and one it names nowhere comes after', () => {
  const [a, b, c] = [sent('a', '/w/a.png'), sent('b', '/w/b (1).png'), sent('c', '/w/c.png')]
  assert.deepEqual(drawn('Before ![the Board](/w/a.png) after.\n\n- one ![](</w/b (1).png>)\n- two', [a, b, c]),
    [['para: Before ', '[a|the Board]', 'para:  after.', 'item: one ', '[b|]', 'item: two'], ['c']])
  // As Markdown writes them: a title, an escaped space, and a round bracket.
  assert.deepEqual(drawn('![x](/w/a%20b.png "Title")', [sent('a', '/w/a b.png')]), [['[a|x]'], []])
  assert.deepEqual(drawn('![x](/w/a(1).png)', [sent('a', '/w/a(1).png')]), [['[a|x]'], []])
})

test('a quote ends before a picture that is not in it, and holds one that is', () => {
  const [a, b] = [sent('a', '/w/a.png'), sent('b', '/w/b.png')]
  const { parts } = placed(blocks('> q\n\n![a](/w/a.png)'), [a])
  assert.deepEqual(parts.map(part => [part.kind, part.quote ?? 0]), [['quote', 1], ['picture', 0]])
  assert.equal(quoteEnd(parts, 0, 0), 1)
  const inside = placed(blocks('> q ![a](/w/a.png) more\n>\n> > ![b](/w/b.png)\n\nafter'), [a, b]).parts
  assert.deepEqual(inside.map(part => [part.kind, part.quote ?? 0]), [['quote', 1], ['picture', 1], ['quote', 1], ['picture', 2], ['para', 0]])
  assert.deepEqual([quoteEnd(inside, 0, 0), quoteEnd(inside, 3, 1)], [4, 4])
})

test('an address an agent wrote is never a picture, a link or a load: it is its alt text', () => {
  const [a] = [sent('a', '/w/a.png')]
  assert.deepEqual(drawn('See ![the chart](https://evil.example/x.png?q=secret) here', [a]), [['para: See the chart here'], ['a']])
  const [span] = blocks('![the chart](https://evil.example/x.png)')[0].spans
  assert.deepEqual([span.text, span.href], ['the chart', undefined])
  // A file the runner doesn't call a picture isn't drawn as one, and code is only code.
  assert.deepEqual(drawn('![a](/w/a.png)', [{ ...a, image: false }]), [['para: a'], ['a']])
  assert.deepEqual(drawn('`![a](/w/a.png)`\n\n```\n![a](/w/a.png)\n```', [a]), [['para: ![a](/w/a.png)', 'code: ![a](/w/a.png)'], ['a']])
})

test('a zoomed picture stays under the fingers, and over its stage', () => {
  const shot = { width: 1290, height: 2796 }, stage = { width: 390, height: 700 }
  const whole = fitted(shot, stage)
  assert.equal(whole.scale, 700 / 2796)
  const under = (at, point) => [(point.x - at.x) / at.scale, (point.y - at.y) / at.scale].map(Math.round)
  const point = { x: 20, y: -60 }
  const near = zoomed(whole, 1, point, shot, stage)
  assert.deepEqual([near.scale, under(near, point)], [1, under(whole, point)])
  const from = fingersOf([{ x: 0, y: 0 }, { x: 40, y: 0 }]), to = fingersOf([{ x: -20, y: 10 }, { x: 60, y: 10 }])
  const pinched = moved(near, from, to, shot, stage)
  assert.deepEqual([pinched.scale, under(pinched, to)], [2, under(near, from)])
  // No further out than whole, no further in than three times, and no edge inside the stage's.
  assert.deepEqual(moved(near, { ...from, apart: 4000 }, { ...from, apart: 1 }, shot, stage), whole)
  assert.equal(zoomed(near, 99, point, shot, stage).scale, 3)
  assert.deepEqual(within({ scale: 1, x: 9999, y: -9999 }, shot, stage), { scale: 1, x: 450, y: -1048 })
  assert.deepEqual(moved(whole, fingersOf([{ x: 0, y: 0 }]), fingersOf([{ x: 90, y: 90 }]), shot, stage), whole, 'one that is whole doesn\'t move')
  // Two taps go in and out again.
  assert.equal(tapped(whole, point, shot, stage).scale, 1)
  assert.deepEqual(tapped(near, point, shot, stage), whole)
  // An icon is no larger than it is, and still goes in.
  const icon = { width: 32, height: 32 }
  assert.deepEqual([fitted(icon, stage).scale, tapped(fitted(icon, stage), point, icon, stage).scale], [1, 2])
})

test('a photo of 48 million pixels is drawn at 16 million, and a screenshot at its own', () => {
  const { width, height } = drawnSize({ width: 8064, height: 6048 }, 3)
  assert.ok(Math.abs(width * 3 * height * 3 - 16e6) < 1)
  assert.deepEqual(drawnSize({ width: 1290, height: 2796 }, 3), { width: 430, height: 932 })
})
