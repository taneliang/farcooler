/// The app's own frame, tabs and pane on an iPhone Duo's two displays, for duo-bars.test.mjs (ov-2234): folded, opened,
/// turned, another tab, and a keyboard that went unsaid. iOS's bars are a stand-in that does what the Duo's pictures had
/// (tab-frame/system-tabs.tsx, `unsettle`), and its keyboard one that React Native hears as it does iOS's.

import '../tab-frame/platform'

import { DefaultTheme } from '@react-navigation/native'
import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Keyboard, Text, TextInput, View } from 'react-native'
import KeyboardAvoidingView from 'react-native-web/dist/exports/KeyboardAvoidingView'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { GlacierContext, useTopic } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, systemEdgesOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { AppLayout } from '../../src/shared/Frame'
import { conversationOf } from '../../src/wiring/pane'
import { usePlace } from '../../src/wiring/place'
import { useQuestion } from '../../src/wiring/question'
import { Shell } from '../../src/wiring/shell'
import { Stack, type Screens, type Wired } from '../../src/wiring/stack'
import type { TabPages } from '../../src/wiring/tabs'
import { unsettle } from '../tab-frame/system-tabs'

unsettle()

interface Size { width: number; height: number; insets: Insets }
type Step = { turn: Size } | { tap: string } | { keyboard: number } | { away: Size }

/// The keyboard: how much room it takes of the pane, who hears of it, and whether something is typed into.
let focused = false
const heard: Record<string, Set<(height: number) => void>> = { keyboardWillShow: new Set(), keyboardWillHide: new Set() }
;(Keyboard as unknown as { addListener: unknown }).addListener = (name: string, hear: (height: number) => void) => {
  heard[name]?.add(hear)
  return { remove: () => heard[name]?.delete(hear) }
}
;(TextInput as unknown as { State: object }).State = { ...(TextInput as unknown as { State?: object }).State, currentlyFocusedInput: () => focused ? {} : null }
/// React Native's iOS box: it keeps the height iOS last said until iOS says the keyboard is leaving.
Object.assign(KeyboardAvoidingView.prototype, {
  componentDidMount(this: any) {
    const to = (height: number): void => { this.kept = height; this.forceUpdate() }
    heard.keyboardWillShow.add(to)
    heard.keyboardWillHide.add(() => to(0))
  },
  componentWillUnmount() {},
  render(this: any) {
    const { enabled = true, behavior, keyboardVerticalOffset, style, ...rest } = this.props
    return <View {...rest} style={[style, { paddingBottom: (enabled && this.kept) || 0 }]} />
  },
})

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, switchWorkspace: '', tabBar: 'Tabs', page: 'Page', pane: 'Orchestrator', orchestrator: 'Orchestrator' }
const nothing = (): void => {}
const thread = { quiet: { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' }, openOnNeeds: 'Open on Needs you', openOnTicket: 'On the ticket', reply: 'Reply', thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Choose photos', files: 'Choose files' }, refused: {}, firstRun: { asks: [] } } as never
const loaded = { words: { ...words, thread, needs: { refused: '', title: 'Needs you', label: 'Items', ages: { now: '', m: '', h: '', d: '' } } } } as unknown as Wired['loaded']
const NEEDS = JSON.stringify({ changes: { need: { put: Array.from({ length: 28 }, (_, i) => ({
  id: `n${i}`, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: i, key: `ov-${i}`, title: `Need ${i}`, about: 'Decision', body: `Need ${i}`, since: 1, workspace: WORKSPACE, text: `Need ${i}`, counted: true, glyph: 'ask', answers: [],
})) } } } as { changes: Changes })

const page = (name: keyof Screens): ReactNode => <Stack.Screen name={name as 'Needs'} options={{ title: name }}>{() => <Text>{name}</Text>}</Stack.Screen>
const PAGES: TabPages = { HomeTab: page('Home'), NeedsTab: page('Needs'), BoardTab: page('Board'), LandingsTab: page('Landings') }

function Asked(): null {
  useTopic({ kind: 'needs' })
  return null
}

let turn: (size: Size) => void = nothing
function Window({ first }: { first: Size }): ReactNode {
  const [glacier] = useState(() => nativeGlacier(fixtureRunner({ needs: NEEDS, board: '{}', landings: '{}' })))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = setSize
  const layout = appLayoutOf(width, height, insets)
  const edges = systemEdgesOf(layout, insets)
  const place = usePlace(layout.dock, layout.list !== undefined, true)
  const frame = { width, height, insets, fold: null, layout, dock: layout.dock, edges, headHeight: 0, setHeadHeight: nothing }
  const question = useQuestion(loaded.words, layout.list === undefined ? layout.dock : null, place)
  const app = { loaded, address: null, connection: { source: null }, workspace: WORKSPACE, frame, place, question, opening: { onOpenTicket: nothing, onOpenLanding: nothing } } as unknown as Wired
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}><AppLayout.Provider value={layout}>
      <Asked />
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height, overflow: 'hidden' }}>
        <Shell frame={frame} place={place} words={words} colors={DefaultTheme} pages={PAGES} space={null} onLeave={nothing}>{conversationOf(app)}</Shell>
      </View>
    </AppLayout.Provider></GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>
  )
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const sleep = (ms: number): Promise<unknown> => new Promise(done => setTimeout(done, ms))
/// Longer than the system is late and the app waits (tabs.tsx, settled.ts), and a frame or two.
const REST_MS = 1600

async function run({ first, steps }: { first: Size; steps: Step[] }): Promise<object[]> {
  const host = document.body.appendChild(document.createElement('div'))
  flushSync(() => createRoot(host).render(<Window first={first} />))
  const shown = (el: Element): boolean => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  const box = (el: Element | undefined): number[] | null => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }
  const one = (query: string): Element | undefined => [...host.querySelectorAll(query)].find(shown)
  const look = (): object => ({
    bar: box(one('[data-testid="system-bar"]')),
    typed: box(one('[data-testid="pane-box"]')),
    column: box(one('[data-testid="column-open"]')),
    title: box([...host.querySelectorAll('[role="heading"]')].find(el => shown(el) && el.textContent === 'Orchestrator')),
    badges: [...host.querySelectorAll('[role="tab"][data-testid^="bar-"]')].map(el => `${el.getAttribute('data-testid')!.slice(4)}:${el.getAttribute('aria-label')!.split(', ')[1] ?? ''}`).filter(each => !each.endsWith(':')),
  })
  await sleep(REST_MS)
  const seen = [look()]
  for (const step of steps) {
    if ('turn' in step) flushSync(() => turn(step.turn))
    else if ('tap' in step) host.querySelector<HTMLElement>(`[data-testid="bar-${step.tap}"]`)!.click()
    else if ('keyboard' in step) { focused = true; flushSync(() => heard.keyboardWillShow.forEach(hear => hear(step.keyboard))) }
    // Folded or opened with the keyboard going as it does, and iOS says nothing.
    else { focused = false; flushSync(() => turn(step.away)) }
    await sleep(REST_MS)
    seen.push(look())
  }
  return seen
}

void (async () => {
  const { runs } = JSON.parse(decodeURIComponent(document.title)) as { runs: { first: Size; steps: Step[] }[] }
  try {
    const ran = []
    for (const each of runs) ran.push(await run(each))
    said('ran', { ran })
  } catch (e) {
    said('failed', { why: String((e as Error).stack) })
  }
})()
