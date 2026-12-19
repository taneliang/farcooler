/// The app (ov-1945, ov-1963): a native stack over Needs you and the Board,
/// the device checks, and what a call to the core costs. Needs you is the one
/// screen the web draws too (shared/Needs.tsx, ov-2005); the Board is in React
/// Native and as Glacier's own screen in a DOM component.
///
/// The orchestrator pane is the main surface (ov-1981, R-159): from 744 px it
/// is docked beside the stack, upright and landscape, and the page drills in
/// and back beside it (pane.ts says how wide). On a phone it is a screen of
/// its own, the first after Needs you.
///
/// The core comes first: a hidden DOM component runs fc-web (core/), and the
/// screens draw what it makes of the stand-in runner's lists (fixture.ts) in
/// its words. Nothing draws until it has answered.
///
/// Opened as `farcooler-spike://runner?at=<launch address>` (ov-1964), the
/// native screens read a real runner instead, through `farcooler web` and
/// Glacier's push transport (runner/). The DOM screens stay on the fixture:
/// each is its own JavaScript world, and gets the fixture's answers as props.

import { DefaultTheme, DarkTheme, NavigationContainer, useNavigationContainerRef, type LinkingOptions } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, useColorScheme, useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { needLines } from '@farcooler/glacier-core/select/needs'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/web-client/glacier/components/composer/words'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { age } from './age'
import type { Bridge } from './core/bridge'
import { CoreProvider, useCore } from './core/CoreProvider'
import GlacierBoard from './dom/GlacierBoard'
import { boardRead, needsList, WORKSPACE } from './fixture'
import { nativeGlacier } from './glacier'
import { fixtureRunner, type Projected } from './runner'
import { addressOf, runnerSource, workspaceOf, type RunnerSource } from './runner/source'
import { CoreCost } from './screens/CoreCost'
import { Device, note } from './screens/Device'
import { NativeBoard } from './screens/NativeBoard'
import { needsKit } from './screens/needs-kit'
import { Needs } from './shared/Needs'
import { useTheme } from './shared/theme'
import { NativeOrchestrator } from './screens/NativeOrchestrator'
import { paneWidth } from './pane'

type Screens = {
  Home: undefined
  Needs: undefined
  Orchestrator: undefined
  Board: undefined
  WebBoard: undefined
  Ticket: { key: string }
  Device: { run?: string }
  Core: { run?: string }
  Runner: { at?: string }
}
const Stack = createNativeStackNavigator<Screens>()

const linking: LinkingOptions<Screens> = {
  prefixes: ['farcooler-spike://'],
  config: { screens: { Home: '', Needs: 'needs', Orchestrator: 'orchestrator', Board: 'board', WebBoard: 'web-board', Device: 'device', Core: 'core', Runner: 'runner', Ticket: 'ticket/:key' } },
}

function Home({ navigation, screens, orchestrator, docked, source }: NativeStackScreenProps<Screens, 'Home'> & {
  screens: Loaded['words']['screens']; orchestrator: string; docked: boolean; source: RunnerSource | null
}): ReactNode {
  const t = useTheme()
  const link = (to: Exclude<keyof Screens, 'Ticket' | 'Home'>, title: string, about: string) => (
    <Pressable key={to} onPress={() => navigation.navigate(to as never)} accessibilityRole="button"
      style={({ pressed }) => [styles.link, { backgroundColor: pressed ? t.bgSelected : t.bgCard }]}>
      <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }}>{title}</Text>
      <Text style={{ color: t.textMuted }}>{about}</Text>
    </Pressable>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home} contentInsetAdjustmentBehavior="automatic">
      {link('Needs', screens.needs, 'The one screen: React Native here, react-native-web on the web')}
      {!docked && link('Orchestrator', orchestrator, 'React Native primitives: the thread and the composer')}
      {link('Board', screens.board, 'React Native primitives, the first tab')}
      {link('WebBoard', `${screens.board} (Glacier)`, 'The web screen, unchanged, in a DOM component')}
      {link('Device', 'This device', 'Session key, passkey, push, updates')}
      {link('Core', 'The core', 'What a call to fc-web costs over the DOM bridge')}
      {link('Runner', 'The runner', source ? source.address : 'The stand-in runner (open a launch address to use a real one)')}
    </ScrollView>
  )
}

/// How the connection to the runner stands (ov-1964).
function Runner({ source }: { source: RunnerSource | null }): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const said = !source ? 'The native screens read the stand-in runner. Open farcooler-spike://runner?at=<the address farcooler web printed> to read a real one.'
    : status?.state === 'live' ? `Connected. Workspaces: ${status.workspaces.map(w => w.name ?? w.id).join(', ') || 'none'}.`
    : status?.state === 'lost' ? `Lost (${status.why}); trying again in ${Math.round(status.retryMs / 1000)} s.`
    : status?.state === 'refused' ? `Refused: ${status.why}`
    : status?.state === 'dialing' ? 'Connecting…'
    : 'Signing in…'
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home}>
      {source && <Text style={{ color: t.textMuted }}>{source.address.replace(/#launch=.*/, '')}</Text>}
      <Text style={{ color: t.text, fontSize: 17 }} accessibilityLiveRegion="polite">{said}</Text>
    </ScrollView>
  )
}

function useStatus(source: RunnerSource | null): RunnerSource['status'] | null {
  return useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status ?? null)
}
const noStatus = (): (() => void) => () => {}

function Ticket({ route }: NativeStackScreenProps<Screens, 'Ticket'>): ReactNode {
  const t = useTheme()
  return <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home}><Text style={{ color: t.text, fontSize: 17 }}>{route.params.key}: a ticket's page is not in the spike.</Text></ScrollView>
}

/// What the core said, before anything draws: the frame's words (Needs
/// you's among them), the Board's, and the stand-in runner's lists as items.
interface Loaded {
  words: { screens: Record<'needs' | 'board', string>; needs: NeedsWords; orchestrator: string; pane: string; thread: ThreadWords }
  boardWords: BoardWords
  /// The same as JSON text, for the DOM component's props.
  boardWordsText: string
  projected: Projected
}

async function load(core: Bridge): Promise<Loaded> {
  const now = Date.now()
  const [words, needs, board, boardWords] = await Promise.all([
    core.words(), core.needs(JSON.stringify(needsList(now))), core.board(JSON.stringify(boardRead(now))), core.boardWords(),
  ])
  const parsed = JSON.parse(words) as Loaded['words']
  return { words: parsed, boardWords: JSON.parse(boardWords) as BoardWords, boardWordsText: boardWords, projected: { needs, board } }
}

export default function App(): ReactNode {
  return <CoreProvider><Starting /></CoreProvider>
}

/// The runner address the app was opened with, and any it is opened with later.
function useAddress(): string | null | undefined {
  const [address, setAddress] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let set = false
    void Linking.getInitialURL().then(url => { if (!set) setAddress(addressOf(url ?? null)) }, () => setAddress(null))
    const sub = Linking.addEventListener('url', ({ url }) => {
      const at = addressOf(url)
      if (at) { set = true; setAddress(at) }
    })
    return () => sub.remove()
  }, [])
  return address
}

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const [loaded, setLoaded] = useState<Loaded | string | null>(null)
  const address = useAddress()
  useEffect(() => {
    const start = performance.now()
    load(core).then(l => {
      setLoaded(l)
      // The first calls' cost, the wasm's load among it, for the report.
      void note('core: start', { ok: true, loadMs: core.loadMs, firstMs: performance.now() - start, calls: core.costs })
    }, e => {
      setLoaded(String(e))
      void note('core: start', { ok: false, text: String(e) })
    })
  }, [core])
  if (typeof loaded === 'string') return <View style={[styles.center, { backgroundColor: t.bgPanel }]}><Text style={{ color: t.dangerText }}>{loaded}</Text></View>
  if (loaded && address !== undefined) return <Main key={address ?? ''} loaded={loaded} address={address} />
  return (
    <View style={[styles.center, { backgroundColor: t.bgPanel }]}>
      <ActivityIndicator />
    </View>
  )
}

function Main({ loaded, address }: { loaded: Loaded; address: string | null }): ReactNode {
  const { words, boardWords, boardWordsText, projected } = loaded
  const needsWords = words.needs
  const core = useCore()
  // A real runner when the app was opened with one's address, else the stand-in.
  const source = useMemo(() => address ? runnerSource(address, {
    core, host: core.runner, fetch: (url, init) => fetch(url, init),
    after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    log: (what, detail) => void note(what, detail),
  }) : null, [address, core])
  const glacier = useMemo(() => nativeGlacier(source?.transport ?? fixtureRunner(projected)), [source, projected])
  useEffect(() => () => { glacier.dispose(); source?.dispose() }, [glacier, source])
  // Needs you's ages, looked at again each minute.
  const clock = useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])
  const status = useStatus(source)
  const workspace = workspaceOf(status ?? { state: 'closed' }) ?? WORKSPACE
  // What a real runner's Needs you holds, each time it moves, for the local test setup's log (the device walk waits on it).
  useEffect(() => {
    if (!source) return
    let said = ''
    return glacier.store.subscribe(() => {
      const state = glacier.store.read()
      const titles = [...state.server.need.byId.values()].map(need => need.title)
      const now = JSON.stringify(titles)
      if (now === said || state.topics.needs?.status !== 'live') return
      said = now
      void note('runner: needs', { lines: needLines(state).length, titles })
    })
  }, [glacier, source])
  // The same for the orchestrator's thread: how many of its rows are read, each time that moves.
  useEffect(() => {
    if (!source) return
    let said = ''
    return glacier.store.subscribe(() => {
      const state = glacier.store.read()
      const terminal = orchestratorTerminal(state, workspace)
      if (!terminal || state.topics[`thread:${terminal}`]?.status !== 'live') return
      const rows = [...state.server.row.byId.values()].filter(row => row.thread === terminal)
      const now = `${terminal}:${rows.length}`
      if (now === said) return
      said = now
      void note('runner: thread', { terminal, rows: rows.length, last: rows.sort((a, b) => a.ord - b.ord).at(-1)?.text.slice(0, 80) ?? null })
    })
  }, [glacier, source, workspace])
  const dark = useColorScheme() === 'dark'
  const t = useTheme()
  // From 744 px the pane is docked beside the page; under it, it is the Orchestrator screen.
  const win = useWindowDimensions()
  const dock = paneWidth(win.width)
  // The pane's width each time the window turns, for the local test setup's log (the device walk waits on it).
  useEffect(() => { if (source) void note('runner: dock', { width: win.width, height: win.height, pane: dock }) }, [source, win.width, win.height, dock])
  const nav = useNavigationContainerRef<Screens>()
  const [page, setPage] = useState<string | undefined>(undefined)
  // Docked by turning a phone-sized window wider: the pane's own screen gives way to the page under it.
  useEffect(() => { if (dock !== null && page === 'Orchestrator' && nav.canGoBack()) nav.goBack() }, [dock, page, nav])
  // A question open on Needs you beside the pane shrinks to its line in the thread, so the window draws it once.
  const openOnNeeds = useCallback(() => dock !== null && page === 'Needs', [dock, page])
  const onOpenNeeds = useCallback(() => { if (nav.isReady()) nav.navigate('Needs') }, [nav])
  const onOpenTicket = useCallback((key: string) => { if (nav.isReady()) nav.navigate('Ticket', { key }) }, [nav])
  const pane = (
    <NativeOrchestrator words={words.thread} workspace={workspace} openOnNeeds={openOnNeeds} onOpenNeeds={onOpenNeeds}
      onOpenTicket={onOpenTicket} age={age} notTaken={needsWords.refused} log={source ? note : undefined} />
  )
  return (
    <GlacierContext.Provider value={glacier}>
      <SafeAreaProvider>
        <View style={[styles.frame, { backgroundColor: t.bgPanel }]}>
          <View style={styles.page}>
            <NavigationContainer ref={nav} linking={linking} theme={dark ? DarkTheme : DefaultTheme}
              onReady={() => setPage(nav.getCurrentRoute()?.name)} onStateChange={() => setPage(nav.getCurrentRoute()?.name)}>
              <Stack.Navigator>
                <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
                  {props => <Home {...props} screens={words.screens} orchestrator={words.orchestrator} docked={dock !== null} source={source} />}
                </Stack.Screen>
                <Stack.Screen name="Orchestrator" options={{ title: words.orchestrator }}>
                  {() => pane}
                </Stack.Screen>
                <Stack.Screen name="Needs" options={{ title: needsWords.title }}>
                  {({ navigation }) => <Needs words={needsWords} kit={needsKit} clock={clock} canOpen={() => false}
                    onTicket={need => navigation.navigate('Ticket', { key: need.ticket ?? need.key })}
                    onChanges={need => navigation.navigate('Ticket', { key: need.ticket ?? need.key })} onTerminal={() => {}} />}
                </Stack.Screen>
                <Stack.Screen name="Board" options={{ title: words.screens.board }}>
                  {({ navigation }) => <NativeBoard workspace={workspace} words={boardWords} age={age} onOpen={key => navigation.navigate('Ticket', { key })} />}
                </Stack.Screen>
                <Stack.Screen name="WebBoard" options={{ title: `${words.screens.board} (Glacier)` }}>
                  {({ navigation }) => <GlacierBoard dom={{ style: { flex: 1 } }} needs={projected.needs} board={projected.board} words={boardWordsText}
                    onTicket={async key => navigation.navigate('Ticket', { key })} />}
                </Stack.Screen>
                <Stack.Screen name="Ticket" component={Ticket} options={({ route }) => ({ title: route.params.key })} />
                <Stack.Screen name="Device" options={{ title: 'This device' }}>
                  {({ route }) => <Device run={route.params?.run === '1'} />}
                </Stack.Screen>
                <Stack.Screen name="Runner" options={{ title: 'The runner' }}>
                  {() => <Runner source={source} />}
                </Stack.Screen>
                <Stack.Screen name="Core" options={{ title: 'The core' }}>
                  {({ route }) => <CoreCost run={route.params?.run === '1'} />}
                </Stack.Screen>
              </Stack.Navigator>
            </NavigationContainer>
          </View>
          {dock !== null && <Docked width={dock} title={words.orchestrator} label={words.pane}>{pane}</Docked>}
        </View>
      </SafeAreaProvider>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

/// The pane docked beside the page: its own head, level with the page's, and the safe area's edges.
function Docked({ width, title, label, children }: { width: number; title: string; label: string; children: ReactNode }): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.docked, { width, borderLeftColor: t.border, backgroundColor: t.bgPanel, paddingRight: insets.right, paddingBottom: insets.bottom }]}
      accessibilityLabel={label} accessibilityRole="none">
      <View style={[styles.paneHead, { paddingTop: insets.top, borderBottomColor: t.border }]}>
        <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }} accessibilityRole="header">{title}</Text>
      </View>
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  home: { padding: 16, gap: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  link: { borderRadius: 14, padding: 16, gap: 4 },
  frame: { flex: 1, flexDirection: 'row' },
  page: { flex: 1 },
  docked: { borderLeftWidth: StyleSheet.hairlineWidth },
  paneHead: { justifyContent: 'center', paddingHorizontal: 16, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, boxSizing: 'content-box' },
})
