/// The app (ov-1945, ov-1963): a native stack over Needs you and the Board,
/// each in React Native and as Glacier's own screen in a DOM component, the
/// device checks, and what a call to the core costs.
///
/// The core comes first: a hidden DOM component runs fc-web (core/), and the
/// screens draw what it makes of the stand-in runner's lists (fixture.ts) in
/// its words. Nothing draws until it has answered.

import { DefaultTheme, DarkTheme, NavigationContainer, type LinkingOptions } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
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
}
const Stack = createNativeStackNavigator<Screens>()

const linking: LinkingOptions<Screens> = {
  prefixes: ['farcooler-spike://'],
  config: { screens: { Home: '', Needs: 'needs', WebNeeds: 'web-needs', Board: 'board', WebBoard: 'web-board', Device: 'device', Core: 'core', Ticket: 'ticket/:key' } },
}

function Home({ navigation, screens }: NativeStackScreenProps<Screens, 'Home'> & { screens: Loaded['words']['screens'] }): ReactNode {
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
    </ScrollView>
  )
}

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

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const [loaded, setLoaded] = useState<Loaded | string | null>(null)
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
  if (loaded && typeof loaded === 'object') return <Main loaded={loaded} />
  return (
    <View style={[styles.center, { backgroundColor: t.bgPanel }]}>
      {loaded ? <Text style={{ color: t.dangerText }}>{loaded}</Text> : <ActivityIndicator />}
    </View>
  )
}

function Main({ loaded }: { loaded: Loaded }): ReactNode {
  const { words, boardWords, needsText, boardWordsText, projected } = loaded
  const needsWords = words.needs
  const glacier = useMemo(() => nativeGlacier(fixtureRunner(projected)), [projected])
  useEffect(() => () => glacier.dispose(), [glacier])
  const dark = useColorScheme() === 'dark'
  return (
    <GlacierContext.Provider value={glacier}>
      <NavigationContainer linking={linking} theme={dark ? DarkTheme : DefaultTheme}>
        <Stack.Navigator>
          <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
            {props => <Home {...props} screens={words.screens} />}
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
            {({ navigation }) => <NativeBoard workspace={WORKSPACE} words={boardWords} age={age} onOpen={key => navigation.navigate('Ticket', { key })} />}
          </Stack.Screen>
          <Stack.Screen name="WebBoard" options={{ title: `${words.screens.board} (Glacier)` }}>
            {({ navigation }) => <GlacierBoard dom={{ style: { flex: 1 } }} needs={projected.needs} board={projected.board} words={boardWordsText}
              onTicket={async key => navigation.navigate('Ticket', { key })} />}
          </Stack.Screen>
          <Stack.Screen name="Ticket" component={Ticket} options={({ route }) => ({ title: route.params.key })} />
          <Stack.Screen name="Device" options={{ title: 'This device' }}>
            {({ route }) => <Device run={route.params?.run === '1'} />}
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
