/// The app's tabs and the pages on them (ov-2091), in the system's own bars: the four lists of a workspace's Work.
///
/// - iPhone: the system's tab bar, in the material the system gives it, and
///   large titles that shrink on scroll (screens/header.tsx). iPhone Duo's bar
///   goes to the side by itself. From iOS 26 the strip is its accessory, with one column (strip.tsx).
/// - iPad: the system's bar at the top, which opens to its sidebar. A Mac has the sidebar.
/// - Android: Material's navigation bar and top app bar. Where the layout has
///   its navigation at the side, the bar is hidden and ours is there (nav.tsx):
///   no system part is a rail (ov-2088).
/// - The web export: ours (tab-navigator.web.tsx).
///
/// Each tab is a stack of its own, made when it is first shown and kept from
/// then on, so another tab and back finds the same page at the same line.
/// What is on it is the model's to say (place.ts).
///
/// A tab's `title` is its name to VoiceOver and TalkBack, and each adds the
/// badge to it. A page's is its header's.

import { useIsFocused } from '@react-navigation/native'
import { type ComponentProps, type ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle } from 'react-native'

import { sideColumn } from '@farcooler/glacier-core/select/layout'
import type { Place } from '@farcooler/glacier-core/select/navigation'
import { tabBarIcon } from '../icons/tabs'
import { ListTop } from '../screens/kept-list'
import { headerOf } from '../screens/header'
import { stackMotion, tabMotion, useStill } from '../screens/motion'
import { useTheme } from '../shared/theme'
import { Free } from './bars'
import { useSettled } from './settled'
import type { Tabs } from './place'
import { Stack, type Wired } from './stack'
import { Strip, stripBy, useCount } from './strip'
import { PLACE_OF, ROOTS, TAB_IDS, tabTitle, type TabId } from './tab-names'
import { createTabNavigator } from './tab-navigator'

export interface TabWords { screens: Record<Place, string>; tabBar: string; orchestrator: string }
/// The pages of each tab: `Stack.Screen`s, the first of them the tab's own.
export type TabPages = Record<TabId, ReactNode>

const Tab = createTabNavigator<Tabs>()

const IOS = Platform.OS === 'ios'
/// An iPhone's bar stays a bar on Duo's open display too: the columns need the sidebar's width.
// A Mac in its own idiom is no iPad to `isPad` (ov-2280).
const MODE = IOS && ((Platform as { isPad?: boolean }).isPad || (Platform as { isMacCatalyst?: boolean }).isMacCatalyst) ? 'tabSidebar' : 'tabBar'

export function AppTabs({ app, ours, pages, pageLayout, columns, size, onFree, kind: Bar = Tab }: {
  app: Wired
  /// The navigation is ours (nav.tsx): Android's bar is hidden.
  ours: boolean
  pages: TabPages
  /// What is round each page (App.tsx).
  pageLayout: ComponentProps<typeof Stack.Navigator>['screenLayout']
  /// Each tab has two columns, and says what room there is for them.
  columns: boolean
  onFree(room: LayoutRectangle): void
  /// The window's: what the bars leave is measured anew for each. One that changes and changes back before a layout says nothing.
  size: string
  /// The navigator, where it isn't the system's bar: the trial's alone (ov-2274).
  kind?: typeof Tab
}): ReactNode {
  const { loaded: { words }, workspace, frame: { insets }, place } = app
  const t = useTheme()
  const still = useStill()
  const count = useCount(workspace)
  // Held here, where a fold makes nothing anew: what measures is often made by the fold itself, and needs its second pass.
  const { pass } = useSettled(size)
  const small = columns || sideColumn(insets)
  return (
    // Which one shows, and where Back goes, are the model's to say (place.ts).
    <Bar.Navigator initialRouteName={TAB_IDS[0]} backBehavior="none" screenListeners={({ route }: { route: { name: string } }) => ({ tabPress: () => place.pressed(route.name) })} screenOptions={{
      headerShown: false, lazy: true, ...tabMotion(still),
      tabBarActiveTintColor: t.accentText, tabBarControllerMode: MODE, tabBarBlurEffect: 'systemDefault',
      // Material's own roles, which its bar here doesn't take by itself. On iOS a color would turn the system's material off.
      ...(!IOS && { tabBarInactiveTintColor: t.textMuted, tabBarActiveIndicatorColor: t.accentSoft, tabBarLabelVisibilityMode: 'labeled' }),
      tabBarStyle: IOS ? undefined : { backgroundColor: t.bgCard, display: ours ? 'none' : 'flex' },
      // With two columns it is the list's (shell.tsx), and this would be across both.
      ...(stripBy(columns) === 'system' && { bottomAccessory: ({ placement }: { placement: 'regular' | 'inline' }) => <Strip {...app} small={placement === 'inline'} /> }),
    }}>
      {TAB_IDS.map(tab => (
        <Bar.Screen key={tab} name={tab} options={{ title: tabTitle(words, tab), tabBarIcon: tabBarIcon(PLACE_OF[tab]), tabBarBadge: (tab === 'NeedsTab' && count) || undefined }}>
          {() => <ListTop.Provider value={place.tops[PLACE_OF[tab]] ?? 0}>
            <Stack.Navigator initialRouteName={ROOTS[tab]} screenOptions={({ route }) => ({ ...headerOf(route.name, small, columns), ...stackMotion(still, Platform.OS) })} screenLayout={pageLayout}>{pages[tab]}</Stack.Navigator>
            {/* Last, so that iOS still finds the page's own list first, for the title and the bar that shrink over it. */}
            {columns && <View style={StyleSheet.absoluteFill} pointerEvents="none"><InFront><Free key={pass} onFree={onFree} /></InFront></View>}
          </ListTop.Provider>}
        </Bar.Screen>
      ))}
    </Bar.Navigator>
  )
}

/// What measures what the bars leave, there only while its tab is in front: iOS lays out no tab behind it, so one there
/// says the size the window had (ov-2234). It is made anew for each pass (settled.ts).
function InFront({ children }: { children: ReactNode }): ReactNode {
  return useIsFocused() ? children : null
}
