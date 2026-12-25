/// The page's header, by each system (ov-2089), and the one way to put a
/// button in it (ov-2090).
///
/// iOS's has no fill of ours, and what scrolls passes under it. From iOS 26 the
/// system draws its Liquid Glass there by itself. Before that a header with no
/// fill is clear, rows and all, so it is given the material iOS's own bars
/// have. Asking for that on iOS 26 too would lay it over the glass. Android's
/// is Material's top bar, the page's own surface. The title is the system's in
/// size, weight and color on both, and Back is the system's own, with its
/// chevron and the title of the page before.
///
/// A button always has a symbol and a title: iPhone Duo keeps the system's
/// bars at the side, where a button of words alone can't go. iOS draws it as
/// its own bar item; elsewhere the title is its name to a screen reader.

import { HeaderHeightContext } from '@react-navigation/elements'
import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import { createContext, useContext, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import { Icon } from '../icons/Icon'
import { ICONS, type IconName } from '../shared/icons'
import { useTheme } from '../shared/theme'

const IOS = Platform.OS === 'ios'
const GLASS = IOS && parseInt(String(Platform.Version), 10) >= 26

export const HEADER: NativeStackNavigationOptions = !IOS ? { headerShadowVisible: false }
  : GLASS ? { headerTransparent: true } : { headerTransparent: true, headerBlurEffect: 'systemChromeMaterial' }

/// The tabs' first pages, whose title is large on iOS and shrinks into the bar as the page scrolls (ov-2091): iOS does it
/// for a scroll view that starts at the page's top, so each is in SCROLLS too. A page opened from one has a small title.
const LARGE: ReadonlySet<string> = new Set(['Home', 'Needs', 'Board', 'Landings'])
export const headerOf = (screen: string): NativeStackNavigationOptions => IOS && LARGE.has(screen) ? { ...HEADER, headerLargeTitleEnabled: true } : HEADER
/// How tall a header with a small title is, under the status bar: the docked orchestrator's own is as tall.
export const HEAD = !IOS ? 64 : GLASS ? 54 : 44

/// The screens that scroll under iOS's header: a scroll view that starts at the page's top, which iOS insets by the
/// header itself (`contentInsetAdjustmentBehavior`). Whatever else one draws goes in `BelowHeader`, or it is hidden.
export const SCROLLS: ReadonlySet<string> = new Set(['Home', 'Needs', 'Board', 'Landings', 'Runner', 'Account', 'Device'])

/// How much of a screen's scroll view is under the header at rest: none with something of the app's above it (`Clear`), or
/// with no header, as in the orchestrator's pane.
export const useCovered = (): number => {
  const height = useContext(HeaderHeightContext) ?? 0
  const clear = useClearOfHeader()
  return IOS && !clear ? height : 0
}

/// A page between the system's edges and bars at its sides (iPhone Duo's are there, ov-2091). What is above and under it
/// is UnderHeader's and the scroll view's. Elsewhere the frame's boxes leave the sides.
export function InSides({ children }: { children: ReactNode }): ReactNode {
  return IOS ? <SafeAreaView edges={SIDES} style={styles.fill}>{children}</SafeAreaView> : children
}

/// A page in its place under the header: whole for one that scrolls under it, else below it, and above the tab bar.
/// Android's header is above the page, never over it, and so is its tab bar.
export function UnderHeader({ scrolls, children }: { scrolls: boolean; children: ReactNode }): ReactNode {
  return IOS && !scrolls ? <SafeAreaView edges={BETWEEN} style={styles.fill}><Clear of>{children}</Clear></SafeAreaView> : children
}

/// What such a screen puts above its scroll view: as tall as it is, and below iOS's header. The scroll view is then
/// clear of the header too, and iOS insets one only by what covers it, so it isn't inset twice. This is: it keeps the
/// header's height wherever it is, so one under another (`Clear`) keeps none.
export function BelowHeader({ children }: { children: ReactNode }): ReactNode {
  const clear = useClearOfHeader()
  return IOS ? <SafeAreaView edges={clear ? NONE : TOP} style={styles.own}>{children}</SafeAreaView> : children
}

const ClearOfHeader = createContext(false)
export const useClearOfHeader = (): boolean => useContext(ClearOfHeader)
/// A page, and whether it is below the header already: by `UnderHeader`, or with something of the app's above it
/// (KeyOffer.tsx, Connection.tsx).
export function Clear({ of, children }: { of: boolean; children: ReactNode }): ReactNode {
  return <ClearOfHeader.Provider value={of}>{children}</ClearOfHeader.Provider>
}

export interface HeaderButton { of: IconName; title: string; id: string; onPress(): void }

export const headerButton = (button: HeaderButton): NativeStackNavigationOptions => ({
  headerRight: () => <Drawn {...button} />,
  unstable_headerRightItems: () => [{
    type: 'button', label: button.title, accessibilityLabel: button.title, identifier: button.id,
    icon: { type: 'sfSymbol', name: ICONS[button.of].ios }, onPress: button.onPress,
  }],
})
export const noHeaderButton: NativeStackNavigationOptions = { headerRight: undefined, unstable_headerRightItems: undefined }

function Drawn({ of, title, id, onPress }: HeaderButton): ReactNode {
  const t = useTheme()
  return (
    <Pressable onPress={onPress} testID={id} accessibilityRole="button" accessibilityLabel={title}
      style={({ pressed }) => [styles.button, { width: t.touch, height: t.touch, borderRadius: t.touch / 2 }, pressed && { backgroundColor: t.bgPressed }]}>
      <Icon of={of} like={{ fontSize: 20, color: t.text }} maxFontSizeMultiplier={1.3} />
    </Pressable>
  )
}

const TOP = { top: true }
const BETWEEN = { top: true, bottom: true }
const SIDES = { left: true, right: true }
const NONE = { top: false }
const styles = StyleSheet.create({ fill: { flex: 1 }, own: { flex: 0 }, button: { alignItems: 'center', justifyContent: 'center' } })
