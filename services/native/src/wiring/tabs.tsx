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

import { useIsFocused } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import type { ComponentProps, ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle } from 'react-native'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { tabBarIcon } from '../icons/tabs'
import { HEADER, headerOf } from '../screens/header'
import { stackMotion, tabMotion, useStill } from '../screens/motion'
import { useTheme } from '../shared/theme'
import { Free, Room } from './bars'
import { useSettled } from './settled'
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

export function AppTabs({ words, docked, ours, pages, pageLayout, columns, small, size, onRoom, onFree, onPress }: {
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
  /// No tab's title is large (screens/header.tsx).
  small: boolean
  onFree(room: LayoutRectangle): void
  /// The window's. Each is measured anew: one that changes and changes back before a layout says nothing, and the pane
  /// would keep the whole window's height, with its message box under the tabs (ov-2228).
  size: string
  /// A press on the system's bar.
  onPress(): void
}): ReactNode {
  const t = useTheme()
  const still = useStill()
  const count = useSelector(needCount)
  // iOS draws a badge at its tab's index, and keeps it there as a tab is added before it: it is taken off while the
  // window and the tabs change, and said again after (ov-2234). Android's stays: its window changes for a keyboard.
  const { still: rested } = useSettled(`${size} ${docked}`)
  const placed = !IOS || rested
  // Held here, where a fold makes nothing anew: what measures is often made by the fold itself, and needs its second pass.
  const { pass } = useSettled(size)
  const titles = tabTitles(words)
  const page = (tab: TabId): ReactNode => tab === 'Orchestrator' ? (
    <Conversation.Navigator screenOptions={{ ...HEADER, title: words.orchestrator }}>
      <Conversation.Screen name="Conversation">{() => <InFront><Room key={pass} bar={!ours} onRoom={onRoom} /></InFront>}</Conversation.Screen>
    </Conversation.Navigator>
  ) : <>
    <Stack.Navigator initialRouteName={ROOTS[tab]} screenOptions={({ route }) => ({ ...headerOf(route.name, small, columns), ...stackMotion(still, Platform.OS) })} screenLayout={pageLayout}>{pages[tab]}</Stack.Navigator>
    {/* Last, so that iOS still finds the page's own list first, for the title and the bar that shrink over it. */}
    {columns && <View style={StyleSheet.absoluteFill} pointerEvents="none"><InFront><Free key={pass} onFree={onFree} /></InFront></View>}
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
        <Tab.Screen key={tab} name={tab} options={{ title: titles[tab], tabBarIcon: tabBarIcon(TABS[tab].icon), tabBarBadge: (tab === 'NeedsTab' && placed && count) || undefined }}>
          {() => page(tab)}
        </Tab.Screen>
      ))}
    </Tab.Navigator>
  )
}

/// What measures what the bars leave, there only while its tab is in front: iOS lays out no tab behind it, so one there
/// says the size the window had (ov-2234). It is made anew for each pass (settled.ts).
function InFront({ children }: { children: ReactNode }): ReactNode {
  return useIsFocused() ? children : null
}
