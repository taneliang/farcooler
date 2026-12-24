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
///
/// This file only puts the app together (ov-2136). Each screen registers from its own file in wiring/screens/, and each
/// thing they share (the connection, notifications, the workspace, the window) is wired in its own in wiring/, so two
/// tickets on two of them don't meet here. Files on a message are wired where they are drawn and sent
/// (screens/attaching.tsx, runner/uploads.ts).

import { NavigationContainer } from '@react-navigation/native'
import { StatusBar } from 'expo-status-bar'
import type { ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { CoreProvider, useCore } from './core/CoreProvider'
import { Held } from './faults/Held'
import { Watch } from './notices/Watch'
import { AskRunner } from './screens/AskRunner'
import { Connection } from './screens/Connection'
import { HEADER, SCROLLS, UnderHeader } from './screens/header'
import { KeyOffer } from './screens/KeyOffer'
import { ThisDevice, UpdateWatch } from './screens/Updates'
import { AppLayout, Frame } from './shared/Frame'
import { space, useTheme } from './shared/theme'
import { testSetup } from './test-setup'
import { useConnection } from './wiring/connection'
import { useFaults, wayBack } from './wiring/faults'
import { HeadHeight, useFrame, useNavigatorTheme } from './wiring/frame'
import { connected, linking, SCHEME } from './wiring/linking'
import { useLoaded } from './wiring/loaded'
import { navOf } from './wiring/nav'
import { useTapped, useWanted } from './wiring/notices'
import { useOpening } from './wiring/opening'
import { usePages } from './wiring/pages'
import { conversationOf, paneOf } from './wiring/pane'
import { usePlace } from './wiring/place'
import { useQuestion } from './wiring/question'
import { useRunnerInUse } from './wiring/runner-in-use'
import { accountScreen } from './wiring/screens/account'
import { boardScreen, useBoardTab } from './wiring/screens/board'
import { checkScreens } from './wiring/screens/checks'
import { homeScreen } from './wiring/screens/home'
import { landingsScreen } from './wiring/screens/landings'
import { needsScreen, useNeedsClock } from './wiring/screens/needs'
import { runnerScreen } from './wiring/screens/runner'
import { ticketScreen } from './wiring/screens/ticket'
import { Stack, type Screens, type Started, type Wired } from './wiring/stack'
import { useDockLog, useRunnerLog } from './wiring/test-log'
import { useWorkspace } from './wiring/workspace'

/// The screens that offer to renew a key about to end (screens/KeyOffer.tsx): where the app opens, what waits on the owner, and the runners'.
const OFFERS = new Set<string>(['Home', 'Needs', 'Runner', 'Account'] satisfies (keyof Screens)[])

export default function App(): ReactNode {
  return <Held screen="App"><SafeAreaProvider><UpdateWatch /><CoreProvider><Starting /></CoreProvider></SafeAreaProvider></Held>
}

/// The core's first answers, then the app.
function Starting(): ReactNode {
  const core = useCore()
  const t = useTheme()
  const runner = useRunnerInUse()
  const tap = useTapped(runner.current, runner.pick)
  const loaded = useLoaded(core)
  const { address, asked } = runner
  if (loaded && address !== undefined) {
    return (
      <>
        <Main key={runner.key} loaded={loaded} runner={runner} tap={tap} address={address} />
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

function Main({ loaded, runner, tap, address }: Started & { address: string | null }): ReactNode {
  const { words, boardWords, projected, rules } = loaded
  const core = useCore()
  const connection = useConnection(core, address, runner.remote, projected)
  const { at, source, glacier } = connection
  useFaults(core, at, source)
  const pages = usePages(core, source, rules)
  const clock = useNeedsClock(glacier)
  const workspace = useWorkspace(source)
  useRunnerLog(source, glacier, workspace)
  const t = useTheme()
  const theme = useNavigatorTheme()
  const frame = useFrame()
  const { layout, dock, edges } = frame
  useDockLog(source, frame)
  // A test build's check of the system's own tab bar (ov-2088).
  const TabFrame = testSetup?.useTabFrame() ?? null
  const boardTab = useBoardTab()
  const place = usePlace(dock, address === null && !runner.remote?.ask)
  const { nav, page, open, whole } = place
  const { wanted, found, setReady } = useWanted(tap, source, place.go, boardTab[1])
  const question = useQuestion(words, dock, place)
  const opening = useOpening(glacier, place)
  const app: Wired = { loaded, runner, tap, address, connection, pages, clock, workspace, frame, place, boardTab, question, opening }
  if (TabFrame) {
    return (
      <GlacierContext.Provider value={glacier}>
        <AppLayout.Provider value={layout}><TabFrame dock={dock} pane={conversationOf(app)} words={words} boardWords={boardWords} workspace={workspace} theme={theme} /></AppLayout.Provider>
      </GlacierContext.Provider>
    )
  }
  return (
    <GlacierContext.Provider value={glacier}>
      {at !== null && <Watch runner={at} workspace={workspace} board={page === 'Board' && !whole} pane={dock !== null || open} wanted={wanted} onWanted={found} />}
      <Connection source={source} scheme={SCHEME}><AppLayout.Provider value={layout}>
        <Frame layout={layout} edges={edges} mode={dock !== null ? 'docked' : open ? 'takeover' : 'hidden'} words={words}
          nav={navOf(app, found)}
          page={
            <NavigationContainer ref={nav} linking={address || runner.remote?.ask ? connected : linking} theme={theme}
              onReady={() => { place.setPage(nav.getCurrentRoute()?.name); setReady(true) }} onStateChange={place.moved}>
              <Stack.Navigator screenOptions={HEADER}
                screenLayout={({ children, route, navigation }) => <>
                  <HeadHeight onHeight={frame.setHeadHeight} />
                  <UnderHeader scrolls={SCROLLS.has(route.name)}>
                    <Held screen={route.name} back={wayBack(navigation, route.name, words)} under={SCROLLS.has(route.name)} docked={dock !== null}>
                      {OFFERS.has(route.name) ? <KeyOffer phone={runner.phone} notices={route.name !== 'Account'} current={at} source={source} onRenew={runner.renewOther}>{children}</KeyOffer> : children}
                    </Held>
                  </UnderHeader>
                </>}>
                {homeScreen(app)}
                {needsScreen(app)}
                {boardScreen(app, t)}
                {ticketScreen(app)}
                {landingsScreen(app)}
                {runnerScreen(app)}
                {accountScreen(app)}
                {!testSetup && <Stack.Screen name="Device" component={ThisDevice} options={{ title: 'This device' }} />}
                {checkScreens()}
              </Stack.Navigator>
            </NavigationContainer>
          }
          pane={paneOf(app)} />
      </AppLayout.Provider></Connection>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'] },
})
