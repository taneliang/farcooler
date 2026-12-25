/// The five tabs' icons as the system's own tab bar takes them (ov-2090): a
/// symbol's name on iOS, a picture on Android, which takes nothing else. A
/// chosen tab's is filled on Android, as Material has it. The bar tints both.

import type { NativeBottomTabNavigationOptions } from '@react-navigation/bottom-tabs/unstable'
import { Platform, type ImageSourcePropType } from 'react-native'

import { ICONS, TAB_ICONS, type TabName } from '../shared/icons'

/// Drawn by scripts/icons.mjs, at each of Android's densities: outlined, and filled.
const PICTURES: Readonly<Record<TabName, readonly [off: ImageSourcePropType, on: ImageSourcePropType]>> = {
  orchestrator: [require('./tabs/orchestrator.png'), require('./tabs/orchestrator-on.png')],
  home: [require('./tabs/home.png'), require('./tabs/home-on.png')],
  needs: [require('./tabs/needs.png'), require('./tabs/needs-on.png')],
  board: [require('./tabs/board.png'), require('./tabs/board-on.png')],
  landings: [require('./tabs/landings.png'), require('./tabs/landings-on.png')],
}

export const tabBarIcon = (tab: TabName): NonNullable<NativeBottomTabNavigationOptions['tabBarIcon']> =>
  Platform.OS === 'ios' ? { type: 'sfSymbol', name: ICONS[TAB_ICONS[tab]].ios }
    : ({ focused }) => ({ type: 'image', source: PICTURES[tab][focused ? 1 : 0], tinted: true })
