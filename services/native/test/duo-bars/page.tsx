/// The app's own frame, tabs and chat on an iPhone Duo's two displays, for duo-bars.test.mjs (ov-2234): folded, opened,
/// turned, another tab, the chat over them, and a keyboard that went unsaid. iOS's bars are a stand-in that does what the Duo's pictures had
/// (tab-frame/system-tabs.tsx, `unsettle`), and its keyboard one that React Native hears as it does iOS's.

import '../tab-frame/platform'

import { DefaultTheme } from '@react-navigation/native'
import { useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Dimensions, Keyboard, KeyboardAvoidingView, Text, TextInput, View } from 'react-native'
import { SafeAreaFrameContext, SafeAreaInsetsContext } from 'react-native-safe-area-context'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { GlacierContext, useTopic } from '@farcooler/glacier-core/select/hooks'
import { appLayoutOf, type Insets } from '@farcooler/glacier-core/select/layout'
import { WORKSPACE } from '../../src/fixture'
import { nativeGlacier } from '../../src/glacier'
import { fixtureRunner } from '../../src/runner'
import { conversationOf } from '../../src/wiring/chat'
import { usePlace } from '../../src/wiring/place'
import { Shell } from '../../src/wiring/shell'
import { Stack, type Screens, type Wired } from '../../src/wiring/stack'
import type { TabPages } from '../../src/wiring/tabs'
import { unsettle } from '../tab-frame/system-tabs'
import { animated } from './from-react-native'

unsettle()

interface Size { width: number; height: number; insets: Insets }
/// `away` folds with the keyboard gone first, `bounce` folds and goes back before anything is at rest, `blur` lets go of
/// the box (`then` a moment after the step before it, with no rest), and a tap `closes` the keyboard as it changes tab.
export type Step = { turn: Size; then?: 'blur' } | { tap: string } | { away: 'work'; closes: 'blur' | 'unsaid' } | { chat: true } | { keyboard: number } | { away: Size } | { bounce: Size } | { blur: true }

/// The window React Native says there is, which is what `useWindowDimensions` reads: Chrome's own never changes here.
let shownAt = { width: 0, height: 0, scale: 1, fontScale: 1 }
const resized = new Set<(said: { window: typeof shownAt }) => void>()
Object.assign(Dimensions, {
  get: () => shownAt,
  addEventListener: (_: string, hear: (said: { window: typeof shownAt }) => void) => { resized.add(hear); return { remove: () => resized.delete(hear) } },
})
const sizeTo = ({ width, height }: { width: number; height: number }): void => {
  shownAt = { ...shownAt, width, height }
  resized.forEach(hear => hear({ window: shownAt }))
}

/// The keyboard: who hears of it, and whether something is typed into. The view that keeps clear of it is React Native's
/// own (metro.config.js), but for how much room that takes: the keyboard's height, whatever the page's geometry.
let focused = false
const heard: Record<string, Set<(event: object) => void>> = { keyboardWillShow: new Set(), keyboardWillHide: new Set() }
;(Keyboard as unknown as { addListener: unknown }).addListener = (name: string, hear: (event: object) => void) => {
  heard[name]?.add(hear)
  return { remove: () => heard[name]?.delete(hear) }
}
const comes = (height: number): void => heard.keyboardWillShow.forEach(hear => hear({ duration: 250, easing: 'keyboard', endCoordinates: { height } }))
;(TextInput as unknown as { State: object }).State = { ...(TextInput as unknown as { State?: object }).State, currentlyFocusedInput: () => focused ? {} : null }
Object.assign(KeyboardAvoidingView.prototype, {
  async _relativeKeyboardHeight(this: { _frame: object | null }, keyboard: { height: number }) {
    return this._frame ? keyboard.height : 0
  },
})

const words = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, switchWorkspace: '', tabBar: 'Tabs', page: 'Page', pane: 'Orchestrator', orchestrator: 'Orchestrator' }
const nothing = (): void => {}
const thread = { quiet: { one: '{what}, {time}', many: '{n} {what}, {time}', mixed: 'updates' }, openOnNeeds: 'Open on Needs you', openOnTicket: 'On the ticket', reply: 'Reply', thread: 'Thread', composer: 'Message the orchestrator', send: 'Send', stop: 'Stop', attach: 'Attach files', attachFrom: { photos: 'Choose photos', files: 'Choose files' }, refused: {}, firstRun: { asks: [] } } as never
const loaded = { words: { ...words, thread, chats: { title: 'Workspaces', label: 'Your workspaces', opening: '', empty: '', none: '', pin: '', unpin: '', pinned: '', read: '', markRead: '', unread: '', back: 'Workspaces', full: 'Full screen', nothing: '', yesterday: '', elsewhere: { one: '', many: '' } }, needs: { refused: '', title: 'Needs you', label: 'Items', ages: { now: '', m: '', h: '', d: '' } } } } as unknown as Wired['loaded']
const NEEDS = JSON.stringify({ changes: { need: { put: Array.from({ length: 28 }, (_, i) => ({
  id: `n${i}`, v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: i, key: `ov-${i}`, title: `Need ${i}`, about: 'Decision', body: `Need ${i}`, since: 1, workspace: WORKSPACE, text: `Need ${i}`, counted: true, glyph: 'ask', answers: [],
})) } } } as { changes: Changes })

const page = (name: keyof Screens): ReactNode => <Stack.Screen name={name as 'Needs'} options={{ title: name }}>{() => <Text>{name}</Text>}</Stack.Screen>
const PAGES: TabPages = { HomeTab: page('Home'), NeedsTab: <>{page('Needs')}{page('Need')}</>, BoardTab: page('Board'), LandingsTab: page('Landings') }

function Asked(): null {
  useTopic({ kind: 'needs' })
  return null
}

let turn: (size: Size) => void = nothing
/// One workspace, whose chat has the whole display: Workspaces beside it is the walk's (scripts/nav-walk.mjs).
const CLOCK = { read: () => 0, subscribe: () => nothing }
const LISTED = [WORKSPACE], KEPT = { full: true, spaces: {} }, SPACES = { rows: [], pin: nothing, read: nothing }
function Window({ first }: { first: Size }): ReactNode {
  const [glacier] = useState(() => nativeGlacier(fixtureRunner({ needs: NEEDS, board: '{}', landings: '{}' })))
  const [{ width, height, insets }, setSize] = useState(first)
  turn = size => { sizeTo(size); setSize(size) }
  const layout = appLayoutOf(width, height, insets)
  const columns = layout.list !== undefined
  const place = usePlace({ source: null, glacier, workspace: WORKSPACE, listed: LISTED, kept: KEPT, columns, first: 'chat' })
  const frame = { width, height, insets, fold: null, beside: null, fits: false, onBeside() {}, onNav() {}, layout, columns, edges: { left: 0, right: 0, bottom: 0 }, narrow: true }
  const app = { loaded, address: null, runner: { phone: null }, connection: { at: null, source: null }, workspace: WORKSPACE, spaces: SPACES, clock: CLOCK, frame, place } as unknown as Wired
  return (
    <SafeAreaFrameContext.Provider value={{ x: 0, y: 0, width, height }}><SafeAreaInsetsContext.Provider value={insets}><GlacierContext.Provider value={glacier}>
      <Asked />
      <View testID="window" style={{ position: 'absolute', top: 0, left: 0, width, height, overflow: 'hidden' }}>
        <Shell app={app} colors={DefaultTheme} pages={PAGES}>{conversationOf(app)}</Shell>
      </View>
    </GlacierContext.Provider></SafeAreaInsetsContext.Provider></SafeAreaFrameContext.Provider>
  )
}

const said = (type: string, data: object): void => (window as unknown as { __native(text: string): void }).__native(JSON.stringify({ type, data }))
const sleep = (ms: number): Promise<unknown> => new Promise(done => setTimeout(done, ms))
/// Longer than the system is late and the app waits (tabs.tsx, settled.ts), and a frame or two.
const REST_MS = 1600
/// Sooner than the app takes a window to be at rest (settled.ts), and than the system says its size (system-tabs.tsx).
const MOMENT_MS = 50
const BOUNCE_MS = 350

async function run({ first, steps }: { first: Size; steps: Step[] }): Promise<object[]> {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  focused = false
  sizeTo(first)
  flushSync(() => root.render(<Window first={first} />))
  let size = first
  const turnTo = (next: Size): void => { size = next; flushSync(() => turn(next)) }
  const by = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
  const typedInto = (): HTMLElement => by('pane-box')
  /// The box lets go, and iOS says nothing of the keyboard. A headless page has no focus of its own, so the browser says
  /// nothing of a box that lets go: the word is sent here.
  const blur = (): void => {
    focused = false
    const box = typedInto()
    flushSync(() => { box.blur(); box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  }
  const shown = (el: Element): boolean => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"]')
  const box = (el: Element | undefined): number[] | null => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }
  const one = (query: string): Element | undefined => [...host.querySelectorAll(query)].find(shown)
  const look = (): object => ({
    bar: box(one('[data-testid="system-bar"]')),
    typed: box(one('[data-testid="pane-box"]')),
    animated: animated.count,
    column: box(one('[data-testid="chat-column"]')),
    strip: box(one('[data-testid="strip"]')),
    title: box([...host.querySelectorAll('[role="heading"]')].find(el => shown(el) && el.textContent === 'Orchestrator')),
    badges: [...host.querySelectorAll('[role="tab"][data-testid^="bar-"]')].map(el => `${el.getAttribute('data-testid')!.slice(4)}:${el.getAttribute('aria-label')!.split(', ')[1] ?? ''}`).filter(each => !each.endsWith(':')),
  })
  await sleep(REST_MS)
  const seen = [look()]
  for (const step of steps) {
    if ('turn' in step) {
      turnTo(step.turn)
      if (step.then) { await sleep(MOMENT_MS); blur() }
    } else if ('tap' in step) by(`bar-${step.tap}`).click()
    else if ('chat' in step) one('[data-testid="strip-chat"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    else if ('closes' in step) {
      if (step.closes === 'blur') blur()
      else focused = false
      by('to-work').click()
    } else if ('keyboard' in step) {
      focused = true
      flushSync(() => { typedInto().focus({ preventScroll: true }); comes(step.keyboard) })
    } else if ('blur' in step) blur()
    else if ('bounce' in step) {
      const back = size
      turnTo(step.bounce)
      await sleep(BOUNCE_MS)
      turnTo(back)
    }
    // Folded or opened with the keyboard going as it does, and iOS says nothing.
    else { focused = false; turnTo(step.away) }
    await sleep(REST_MS)
    seen.push(look())
  }
  root.unmount()
  host.remove()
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
