// The app's one list in Chrome, at rest under iOS's header while its window is made wider and taller, as a Mac's is
// (ov-2305). As it is laid out again the system moves it, as the Mac did the Board and Landings. A browser has no place
// above a list's start, so rest is 0 here. test/kept-list-page.test.mjs runs it.

import './ios'

import { HeaderHeightContext } from '@react-navigation/elements'
import { useState, type ReactNode } from 'react'
import { AppRegistry, Text, View } from 'react-native'

import { KeptList } from '../../src/screens/kept-list'

const LINES = Array.from({ length: 60 }, (_, i) => `row ${i}`)
const HEADER = 78
let set: (box: { width: number; height: number }) => void

function Page(): ReactNode {
  const [box, setBox] = useState({ width: 320, height: 400 })
  set = setBox
  return (
    <HeaderHeightContext.Provider value={HEADER}>
      <View style={box}>
        <KeptList testID="list" lines={LINES} row={i => <View style={{ height: 40 }}><Text>{LINES[i]}</Text></View>} />
      </View>
    </HeaderHeightContext.Provider>
  )
}

const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))
async function walk(): Promise<number[]> {
  await wait(500)
  const list = document.querySelector('[data-testid="list"]')!
  const read: number[] = []
  for (const box of [{ width: 400, height: 400 }, { width: 400, height: 480 }]) {
    set(box)
    // Once the list has heard its new size, the system's own scroll.
    for (let n = 0; n < 6; n++) await frame()
    list.scrollTop = 46
    await wait(3500)
    read.push(Math.round(list.scrollTop))
  }
  // And one that the person scrolls, long after, stays where they put it.
  list.scrollTop = 300
  await wait(500)
  read.push(Math.round(list.scrollTop))
  return read
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
AppRegistry.registerComponent('page', () => Page)
AppRegistry.runApplication('page', { rootTag: document.body.appendChild(document.createElement('div')) })
walk().then(read => say('walked', { said: { read } }), (e: Error) => say('failed', { why: e.stack }))
