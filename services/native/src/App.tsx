/// The app (ov-1945, ov-1963): the system's own tabs (ov-2091, wiring/tabs.tsx) over
/// Home, Needs you, the Board and Landings, each a native stack, with a test build's
/// checks (test-setup/) under Home. The last three are screens the web draws too (shared/Needs.tsx, ov-2005; shared/Board.tsx, ov-2071;
/// shared/Landings.tsx, ov-2073).
///
/// The orchestrator pane is the main surface (ov-1981, R-159). The frame is the
/// web's too (shared/Frame.tsx, ov-2025): in a wide window the pane is docked beside the tabs, and the page
/// drills in and back beside it. On iPhone Duo's inner display, and a tablet as wide, a tab's list keeps a column and
/// what is opened from it has the other, where the pane is while nothing is (ov-2216, wiring/columns.tsx). On a phone it has a tab of its own, the first. Either way it is the one pane, so turning the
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
/// (runner/remote.ts), and the app opens on it again.
///
/// Opening the app and connecting both land on Needs you (ov-2117). With no
/// runner in use it opens on Account, to sign in. A notification tapped opens
/// what it names instead, on its own runner (ov-2075, notices/).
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
import type { ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { CoreProvider, useCore } from './core/CoreProvider'
import { Held } from './faults/Held'
import type { KeptLists } from './kept/lists'
import { Watch } from './notices/Watch'
import { AskRunner } from './screens/AskRunner'
import { Connection } from './screens/Connection'
import { Folds } from './screens/fold'
import { InSides, SCROLLS, UnderHeader } from './screens/header'
import { KeyOffer } from './screens/KeyOffer'
import { ThisDevice, UpdateWatch } from './screens/Updates'
import { AppLayout } from './shared/Frame'
import { space, useTheme } from './shared/theme'
import { testSetup } from './test-setup'
import { useConnection } from './wiring/connection'
import { useFaults, wayBack } from './wiring/faults'
import { useKeeper, useKept } from './wiring/kept'
import { HeadHeight, useFrame, useNavigatorTheme } from './wiring/frame'
import { connected, linking, SCHEME, signedOut } from './wiring/linking'
import { useLoaded } from './wiring/loaded'
import { useTapped, useWanted } from './wiring/notices'
import { useOpening } from './wiring/opening'
import { usePages } from './wiring/pages'
import { paneOf, spaceOf } from './wiring/pane'
import { usePlace } from './wiring/place'
import { useQuestion } from './wiring/question'
import { useRunnerInUse } from './wiring/runner-in-use'
import { accountScreen } from './wiring/screens/account'
import { boardScreen, useBoardTab } from './wiring/screens/board'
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
import type { TabPages } from './wiring/tabs'
import { useDockLog, useRunnerLog } from './wiring/test-log'
import { useWorkspace } from './wiring/workspace'

/// The screens that offer to renew a key about to end (screens/KeyOffer.tsx): where the app opens, what waits on the owner, and the runners'.
const OFFERS = new Set<string>(['Home', 'Needs', 'Runner', 'Account'] satisfies (keyof Screens)[])

/// A test build's check of the tabs (ov-2088).
const TabsCheck = testSetup?.TabsCheck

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
  if (loaded && address !== undefined && kept !== undefined) {
    return (
      <>
        <Main key={runner.key} loaded={loaded} runner={runner} tap={tap} address={address} kept={kept} />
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

function Main({ loaded, runner, tap, address, kept }: Started & { address: string | null; kept: KeptLists | null }): ReactNode {
  const { words, boardWords, projected, rules } = loaded
  const core = useCore()
  const connection = useConnection(core, address, runner.remote, projected, kept)
  const { at, source, glacier } = connection
  useKeeper(at, source, glacier, kept)
  useFaults(core, at, source)
  const pages = usePages(core, source, rules)
  const clock = useNeedsClock(glacier)
  const workspace = useWorkspace(source)
  useRunnerLog(source, glacier, workspace)
  const t = useTheme()
  const theme = useNavigatorTheme()
  const frame = useFrame()
  const { layout, dock } = frame
  useDockLog(source, frame)
  const boardTab = useBoardTab()
  const columns = layout.list !== undefined
  const place = usePlace(dock, columns, address === null && !runner.remote?.ask)
  const { tab, page, whole, go } = place
  const { wanted, found, newKey, onKeySeen, setReady } = useWanted(tap, source, place, boardTab[1])
  // With two columns the orchestrator and an open question are never beside each other.
  const question = useQuestion(words, columns ? null : dock, place)
  const opening = useOpening(glacier, place, columns)
  const app: Wired = { loaded, runner, tap, address, connection, newKey, onKeySeen, pages, clock, workspace, frame, place, boardTab, question, opening }
  /// What is round each page: its place under the system's header and beside its bars, and what is drawn if it fails.
  const pageLayout: PageLayout = ({ children, route, navigation }) => <>
    <HeadHeight onHeight={frame.setHeadHeight} />
    <InSides><UnderHeader scrolls={SCROLLS.has(route.name)}>
      <Held screen={route.name} back={wayBack({ navigation, root: navigation.getState().routes[0].key === route.key, go }, route.name, words)} under={SCROLLS.has(route.name)} docked={dock !== null}>
        {OFFERS.has(route.name) ? <KeyOffer phone={runner.phone} older={route.name !== 'Account'} current={at} source={source} onRenew={runner.renewOther}>{children}</KeyOffer> : children}
      </Held>
    </UnderHeader></InSides>
  </>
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
    NeedsTab: <>{needsScreen(app)}{ticketScreen(app)}{sheetScreen(app)}{needScreen(app)}{landingScreen(app)}</>,
    BoardTab: <>{boardScreen(app, t)}{ticketScreen(app)}{sheetScreen(app)}</>,
    LandingsTab: <>{landingsScreen(app)}{ticketScreen(app)}{sheetScreen(app)}{landingScreen(app)}</>,
  }
  return (
    <GlacierContext.Provider value={glacier}>
      {at !== null && <Watch runner={at} workspace={workspace} board={page === 'Board'} pane={dock !== null ? !columns || !place.opened : whole} wanted={wanted} onWanted={found} onOpen={columns ? opening.openNeed : undefined} />}
      <Connection source={source} scheme={SCHEME}><AppLayout.Provider value={layout}>
        <Shell frame={frame} place={place} words={words} colors={theme} linking={address || runner.remote?.ask ? connected : runner.remote ? linking : signedOut}
          pages={tabPages} pageLayout={pageLayout} space={spaceOf(app)} onReady={() => setReady(true)} onLeave={found}
          after={TabsCheck && (room => <TabsCheck tab={tab} docked={dock !== null} room={room} words={words} />)}>
          {paneOf(app)}
        </Shell>
      </AppLayout.Provider></Connection>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'] },
})
