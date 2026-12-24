/// The tab bar check (ov-2088): the system's own tab bar around the app's own
/// orchestrator, in the frame's place. `farcooler-spike-test://tabs` opens it.
///
/// The orchestrator is not inside its tab. That tab is empty and says where
/// the bar leaves room (`Room`), and the one pane is laid over it there. From
/// 744 px the pane is docked beside the tabs, within the system's edges. Either
/// way it has one place in the tree, so neither a tab nor a turn makes it again:
/// the words, the line being read and the bar's own insets, at the foot or at a
/// side, are kept with nothing to restore.
///
/// Docked, the orchestrator needs no tab. On iOS its tab goes. Android's bar
/// can't lose the tab it is on (ov-2120): react-native-screens looks that tab up
/// to leave it, throws "No selected tab present", and the app dies. One added
/// later is not shown either. So there the tabs never change: docked, the
/// system's bar is hidden and our own is at the side, as ov-2088 chose for tablets.
///
/// Needs you and the Board are the real screens, each under the system's
/// header, so their lists run under both bars. In a test build only (index.ts).

import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable'
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { BackHandler, Keyboard, Platform, StyleSheet, Text, View, type LayoutRectangle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SafeAreaView } from 'react-native-screens/experimental'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { edgesOf } from '@farcooler/glacier-core/select/layout'
import { age } from '../age'
import { tabBarIcon } from '../icons/tabs'
import { AppNav } from '../screens/AppNav'
import { boardKit } from '../screens/board-kit'
import { needsKit } from '../screens/needs-kit'
import { Board } from '../shared/Board'
import { useLayout } from '../shared/Frame'
import type { TabName } from '../shared/icons'
import { Needs } from '../shared/Needs'
import { useTheme } from '../shared/theme'
import type { TabFrameProps } from './index'
import { note } from './note'

type Tabs = { Orchestrator: undefined; Needs: undefined; Board: undefined; Landings: undefined; More: undefined }
const Tab = createNativeBottomTabNavigator<Tabs>()
const Page = createNativeStackNavigator<{ Page: undefined }>()

const ICON = { Orchestrator: 'home', Needs: 'needs', Board: 'board', Landings: 'landings', More: 'more' } as const satisfies Record<keyof Tabs, TabName>
/// Whether a tab can go while it is the one showing.
const TABS_CAN_GO = Platform.OS === 'ios'
const ALL = { top: true, right: true, bottom: true, left: true }

/// The empty tab, and the room the system's bars and the device leave in it. SafeAreaView's edges are a margin of its own,
/// so it is asked for its box: a view inside it is at 0, 0, which put the pane under the clock and off the bar (ov-2121).
function Room({ onRoom }: { onRoom(room: LayoutRectangle): void }): ReactNode {
  return <SafeAreaView edges={ALL} style={styles.fill} onLayout={e => onRoom(e.nativeEvent.layout)} />
}

function Titled({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <Page.Navigator screenOptions={{ headerLargeTitle: true, title }}>
      <Page.Screen name="Page">{() => children}</Page.Screen>
    </Page.Navigator>
  )
}

/// Says each time the pane is made: once, or it lost its place.
function Once({ onMade, children }: { onMade(): void; children: ReactNode }): ReactNode {
  useEffect(onMade, [onMade])
  return children
}

export function TabFrame({ dock, pane, words, boardWords, workspace, theme }: TabFrameProps): ReactNode {
  const t = useTheme()
  const { clock: minutes } = useGlacier()
  const docked = dock !== null
  const side = docked && !TABS_CAN_GO
  const layout = useLayout()
  const insets = useSafeAreaInsets()
  const [selected, setSelected] = useState<string>(docked ? 'Needs' : 'Orchestrator')
  const [room, setRoom] = useState<LayoutRectangle | null>(null)
  const [made, setMade] = useState(0)
  const [boardTab, setBoardTab] = useState<string | null>(null)
  const onMade = useCallback(() => setMade(n => n + 1), [])
  const clock = useMemo((): ComponentProps<typeof Needs>['clock'] => ({ read: () => Date.now(), subscribe: listener => minutes.onMinute(listener) }), [minutes])
  const count = useSelector(needCount)
  const shown = docked || selected === 'Orchestrator'
  // The bar's words go with it: scripts/parts-walk.mjs taps a tab by its name.
  useEffect(() => { void note('parts: tabs', { selected, docked, made, room, home: words.screens.home, board: words.screens.board }) }, [selected, docked, made, room, words])
  // Docking leaves the orchestrator's empty tab for another. Undocked, the bar is on the orchestrator's again unless a tab
  // was chosen meanwhile: a phone turned and turned back is where it was, as in the app's own frame.
  const nav = useNavigationContainerRef<Tabs>()
  const open = useRef(true)
  useEffect(() => {
    if (docked ? !side : !open.current) return
    // On iOS the navigator has the tab again after this pass.
    const timer = setTimeout(() => {
      const now = nav.isReady() ? nav.getRootState() : null
      if (now && (now.routes[now.index].name === 'Orchestrator') === docked) nav.navigate(docked ? 'Needs' : 'Orchestrator')
    }, 0)
    return () => clearTimeout(timer)
  }, [docked, side, nav])
  // Android's Back would go to the first tab, which is empty while the pane is docked. Needs you is the first there.
  useEffect(() => {
    if (!side) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (selected === 'Needs') BackHandler.exitApp()
      else nav.navigate('Needs')
      return true
    })
    return () => back.remove()
  }, [side, selected, nav])
  const go = (id: string): void => { open.current = false; nav.navigate(id as keyof Tabs) }
  // A tab left with the keyboard up would keep it over the next one.
  useEffect(() => { if (!shown) Keyboard.dismiss() }, [shown])
  const { pane: edges } = edgesOf(layout, insets)
  const place = docked ? { width: dock + edges.grow, paddingTop: insets.top, paddingRight: edges.right, paddingBottom: insets.bottom, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }
    : shown && room ? { position: 'absolute' as const, top: 0, left: room.x, width: room.width, paddingTop: room.y, height: room.y + room.height }
      : { display: 'none' as const }
  return (
    <View style={[styles.row, { backgroundColor: t.bgPanel }]}>
      {side ? (
        <AppNav nav={layout.nav === 'full' ? 'full' : 'rail'} label={words.tabBar} current={selected} onGo={go} items={[
          { id: 'Needs', icon: ICON.Needs, label: words.screens.needs, count }, { id: 'Board', icon: ICON.Board, label: words.screens.board },
          { id: 'Landings', icon: ICON.Landings, label: words.screens.landings }, { id: 'More', icon: ICON.More, label: words.more },
        ]} />
      ) : null}
      <View style={styles.fill}>
        <NavigationContainer ref={nav} theme={theme} onStateChange={state => { if (state) setSelected(state.routes[state.index].name) }}>
          <Tab.Navigator initialRouteName={docked ? 'Needs' : 'Orchestrator'} screenListeners={({ route }) => ({ tabPress: () => { open.current = route.name === 'Orchestrator' } })} screenOptions={({ route }) => ({
            headerShown: false, tabBarActiveTintColor: t.accentText, tabBarLabelVisibilityMode: 'labeled',
            tabBarIcon: tabBarIcon(ICON[route.name]),
            tabBarStyle: side ? { display: 'none' } : undefined,
          })}>
            {(!docked || side) && <Tab.Screen name="Orchestrator" options={{ title: words.screens.home }}>{() => <Room onRoom={setRoom} />}</Tab.Screen>}
            <Tab.Screen name="Needs" options={{ title: words.screens.needs, tabBarBadge: count || undefined }}>
              {() => <Titled title={words.screens.needs}><Needs words={words.needs} kit={needsKit} clock={clock} canOpen={() => false} onTicket={nothing} onChanges={nothing} onTerminal={nothing} /></Titled>}
            </Tab.Screen>
            <Tab.Screen name="Board" options={{ title: words.screens.board }}>
              {() => <Titled title={words.screens.board}><Board workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age} tab={boardTab} onTab={setBoardTab} narrow onOpen={nothing} /></Titled>}
            </Tab.Screen>
            <Tab.Screen name="Landings" options={{ title: words.screens.landings }}>{() => <Titled title={words.screens.landings}><View /></Titled>}</Tab.Screen>
            <Tab.Screen name="More" options={{ title: words.more }}>{() => <Titled title={words.more}><View /></Titled>}</Tab.Screen>
          </Tab.Navigator>
        </NavigationContainer>
      </View>
      <View testID="g-pane" accessibilityLabel={words.pane} style={[place, { backgroundColor: t.bgPanel }]}><Once onMade={onMade}>{pane}</Once></View>
      {/* For scripts/ios-frame, which reads the screen and not the log. */}
      <Text testID="tabs-made" pointerEvents="none" maxFontSizeMultiplier={1} style={[styles.made, { color: t.textFaint }]}>{`made ${made}`}</Text>
    </View>
  )
}
const nothing = (): void => {}

const styles = StyleSheet.create({ fill: { flex: 1 }, row: { flex: 1, flexDirection: 'row' }, made: { position: 'absolute', top: 0, left: 0, fontSize: 9 } })
