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
/// The tab bar floats over the page from iOS 26, and what scrolls under it ends
/// at a line there (`hard`), so no row's words are read through it (ov-2217).
///
/// A button always has a symbol and a title: iPhone Duo keeps the system's
/// bars at the side, where a button of words alone can't go. iOS draws it as
/// its own bar item; elsewhere the title is its name to a screen reader.

import { HeaderBackButton, HeaderHeightContext } from '@react-navigation/elements'
import type { NativeStackHeaderItem, NativeStackNavigationOptions } from '@react-navigation/native-stack'
import { useNavigation } from '@react-navigation/native'
import { createContext, useContext, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import { TitleEdge } from '../../modules/fc-device/title-edge'
import { Icon } from '../icons/Icon'
import { ICONS, TAB_ICONS, type IconName, type TabName } from '../shared/icons'
import { useTheme } from '../shared/theme'
import { ColumnSides } from './column'
import { Menu, type Choice, type MenuProps } from './menu'

const IOS = Platform.OS === 'ios'
const GLASS = IOS && parseInt(String(Platform.Version), 10) >= 26

/// The web export's own header lets a long title run under iPhone Duo's side column; a phone's bars don't.
const WEB_TITLE = Platform.OS === 'web' ? { headerTitleContainerStyle: { flexShrink: 1, minWidth: 0 } } : null

export const HEADER: NativeStackNavigationOptions = !IOS ? { headerShadowVisible: false, ...WEB_TITLE }
  : GLASS ? { headerTransparent: true, scrollEdgeEffects: { bottom: 'hard' } } : { headerTransparent: true, headerBlurEffect: 'systemChromeMaterial' }

/// The tabs' first pages, whose title is large on iOS and shrinks into the bar as the page scrolls (ov-2091): iOS does it
/// for a scroll view that starts at the page's top, so each is in SCROLLS too. A page opened from one has a small title.
/// So has every page where the window has no room of its own for a large one (`small`, shell.tsx): with two columns, beside
/// a small title (ov-2228), and wherever iPhone Duo's column is at the side (ov-2233).
const LARGE: ReadonlySet<string> = new Set(['Home', 'Needs', 'Board', 'Landings'])
/// A ticket's title is large too, and the page itself says when it shrinks (large-title.ts). It is small only in `columns`,
/// as the page has it (TicketScreen.tsx): the two must agree, or the title would change size as the page opens.
export const headerOf = (screen: string, small = false, columns = small): NativeStackNavigationOptions =>
  IOS && (screen === 'Ticket' ? !columns : !small && LARGE.has(screen)) ? { ...HEADER, headerLargeTitleEnabled: true } : HEADER
/// How tall a header with a small title is, under the status bar: the docked orchestrator's own is as tall.
export const HEAD = !IOS ? 64 : GLASS ? 54 : 44

/// The screens that scroll under iOS's header: a scroll view that starts at the page's top, which iOS insets by the
/// header itself (`contentInsetAdjustmentBehavior`). Whatever else one draws goes in `BelowHeader`, or it is hidden.
export const SCROLLS: ReadonlySet<string> = new Set(['Home', 'Needs', 'Board', 'Landings', 'Plan', 'Runner', 'Account', 'Device'])

/// How much of a screen's scroll view is under the header at rest: none with something of the app's above it (`Clear`), or
/// with no header, as in the orchestrator's pane.
export const useCovered = (): number => {
  const height = useContext(HeaderHeightContext) ?? 0
  const clear = useClearOfHeader()
  return IOS && !clear ? height : 0
}

/// A page between the system's edges and bars at its sides (iPhone Duo's are there, ov-2091). What is above and under it
/// is UnderHeader's and the scroll view's. Elsewhere the frame's boxes leave the sides.
/// Each of two columns keeps clear only at the window's side it reaches. iOS gives a column the whole window's edges, so
/// the list left the Duo's side bar 84 points at the fold, and all in it was that much off its middle (ov-2228).
export function InSides({ children }: { children: ReactNode }): ReactNode {
  const sides = useContext(ColumnSides), reaches = sides ?? SIDES
  const { edge } = useTheme()
  // Last, so that iOS still finds the page's own list first, for the title that shrinks over it.
  return IOS ? <SafeAreaView edges={reaches} style={styles.fill}>{children}{TitleEdge && <TitleEdge edge={edge} column={sides !== null} style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityElementsHidden />}</SafeAreaView> : children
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

/// What a page puts in its own header. It is said twice: before the page is first drawn, and again once the page it takes
/// the place of is gone. As an iPhone Duo folds, a page is made again in the other column's stack (wiring/columns.tsx) with
/// the same route, and React Navigation clears that route's options as the old one goes, which is after a layout effect.
export function useHeader(options: NativeStackNavigationOptions): void {
  const navigation = useNavigation()
  useLayoutEffect(() => navigation.setOptions(options), [navigation, options])
  useEffect(() => navigation.setOptions(options), [navigation, options])
}

interface HeaderPress { of: TabName; title: string; id: string; onPress(): void }

/// A button at the header's start: the header's own on iOS, whose items the system draws and moves to iPhone Duo's side.
export const headerButton = (button: HeaderPress): NativeStackNavigationOptions => ({
  headerLeft: () => <HeaderButton {...button} />,
  unstable_headerLeftItems: () => [{
    type: 'button', label: button.title, accessibilityLabel: button.title, identifier: button.id, icon: { type: 'sfSymbol', name: ICONS[TAB_ICONS[button.of]].ios }, onPress: button.onPress,
  }],
})

export function HeaderButton({ of, title, id, onPress }: HeaderPress): ReactNode {
  const t = useTheme()
  return (
    <Pressable testID={id} onPress={onPress} accessibilityRole="button" accessibilityLabel={title} android_ripple={t.ripple ? { color: t.ripple, borderless: true } : undefined}
      style={({ pressed }) => [styles.button, { width: t.touch, height: t.touch, borderRadius: t.touch / 2 }, pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>
      <Icon of={TAB_ICONS[of]} like={{ fontSize: 20, color: t.text }} maxFontSizeMultiplier={1.3} />
    </Pressable>
  )
}

/// What every page beside a list has at its header's start (ov-2216): the way to the orchestrator, one tap from anywhere.
/// A page over another keeps the system's Back.
export function toOrchestrator(title: string, press: () => void, back: (() => void) | null): NativeStackNavigationOptions {
  const button = { of: 'orchestrator', title, id: 'to-orchestrator', onPress: press } as const
  return {
    ...headerButton(button), headerBackVisible: back !== null,
    // Only the web export's header leaves Back out for a button.
    ...(Platform.OS === 'web' && back && { headerLeft: ({ tintColor }: { tintColor?: string }) => <View style={styles.both}><HeaderBackButton tintColor={tintColor} displayMode="minimal" onPress={back} /><HeaderButton {...button} /></View> }),
    // What is chosen takes the last one's place, and moves no page. Over it, a page comes as on a phone.
    ...(back === null && { animation: 'none' }),
  }
}

interface HeaderMenu extends Pick<MenuProps, 'entries' | 'onSelect'> { of: IconName; title: string; id: string }

/// A header button that opens a menu: the header's own on iOS, whose items the system draws. Android's header has none, so
/// there it is Material's, under a button in the header.
export const headerMenu = ({ of, title, id, entries, onSelect }: HeaderMenu): NativeStackNavigationOptions => ({
  headerRight: () => <DrawnMenu of={of} title={title} id={id} entries={entries} onSelect={onSelect} />,
  unstable_headerRightItems: () => [{
    type: 'menu', label: title, accessibilityLabel: title, identifier: id, icon: { type: 'sfSymbol', name: ICONS[of].ios }, menu: { items: menuItems(entries, onSelect) },
  }],
})
type MenuItems = Extract<NativeStackHeaderItem, { type: 'menu' }>['menu']['items']
/// iOS parts a menu by its sections: what follows a separator is one.
function menuItems(entries: readonly Choice[], onSelect: (id: string) => void): MenuItems {
  const items: MenuItems = []
  let into = items
  for (const entry of entries) {
    if (entry.separator) items.push({ type: 'submenu', label: '', inline: true, items: into = [] })
    else into.push({
      type: 'action', label: entry.label, icon: entry.icon && { type: 'sfSymbol', name: ICONS[entry.icon].ios }, destructive: entry.danger, disabled: entry.disabled || entry.loading,
      state: entry.on === undefined ? undefined : entry.on ? 'on' : 'off', onPress: () => onSelect(entry.id),
    })
  }
  return items
}
export const noHeaderButton: NativeStackNavigationOptions = { headerRight: undefined, unstable_headerRightItems: undefined }

function DrawnMenu({ of, title, id, entries, onSelect }: HeaderMenu): ReactNode {
  const t = useTheme()
  return (
    <Menu name={title} id={id} entries={entries} onSelect={onSelect} style={[styles.button, { width: t.touch, height: t.touch, borderRadius: t.touch / 2 }]}>
      <Icon of={of} like={{ fontSize: 20, color: t.text }} maxFontSizeMultiplier={1.3} />
    </Menu>
  )
}

const TOP = { top: true }
const BETWEEN = { top: true, bottom: true }
const SIDES = { left: true, right: true }
const NONE = { top: false }
const styles = StyleSheet.create({ fill: { flex: 1 }, own: { flex: 0 }, button: { alignItems: 'center', justifyContent: 'center' }, both: { flexDirection: 'row' } })
