// The app's one list in Chrome as its box gets taller while it is read, which iOS's large title does to a ticket's
// Activity as it shrinks (ov-2224, src/screens/large-title.ts). Inverted, as the Activity is, once `fromStart` and once
// not. test/kept-list-page.test.mjs runs it.

import { useState, type ReactNode } from 'react'
import { AppRegistry, Text, View } from 'react-native'

import { KeptList } from '../../src/screens/kept-list'

const LINES = Array.from({ length: 60 }, (_, i) => `row ${i}`)
let set: (box: { height: number; shown: boolean }) => void

function Page(): ReactNode {
  const [box, setBox] = useState({ height: 400, shown: true })
  set = setBox
  return (
    <View>
      {[true, false].map(fromStart => (
        <View key={String(fromStart)} style={{ width: 360, height: box.height, display: box.shown ? 'flex' : 'none' }}>
          <KeptList testID={fromStart ? 'from-start' : 'by-row'} inverted fromStart={fromStart} lines={LINES} row={i => <View style={{ height: 40 }}><Text>{LINES[i]}</Text></View>} />
        </View>
      ))}
    </View>
  )
}

const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const offsets = () => ['from-start', 'by-row'].map(id => Math.round(document.querySelector(`[data-testid="${id}"]`)!.scrollTop))
async function walk(): Promise<object> {
  await wait(500)
  for (const id of ['from-start', 'by-row']) document.querySelector(`[data-testid="${id}"]`)!.scrollTop = 300
  await wait(500)
  const read = offsets()
  set({ height: 452, shown: true })
  await wait(1200)
  const taller = offsets()
  // Behind another tab and back: it comes back to where it was left.
  set({ height: 452, shown: false })
  await wait(500)
  set({ height: 452, shown: true })
  await wait(1200)
  return { read, taller, back: offsets() }
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
AppRegistry.registerComponent('page', () => Page)
AppRegistry.runApplication('page', { rootTag: document.body.appendChild(document.createElement('div')) })
walk().then(said => say('walked', { said }), (e: Error) => say('failed', { why: e.stack }))
