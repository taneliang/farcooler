// The app's one list in Chrome in two workspaces' places (ov-2246), on one route as a tab's list is: each is made anew as its
// workspace comes on show, and starts where that one was left. test/kept-list-page.test.mjs runs it.

import { NavigationRouteContext } from '@react-navigation/native'
import { useMemo, useState, type ReactNode } from 'react'
import { AppRegistry, Text, View } from 'react-native'

import { KeptList } from '../../src/screens/kept-list'
import { SpotHere, type SpotKept } from '../../src/screens/spots'

type Spot = ReturnType<SpotKept['had']>
const ROUTE = { key: 'BoardList-1', name: 'BoardList' }
const spots: Record<string, Spot> = { a: null, b: { line: 'b 20', into: 0.5 }, c: null, chat: { line: 'chat 10', into: 0.25 } }
let set: (next: { workspace: string; width: number }) => void

function Page(): ReactNode {
  const [{ workspace, width }, setNow] = useState({ workspace: 'a', width: 320 })
  set = setNow
  const lines = useMemo(() => Array.from({ length: 60 }, (_, i) => `${workspace} ${i}`), [workspace])
  const kept = useMemo((): SpotKept => ({ of: workspace, had: () => spots[workspace], keep: spot => { spots[workspace] = spot } }), [workspace])
  return (
    <NavigationRouteContext.Provider value={ROUTE}>
      <SpotHere.Provider key={workspace} value={kept}>
        <View style={{ width, height: 400 }}>
          <KeptList testID="list" inverted={workspace === 'chat'} lines={lines} row={i => <View style={{ height: 40 }}><Text>{lines[i]}</Text></View>} />
        </View>
      </SpotHere.Provider>
    </NavigationRouteContext.Provider>
  )
}

const wait = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
const list = (): Element => document.querySelector('[data-testid="list"]')!
const top = (): number => Math.round(list().scrollTop)
async function walk(): Promise<object> {
  const shows = async (workspace: string, width = 320): Promise<number> => { set({ workspace, width }); await wait(1000); return top() }
  await wait(500)
  list().scrollTop = 300
  await wait(1300)
  // Another that was left elsewhere, one that was at its start, and the first again.
  const switched = [await shows('b'), await shows('c'), await shows('a')]
  await wait(2500)
  // The system scrolls it, right before the app hears of a new width. Put back, it is kept as it was, and not where that took it.
  list().scrollTop = 0
  await wait(100)
  const turned = [await shows('a', 400), spots.a]
  const inverted = await shows('chat')
  return { switched, turned, inverted }
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
AppRegistry.registerComponent('page', () => Page)
AppRegistry.runApplication('page', { rootTag: document.body.appendChild(document.createElement('div')) })
walk().then(said => say('walked', { said }), (e: Error) => say('failed', { why: e.stack }))
