/// The app's own Board list in a browser, at each height it is asked for
/// (ov-2088), for board-list.test.mjs: 600 tickets in four groups, scrolled hard
/// from end to end, with the rows in the page counted at every change of it. The
/// list is react-native-web's FlatList, which picks its rows by the same sum as
/// React Native's; it is not a phone.

import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Text, View } from 'react-native'

import type { BoardLine } from '@farcooler/glacier-core/select/board'
import { boardKit } from '../../src/screens/board-kit'

const GROUP = 150
const lines = Array.from({ length: 604 }, (_, i): BoardLine => i % (GROUP + 1) ? `ticket:${i}` : `head:${i}`)
const heads = lines.flatMap((line, i) => line.startsWith('head:') ? [i] : [])
const row = (i: number): ReactNode => <View testID="row" style={{ flex: 1 }}><Text>{lines[i]}</Text></View>
const nothing = (): void => {}

let resize: (height: number) => void = nothing
function Listed({ first, rowHeight, headHeight, over }: { first: number; rowHeight: number; headHeight: number; over: number }): ReactNode {
  const [height, setHeight] = useState(first)
  resize = setHeight
  return (
    <View style={{ height, width: 390 }}>
      <boardKit.List label="Board" lines={lines} heads={heads} row={row} rowHeight={rowHeight} headHeight={headHeight} activeKey={null} onActive={nothing} onOpen={nothing} nextPage={null}
        head={over ? <View testID="over" style={{ height: over }} /> : undefined} />
    </View>
  )
}

const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))

/// The most rows at once in a list `heights[0]` tall, which is then each other height in turn, as a turned device's is.
async function measure(heights: number[], rowHeight: number, headHeight: number, over = 0): Promise<object> {
  const host = document.body.appendChild(document.createElement('div'))
  let most = 0, moved = 0
  const count = (): number => host.querySelectorAll('[data-testid="row"]').length
  const watch = new MutationObserver(() => { most = Math.max(most, count()); moved++ })
  watch.observe(host, { childList: true, subtree: true })
  const root = createRoot(host)
  flushSync(() => root.render(<Listed first={heights[0]} rowHeight={rowHeight} headHeight={headHeight} over={over} />))
  const first = count()
  const list = host.querySelector<HTMLElement>('[data-testid="board-list"]')!
  const end = (): number => list.scrollHeight - list.clientHeight
  /// Waits until rows fill the view, as they must once nothing scrolls.
  const filled = async (): Promise<void> => {
    const until = performance.now() + 10_000
    for (;;) {
      await frame()
      const view = list.getBoundingClientRect()
      const covered = [...host.querySelectorAll('[data-testid="row"], [data-testid="over"], [data-testid="board-foot"]')].map(each => each.getBoundingClientRect())
        .reduce((sum, row) => sum + Math.max(0, Math.min(row.bottom, view.bottom) - Math.max(row.top, view.top)), 0)
      if (covered > view.height - 1) return
      if (performance.now() > until) throw new Error(`${view.height} px of ${rowHeight} px rows: only ${covered} px of the view ever had rows`)
    }
  }
  /// And until the list has made every row it means to: none has come or gone for half a second.
  const settled = async (): Promise<void> => {
    await filled()
    for (let was = -1, since = performance.now(); performance.now() < since + 500; await frame()) {
      if (moved !== was) { was = moved; since = performance.now() }
    }
  }
  const sweep = async (step: number): Promise<void> => {
    for (let at = list.scrollTop + step; at > 0 && at < end(); at += step) { list.scrollTop = at; await frame() }
    list.scrollTop = step > 0 ? end() : 0
    await filled()
  }
  let reached = 0
  // Which cells the list holds at its top, part way down.
  list.scrollTop = end() / 2
  await settled()
  const stuck = [...host.querySelectorAll<HTMLElement>('*')].filter(each => getComputedStyle(each).position === 'sticky').map(each => each.textContent)
  const top = list.getBoundingClientRect().top
  const atTop = [...host.querySelectorAll<HTMLElement>('[data-testid="row"]')].filter(each => Math.abs(each.getBoundingClientRect().top - top) < 1).map(each => each.textContent)
  for (const height of heights) {
    // Turned part way down, so rows are kept above and below.
    list.scrollTop = end() / 2
    await settled()
    flushSync(() => resize(height))
    await settled()
    await sweep(height * 0.7)
    reached = Math.max(reached, ...[...host.querySelectorAll('[data-testid="row"]')].map(each => Number(each.textContent!.split(':')[1])))
    await sweep(-height * 1.6)
    await sweep(rowHeight * 10)
  }
  watch.disconnect()
  root.unmount()
  host.remove()
  return { heights, rowHeight, first, most, reached, stuck, atTop }
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const asked = JSON.parse(decodeURIComponent(document.title)) as [heights: number[], rowHeight: number, headHeight: number, over?: number][]
// One at a time: many at once are too slow to fill their windows, and would count too few.
const measured = async (): Promise<object[]> => {
  const all = []
  for (const each of asked) all.push(await measure(...each))
  return all
}
void measured().then(all => said('measured', { all }), e => said('failed', { why: String(e) }))
