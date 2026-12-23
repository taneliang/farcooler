/// The app (ov-1945, ov-1963): a native stack over Needs you and the Board,
/// and, in a test build, the test setup's checks (test-setup/). Needs you is the one
/// screen the web draws too (shared/Needs.tsx, ov-2005); the Board is in React
/// Native and as Glacier's own screen in a DOM component.
///
/// The orchestrator pane is the main surface (ov-1981, R-159). The frame is the
/// web's too (shared/Frame.tsx, ov-2025): from 744 px the pane is docked beside
/// the stack, and the page drills in and back beside it. On a phone it is full
/// screen, from the tab bar. Either way it is the one pane, so turning the
/// window keeps the conversation, what is typed and the line being read.
///
/// The core comes first: a hidden DOM component runs fc-web (core/), and the
/// screens draw what it makes of the stand-in runner's lists (fixture.ts) in
/// its words. Nothing draws until it has answered.
///
/// Opened as `farcooler-spike://runner?at=<launch address>` (ov-1964), the
/// native screens read a real runner instead, through `farcooler web` and
/// Glacier's push transport (runner/), once the owner says so: the link only asks
/// (ov-2045, runner/choice.ts). The DOM screens stay on the fixture:
/// each is its own JavaScript world, and gets the fixture's answers as props.

import { DefaultTheme, DarkTheme, NavigationContainer, useNavigationContainerRef, type LinkingOptions } from '@react-navigation/native'
import { useHeaderHeight } from '@react-navigation/elements'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, BackHandler, Linking, Pressable, ScrollView, StyleSheet, Text, useColorScheme, useWindowDimensions, View } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { GlacierContext, useSelector } from '@farcooler/glacier-core/select/hooks'
import { narrowPage } from '@farcooler/glacier-core/select/layout'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { ThreadWords } from '@farcooler/web-client/glacier/components/composer/words'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { age } from './age'
import type { Bridge } from './core/bridge'
import { CoreProvider, useCore } from './core/CoreProvider'
import { BoardPage } from './dom/pages'
import { boardRead, needsList, WORKSPACE } from './fixture'
import { nativeGlacier } from './glacier'
import { isOrchestrator, linkPaths } from './links'
import { fixtureRunner, type Projected } from './runner'
import { cancelled, confirmed, launched, linked, originOf, START } from './runner/choice'
import { addressOf, runnerSource, workspaceOf, type RunnerSource } from './runner/source'
import { AskRunner } from './screens/AskRunner'
import { AppNav } from './screens/AppNav'
import { NativeBoard } from './screens/NativeBoard'
import { needsKit } from './screens/needs-kit'
import { Frame, useLayout } from './shared/Frame'
import { Needs } from './shared/Needs'
import { useTheme } from './shared/theme'
import { NativeOrchestrator } from './screens/NativeOrchestrator'
import { testSetup } from './test-setup'

/// The local test setup's log, in a test build; null in a normal one, which logs nothing.
const note = testSetup?.note ?? null
const SCHEME = testSetup?.scheme ?? 'farcooler-spike'

type Screens = {
  Home: undefined
  Needs: undefined
  Board: undefined
  WebBoard: undefined
  Ticket: { key: string }
  /// A test build's own (test-setup/): a normal build has none of them.
  Device: { run?: string }
  Core: { run?: string }
  Lock: { run?: string }
  Runner: undefined
}
const Stack = createNativeStackNavigator<Screens>()

const opened = testSetup?.opened ?? null

const linking: LinkingOptions<Screens> = {
  prefixes: [`${SCHEME}://`],
  config: { screens: linkPaths(testSetup?.screens ?? []) },
  // A runner's link moves nothing by itself, the screen on show included (ov-2045).
  filter: url => addressOf(url) === null,
  ...(opened ? { getInitialURL: () => opened } : {}),
}
/// The same, once the owner has said yes to a runner: the app starts over on how it stands.
const connected: LinkingOptions<Screens> = { ...linking, getInitialURL: () => `${SCHEME}://runner` }

function Home({ navigation, screens, source }: NativeStackScreenProps<Screens, 'Home'> & {
  screens: Loaded['words']['screens']; source: RunnerSource | null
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
      {link('Board', screens.board, 'React Native primitives, the first tab')}
      {link('WebBoard', `${screens.board} (Glacier)`, 'The web screen, unchanged, in a DOM component')}
      {testSetup?.screens.map(s => link(s.name, s.title, s.about))}
      {link('Runner', 'The runner', source ? originOf(source.address) ?? source.address : 'The stand-in runner (open a launch address to use a real one)')}
    </ScrollView>
  )
}

/// How the connection to the runner stands (ov-1964).
function Runner({ source }: { source: RunnerSource | null }): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const said = !source ? `The native screens read the stand-in runner. Open ${SCHEME}://runner?at=<the address farcooler web printed> to read a real one.`
    : status?.state === 'live' ? `Connected. Workspaces: ${status.workspaces.map(w => w.name ?? w.id).join(', ') || 'none'}.`
    : status?.state === 'lost' ? `Lost (${status.why}); trying again in ${Math.round(status.retryMs / 1000)} s.`
    : status?.state === 'refused' ? `Refused: ${status.why}`
    : status?.state === 'dialing' ? 'Connecting…'
    : 'Signing in…'
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home}>
      {source && <Text style={{ color: t.textMuted }}>{originOf(source.address) ?? source.address}</Text>}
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
  words: { screens: Record<'home' | 'needs' | 'board', string>; more: string; tabBar: string; page: string; needs: NeedsWords; orchestrator: string; pane: string; thread: ThreadWords }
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

/// The runner the app reads, and the one a link asks for (runner/choice.ts).
function useRunnerChoice() {
  const [choice, setChoice] = useState(START)
  useEffect(() => {
    const unasked = (url: string | null) => url !== null && testSetup?.unasked(url) === true
    const start = (url: string | null) => setChoice(now => launched(now, url, unasked(url)))
    void Linking.getInitialURL().then(url => start(url ?? null), () => start(null))
    const sub = Linking.addEventListener('url', ({ url }) => setChoice(now => linked(now, url, unasked(url))))
    return () => sub.remove()
  }, [])
  const connect = useCallback((asked: string) => setChoice(now => confirmed(now, asked)), [])
  const cancel = useCallback(() => setChoice(cancelled), [])
  return { ...choice, connect, cancel }
}

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const [loaded, setLoaded] = useState<Loaded | string | null>(null)
  const { address, asked, connect, cancel } = useRunnerChoice()
  useEffect(() => {
    const start = performance.now()
    load(core).then(l => {
      setLoaded(l)
      // The first calls' cost, the wasm's load among it, for the report.
      note?.('core: start', { ok: true, loadMs: core.loadMs, firstMs: performance.now() - start, calls: core.costs })
    }, e => {
      setLoaded(String(e))
      note?.('core: start', { ok: false, text: String(e) })
    })
  }, [core])
  if (typeof loaded === 'string') return <View style={[styles.center, { backgroundColor: t.bgPanel }]}><Text style={{ color: t.dangerText }}>{loaded}</Text></View>
  if (loaded && address !== undefined) {
    return (
      <>
        <Main key={address ?? ''} loaded={loaded} address={address} />
        {asked !== null && <AskRunner asked={asked} onConnect={() => connect(asked)} onCancel={cancel} />}
      </>
    )
  }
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
    log: note ?? undefined,
  }) : null, [address, core])
  const glacier = useMemo(() => nativeGlacier(source?.transport ?? fixtureRunner(projected)), [source, projected])
  useEffect(() => () => { glacier.dispose(); source?.dispose() }, [glacier, source])
  // Needs you's ages, looked at again each minute.
  const clock = useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])
  const status = useStatus(source)
  const workspace = workspaceOf(status ?? { state: 'closed' }) ?? WORKSPACE
  // What a real runner's Needs you and thread hold, for the local test setup's log: only a test build has the code (test-setup/watch.ts).
  useEffect(() => source ? testSetup?.watchNeeds(glacier) : undefined, [glacier, source])
  useEffect(() => source ? testSetup?.watchThread(glacier, workspace) : undefined, [glacier, source, workspace])
  const dark = useColorScheme() === 'dark'
  const t = useTheme()
  // The page's header by the tokens, like the pane's head beside it.
  const theme = useMemo(() => {
    const base = dark ? DarkTheme : DefaultTheme
    return { ...base, colors: { ...base.colors, primary: t.accentText, background: t.bgPanel, card: t.bgPanel, text: t.text, border: t.border } }
  }, [dark, t])
  const [headHeight, setHeadHeight] = useState(0)
  // From 744 px the pane is docked beside the page; under it, it is full screen while `open`.
  const win = useWindowDimensions()
  const layout = useLayout()
  const { dock } = layout
  // The pane's width each time the window turns, for the local test setup's log (the device walk waits on it).
  useEffect(() => { if (source) note?.('runner: dock', { width: win.width, height: win.height, pane: dock }) }, [source, win.width, win.height, dock])
  const nav = useNavigationContainerRef<Screens>()
  const [page, setPage] = useState<string | undefined>(undefined)
  // Kept while the window is wide, so a phone turned and turned back is where it was; going to a page ends it.
  const [open, setOpen] = useOrchestratorLink(address === null)
  const whole = dock === null && open
  const moved = useCallback(() => { setPage(nav.getCurrentRoute()?.name); setOpen(false) }, [nav, setOpen])
  // Android's Back leaves the orchestrator for the page under it.
  useEffect(() => {
    if (!whole) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setOpen(false); return true })
    return () => back.remove()
  }, [whole, setOpen])
  const go = (id: string): void => {
    setOpen(id === 'orchestrator')
    if (id !== 'orchestrator' && nav.isReady() && nav.getCurrentRoute()?.name !== id) nav.resetRoot({ index: 0, routes: [{ name: id as 'Needs' | 'Board' | 'Home' }] })
  }
  // A question open on Needs you beside the pane shrinks to its line in the thread, so the window draws it once.
  const openOnNeeds = useCallback(() => dock !== null && page === 'Needs', [dock, page])
  const onOpenNeeds = useCallback(() => { setOpen(false); if (nav.isReady()) nav.navigate('Needs') }, [nav, setOpen])
  const onOpenTicket = useCallback((key: string) => { setOpen(false); if (nav.isReady()) nav.navigate('Ticket', { key }) }, [nav, setOpen])
  const pane = (
    <NativeOrchestrator words={words.thread} workspace={workspace} openOnNeeds={openOnNeeds} onOpenNeeds={onOpenNeeds}
      onOpenTicket={onOpenTicket} age={age} notTaken={needsWords.refused} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
  )
  return (
    <GlacierContext.Provider value={glacier}>
      <SafeAreaProvider>
        <Frame layout={layout} mode={dock !== null ? 'docked' : open ? 'takeover' : 'hidden'} words={words}
          nav={<Nav nav={layout.nav} label={words.tabBar} current={whole ? 'orchestrator' : page ?? null} onGo={go} items={[
            ...(dock === null ? [{ id: 'orchestrator', label: words.screens.home }] : []),
            { id: 'Needs', label: words.screens.needs }, { id: 'Board', label: words.screens.board }, { id: 'Home', label: words.more },
          ]} />}
          page={
            <NavigationContainer ref={nav} linking={address ? connected : linking} theme={theme}
              onReady={() => setPage(nav.getCurrentRoute()?.name)} onStateChange={moved}>
              <Stack.Navigator screenOptions={{ headerTitleStyle: styles.title }}
                screenLayout={({ children }) => <><HeadHeight onHeight={setHeadHeight} />{children}</>}>
                <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
                  {props => <Home {...props} screens={words.screens} source={source} />}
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
                  {({ navigation }) => <BoardPage style={{ flex: 1 }} needs={projected.needs} board={projected.board} words={boardWordsText}
                    narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')}
                    onTicket={async key => navigation.navigate('Ticket', { key })} />}
                </Stack.Screen>
                <Stack.Screen name="Ticket" component={Ticket} options={({ route }) => ({ title: route.params.key })} />
                <Stack.Screen name="Runner" options={{ title: 'The runner' }}>
                  {() => <Runner source={source} />}
                </Stack.Screen>
                {testSetup?.screens.map(({ name, title, Screen }) => (
                  <Stack.Screen key={name} name={name} options={{ title }}>
                    {({ route }) => <Screen run={(route.params as { run?: string } | undefined)?.run === '1'} />}
                  </Stack.Screen>
                ))}
              </Stack.Navigator>
            </NavigationContainer>
          }
          pane={<Pane title={words.orchestrator} headHeight={headHeight} foot={layout.nav === 'tabs'}>{pane}</Pane>} />
      </SafeAreaProvider>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

/// The navigation, with how many things wait on the person beside Needs you, as on the web.
function Nav(props: ComponentProps<typeof AppNav>): ReactNode {
  const count = useSelector(needCount)
  return <AppNav {...props} items={props.items.map(item => item.id === 'Needs' ? { ...item, count } : item)} />
}

/// Says how tall the page's header is, the safe area's top included: the platform's own, so the pane's head can match it.
function HeadHeight({ onHeight }: { onHeight(height: number): void }): null {
  const height = useHeaderHeight()
  useEffect(() => { if (height > 0) onHeight(height) }, [height, onHeight])
  return null
}

/// What the pane's box holds: its own head, level with the page's, and the thread within the safe area's edges. With
/// tabs at the foot, those have the bottom edge.
function Pane({ title, headHeight, foot, children }: { title: string; headHeight: number; foot: boolean; children: ReactNode }): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.pane, { backgroundColor: t.bgPanel, paddingRight: insets.right, paddingBottom: foot ? 0 : insets.bottom }]}>
      <View style={[styles.paneHead, { height: headHeight || insets.top + 56, paddingTop: insets.top, borderBottomColor: t.border }]}>
        <Text style={[styles.title, { color: t.text }]} accessibilityRole="header">{title}</Text>
      </View>
      {children}
    </View>
  )
}

/// Whether the orchestrator is asked for full screen; the app's `orchestrator` link asks for it. The link the app was
/// launched with counts only when `launch`: after a yes to a runner the app starts over on how that runner stands.
function useOrchestratorLink(launch: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const ask = (url?: string | null): void => { if (isOrchestrator(url ?? null)) setOpen(true) }
    if (launch) void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(ask, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => ask(url))
    return () => sub.remove()
  }, [launch])
  return [open, setOpen]
}

const styles = StyleSheet.create({
  home: { padding: 16, gap: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  link: { borderRadius: 14, padding: 16, gap: 4 },
  pane: { flex: 1 },
  paneHead: { justifyContent: 'center', paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: '600' },
})
