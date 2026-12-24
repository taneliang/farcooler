/// The app (ov-1945, ov-1963): a native stack over Needs you, the Board and
/// Landings, and, in a test build, the test setup's checks (test-setup/). All three are
/// screens the web draws too (shared/Needs.tsx, ov-2005; shared/Board.tsx, ov-2071;
/// shared/Landings.tsx, ov-2073).
///
/// The orchestrator pane is the main surface (ov-1981, R-159). The frame is the
/// web's too (shared/Frame.tsx, ov-2025): from 744 px, and on iPhone Duo's inner
/// display upright (ov-2098), the pane is docked beside the stack, and the page
/// drills in and back beside it. On a phone it is full screen, from the tab bar. Either way it is the one pane, so turning the
/// window keeps the conversation, what is typed and the line being read.
///
/// The core comes first: a hidden DOM component runs fc-web (core/), and the
/// screens draw what it makes of the stand-in runner's lists (fixture.ts) in
/// its words. Nothing draws until it has answered.
///
/// Opened as `farcooler-spike://runner?at=<launch address>` (ov-1964), the
/// native screens read a real runner instead, through `farcooler web` and
/// Glacier's push transport (runner/), once the owner says so: the link only asks
/// (ov-2045, runner/choice.ts). Signed in to the account (screens/Account.tsx,
/// ov-2022), they read the runner the owner picked there, over WebRTC
/// (runner/remote.ts), and the app opens on it again. A notification tapped
/// opens what it names, on its own runner (ov-2075, notices/).
///
/// A screen that fails to draw shows a sentence and a way on, and the rest of the
/// app stays (ov-2103, faults/Held.tsx). What failed goes to the owner's runner.

import { DefaultTheme, DarkTheme, NavigationContainer, useNavigationContainerRef, type LinkingOptions } from '@react-navigation/native'
import { useHeaderHeight } from '@react-navigation/elements'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, BackHandler, Linking, Pressable, ScrollView, StyleSheet, useColorScheme, View } from 'react-native'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { needCount } from '@farcooler/glacier-core/select/agents'
import { GlacierContext, useSelector } from '@farcooler/glacier-core/select/hooks'
import { edgesOf, narrowPage } from '@farcooler/glacier-core/select/layout'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { TicketWords } from '@farcooler/glacier-core/select/ticket'
import { phoneNow, remoteParts } from './account/native'
import type { Phone } from './account/phone'
import { saysStatus } from './account/words'
import { waitsForPress } from './connection'
import { age } from './age'
import type { Bridge } from './core/bridge'
import { CoreProvider, useCore } from './core/CoreProvider'
import type { RuleTable } from './core/terminal-rules'
import { boardRead, landingsRead, needsList, WORKSPACE } from './fixture'
import { nativeGlacier } from './glacier'
import { isOrchestrator, linkPaths } from './links'
import { Held, type Back } from './faults/Held'
import { faults } from './faults/native'
import { sendFaults } from './faults/send'
import { loadIcons } from './icons/Icon'
import { fixtureRunner, type Projected } from './runner'
import { cancelled, confirmed, launched, left, linked, originOf, START } from './runner/choice'
import { fixturePages } from './runner/fixture-pages'
import { bridgedPages } from './runner/pages'
import { remoteSource } from './runner/remote'
import { addressOf, runnerSource, type RunnerSource } from './runner/source'
import { keepTold, notices, onTap, told } from './notices/native'
import type { Goes } from './notices/shown'
import { Watch } from './notices/Watch'
import { Account, usePhone } from './screens/Account'
import { AskRunner } from './screens/AskRunner'
import { Button } from './screens/Button'
import { AppNav } from './screens/AppNav'
import { HEADER, SCROLLS, UnderHeader } from './screens/header'
import { boardKit } from './screens/board-kit'
import { Connected, Connection, useStatus } from './screens/Connection'
import { KeyOffer } from './screens/KeyOffer'
import { landingsKit } from './screens/landings-kit'
import { needsKit } from './screens/needs-kit'
import { useRoom } from './screens/room'
import { ThisDevice, UpdateWatch } from './screens/Updates'
import { SpaceSwitch } from './screens/Spaces'
import { TicketScreen } from './screens/TicketScreen'
import { Board, type BoardWords } from './shared/Board'
import { AppLayout, Frame } from './shared/Frame'
import { Landings, type LandingsWords } from './shared/Landings'
import { Needs } from './shared/Needs'
import { Text } from './shared/text'
import { space, useTheme } from './shared/theme'
import { NativeOrchestrator } from './screens/NativeOrchestrator'
import { testSetup } from './test-setup'

/// The local test setup's log, in a test build; null in a normal one, which logs nothing.
const note = testSetup?.note ?? null
const SCHEME = testSetup?.scheme ?? 'farcooler-spike'

type Screens = {
  Home: undefined
  Needs: undefined
  Board: undefined
  Landings: undefined
  /// The ticket by its id, the tab showing, and the agent it is about, by its terminal.
  Ticket: { id: string; tab?: string; agent?: string }
  /// This device's update (screens/Updates.tsx). A test build's has its checks too, and a link that opens it.
  Device: { run?: string }
  /// A test build's own (test-setup/): a normal build has none of them.
  Core: { run?: string }
  Lock: { run?: string }
  RowsList: { run?: string }
  RowsNative: { run?: string }
  Runner: undefined
  Account: undefined
}
const Stack = createNativeStackNavigator<Screens>()
/// The screens that offer to renew a key about to end (screens/KeyOffer.tsx): where the app opens, what waits on the owner, and the runners'.
const OFFERS = new Set<string>(['Home', 'Needs', 'Runner', 'Account'] satisfies (keyof Screens)[])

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
  const status = useStatus(source)
  const link = (to: Exclude<keyof Screens, 'Ticket' | 'Home'>, title: string, about: string) => (
    <Pressable key={to} onPress={() => navigation.navigate(to as never)} accessibilityRole="button"
      style={({ pressed }) => [styles.link, { borderRadius: t.radius.group, backgroundColor: pressed ? t.bgPressed : t.bgCard }]}>
      <Text style={[t.type.heading, { color: t.text }]}>{title}</Text>
      <Text style={[t.type.detail, { color: t.textMuted }]}>{about}</Text>
    </Pressable>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.home, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      {link('Needs', screens.needs, 'The one screen: React Native here, react-native-web on the web')}
      {link('Board', screens.board, 'The one screen, as Needs you is')}
      {link('Landings', screens.landings, 'The one screen, as Needs you is')}
      {testSetup ? testSetup.screens.map(s => link(s.name, s.title, s.about)) : link('Device', 'This device', 'Which update is running, and when the app last checked')}
      {link('Account', 'Account', 'Sign in, and your runners')}
      {link('Runner', source ? originOf(source.address) ?? source.address : 'The runner', saysStatus(status, SCHEME))}
    </ScrollView>
  )
}

/// How the connection to the runner stands (ov-1964). One that waits for the person has the button that tries it.
/// The daily screens say the same over what they show (screens/Connection.tsx).
function Runner({ source }: { source: RunnerSource | null }): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const said = saysStatus(status, SCHEME)
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.home, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      {source && <Text style={[t.type.detail, { color: t.textMuted }]}>{originOf(source.address) ?? source.address}</Text>}
      <Text style={[t.type.body, { color: t.text }]} accessibilityLiveRegion="polite">{said}</Text>
      {source?.again && waitsForPress(status) && <Button id="runner-again" title="Connect" onPress={source.again} filled />}
    </ScrollView>
  )
}

const noStatus = (): (() => void) => () => {}

/// What the core said, before anything draws: the frame's words (Needs
/// you's among them), the Board's, Landings', and the stand-in runner's lists as items.
interface Loaded {
  words: { screens: Record<'home' | 'needs' | 'board' | 'landings', string>; more: string; tabBar: string; switchWorkspace: string; page: string; needs: NeedsWords; orchestrator: string; pane: string; thread: ThreadWords }
  boardWords: BoardWords
  landingsWords: LandingsWords
  projected: Projected
  ticketWords: TicketWords
  /// The core's decisions for the embedded terminal.
  rules: RuleTable
}

async function load(core: Bridge): Promise<Loaded> {
  const now = Date.now()
  const [words, needs, board, landings, boardWords, landingsWords, ticketWords, rules] = await Promise.all([
    core.words(), core.needs(JSON.stringify(needsList(now))), core.board(JSON.stringify(boardRead(now))), core.landings(JSON.stringify(landingsRead(now))),
    core.boardWords(), core.landingsWords(), core.call('glacierTicketWords'), core.call('terminalRules'),
  ])
  const parsed = JSON.parse(words) as Loaded['words']
  return { words: parsed, boardWords: JSON.parse(boardWords) as BoardWords, landingsWords: JSON.parse(landingsWords) as LandingsWords, projected: { needs, board, landings }, ticketWords: JSON.parse(ticketWords) as TicketWords, rules: JSON.parse(rules) as RuleTable }
}

export default function App(): ReactNode {
  return <Held screen="App"><SafeAreaProvider><UpdateWatch /><CoreProvider><Starting /></CoreProvider></SafeAreaProvider></Held>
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
  const leave = useCallback(() => setChoice(left), [])
  return { ...choice, connect, cancel, leave }
}

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [broken, setBroken] = useState<{ error: unknown } | null>(null)
  const { address, asked, connect, cancel, leave } = useRunnerChoice()
  const phone = usePhone()
  // The account's runner in use: the one it was last on, until the owner picks another. `picks` counts those, so picking the same one starts it again.
  const [picked, setPicked] = useState<{ id: string | null; picks: number; renews?: boolean }>(() => ({ id: phoneNow()?.chosen ?? null, picks: 0 }))
  // `renews`: with a new key for it (ov-2115), so its first connection takes the passkey.
  const pick = useCallback((id: string, renews = false) => {
    phoneNow()?.choose(id)
    leave()
    setPicked(now => ({ id, picks: now.picks + 1, renews }))
  }, [leave])
  // Where the last notification tapped goes, until the app is there.
  const [tapped, setTapped] = useState<Goes | null>(null)
  const inUse = useRef<string | null>(null)
  inUse.current = address ? null : picked.id
  useEffect(() => keepTold(), [])
  useEffect(() => onTap(({ runner, goes }) => {
    if (runner !== null) {
      // Only a runner this phone holds a pin for: the data came through the relay and Apple.
      if (!phoneNow()?.runner(runner)) return
      if (runner !== inUse.current) pick(runner)
    }
    setTapped(goes)
  }), [pick])
  const arrived = useCallback(() => setTapped(null), [])
  const drop = useCallback(() => setPicked(now => ({ id: null, picks: now.picks })), [])
  // The relay ended the sign-in: the runner's keys are still good, but nothing can be dialed.
  useEffect(() => { if (!phone) drop() }, [phone, drop])
  useEffect(() => {
    const start = performance.now()
    // Without them the words still work.
    const icons = loadIcons().catch(() => {})
    load(core).then(l => {
      void icons.then(() => setLoaded(l))
      // The first calls' cost, the wasm's load among it, for the report.
      note?.('core: start', { ok: true, loadMs: core.loadMs, firstMs: performance.now() - start, calls: core.costs })
    }, e => {
      setBroken({ error: e })
      note?.('core: start', { ok: false, text: String(e) })
    })
  }, [core])
  // The app's own Held says so, and Try Again there starts the core over.
  if (broken) throw broken.error
  if (loaded && address !== undefined) {
    return (
      <>
        <Main key={address ?? (phone && picked.id ? `${picked.id} ${picked.picks}` : '')} loaded={loaded} address={address}
          remote={!address && phone && picked.id ? { phone, id: picked.id, ask: picked.picks > 0, renews: picked.renews === true } : null} phone={phone} onRunner={pick} onSignOut={drop}
          tapped={tapped} onArrived={arrived} />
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

function Main({ loaded, address, remote, phone, onRunner, onSignOut, tapped, onArrived }: {
  loaded: Loaded; address: string | null; remote: { phone: Phone; id: string; ask: boolean; renews: boolean } | null; phone: Phone | null; onRunner: (id: string, renews?: boolean) => void; onSignOut: () => void
  tapped: Goes | null; onArrived: () => void
}): ReactNode {
  const { words, boardWords, landingsWords, projected, ticketWords, rules } = loaded
  const needsWords = words.needs
  const core = useCore()
  // A real runner when the app was opened with one's address or the owner picked one, else the stand-in. The key above starts this over for another.
  const at = remote?.id ?? null
  const source = useMemo((): RunnerSource | null => {
    const after = (run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) }
    const log = note ?? undefined
    if (address) return runnerSource(address, { core, host: core.runner, fetch: (url, init) => fetch(url, init), after, log })
    return remote ? remoteSource(remote.id, remote.ask, { ...remoteParts(remote.phone), core, host: core.runner, after, log, notices, told, renews: remote.renews }) : null
  }, [address, at, core])
  const glacier = useMemo(() => nativeGlacier(source?.transport ?? fixtureRunner(projected)), [source, projected])
  useEffect(() => () => { glacier.dispose(); source?.dispose() }, [glacier, source])
  useEffect(() => {
    if (!source) return
    const told = (): void => glacier.connected(source.status.state === 'live')
    told()
    return source.onStatus(told)
  }, [glacier, source])
  // This phone's crashes and errors, to the runner the owner's passkey pinned: never to an address a link named.
  useEffect(() => at !== null && source ? sendFaults(faults, { core, source }) : undefined, [at, source, core])
  // What a ticket's embedded pages ask.
  const pages = useMemo(() => source ? bridgedPages({
    call: core.call, events: core.runner.pages, link: () => source.link, onLink: source.onStatus, closed: rules.said.closed!,
  }) : fixturePages(), [source, core, rules])
  // Needs you's ages, looked at again each minute.
  const clock = useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])
  const workspace = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.workspace ?? null) ?? WORKSPACE
  // What a real runner's Needs you and thread hold, for the local test setup's log: only a test build has the code (test-setup/watch.ts).
  useEffect(() => source ? testSetup?.watchNeeds(glacier) : undefined, [glacier, source])
  useEffect(() => source ? testSetup?.watchThread(glacier, workspace) : undefined, [glacier, source, workspace])
  const dark = useColorScheme() === 'dark'
  const t = useTheme()
  // The navigator says a color is a string; it hands each on to the system, whose own are objects. `card` is under
  // Android's header only: iOS's has the system's material (screens/header.tsx).
  const theme = useMemo(() => {
    const base = dark ? DarkTheme : DefaultTheme
    const colors = { primary: t.accentText, background: t.bgPanel, card: t.bgPanel, text: t.text, border: t.border } as unknown as typeof base.colors
    return { ...base, colors: { ...base.colors, ...colors } }
  }, [dark, t])
  const [headHeight, setHeadHeight] = useState(0)
  // From 744 px, and on iPhone Duo's inner display, the pane is docked beside the page; elsewhere it is full screen while `open`.
  const { width, height, insets, layout } = useRoom()
  const edges = useMemo(() => edgesOf(layout, insets), [layout, insets])
  const { dock } = layout
  // The pane's width each time the window turns, for the local test setup's log (the device walk waits on it).
  useEffect(() => { if (source) note?.('runner: dock', { width, height, pane: dock }) }, [source, width, height, dock])
  const nav = useNavigationContainerRef<Screens>()
  // A test build's check of the system's own tab bar (ov-2088).
  const TabFrame = testSetup?.useTabFrame() ?? null
  const [page, setPage] = useState<string | undefined>(undefined)
  // The Board's tab, kept while another screen shows.
  const [boardTab, setBoardTab] = useState<string | null>(null)
  // Kept while the window is wide, so a phone turned and turned back is where it was; going to a page ends it.
  const [open, setOpen] = useOrchestratorLink(address === null && !remote?.ask)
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
    if (id !== 'orchestrator' && nav.isReady() && nav.getCurrentRoute()?.name !== id) nav.resetRoot({ index: 0, routes: [{ name: id as 'Needs' | 'Board' | 'Landings' | 'Home' }] })
  }
  // A notification tapped: its screen, and the item on it once the runner's list has it (notices/Watch.tsx).
  const [ready, setReady] = useState(false)
  const [wanted, setWanted] = useState<string | null>(null)
  const found = useCallback(() => setWanted(null), [])
  useEffect(() => {
    if (!tapped || !ready) return
    onArrived()
    // Said to the source before it has connected, when the tap opened the app: it shows it once the runner names it.
    if (tapped.workspace) source?.show(tapped.workspace)
    if (tapped.to === 'Board') setBoardTab(null)
    setWanted(tapped.to === 'Needs' ? tapped.need : null)
    go(tapped.to)
  }, [tapped, ready, source])
  // A question open on Needs you beside the pane shrinks to its line in the thread, so the window draws it once.
  // On its own ticket's page it does too.
  const [asking, setAsking] = useState<string | null>(null)
  const [pagePrimary, setPagePrimary] = useState(false)
  const onTicketPage = useCallback((need: Entity<'need'>) => dock !== null && page === 'Ticket' && asking !== null && need.task === asking, [dock, page, asking])
  const openOnNeeds = useCallback((need: Entity<'need'>) => (dock !== null && page === 'Needs') || onTicketPage(need), [dock, page, onTicketPage])
  const openWhere = useCallback((need: Entity<'need'>) => onTicketPage(need) ? words.thread.openOnTicket : undefined, [onTicketPage, words])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => { if (onTicketPage(need)) return; setOpen(false); if (nav.isReady()) nav.navigate('Needs') }, [nav, setOpen, onTicketPage])
  const onOpenTicket = useCallback((id: string) => { setOpen(false); if (nav.isReady()) nav.navigate('Ticket', { id }) }, [nav, setOpen])
  const { ticketOn, replyTo } = useMemo(() => ticketFinder(glacier), [glacier])
  // The thread's line for a landing opens it on Landings, as on the web.
  const onOpenLanding = useCallback((id: string) => {
    glacier.actions.activate('landings', `landing:${id}`)
    glacier.actions.open(id, true)
    setOpen(false)
    if (nav.isReady()) nav.navigate('Landings')
  }, [glacier, nav, setOpen])
  const renewOther = useCallback((id: string) => onRunner(id, true), [onRunner])
  const pane = (
    // Another workspace's is another conversation: made anew, at its newest line.
    <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} openOnNeeds={openOnNeeds} openWhere={openWhere} pagePrimary={dock !== null && page === 'Ticket' && pagePrimary} onOpenNeeds={onOpenNeeds}
      onOpenTicket={onOpenTicket} onOpenLanding={onOpenLanding} age={age} notTaken={needsWords.refused} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
  )
  if (TabFrame) {
    return (
      <GlacierContext.Provider value={glacier}>
        <AppLayout.Provider value={layout}><TabFrame dock={dock} pane={pane} words={words} boardWords={boardWords} workspace={workspace} theme={theme} /></AppLayout.Provider>
      </GlacierContext.Provider>
    )
  }
  return (
    <GlacierContext.Provider value={glacier}>
      {at !== null && <Watch runner={at} workspace={workspace} board={page === 'Board' && !whole} pane={dock !== null || open} wanted={wanted} onWanted={found} />}
      <Connection source={source} scheme={SCHEME}><AppLayout.Provider value={layout}>
        <Frame layout={layout} edges={edges} mode={dock !== null ? 'docked' : open ? 'takeover' : 'hidden'} words={words}
          nav={<Nav nav={layout.nav} label={words.tabBar} current={whole ? 'orchestrator' : page ?? null} onGo={id => { setWanted(null); go(id) }} items={[
            ...(dock === null ? [{ id: 'orchestrator', icon: 'home' as const, label: words.screens.home }] : []),
            { id: 'Needs', icon: 'needs', label: words.screens.needs }, { id: 'Board', icon: 'board', label: words.screens.board },
            { id: 'Landings', icon: 'landings', label: words.screens.landings }, { id: 'Home', icon: 'more', label: words.more },
          ]} />}
          page={
            <NavigationContainer ref={nav} linking={address || remote?.ask ? connected : linking} theme={theme}
              onReady={() => { setPage(nav.getCurrentRoute()?.name); setReady(true) }} onStateChange={moved}>
              <Stack.Navigator screenOptions={HEADER}
                screenLayout={({ children, route, navigation }) => <>
                  <HeadHeight onHeight={setHeadHeight} />
                  <UnderHeader scrolls={SCROLLS.has(route.name)}>
                    <Held screen={route.name} back={wayBack(navigation, route.name, words)} under={SCROLLS.has(route.name)} docked={dock !== null}>
                      {OFFERS.has(route.name) ? <KeyOffer phone={phone} current={at} source={source} onRenew={renewOther}>{children}</KeyOffer> : children}
                    </Held>
                  </UnderHeader>
                </>}>
                <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
                  {props => <Home {...props} screens={words.screens} source={source} />}
                </Stack.Screen>
                <Stack.Screen name="Needs" options={{ title: needsWords.title }}>
                  {({ navigation }) => <Connected topic="needs"><Needs words={needsWords} kit={needsKit} clock={clock} canOpen={(_need, terminal) => ticketOn(terminal) !== null}
                    onTicket={need => { if (need.task) navigation.navigate('Ticket', { id: need.task }) }}
                    onChanges={need => { if (need.task) navigation.navigate('Ticket', { id: need.task, tab: 'changes' }) }}
                    onTerminal={terminal => { const id = ticketOn(terminal); if (id) navigation.navigate('Ticket', { id, tab: 'terminal', agent: terminal }) }} /></Connected>}
                </Stack.Screen>
                <Stack.Screen name="Board" options={{ title: words.screens.board }}>
                  {({ navigation }) => <Connected topic={`board:${workspace}`}>
                    <SpaceSwitch source={source} label={words.switchWorkspace} id="board" style={{ marginHorizontal: t.edge - space['3'] }} />
                    <Board key={workspace} workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age}
                      tab={boardTab} onTab={setBoardTab} narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')}
                      onOpen={id => navigation.navigate('Ticket', { id })} />
                  </Connected>}
                </Stack.Screen>
                <Stack.Screen name="Ticket" options={{ title: '' }}>
                  {({ navigation, route: { params } }) => <Connected topic={`ticket:${params.id}`}><TicketScreen key={params.id} ticket={params.id} tab={params.tab ?? null} agent={params.agent ?? null}
                    onTab={(tab, agent) => navigation.setParams({ tab: tab ?? undefined, ...(agent === undefined ? {} : { agent }) })}
                    onKey={title => navigation.setOptions({ title })} words={ticketWords} thread={words.thread} rules={rules} runner={pages} runnerName={source ? originOf(source.address) ?? source.address : 'the stand-in runner'}
                    narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} notTaken={needsWords.refused} onAsks={setAsking} onPrimary={setPagePrimary}
                    onReply={need => { replyTo(need.id); navigation.navigate('Needs') }} /></Connected>}
                </Stack.Screen>
                <Stack.Screen name="Landings" options={{ title: words.screens.landings }}>
                  {({ navigation }) => <Connected topic={`landings:${workspace}`}><Landings workspace={workspace} title={words.screens.landings} words={landingsWords} kit={landingsKit} age={age}
                    narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} onChanges={commit => navigation.navigate('Ticket', { id: commit.task, tab: 'changes' })} /></Connected>}
                </Stack.Screen>
                <Stack.Screen name="Runner" options={{ title: 'The runner' }}>
                  {() => <Runner source={source} />}
                </Stack.Screen>
                <Stack.Screen name="Account" options={{ title: 'Account' }}>
                  {() => <Account current={at} onRunner={id => onRunner(id)} onSignOut={onSignOut} />}
                </Stack.Screen>
                {!testSetup && <Stack.Screen name="Device" component={ThisDevice} options={{ title: 'This device' }} />}
                {testSetup?.screens.map(({ name, title, Screen }) => (
                  <Stack.Screen key={name} name={name} options={{ title }}>
                    {({ route }) => <Screen run={(route.params as { run?: string } | undefined)?.run === '1'} />}
                  </Stack.Screen>
                ))}
              </Stack.Navigator>
            </NavigationContainer>
          }
          pane={<Pane title={words.orchestrator} headHeight={headHeight} foot={layout.nav === 'tabs'} left={edges.pane.left} right={edges.pane.right}
            space={<SpaceSwitch source={source} label={words.switchWorkspace} id="pane" style={styles.paneSpace} />}>
            <Held screen="Orchestrator" back={dock === null ? { title: `Go to ${words.screens.needs}`, press: () => go('Needs') } : undefined} docked={dock !== null}>{pane}</Held>
          </Pane>} />
      </AppLayout.Provider></Connection>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

/// Where a screen that failed leads: the page before it, or from a first page to Needs you, and from that to the Board.
function wayBack(navigation: { canGoBack(): boolean; goBack(): void; navigate(...to: never[]): void }, screen: string, words: Loaded['words']): Back {
  if (navigation.canGoBack()) return { title: 'Go Back', press: () => navigation.goBack() }
  const [to, title] = screen === 'Needs' ? ['Board', words.screens.board] : ['Needs', words.screens.needs]
  return { title: `Go to ${title}`, press: () => navigation.navigate(to as never) }
}

/// The ticket an agent is on, by its terminal, and a question opened on Needs you with its reply begun.
function ticketFinder({ store, actions }: ReturnType<typeof nativeGlacier>) {
  return {
    ticketOn: (terminal: string): string | null => [...store.read().server.agent.byId.values()].find(agent => agent.terminal === terminal)?.ticket ?? null,
    replyTo(need: string): void {
      actions.activate('needs', need)
      actions.reply(need, store.read().ui.replies[need] ?? '')
    },
  }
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

/// What the pane's box holds: its own head, level with the page's, with the workspace's name (`space`), and the thread within the safe area's edges. With
/// tabs at the foot, those have the bottom edge. `left` and `right` are its own sides' (edgesOf).
function Pane({ title, space, headHeight, foot, left, right, children }: { title: string; space: ReactNode; headHeight: number; foot: boolean; left: number; right: number; children: ReactNode }): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.pane, { backgroundColor: t.bgPanel, paddingLeft: left, paddingRight: right, paddingBottom: foot ? 0 : insets.bottom }]}>
      <View style={[styles.paneHead, { height: headHeight || insets.top + 56, paddingTop: insets.top, paddingHorizontal: t.edge }]}>
        <Text style={[t.type.bar, { color: t.text }]} accessibilityRole="header">{title}</Text>
        {space}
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
  home: { paddingVertical: space['4'], gap: space['3'] },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'] },
  link: { padding: space['4'], gap: space['1'] },
  pane: { flex: 1 },
  // SpaceSwitch's press shows round the name by this much, so the name itself ends at the pane's edge.
  paneSpace: { flexShrink: 1, alignSelf: 'center', marginLeft: 'auto', marginRight: -space['3'] },
  paneHead: { flexDirection: 'row', alignItems: 'center', gap: space['3'] },
})
