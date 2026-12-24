/// The tab bar check's own frame (src/test-setup/TabFrame.tsx) in a browser, for
/// tab-frame.test.mjs (ov-2120): turned, with the tabs tapped, at the sizes
/// and system edges it is given. The system's bar is a stand-in with Android's
/// rules (android-tabs.tsx); the frame, its places and its tab router are real.

import { DefaultTheme } from '@react-navigation/native'
import { Component, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { View, type TextInput } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { MessageBox, stylesFor } from '../../src/screens/thread-parts'
import { AppLayout } from '../../src/shared/Frame'
import { useTheme } from '../../src/shared/theme'
import { TabFrame } from '../../src/test-setup/TabFrame'

interface Size { width: number; height: number; insets: Insets }
type Step = { turn: Size } | { tap: string } | { type: string }

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, more: 'More', tabBar: 'Tabs', pane: 'Orchestrator', needs: { title: 'Needs you', empty: 'Nothing' } } as never
const boardWords = { label: 'Board', tabs: 'Tabs', loading: 'Loading', empty: {} }
const glacier = nativeGlacier(fixtureRunner({ needs: '{}', board: '{}', landings: '{}' }))
const nothing = (): void => {}

/// The words are the pane's own, so a pane made again has none.
function Pane(): ReactNode {
  const theme = useTheme()
  const [text, setText] = useState('')
  const box = useRef<TextInput>(null)
  return <View style={{ flex: 1 }}><View style={{ flex: 1 }} /><MessageBox box={box} text={text} onText={setText} onSend={nothing} label="Message the orchestrator" sendLabel="Send" testID="pane" styles={stylesFor(theme)} theme={theme} /></View>
}

let turn: (size: Size) => void = nothing
function Window({ first }: { first: Size }): ReactNode {
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  const layout = appLayoutOf(width, height, insets)
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}><AppLayout.Provider value={layout}>
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height }}>
        <TabFrame dock={layout.dock} pane={<Pane />} words={words} boardWords={boardWords} workspace={WORKSPACE} theme={DefaultTheme} />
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

const settle = (): Promise<unknown> => new Promise(done => setTimeout(done, 200))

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
  died = null
  const look = (): object => ({
    died, box: box('pane-box'), pane: box('g-pane'), typed: (find('pane-box') as HTMLTextAreaElement | null)?.value ?? null, made: find('tabs-made')?.textContent ?? null,
    tab: ['Orchestrator', 'Needs', 'Board', 'Landings', 'More'].filter(name => shows(`tab-${name}`)).join(), bar: box('system-bar'), rail: shows('nav-Needs'),
  })
  const root = createRoot(host)
  flushSync(() => root.render(<Died><Window first={first} /></Died>))
  await settle()
  const seen = [look()]
  for (const step of steps) {
    if ('turn' in step) flushSync(() => turn(step.turn))
    else if ('tap' in step) find(step.tap)?.click()
    else {
      const field = find('pane-box') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, step.type)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await settle()
    seen.push(look())
  }
  root.unmount()
  host.remove()
  return seen
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const all = async (): Promise<object[][]> => {
  const out = []
  for (const each of JSON.parse(decodeURIComponent(document.title))) out.push(await run(each))
  return out
}
void all().then(runs => said('ran', { runs }), e => said('failed', { why: String(e?.stack ?? e) }))
