/// The app's own frame, tabs and places (src/wiring/shell.tsx, tabs.tsx, place.ts)
/// in a browser, for tab-frame.test.mjs (ov-2120, ov-2091): turned, with the
/// tabs tapped, at the sizes and system edges it is given. The system's bar is a
/// stand-in with Android's or iOS's rules (system-tabs.tsx), and the pages are
/// plain ones to scroll and type in. The rest is the app's.

import { back, os, runs } from './platform'

import { DefaultTheme } from '@react-navigation/native'
import { Component, useEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, edgesOf, systemEdgesOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { NativeOrchestrator } from '../../src/screens/NativeOrchestrator'
import { AppLayout } from '../../src/shared/Frame'
import { usePlace } from '../../src/wiring/place'
import { Shell } from '../../src/wiring/shell'
import { Stack, type Screens } from '../../src/wiring/stack'
import type { TabPages } from '../../src/wiring/tabs'

interface Size { width: number; height: number; insets: Insets }
type Step = { turn: Size } | { tap: string } | { type: string; into?: string } | { scroll: string; to: number } | { ticket: string } | { back: true }

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, more: 'More', tabBar: 'Tabs', page: 'Page', pane: 'Orchestrator', orchestrator: 'Orchestrator' }
const nothing = (): void => {}

const thread = { thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Choose photos', files: 'Choose files' }, refused: {}, firstRun: { asks: [] } } as never

/// The app's own pane, on the stand-in runner's thread.
const pane = <NativeOrchestrator words={thread} workspace={WORKSPACE} openOnNeeds={() => false} onOpenNeeds={nothing} onOpenTicket={nothing} onOpenLanding={nothing} age={() => ''} notTaken="" local={null} />

/// A page to type in and scroll, by its name.
const page = (name: keyof Screens): ReactNode => (
  <Stack.Screen name={name as 'Needs'} options={{ title: name }}>
    {() => (
      <View testID={`page-${name}`} style={{ flex: 1 }}>
        <TextInput testID={`type-${name}`} />
        <ScrollView testID={`scroll-${name}`} style={{ height: 200, flexGrow: 0 }}><View style={{ height: 3000 }}><Text>{name}</Text></View></ScrollView>
      </View>
    )}
  </Stack.Screen>
)
const pages: TabPages = { NeedsTab: <>{page('Needs')}{page('Ticket')}</>, BoardTab: <>{page('Board')}{page('Ticket')}</>, LandingsTab: <>{page('Landings')}{page('Ticket')}</>, MoreTab: page('Home') }

let made = 0
/// Counts each time the pane is made: once, or it lost its place.
function Once({ children }: { children: ReactNode }): ReactNode {
  useEffect(() => { made++ }, [])
  return children
}

let turn: (size: Size) => void = nothing
let openTicket: (params: { id: string }) => void = nothing
function Window({ first }: { first: Size }): ReactNode {
  // One for each run: what is typed is in its store.
  const [glacier] = useState(() => nativeGlacier(fixtureRunner({ needs: '{}', board: '{}', landings: '{}' })))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  const layout = appLayoutOf(width, height, insets)
  // What useFrame says, for a window that isn't the browser's.
  const edges = (os === 'ios' ? systemEdgesOf : edgesOf)(layout, insets)
  const place = usePlace(layout.dock, true)
  openTicket = place.openTicket
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}><AppLayout.Provider value={layout}>
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height }}>
        <Shell frame={{ width, height, layout, dock: layout.dock, edges, headHeight: 0, setHeadHeight: nothing }} place={place} words={words} colors={DefaultTheme} pages={pages} space={null} onLeave={nothing}>
          <Once>{pane}</Once>
        </Shell>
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
  made = 0
  back.left = 0
  const look = (): object => ({
    died, box: box('pane-box'), pane: box('g-pane'), thread: threadBox(), typed: (find('pane-box') as HTMLTextAreaElement | null)?.value ?? null, made, left: back.left,
    tab: ['Orchestrator', 'NeedsTab', 'BoardTab', 'LandingsTab', 'MoreTab'].filter(name => shows(`tab-${name}`)).join(), bar: box('system-bar'), rail: box('nav-Needs'),
    // What is on the tab, its header's words, and what a page has kept.
    page: ['Needs', 'Board', 'Landings', 'Home', 'Ticket'].filter(name => shows(`page-${name}`)).join(),
    header: [...host.querySelectorAll<HTMLElement>('[role="heading"]')].filter(each => each.checkVisibility()).map(each => each.textContent),
    tabs: [...host.querySelectorAll<HTMLElement>('[role="tab"]')].filter(each => each.checkVisibility()).map(each => each.getAttribute('aria-label')),
    kept: ['Needs', 'Board'].filter(name => shows(`page-${name}`)).map(name => [(find(`type-${name}`) as HTMLInputElement).value, find(`scroll-${name}`)!.scrollTop]).flat(),
  })
  const root = createRoot(host)
  flushSync(() => root.render(<Died><Window first={first} /></Died>))
  // The first draw is the pane's: its box is there once the room is known.
  for (const end = Date.now() + 10_000; !died && !shows('pane-box') && Date.now() < end;) await new Promise(done => setTimeout(done, 50))
  const seen = [await settle(look)]
  for (const step of steps) {
    if ('turn' in step) flushSync(() => turn(step.turn))
    else if ('tap' in step) find(step.tap)?.click()
    else if ('scroll' in step) find(`scroll-${step.scroll}`)!.scrollTop = step.to
    else if ('ticket' in step) openTicket({ id: step.ticket })
    else if ('back' in step) back.heard.at(-1)?.()
    else {
      const field = find(step.into ? `type-${step.into}` : 'pane-box') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, step.type)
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
