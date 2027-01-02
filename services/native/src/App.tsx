/// The app (ov-1945, ov-1963): Workspaces, which lists the chats (ov-2246), the chat with one workspace's orchestrator, and
/// that workspace's work under it (ov-2243).
/// docs/app-navigation.md has what every action does; wiring/place.ts is where the app is, and does them.
///
/// The work is the system's own tabs (ov-2091, wiring/tabs.tsx) over Needs you, the Board, Landings and Home, each a
/// native stack, with a test build's checks (test-setup/) under Home. The first three are screens the web draws too
/// (shared/Needs.tsx, ov-2005; shared/Board.tsx, ov-2071; shared/Landings.tsx, ov-2073). On iPhone Duo's inner display,
/// and a tablet as wide, a tab's list keeps a column and what is opened from it has the other (ov-2216,
/// wiring/columns.tsx). The chat is one layer over all of it (wiring/chat.tsx), or at
/// its side where a large window has room (ov-2273), so turning the window, or putting it
/// away, keeps the conversation, what is typed and the line being read.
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
/// (runner/remote.ts), and the app opens on it again.
///
/// Opening the app and connecting both land on the chat. With no runner in use
/// it opens on Account, to sign in; a Mac asks for that before it shows
/// anything, and shows the stand-in's lists only if asked to (ov-2302,
/// mac/welcome.ts). A notification tapped opens what it names
/// instead, on its own runner (ov-2075, notices/).
///
/// A screen that fails to draw shows a sentence and a way on, and the rest of the
/// app stays (ov-2103, faults/Held.tsx). What failed goes to the owner's runner.
///
/// The next launch opens with the last lists, said to be old, until the runner's arrive (ov-2207, kept/lists.ts).
/// Nothing on them can be answered before then.
///
/// This file only puts the app together (ov-2136). Each screen registers from its own file in wiring/screens/, and each
/// thing they share (the connection, notifications, the workspace, the window) is wired in its own in wiring/, so two
/// tickets on two of them don't meet here. Files on a message are wired where they are drawn and sent
/// (screens/attaching.tsx, runner/uploads.ts).

import { StatusBar } from 'expo-status-bar'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { CoreProvider, useCore } from './core/CoreProvider'
import { Held } from './faults/Held'
import type { KeptLists } from './kept/lists'
import { MAC } from './mac/is'
import { asking, lasting, sampling, welcomes, type Sample } from './mac/welcome'
import { Watch } from './notices/Watch'
import { NO_PLACES } from './places/keep'
import { STAND_IN } from './places/native'
import { AskRunner } from './screens/AskRunner'
import { Connection } from './screens/Connection'
import { Folds } from './screens/fold'
import { InSides, SCROLLS, UnderHeader } from './screens/header'
import { KeyOffer } from './screens/KeyOffer'
import { ThisDevice, UpdateWatch } from './screens/Updates'
import { SampleData } from './screens/SampleData'
import { Welcome } from './screens/Welcome'
import { space, useTheme } from './shared/theme'
import { testSetup } from './test-setup'
import { useConnection } from './wiring/connection'
import { useFaults, wayBack } from './wiring/faults'
import { Keys } from './wiring/keys'
import { conversationOf } from './wiring/chat'
import { useKeeper, useKept } from './wiring/kept'
import { useFrame, useNavigatorTheme } from './wiring/frame'
import { useLoaded } from './wiring/loaded'
import { useTapped, useWanted } from './wiring/notices'
import { usePages } from './wiring/pages'
import { usePlace } from './wiring/place'
import { placesOf, useKeepPlaces } from './wiring/places'
import { useChatRead, useSpaces } from './wiring/spaces'
import { useRunnerInUse } from './wiring/runner-in-use'
import { accountScreen } from './wiring/screens/account'
import { boardScreen, useBoardTabs } from './wiring/screens/board'
import { checkScreens } from './wiring/screens/checks'
import { homeScreen } from './wiring/screens/home'
import { landingScreen, landingsScreen } from './wiring/screens/landings'
import { needScreen, needsScreen, useNeedsClock } from './wiring/screens/needs'
import { planScreen } from './wiring/screens/plan'
import { runnerScreen } from './wiring/screens/runner'
import { sheetScreen } from './wiring/screens/sheet'
import { ticketScreen } from './wiring/screens/ticket'
import { Shell, type PageLayout } from './wiring/shell'
import { Stack, type Screens, type Started, type Wired } from './wiring/stack'
import { tabOf } from './wiring/tab-names'
import { isUp } from './wiring/ways'
import type { TabPages } from './wiring/tabs'
import { useColumnsLog, usePlaceLog, useRunnerLog } from './wiring/test-log'
import { useWorkspace } from './wiring/workspace'

/// The screens that offer to renew a key about to end (screens/KeyOffer.tsx): where the app opens, what waits on the owner, and the runners'.
const OFFERS = new Set<string>(['Home', 'Needs', 'Runner', 'Account'] satisfies (keyof Screens)[])

/// A test build's check of the tabs (ov-2088).
const TabsCheck = testSetup?.TabsCheck
/// And of how the chat moves (ov-2271).
const SlideCheck = testSetup?.SlideCheck
/// The window, or in a test build that asks for it the trial of the system's split view (ov-2274).
const Window = testSetup?.Window ?? Shell

export default function App(): ReactNode {
  return <Held screen="App"><SafeAreaProvider><Folds><UpdateWatch /><CoreProvider><Starting /></CoreProvider></Folds></SafeAreaProvider></Held>
}

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const runner = useRunnerInUse()
  const tap = useTapped(runner.current, runner.pick)
  const loaded = useLoaded(core)
  const { address, asked } = runner
  const kept = useKept(runner.remote?.id ?? null, runner.key)
  const [sample, setSample] = useState<Sample | null>(null)
  // Signed in or out since it was asked for, by the owner or by the relay.
  if (sample !== lasting(sample, runner.phone)) setSample(null)
  if (loaded && address !== undefined && kept !== undefined) {
    const { phone, remote } = runner
    const welcome = welcomes({ mac: MAC, address, remote: remote !== null, phone, sample, run: !!testSetup?.opened })
    return (
      <>
        {welcome ? <Welcome phone={phone} held={asked !== null} onRunner={runner.pick} onSample={() => setSample(asking(phone))} />
          : <Main key={runner.key} loaded={loaded} runner={runner} tap={tap} address={address} kept={kept} sample={sampling({ phone, sample })} />}
        {asked !== null && <AskRunner asked={asked} onConnect={() => runner.connect(asked)} onCancel={runner.cancel} />}
      </>
    )
  }
  return (
    <View style={[styles.center, { backgroundColor: t.bgPanel }]}>
      <ActivityIndicator />
    </View>
  )
}

function Main({ loaded, runner, tap, address, kept, sample }: Started & { address: string | null; kept: KeptLists | null; /** The Mac was asked for sample data. */ sample: boolean }): ReactNode {
  const { words, boardWords, projected, rules } = loaded
  const core = useCore()
  const connection = useConnection(core, address, runner.remote, projected, kept)
  const { at, source, glacier } = connection
  useKeeper(at, source, glacier, kept)
  useFaults(core, at, source)
  const pages = usePages(core, source, rules)
  const clock = useNeedsClock(glacier)
  // Where each workspace was left, which is the runner's in use, and the web export's stand-in's (places/).
  const keeps = at ?? STAND_IN
  const [had] = useState(() => keeps === null ? NO_PLACES : placesOf(keeps))
  const [pins, setPins] = useState(had.pins)
  const spaces = useSpaces(source, glacier, pins, setPins)
  const listed = useMemo(() => spaces.rows.map(({ id }) => id), [spaces.rows])
  const theme = useNavigatorTheme()
  const frame = useFrame(Window === Shell)
  const { columns, across } = frame
  useColumnsLog(source, frame)
  const boardTabs = useBoardTabs(had.tabs), [tabs, setTabs] = boardTabs
  const place = usePlace({ source, glacier, workspace: useWorkspace(source), listed, kept: had, columns, across, beside: frame.beside !== null, first: address !== null || runner.remote?.ask || sample ? 'chat' : runner.remote ? 'link' : 'account' })
  const { workspace, read, talks } = place
  usePlaceLog(place.nav)
  useRunnerLog(source, glacier, workspace)
  useKeepPlaces(keeps, read, place.nav, pins, tabs, listed, spaces.told)
  useChatRead(glacier, workspace, talks)
  const { newKey, onKeySeen } = useWanted(tap, place, useCallback((to: string | null) => setTabs(was => ({ ...was, [to ?? read().at ?? workspace]: null })), [setTabs, read, workspace]))
  const app: Wired = { loaded, runner, tap, address, connection, newKey, onKeySeen, pages, clock, workspace, spaces, frame, place, boardTabs }
  /// What is round each page: its place under the system's header and beside its bars, and what is drawn if it fails.
  const pageLayout: PageLayout = ({ children, route }) => (
    <InSides><UnderHeader scrolls={SCROLLS.has(route.name)}>
      <Held screen={route.name} back={wayBack(place, route.name, words)} under={SCROLLS.has(route.name)} beside={columns}>
        {OFFERS.has(route.name) ? <KeyOffer phone={runner.phone} older={route.name !== 'Account'} current={at} source={source} onRenew={runner.renewOther}>{children}</KeyOffer> : children}
      </Held>
    </UnderHeader></InSides>
  )
  const tabPages: TabPages = {
    HomeTab: <>
      {homeScreen(app)}
      {ticketScreen(app)}
      {planScreen(app)}
      {runnerScreen(app)}
      {accountScreen(app)}
      {!testSetup && <Stack.Screen name="Device" component={ThisDevice} options={{ title: 'This device' }} />}
      {checkScreens()}
      {sheetScreen(app)}
    </>,
    NeedsTab: <>{needsScreen(app)}{ticketScreen(app)}{sheetScreen(app)}{needScreen(app)}</>,
    BoardTab: <>{boardScreen(app)}{ticketScreen(app)}{sheetScreen(app)}</>,
    LandingsTab: <>{landingsScreen(app)}{ticketScreen(app)}{sheetScreen(app)}{landingScreen(app)}</>,
  }
  return (
    <GlacierContext.Provider value={glacier}>
      {at !== null && <Watch runner={at} workspace={workspace} board={!isUp(place.screen) && place.place === 'board' && (columns || !place.open)} chat={talks} />}
      <Connection source={source}>
        <Window app={app} colors={theme} pages={tabPages} pageLayout={pageLayout}
          after={<>{TabsCheck && <TabsCheck tab={tabOf(place.place)} chat={isUp(place.screen)} words={words} />}{SlideCheck && <SlideCheck />}{MAC && source === null && <SampleData />}</>}>
          {conversationOf(app)}
        </Window>
        <Keys app={app} />
      </Connection>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'] },
})
