/// The app (ov-1945, ov-1963): a native stack over Needs you and the Board,
/// each in React Native and as Glacier's own screen in a DOM component, the
/// device checks, and what a call to the core costs.
///
/// The core comes first: a hidden DOM component runs fc-web (core/), and the
/// screens draw what it makes of the stand-in runner's lists (fixture.ts) in
/// its words. Nothing draws until it has answered.
///
/// Opened as `farcooler-spike://runner?at=<launch address>` (ov-1964), the
/// native screens read a real runner instead, through `farcooler web` and
/// Glacier's push transport (runner/). The DOM screens stay on the fixture:
/// each is its own JavaScript world, and gets the fixture's answers as props.

import { DefaultTheme, DarkTheme, NavigationContainer, type LinkingOptions } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { needLines } from '@farcooler/glacier-core/select/needs'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { age } from './age'
import type { Bridge } from './core/bridge'
import { CoreProvider, useCore } from './core/CoreProvider'
import GlacierBoard from './dom/GlacierBoard'
import GlacierNeeds from './dom/GlacierNeeds'
import { boardRead, needsList, WORKSPACE } from './fixture'
import { nativeGlacier } from './glacier'
import { fixtureRunner, type Projected } from './runner'
import { addressOf, runnerSource, workspaceOf, type RunnerSource } from './runner/source'
import { CoreCost } from './screens/CoreCost'
import { Device, note } from './screens/Device'
import { NativeBoard } from './screens/NativeBoard'
import { NativeNeeds } from './screens/NativeNeeds'
import { ReplySheet } from './screens/ReplySheet'
import { useTheme } from './theme'

type Screens = {
  Home: undefined
  Needs: undefined
  Reply: { need: string }
  WebNeeds: undefined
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
  config: { screens: { Home: '', Needs: 'needs', WebNeeds: 'web-needs', Board: 'board', WebBoard: 'web-board', Device: 'device', Core: 'core', Runner: 'runner', Ticket: 'ticket/:key' } },
}

function Home({ navigation, screens, source }: NativeStackScreenProps<Screens, 'Home'> & { screens: Loaded['words']['screens']; source: RunnerSource | null }): ReactNode {
  const t = useTheme()
  const link = (to: Exclude<keyof Screens, 'Reply' | 'Ticket' | 'Home'>, title: string, about: string) => (
    <Pressable key={to} onPress={() => navigation.navigate(to as never)} accessibilityRole="button"
      style={({ pressed }) => [styles.link, { backgroundColor: pressed ? t.bgSelected : t.bgCard }]}>
      <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }}>{title}</Text>
      <Text style={{ color: t.textMuted }}>{about}</Text>
    </Pressable>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home} contentInsetAdjustmentBehavior="automatic">
      {link('Needs', screens.needs, 'React Native primitives, Glacier\'s store and selectors')}
      {link('WebNeeds', `${screens.needs} (Glacier)`, 'The web screen, unchanged, in a DOM component')}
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
  words: { screens: Record<'needs' | 'board', string>; needs: NeedsWords }
  boardWords: BoardWords
  /// The same as JSON text, for the DOM components' props.
  needsText: string
  boardWordsText: string
  projected: Projected
}

async function load(core: Bridge): Promise<Loaded> {
  const now = Date.now()
  const [words, needs, board, boardWords] = await Promise.all([
    core.words(), core.needs(JSON.stringify(needsList(now))), core.board(JSON.stringify(boardRead(now))), core.boardWords(),
  ])
  const parsed = JSON.parse(words) as Loaded['words']
  return { words: parsed, boardWords: JSON.parse(boardWords) as BoardWords, needsText: JSON.stringify(parsed.needs), boardWordsText: boardWords, projected: { needs, board } }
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
  const { words, boardWords, needsText, boardWordsText, projected } = loaded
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
  const dark = useColorScheme() === 'dark'
  return (
    <GlacierContext.Provider value={glacier}>
      <NavigationContainer linking={linking} theme={dark ? DarkTheme : DefaultTheme}>
        <Stack.Navigator>
          <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
            {props => <Home {...props} screens={words.screens} source={source} />}
          </Stack.Screen>
          <Stack.Screen name="Needs" options={{ title: needsWords.title }}>
            {({ navigation }) => <NativeNeeds words={needsWords}
              onTicket={need => navigation.navigate('Ticket', { key: need.ticket ?? need.key })}
              onReply={need => navigation.navigate('Reply', { need })} />}
          </Stack.Screen>
          <Stack.Screen name="Reply" options={{ presentation: 'formSheet', title: needsWords.reply, sheetAllowedDetents: [0.5, 1], headerShown: false }}>
            {({ navigation, route }) => <ReplySheet need={route.params.need} words={needsWords} onDone={() => navigation.goBack()} />}
          </Stack.Screen>
          <Stack.Screen name="WebNeeds" options={{ title: `${needsWords.title} (Glacier)` }}>
            {({ navigation }) => <GlacierNeeds dom={{ style: { flex: 1 } }} needs={projected.needs} board={projected.board} words={needsText}
              onTicket={async key => navigation.navigate('Ticket', { key })} />}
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
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

const styles = StyleSheet.create({
  home: { padding: 16, gap: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  link: { borderRadius: 14, padding: 16, gap: 4 },
})
