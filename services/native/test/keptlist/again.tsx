// The app's one list in Chrome, inverted and made again on the same route, as a display that folds does to a ticket's
// Activity (ov-2351): out of sight until it is at its place, and then on show, also where the row that was read has moved
// among the others meanwhile. test/kept-list-page.test.mjs runs it.

import { NavigationRouteContext } from '@react-navigation/native'
import { useState, type ReactNode } from 'react'
import { AppRegistry, Text, View } from 'react-native'

import { KeptList } from '../../src/screens/kept-list'

const ROUTE = { key: 'Ticket-1', name: 'Ticket' }
const LINES = Array.from({ length: 100 }, (_, i) => `row ${i}`)
const without = LINES.filter(line => line !== 'row 34')
/// Each is the rows as the list is made again, having been read at row 34.
const CASES: Record<string, string[]> = {
  same: LINES,
  newer: [...without.slice(0, 3), 'row 34', ...without.slice(3)],
  older: [...without.slice(0, 80), 'row 34', ...without.slice(80)],
  gone: without,
}
let set: (next: { made: number; lines: string[] }) => void

function Page(): ReactNode {
  const [{ made, lines }, setNow] = useState({ made: 0, lines: LINES })
  set = setNow
  return (
    <NavigationRouteContext.Provider value={ROUTE}>
      <View style={{ width: 320, height: 400 }}>
        {/* Row 34 is the tallest, and was read further in than the next one is tall. */}
        <KeptList key={made} testID="list" inverted lines={lines} row={i => <View style={{ height: lines[i] === 'row 34' ? 100 : 40 }}><Text>{lines[i]}</Text></View>} />
      </View>
    </NavigationRouteContext.Provider>
  )
}

const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const list = (): Element => document.querySelector('[data-testid="list"]')!
async function walk(): Promise<object> {
  const read: Record<string, object> = {}
  let made = 0
  await wait(500)
  for (const [name, lines] of Object.entries(CASES)) {
    set({ made: ++made, lines: LINES })
    await wait(500)
    // To row 34, by way of the rows before it, which are made as they are come to. 80 into it is at the view's far edge.
    for (const y of [300, 600, 34 * 40 + 80 - 400]) { list().scrollTop = y; await wait(400) }
    // For longer than a scroll that no finger made is taken for the system's.
    await wait(1200)
    const from = Math.round(list().scrollTop)
    set({ made: ++made, lines })
    await wait(4000)
    read[name] = { from, to: Math.round(list().scrollTop), seen: getComputedStyle(list()).opacity }
    // Away from there, so that the next starts at rest.
    list().scrollTop = 0
    await wait(1200)
  }
  return read
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
AppRegistry.registerComponent('page', () => Page)
AppRegistry.runApplication('page', { rootTag: document.body.appendChild(document.createElement('div')) })
walk().then(read => say('walked', { said: { read } }), (e: Error) => say('failed', { why: e.stack }))
