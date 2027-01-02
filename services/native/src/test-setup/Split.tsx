/// The trial of Apple's own split view (ov-2274, reports/ov-2274): the app's window on react-native-screens' Split.Host,
/// which is UISplitViewController. It takes the place of wiring/shell.tsx in a test build launched with `-fcSplit`, and is
/// in no other build. The model, the screens and the navigator are the app's own: only what holds the columns differs.
///
/// | Column | Holds |
/// |---|---|
/// | primary | a sidebar: the workspace, its chat and its four lists |
/// | supplementary | the list of the tab chosen, as wiring/columns.tsx draws it |
/// | secondary | what is opened from it, handed over by wiring/columns.tsx (`OpenAway`) |
/// | inspector | the chat |
///
/// - `-fcSplit both` leaves the navigation bar that Split.Host puts over each column. `-fcSplit one` hides it, with a native
///   view of ours that only the trial's build has (test/split/module), and the pages keep their own.
/// - The columns' widths are docs/mac-app.md's. How many show, and over or beside, is left to the system, to see what it does.
/// - What happened is one line of JSON, in the local log, where the walks read it: on the screen (`split-said`, for Chrome's) it
///   is under the chat's modal, where a UI test sees nothing.

import { NavigationContainer } from '@react-navigation/native'
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, View, type ViewProps } from 'react-native'
import { SafeAreaView, Split, type SplitHostCommands } from 'react-native-screens/experimental'

import { Icon } from '../icons/Icon'
import { Clear, HEAD } from '../screens/header'
import { ICONS } from '../shared/icons'
import { PaneShows } from '../shared/shows'
import { Text } from '../shared/text'
import { useTheme } from '../shared/theme'
import { ColumnsHere, Foot, OpenAway, type Away } from '../wiring/columns'
import type { Shell } from '../wiring/shell'
import { DrawnStrip, useCount } from '../wiring/strip'
import { PLACE_OF, TAB_IDS, tabTitle } from '../wiring/tab-names'
import { createTabNavigator } from '../wiring/tab-navigator.web'
import { AppTabs } from '../wiring/tabs'
import { isUp, outOf } from '../wiring/ways'
import { spaceOf } from '../wiring/whose'
import { note } from './note'

export type Bars = 'both' | 'one'
type Name = 'sidebar' | 'list' | 'open' | 'chat'

/// What UIKit itself says of the split view. Null in a build without the trial's module.
const Native = Platform.OS === 'ios' ? requireOptionalNativeModule<{ facts(): Promise<{ collapsed?: boolean; width?: number; columns?: Partial<Record<Name, number[]>> }> }>('FcSplit') : null
/// Hides the bar that Split.Host puts over the column it is in.
const ColumnBar: ComponentType<ViewProps & { hidden: boolean }> | null = Native ? requireNativeViewManager('FcSplit', 'ColumnBar') : null

/// The tabs are the sidebar's to choose, so the navigator has no bar: each tab's page is made as it is first shown, and kept.
const Pages = createTabNavigator()

/// docs/mac-app.md's widths, in a Mac window's points: the app's own there, in the Mac's idiom (ov-2280). Run 52937007539
/// was in the iPad's, and had them divided by its 77%.
const MAC = Platform.OS === 'ios' && Platform.isMacCatalyst
const WIDTHS = {
  minimumPrimaryColumnWidth: 180, preferredPrimaryColumnWidthOrFraction: 220, maximumPrimaryColumnWidth: 320,
  minimumSupplementaryColumnWidth: 260, preferredSupplementaryColumnWidthOrFraction: 320, maximumSupplementaryColumnWidth: 480,
  minimumSecondaryColumnWidth: 340,
  minimumInspectorColumnWidth: 300, preferredInspectorColumnWidthOrFraction: 380, maximumInspectorColumnWidth: 520,
}
/// The chat keeps a column of its own from here: a Mac's 1440, and a 13-inch iPad on its side.
const FOUR = MAC ? 1440 : 1300

/// Always two parts, folded or not: which of them shows then is the system's to do.
const APART = { columns: { list: 0, gap: 0, stack: null }, left: 0 }

/// What the columns did, for the report. `made` is how often each one's content was made: once, unless its state was lost.
interface Seen { width: number; height: number; made: number; shows: boolean }

/// What each tab has open, drawn in the secondary column.
type Opened = ReadonlyMap<string, { on: boolean; page: ReactNode }>
function openedStore() {
  let all: Opened = new Map()
  const heard = new Set<() => void>()
  return {
    read: () => all,
    subscribe(listener: () => void) { heard.add(listener); return () => { heard.delete(listener) } },
    set(id: string, now: { on: boolean; page: ReactNode } | null) {
      const next = new Map(all)
      if (now) next.set(id, now)
      else next.delete(id)
      all = next
      heard.forEach(listener => listener())
    },
  }
}

export function SplitShell({ bars, app, colors, pages, pageLayout, children, onReady, after }: Parameters<typeof Shell>[0] & { bars: Bars }): ReactNode {
  const { frame: { width, height, columns, fold }, place, workspace, loaded: { words } } = app
  const t = useTheme()
  const host = useRef<SplitHostCommands>(null)
  const whose = spaceOf(app, 'split')
  const [folded, setFolded] = useState(false)
  // The chat has a column of its own, which the model knows nothing of, or is over the work, which is the model's. An open
  // one stays open from one to the other: it is drawn as it was until the model has it, so that no turn puts it away.
  const four = width >= FOUR
  const [kept, keep] = useState(true)
  const [beside, setBeside] = useState(four)
  const up = isUp(place.screen), chat = beside ? kept : up
  const opened = place.open !== null
  const { toChat, work, down } = place, over = place.screen === 'over'
  const uncover = useCallback((): void => (over ? down : work)(), [over, down, work])
  useLayoutEffect(() => {
    if (!four && beside && kept) toChat()
    // Asked for beside its column, as by the strip, or open over the work as the window widened.
    if (four && up) { keep(true); uncover() }
    setBeside(four)
  }, [four, beside, kept, up, toChat, uncover])

  const seen = useRef<Partial<Record<Name, Seen>>>({}), heard = useRef<string[]>([])
  const [said, setSaid] = useState('')
  const tell = useCallback((what?: string): void => {
    if (what) heard.current = [...heard.current.slice(-59), what]
    setSaid(JSON.stringify({ bars, bar: ColumnBar !== null, width, height, fold, two: columns, folded, chat, open: opened, item: place.open?.item ?? null, place: place.place, columns: seen.current, heard: heard.current }))
  }, [bars, width, height, fold, columns, folded, chat, opened, place.open, place.place])
  useEffect(() => tell(), [tell])
  // Once the columns are at rest, with what UIKit says then: after an animation, and again each second, as the keyboard's
  // focus moves and says nothing to React Native.
  const [native, setNative] = useState('null')
  useEffect(() => {
    if (!Native) return
    const ask = setInterval(() => void Native.facts().then(facts => {
      setNative(JSON.stringify(facts))
      // Said each second, changed or not, so that the Mac's walk knows a place is from now before it drags there.
      if (MAC) void note('split-edges', { width: facts.width, columns: facts.columns })
    }, () => {}), 1000)
    return () => clearInterval(ask)
  }, [])
  // The model goes by what UIKit is, and `heard` says when no event told of it.
  const collapsed = (JSON.parse(native) as { collapsed?: boolean } | null)?.collapsed
  useEffect(() => {
    if (collapsed === undefined || collapsed === now.current.folded) return
    setFolded(collapsed)
    now.current.tell(`${collapsed ? 'folded' : 'unfolded'}, and no event said so`)
  }, [collapsed])
  const line = said && `${said.slice(0, -1)},"native":${native}}`
  useEffect(() => { if (line) void note('split', { said: JSON.parse(line) }) }, [line])
  const putAway = useCallback((): void => { if (four) keep(false); else if (chat) uncover() }, [four, chat, uncover])
  const now = useRef({ place, folded, opened, chat, putAway, tell })
  now.current = { place, folded, opened, chat, putAway, tell }
  const saw = useCallback((name: Name, part: Partial<Seen>, what?: string): void => {
    seen.current = { ...seen.current, [name]: { ...{ width: 0, height: 0, made: 0, shows: false }, ...seen.current[name], ...part } }
    now.current.tell(what)
  }, [])

  // Folded, the system shows one column, and the model says which: the item if there is one, else its list.
  useEffect(() => { if (folded) host.current?.show(opened ? 'secondary' : 'supplementary') }, [folded, opened])
  /// The system's own way back, by its button or a swipe, moves first and is then told to the model, as a tab's stack does.
  const shows = useCallback((name: Name, on: boolean): void => {
    saw(name, { shows: on }, `${name} ${on ? 'appeared' : 'disappeared'}`)
    const { place, folded, opened, chat } = now.current
    if (on && name === 'list' && folded && opened && !chat) place.back()
  }, [saw])
  const column = (name: Name) => ({ onDidAppear: () => shows(name, true), onDidDisappear: () => shows(name, false) })
  const hid = (): void => {
    tell('the inspector was hidden')
    now.current.putAway()
  }

  const [store] = useState(openedStore)
  // Folded, the item's page is alone in its column's stack, so its own bar has no Back: this is it.
  const hidden = bars === 'one'
  const { back, tab } = place
  const away = useMemo((): Away => ({ to: store.set, back: hidden && folded ? backTo(tabTitle(words, TAB_IDS.find(id => PLACE_OF[id] === place.place)!), back) : null }), [store, hidden, folded, back, words, place.place])
  const inColumn = (name: Name, content: ReactNode): ReactNode => <Column name={name} saw={saw}>{ColumnBar && <ColumnBar hidden={hidden} style={styles.none} />}{content}</Column>

  return (
    <View testID="shell" style={[styles.fill, { backgroundColor: t.bgPanel }]}>
      <NavigationContainer ref={place.container} theme={colors} onReady={() => { place.onReady(); onReady?.() }} onStateChange={place.moved}>
        <Split.Host ref={host} columnMetrics={WIDTHS} primaryBackgroundStyle="sidebar" showInspector={chat} topColumnForCollapsing={opened ? 'secondary' : 'supplementary'}
          onCollapse={() => { setFolded(true); tell('folded') }} onExpand={() => { setFolded(false); tell('unfolded') }} onInspectorHide={hid}
          onDisplayModeWillChange={({ nativeEvent: { currentDisplayMode, nextDisplayMode } }) => tell(`${currentDisplayMode} to ${nextDisplayMode}`)}>
          <Split.Column {...column('sidebar')}>{inColumn('sidebar',
            <Sidebar app={app} whose={whose} chat={chat} onChat={() => four ? keep(on => !on) : toChat()} onGo={at => { tab(at); if (folded) host.current?.show('supplementary') }} />)}
          </Split.Column>
          <Split.Column {...column('list')}>{inColumn('list',
            <PaneShows.Provider value={!chat || beside}><Foot.Provider value={chat ? null : outOf('lists', 'chat', { strip: () => <DrawnStrip {...app} /> })}><ColumnsHere.Provider value={APART}><OpenAway.Provider value={away}>
              <AppTabs app={app} ours kind={Pages} pages={pages} pageLayout={pageLayout} columns size="" onFree={nothing} />
            </OpenAway.Provider></ColumnsHere.Provider></Foot.Provider></PaneShows.Provider>)}
          </Split.Column>
          <Split.Column {...column('open')}>{inColumn('open',
            <PaneShows.Provider value={!chat || beside}><OpenedPages store={store} /></PaneShows.Provider>)}
          </Split.Column>
          <Split.Inspector {...column('chat')}>{inColumn('chat',
            <Conversation title={words.orchestrator} whose={whose} onAway={putAway}><PaneShows.Provider value={chat}><Clear of>{children}</Clear></PaneShows.Provider></Conversation>)}
          </Split.Inspector>
        </Split.Host>
      </NavigationContainer>
      <Text testID="split-said" pointerEvents="none" numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.said, { color: t.textFaint }]}>{line}</Text>
      {after}
    </View>
  )
}

/// What a column holds, with its size each time that changes, and how often it was made. Where it is, only UIKit says
/// (`native.columns`): a column that moves and keeps its size has no layout of its own to tell of.
function Column({ name, saw, children }: { name: Name; saw(name: Name, part: Partial<Seen>, what?: string): void; children: ReactNode }): ReactNode {
  useLayoutEffect(() => { times[name]++; saw(name, { made: times[name] }) }, [name, saw])
  return (
    <View testID={`split-${name}`} collapsable={false} style={styles.fill}
      onLayout={({ nativeEvent: { layout: { width, height } } }) => saw(name, { width: Math.round(width), height: Math.round(height) }, `${name} ${Math.round(width)} wide`)}>
      {children}
    </View>
  )
}
const times: Record<Name, number> = { sidebar: 0, list: 0, open: 0, chat: 0 }

/// A Back at the header's start. The app has none of its own (ov-2269): it is the system's there, and here the page is alone in
/// its stack. iOS draws it as its own bar item, elsewhere it is ours.
const backTo = (title: string, onPress: () => void): NonNullable<Away['back']> => ({
  headerLeft: () => <DrawnBack title={title} onPress={onPress} />,
  unstable_headerLeftItems: () => [{ type: 'button', label: title, accessibilityLabel: title, identifier: 'split-back', icon: { type: 'sfSymbol', name: ICONS['arrow-left'].ios }, onPress }],
})

function DrawnBack({ title, onPress }: { title: string; onPress(): void }): ReactNode {
  const t = useTheme()
  return <Pressable testID="split-back" onPress={onPress} accessibilityRole="button" accessibilityLabel={title} style={[styles.back, { width: t.touch, height: t.touch }]}><Icon of="arrow-left" like={{ fontSize: 20, color: t.text }} /></Pressable>
}

function OpenedPages({ store }: { store: ReturnType<typeof openedStore> }): ReactNode {
  const all = useSyncExternalStore(store.subscribe, store.read, store.read)
  return <>{[...all].map(([id, { on, page }]) => <View key={id} testID={on ? 'column-open' : undefined} style={on ? styles.fill : styles.gone}>{page}</View>)}</>
}

/// A stand-in for docs/mac-app.md's sidebar, which isn't built. It has no fill, so the system's own is seen.
function Sidebar({ app: { loaded: { words }, workspace, place: { place } }, whose, chat, onChat, onGo }: { app: Parameters<typeof Shell>[0]['app']; whose: ReactNode; chat: boolean; onChat(): void; onGo(place: typeof PLACE_OF[keyof typeof PLACE_OF]): void }): ReactNode {
  const t = useTheme(), count = useCount(workspace)
  const row = (id: string, name: string, on: boolean, press: () => void, waits = 0): ReactNode => (
    <Pressable key={id} testID={`split-go-${id}`} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={waits ? `${name}, ${waits}` : name} onPress={press}
      style={[styles.row, { minHeight: t.touch, borderRadius: t.radius.control }, on && { backgroundColor: t.bgSelected }]}>
      <Text numberOfLines={1} style={[t.type.body, styles.name, { color: t.text }]}>{name}</Text>
      {waits > 0 && <Text style={[t.type.detail, { color: t.textMuted }]}>{waits}</Text>}
    </Pressable>
  )
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.rows}>
      {whose}
      {row('chat', words.orchestrator, chat, onChat)}
      {TAB_IDS.map(id => row(PLACE_OF[id], tabTitle(words, id), PLACE_OF[id] === place, () => onGo(PLACE_OF[id]), id === 'NeedsTab' ? count : 0))}
    </ScrollView>
  )
}

/// The conversation, under a head of its own as in wiring/chat.tsx. Its button puts it away wherever it is, so that a walk
/// can always open a ticket with no chat over it.
function Conversation({ title, whose, onAway, children }: { title: string; whose: ReactNode; onAway(): void; children: ReactNode }): ReactNode {
  const t = useTheme()
  return (
    <SafeAreaView edges={EDGES} style={styles.fill}>
      <View style={[styles.head, { height: HEAD, paddingHorizontal: t.edge }]}>
        <Text style={[t.type.bar, { color: t.text }]} numberOfLines={1} accessibilityRole="header">{title}</Text>
        <View style={styles.name}>{whose}</View>
        <Pressable testID="split-chat-away" accessibilityRole="button" accessibilityLabel={`Hide ${title}`} onPress={onAway} style={[styles.away, { minHeight: t.touch, minWidth: t.touch }]}>
          <Text style={[t.type.body, { color: t.accentText }]}>Hide</Text>
        </Pressable>
      </View>
      <View testID="chat" style={styles.fill}>{children}</View>
    </SafeAreaView>
  )
}

const nothing = (): void => {}
const EDGES = { top: true, right: true, bottom: true, left: true }
const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  gone: { display: 'none' },
  none: { position: 'absolute', width: 1, height: 1 },
  said: { position: 'absolute', left: 0, bottom: 0, width: 40, fontSize: 4 },
  rows: { padding: 8, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  name: { flex: 1, minWidth: 0 },
  back: { alignItems: 'center', justifyContent: 'center' },
  away: { alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
})
