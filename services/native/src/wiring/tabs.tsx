/// The app's tabs and the pages on them (ov-2091), in the system's own bars.
///
/// - iPhone: the system's tab bar, in the material the system gives it, and
///   large titles that shrink on scroll (screens/header.tsx). iPhone Duo's bar
///   goes to the side by itself.
/// - iPad: the system's bar at the top, which opens to its sidebar.
/// - Android: Material's navigation bar and top app bar. Where the layout has
///   its navigation at the side, or the orchestrator docked, the bar is hidden
///   and ours is there (nav.tsx): no system part is a rail (ov-2088).
/// - The web export: ours (tab-navigator.web.tsx).
///
/// Each tab but the orchestrator's is a stack of its own, made when it is first
/// shown and kept from then on, so another tab and back finds the same page at
/// the same line. The orchestrator's is a header over an empty page, which says
/// how much room the bars leave for the one pane (shell.tsx).
///
/// A tab's `title` is its name to VoiceOver and TalkBack, and each adds the
/// badge to it. A page's is its header's.

import { useHeaderHeight } from '@react-navigation/elements'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import type { ComponentProps, ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { tabBarIcon } from '../icons/tabs'
import { HEADER, headerOf } from '../screens/header'
import { stackMotion, tabMotion, useStill } from '../screens/motion'
import { useTheme } from '../shared/theme'
import { TABS_CAN_GO, type Tabs } from './place'
import { Stack } from './stack'
import { ROOTS, TABS, tabsFor, tabTitles, type PageTab, type TabId } from './tab-names'
import { createTabNavigator } from './tab-navigator'

export interface TabWords { screens: Record<'home' | 'needs' | 'board' | 'landings', string>; tabBar: string; orchestrator: string }
/// The pages of each tab: `Stack.Screen`s, the first of them the tab's own.
export type TabPages = Record<PageTab, ReactNode>

const Tab = createTabNavigator<Tabs>()
const Conversation = createNativeStackNavigator<{ Conversation: undefined }>()

const IOS = Platform.OS === 'ios'
/// An iPhone's bar stays a bar on Duo's open display too: the orchestrator needs the sidebar's width.
const MODE = IOS && (Platform as { isPad?: boolean }).isPad ? 'tabSidebar' : 'tabBar'

export function AppTabs({ words, docked, ours, pages, pageLayout, columns, onRoom, onFree, onPress }: {
  words: TabWords
  docked: boolean
  /// The navigation is ours (nav.tsx): Android's bar is hidden.
  ours: boolean
  pages: TabPages
  /// What is round each page (App.tsx).
  pageLayout: ComponentProps<typeof Stack.Navigator>['screenLayout']
  onRoom(room: LayoutRectangle): void
  /// Each tab has two columns, and says what room there is for them.
  columns: boolean
  onFree(room: LayoutRectangle): void
  /// A press on the system's bar.
  onPress(): void
}): ReactNode {
  const t = useTheme()
  const still = useStill()
  const count = useSelector(needCount)
  const titles = tabTitles(words)
  const page = (tab: TabId): ReactNode => tab === 'Orchestrator' ? (
    <Conversation.Navigator screenOptions={{ ...HEADER, title: words.orchestrator }}>
      <Conversation.Screen name="Conversation">{() => <Room bar={!ours} onRoom={onRoom} />}</Conversation.Screen>
    </Conversation.Navigator>
  ) : <>
    <Stack.Navigator initialRouteName={ROOTS[tab]} screenOptions={({ route }) => ({ ...headerOf(route.name), ...stackMotion(still, Platform.OS) })} screenLayout={pageLayout}>{pages[tab]}</Stack.Navigator>
    {/* Last, so that iOS still finds the page's own list first, for the title and the bar that shrink over it. */}
    {columns && <View style={StyleSheet.absoluteFill} pointerEvents="none"><Free onFree={onFree} /></View>}
  </>
  return (
    // The app opens on Needs you (ov-2117), and Android's Back ends there.
    <Tab.Navigator initialRouteName="NeedsTab" backBehavior="initialRoute" screenListeners={{ tabPress: onPress }} screenOptions={{
      headerShown: false, lazy: true, ...tabMotion(still),
      tabBarActiveTintColor: t.accentText, tabBarControllerMode: MODE, tabBarBlurEffect: 'systemDefault',
      // Material's own roles, which its bar here doesn't take by itself. On iOS a color would turn the system's material off.
      ...(!IOS && { tabBarInactiveTintColor: t.textMuted, tabBarActiveIndicatorColor: t.accentSoft, tabBarLabelVisibilityMode: 'labeled' }),
      tabBarStyle: IOS ? undefined : { backgroundColor: t.bgCard, display: ours ? 'none' : 'flex' },
    }}>
      {tabsFor(docked, TABS_CAN_GO).map(tab => (
        <Tab.Screen key={tab} name={tab} options={{ title: titles[tab], tabBarIcon: tabBarIcon(TABS[tab].icon), tabBarBadge: (tab === 'NeedsTab' && count) || undefined }}>
          {() => page(tab)}
        </Tab.Screen>
      ))}
    </Tab.Navigator>
  )
}

/// The orchestrator's empty page, and the room the system's bars and the device leave in it, from the page's own corner.
/// SafeAreaView's edges are a margin of its own, so it is asked for its box: a view inside it is at 0, 0 (ov-2121).
/// iOS's header is over the page and in its safe area. Android's is above the page, and the frame has its sides.
function Room({ bar, onRoom }: { bar: boolean; onRoom(room: LayoutRectangle): void }): ReactNode {
  const header = useHeaderHeight()
  const above = IOS ? 0 : header
  const said = ({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutRectangle } }): void => onRoom({ ...layout, y: layout.y + above })
  // Asked again when the header's height comes: it moves the page and not its box.
  return IOS || bar ? <SafeAreaView key={above} edges={IOS ? ALL : FOOT} style={styles.fill} onLayout={said} /> : <View key={above} style={styles.fill} onLayout={said} />
}
/// The same of a tab with two columns. Nothing is over it but the bars: each column has a header of its own.
function Free({ onFree }: { onFree(room: LayoutRectangle): void }): ReactNode {
  const said = ({ nativeEvent: { layout } }: { nativeEvent: { layout: LayoutRectangle } }): void => onFree(layout)
  return IOS ? <SafeAreaView edges={ALL} style={styles.fill} onLayout={said} /> : <View style={styles.fill} onLayout={said} />
}
const ALL = { top: true, right: true, bottom: true, left: true }
const FOOT = { bottom: true }

const styles = StyleSheet.create({ fill: { flex: 1 } })
