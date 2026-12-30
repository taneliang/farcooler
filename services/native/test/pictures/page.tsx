/// A conversation's pictures in a browser (ov-2205), for pictures-page.test.mjs: a ticket's Activity with 40 pictures in
/// it, over a stand-in runner that says what it was asked for, and a message box with a photo waiting. The list is
/// react-native-web's FlatList, which says which rows are in view by the same sum as React Native's; it is not a phone.

import { useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { nativeGlacier } from '../../src/glacier'
import { savePicture } from '../../src/picture-file'
import { Waiting } from '../../src/screens/attaching'
import { ticketKit } from '../../src/screens/ticket-kit'

const words = {
  attached: 'Attached files', remove: 'Remove {name}',
  files: { failed: 'Couldn’t load this file.', retry: 'Try again', load: 'Load Image ({size})', loading: 'Loading…', open: 'Open {name} at full size', actual: 'Actual Size', fit: 'Fit to Window', close: 'Close' },
} as unknown as ThreadWords

async function picture(width: number, height: number): Promise<Uint8Array> {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  const pen = canvas.getContext('2d')!
  pen.fillStyle = '#3a6ea5'
  pen.fillRect(0, 0, width, height)
  pen.fillStyle = '#f2c14e'
  pen.fillRect(width / 4, height / 4, width / 2, height / 2)
  return new Uint8Array(await (await new Promise<Blob>(done => canvas.toBlob(blob => done(blob!), 'image/png'))).arrayBuffer())
}

const COUNT = 40, SCREEN = { width: 390, height: 700 }
/// Newest last. Each has words over its picture, and every third is a reply that names its own, beside an address that is nobody's.
const rows = Array.from({ length: COUNT }, (_, i) => {
  const file = { from: 'file', row: `r${i}`, index: 0, name: `shot-${i}.png`, mime: 'image/png', size: '9 KB', image: true, auto: i !== COUNT - 2, fetchable: true, src: `/w/shot-${i}.png` }
  return i % 3 ? { id: `r${i}`, kind: 'files', text: `Row ${i}`, files: [file] }
    : { id: `r${i}`, kind: 'prose', text: `Row ${i} ![the screen](/w/shot-${i}.png) and ![nobody's](https://evil.example/x.png)`, files: [file] }
}) as unknown as Entity<'row'>[]

const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))
const wait = (ms: number): Promise<unknown> => new Promise(done => setTimeout(done, ms))
async function until<T>(what: string, look: () => T | null | undefined | false): Promise<T> {
  for (const end = performance.now() + 30_000; performance.now() < end; await frame()) {
    const found = look()
    if (found) return found
  }
  throw new Error(`never: ${what}`)
}
const all = (id: string, within: ParentNode = document): HTMLElement[] => [...within.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const pressed = (label: string, within: ParentNode = document): HTMLElement | undefined => [...within.querySelectorAll<HTMLElement>('[role="button"], button')].find(each => (each.ariaLabel ?? each.textContent) === label)

async function walk(): Promise<object> {
  const loads: string[] = []
  new PerformanceObserver(list => loads.push(...list.getEntries().map(each => each.name))).observe({ type: 'resource', buffered: true })
  const runner = new MemoryRunner()
  const shapes = [await picture(1290, 2796), await picture(1600, 900), await picture(400, 4000)]
  rows.forEach((_, i) => runner.files.set(`file r${i}#0`, shapes[i % 3]))
  const newest = `file r${COUNT - 1}#0`
  runner.files.delete(newest)
  let slow = false
  let let_go: (() => void)[] = []
  runner.onFile = () => slow ? new Promise(done => let_go.push(done)) : Promise.resolve()
  const glacier = nativeGlacier(runner, undefined, savePicture)
  const lines = rows.map(row => row.id)
  const { List, Body } = ticketKit

  function Page(): ReactNode {
    const photo = useMemo(() => [{ id: 1, name: 'IMG_1.png', mime: 'image/png', image: true, data: shapes[0] }, { id: 2, name: 'notes.txt', mime: 'text/plain', image: false, data: new Uint8Array(3) },
      { id: 3, name: 'not-one.png', mime: 'image/png', image: true, data: new Uint8Array(30) }], [])
    return (
      <View style={SCREEN}>
        <List label="Activity" lines={lines} activeKey={null} onActive={() => {}} onOpen={() => {}} onNearStart={() => {}}
          row={i => <View testID="row" style={{ padding: 8 }}><Body row={rows[i]} terminal="t" words={words} active={false} /></View>} />
        <Waiting draftKey="w" files={photo} words={words} />
      </View>
    )
  }
  const host = document.body.appendChild(document.createElement('div'))
  createRoot(host).render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, ...SCREEN }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><GlacierContext.Provider value={glacier}><Page /></GlacierContext.Provider></SafeAreaProvider>)

  const said: Record<string, unknown> = {}
  const list = await until('the list', () => all('ticket-activity')[0])
  // The newest can't be read, the one before is large and waits to be asked for, and the rest near are drawn.
  await until('one that failed', () => all('picture-failed')[0])
  await until('one that is drawn', () => all('picture').length > 1)
  await wait(400)
  said.first = [...runner.fetched]
  said.made = all('row').length
  said.failed = all('picture-failed')[0].innerText
  said.asking = all('picture-asking')[0]?.innerText
  said.text = all('row').map(each => each.innerText).find(each => each.includes('nobody'))

  // Try again, now that it can be read, and the large one.
  runner.files.set(newest, shapes[0])
  pressed('Try again')!.click()
  await until('the retried', () => !all('picture-failed').length && all('picture', all('row')[0]).length)
  pressed('Load Image (9 KB)')!.click()
  await until('the large one', () => !all('picture-asking').length)
  await wait(100)

  // Scrolled up among pictures that come late: what is on the screen stays where it is as each arrives.
  slow = true
  list.scrollTop = Math.sign(list.scrollTop || 1) * 2600
  list.dispatchEvent(new Event('scroll'))
  const onScreen = (): HTMLElement[] => all('row').filter(each => { const at = each.getBoundingClientRect(), view = list.getBoundingClientRect(); return at.bottom > view.top + 1 && at.top < view.bottom - 1 })
  await until('pictures on their way', () => let_go.length === 3 && onScreen().some(each => all('picture-loading', each).length))
  await wait(300)
  const reading = onScreen()
  const places = (): number[][] => reading.map(each => { const { top, height } = each.getBoundingClientRect(); return [Math.round(top), Math.round(height)] })
  const before = places()
  slow = false
  let_go.splice(0).forEach(go => go())
  await until('all of them', () => onScreen().every(each => all('picture', each).length))
  await wait(300)
  said.moved = JSON.stringify(places()) !== JSON.stringify(before) && { before, after: places() }
  said.asked = new Set(runner.fetched).size
  said.twice = runner.fetched.filter((each, i) => runner.fetched.indexOf(each) !== i)

  // Full screen: whole, in to its actual size, out again, and away.
  const [one] = all('picture', reading[0])
  said.label = one.ariaLabel
  one.click()
  const image = await until('the viewer', () => all('viewer-picture')[0])
  const stage = all('viewer-stage')[0]
  await until('its size', () => image.getBoundingClientRect().height > 0)
  await wait(400)
  const width = (): number => Math.round(image.getBoundingClientRect().width)
  const fits = (): boolean => { const a = image.getBoundingClientRect(), b = stage.getBoundingClientRect(); return a.width <= b.width + 1 && a.height <= b.height + 1 }
  said.whole = fits()
  const small = width()
  pressed('Actual Size')!.click()
  await until('the zoom', () => width() > small * 1.5)
  said.actual = width()
  // A finger moves it, and two taps take it back.
  const { left } = image.getBoundingClientRect()
  const middle = stage.getBoundingClientRect(), x = middle.x + middle.width / 2, y = middle.y + middle.height / 2
  const touch = (type: string, x: number, y: number): void => {
    const each = new Touch({ identifier: 1, target: stage, clientX: x, clientY: y, pageX: x, pageY: y })
    const on = type === 'touchend' ? [] : [each]
    stage.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: on, targetTouches: on, changedTouches: [each] }))
  }
  touch('touchstart', x, y); touch('touchmove', x - 30, y); touch('touchmove', x - 60, y); touch('touchend', x - 60, y)
  await wait(60)
  said.dragged = Math.round(image.getBoundingClientRect().left - left)
  for (let i = 0; i < 2; i++) { touch('touchstart', x, y); touch('touchend', x, y) }
  await until('whole again', fits)
  pressed('Close')!.click()
  await until('the way back', () => !all('viewer').length)

  // What waits to be sent.
  await until('the photo', () => all('waiting-picture').some(each => each.querySelector('img')))
  said.waiting = all('waiting-picture').map(each => each.ariaLabel)
  said.names = ['IMG_1.png', 'notes.txt', 'not-one.png'].filter(name => [...document.querySelectorAll('div')].some(each => each.textContent === name && !each.children.length))
  said.loads = loads.filter(each => !/^(file|blob):/.test(each))
  return said
}

const tell = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
void walk().then(said => tell('walked', { said }), e => tell('failed', { why: `${String(e)} ${document.body.innerText.slice(0, 600)}` }))
