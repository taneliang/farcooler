/// The tab bar check's own frame (src/test-setup/TabFrame.tsx) in a browser, for
/// tab-frame.test.mjs (ov-2120): turned, with the tabs tapped, at the sizes
/// and system edges it is given. The system's bar is a stand-in with Android's
/// or iOS's rules (system-tabs.tsx); the frame, its places and its tab router are real.

import { runs } from './platform'

import { DefaultTheme } from '@react-navigation/native'
import { Component, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { NativeOrchestrator } from '../../src/screens/NativeOrchestrator'
import { AppLayout } from '../../src/shared/Frame'
import { TabFrame } from '../../src/test-setup/TabFrame'

interface Size { width: number; height: number; insets: Insets }
type Step = { turn: Size } | { tap: string } | { type: string }

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, more: 'More', tabBar: 'Tabs', pane: 'Orchestrator', needs: { title: 'Needs you', empty: 'Nothing' } } as never
const boardWords = { label: 'Board', tabs: 'Tabs', loading: 'Loading', empty: {} }
const nothing = (): void => {}

const thread = { thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Choose photos', files: 'Choose files' }, refused: {}, firstRun: { asks: [] } } as never

/// The app's own pane, on the stand-in runner's thread.
const pane = <NativeOrchestrator words={thread} workspace={WORKSPACE} openOnNeeds={() => false} onOpenNeeds={nothing} onOpenTicket={nothing} onOpenLanding={nothing} age={() => ''} notTaken="" local={null} />

let turn: (size: Size) => void = nothing
function Window({ first }: { first: Size }): ReactNode {
  // One for each run: what is typed is in its store.
  const [glacier] = useState(() => nativeGlacier(fixtureRunner({ needs: '{}', board: '{}', landings: '{}' })))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  const layout = appLayoutOf(width, height, insets)
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}><AppLayout.Provider value={layout}>
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height }}>
        <TabFrame dock={layout.dock} pane={pane} words={words} boardWords={boardWords} workspace={WORKSPACE} theme={DefaultTheme} />
      </View>
    </AppLayout.Provider></GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>
  )
}

let died: string | null = null
class Died extends Component<{ children: ReactNode }> {
  state = { gone: false }
  static getDerivedStateFromError(): object { return { gone: true } }
  componentDidCatch(e: Error): void { died = e.message }
  render(): ReactNode { return this.state.gone ? null : this.props.children }
}

/// Waits until what `look` sees has stopped changing, ten seconds at most, and answers it.
async function settle(look: () => object): Promise<object> {
  let was = '', same = 0
  for (const end = Date.now() + 10_000; same < 3 && Date.now() < end;) {
    await new Promise(done => setTimeout(done, 100))
    const now = JSON.stringify(look())
    same = now === was ? same + 1 : 0
    was = now
  }
  return look()
}

/// The frame through `steps`, and what is on the screen after the first draw and after each.
async function run({ first, steps }: { first: Size; steps: Step[] }): Promise<object[]> {
  const host = document.body.appendChild(document.createElement('div'))
  const find = (id: string): HTMLElement | null => host.querySelector(`[data-testid="${id}"]`)
  const shows = (id: string): boolean => (find(id)?.getClientRects().length ?? 0) > 0
  const box = (id: string): number[] | null => {
    if (!shows(id)) return null
    const { left, top, right, bottom } = find(id)!.getBoundingClientRect()
    return [left, top, right, bottom].map(Math.round)
  }
  /// The list's own box, and how many lines it drew.
  const threadBox = (): object | null => {
    const list = host.querySelector('[aria-label="Thread"]')
    if (!list) return null
    const { left, top, right, bottom } = list.getBoundingClientRect()
    return { box: [left, top, right, bottom].map(Math.round), lines: list.querySelectorAll('[dir="auto"]').length }
  }
  died = null
  const look = (): object => ({
    died, box: box('pane-box'), pane: box('g-pane'), thread: threadBox(), typed: (find('pane-box') as HTMLTextAreaElement | null)?.value ?? null, made: find('tabs-made')?.textContent ?? null,
    tab: ['Orchestrator', 'Needs', 'Board', 'Landings', 'More'].filter(name => shows(`tab-${name}`)).join(), bar: box('system-bar'), rail: shows('nav-Needs'),
  })
  const root = createRoot(host)
  flushSync(() => root.render(<Died><Window first={first} /></Died>))
  // The first draw is the pane's: its box is there once the room is known.
  for (const end = Date.now() + 10_000; !died && !shows('pane-box') && Date.now() < end;) await new Promise(done => setTimeout(done, 50))
  const seen = [await settle(look)]
  for (const step of steps) {
    if ('turn' in step) flushSync(() => turn(step.turn))
    else if ('tap' in step) find(step.tap)?.click()
    else {
      const field = find('pane-box') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, step.type)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    seen.push(await settle(look))
  }
  root.unmount()
  host.remove()
  return seen
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const all = async (): Promise<object[][]> => {
  const out = []
  for (const each of runs) out.push(await run(each))
  return out
}
void all().then(runs => said('ran', { runs }), e => said('failed', { why: String(e?.stack ?? e) }))
