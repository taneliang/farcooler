/// The tab bar check (ov-2088): the system's own tab bar around the app's own
/// orchestrator, in the frame's place. `farcooler-spike-test://tabs` opens it.
///
/// The orchestrator is not inside its tab. That tab is empty and says where
/// the bar leaves room (`Room`), and the one pane is laid over it there. From
/// 744 px the pane is docked beside the tabs, and its tab goes. Either way it
/// has one place in the tree, so neither a tab nor a turn makes it again: the
/// words, the line being read and the bar's own insets, at the foot or at a
/// side, are kept with nothing to restore.
///
/// Needs you and the Board are the real screens, each under the system's
/// header, so their lists run under both bars. In a test build only (index.ts).

import { createNativeBottomTabNavigator } from '@react-navigation/bottom-tabs/unstable'
import { NavigationContainer, useNavigationContainerRef } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Keyboard, StyleSheet, Text, View, type LayoutRectangle } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { age } from '../age'
import { boardKit } from '../screens/board-kit'
import { needsKit } from '../screens/needs-kit'
import { Board } from '../shared/Board'
import { Needs } from '../shared/Needs'
import { useTheme } from '../shared/theme'
import type { TabFrameProps } from './index'
import { note } from './note'

type Tabs = { Orchestrator: undefined; Needs: undefined; Board: undefined; Landings: undefined; More: undefined }
const Tab = createNativeBottomTabNavigator<Tabs>()
const Page = createNativeStackNavigator<{ Page: undefined }>()

/// Apple's symbols; Android's bar takes only pictures from the app (ov-2090 has the icons).
const symbols = { Orchestrator: 'bubble.left.and.bubble.right', Needs: 'bell', Board: 'rectangle.split.3x1', Landings: 'arrow.down.to.line', More: 'ellipsis' } as const
const ALL = { top: true, right: true, bottom: true, left: true }

/// The empty tab, and the room the system's bars and the device leave in it.
function Room({ onRoom }: { onRoom(room: LayoutRectangle): void }): ReactNode {
  return <SafeAreaView edges={ALL} style={styles.fill}><View style={styles.fill} onLayout={e => onRoom(e.nativeEvent.layout)} /></SafeAreaView>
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
  const [selected, setSelected] = useState<string>('Orchestrator')
  const [room, setRoom] = useState<LayoutRectangle | null>(null)
  const [made, setMade] = useState(0)
  const [boardTab, setBoardTab] = useState<string | null>(null)
  const onMade = useCallback(() => setMade(n => n + 1), [])
  const clock = useMemo((): ComponentProps<typeof Needs>['clock'] => ({ read: () => Date.now(), subscribe: listener => minutes.onMinute(listener) }), [minutes])
  const count = useSelector(needCount)
  const docked = dock !== null
  const shown = docked || selected === 'Orchestrator'
  // The bar's words go with it: scripts/parts-walk.mjs taps a tab by its name.
  useEffect(() => { void note('parts: tabs', { selected, docked, made, room, home: words.screens.home, board: words.screens.board }) }, [selected, docked, made, room, words])
  // Docking takes the orchestrator's tab away, and the bar goes to another. Undocked, it is the orchestrator's again unless a
  // tab was chosen meanwhile: a phone turned and turned back is where it was, as in the app's own frame.
  const nav = useNavigationContainerRef<Tabs>()
  const open = useRef(true)
  useEffect(() => {
    if (docked || !open.current) return
    // The navigator has the tab again after this pass.
    const timer = setTimeout(() => { if (nav.isReady()) nav.navigate('Orchestrator') }, 0)
    return () => clearTimeout(timer)
  }, [docked, nav])
  // A tab left with the keyboard up would keep it over the next one.
  useEffect(() => { if (!shown) Keyboard.dismiss() }, [shown])
  const place = docked ? { width: dock, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }
    : shown && room ? { position: 'absolute' as const, top: 0, left: room.x, width: room.width, paddingTop: room.y, height: room.y + room.height }
      : { display: 'none' as const }
  return (
    <View style={[styles.row, { backgroundColor: t.bgPanel }]}>
      <View style={styles.fill}>
        <NavigationContainer ref={nav} theme={theme} onStateChange={state => { if (state) setSelected(state.routes[state.index].name) }}>
          <Tab.Navigator screenListeners={({ route }) => ({ tabPress: () => { open.current = route.name === 'Orchestrator' } })} screenOptions={({ route }) => ({
            headerShown: false, tabBarActiveTintColor: t.accentText, tabBarLabelVisibilityMode: 'labeled',
            tabBarIcon: { type: 'sfSymbol', name: symbols[route.name] },
          })}>
            {!docked && <Tab.Screen name="Orchestrator" options={{ title: words.screens.home }}>{() => <Room onRoom={setRoom} />}</Tab.Screen>}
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
