/// The conversation runs behind the chat's head and behind the message box, to the window's top and to the keyboard
/// (ov-2255): both float over it, and its content keeps clear of them at rest.
///
/// - The chat says how much of its column each end of the window has (wiring/chat.tsx): the head over it, and the system's
///   edge under it. The pane is laid out as it was, and only its list reaches past it (NativeOrchestrator.tsx).
/// - From iOS 26 what parts the words from a bar is the system's scroll edge effect (modules/fc-device's ScrollEdge).
///   Elsewhere it is a light scrim of the page's own color, which the words show through (Android, and iOS before 26).
/// - Neither is enough to read a label by, with words right behind it. So what a bar says is on a `Plate` of its own, as
///   the message box is: glass from iOS 26, and elsewhere a fill that nothing shows through.

import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, useColorScheme, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native'

import { ScrollEdge } from '../../modules/fc-device/scroll-edge'
import { space, useTheme } from '../shared/theme'
import { Glass, GLASS } from './glass'

export interface Behind {
  /// What the chat's head, and the system's edge under the pane, take of the window past the pane's own box.
  over: number
  under: number
  /// What a status bar takes of `over`, at the window's top.
  status: number
  /// With the keyboard up on a short pane, a plate in the head is drawn slimmer, to cover fewer lines. What is pressed is as tall.
  slim: boolean
  /// How many conversations have been made, and that one has: the bars look for it.
  thread: number
  shown(): void
}
export const Behind = createContext<Behind>({ over: 0, under: 0, status: 0, slim: false, thread: 0, shown: () => {} })

/// The system draws what parts the words from a bar.
const SYSTEM = GLASS && ScrollEdge !== null
/// How far a scrim goes on past its bar, fading out.
const TAIL = 16
/// What a conversation keeps clear past the head, at rest: a scrim has all but faded out there. Over the message box a
/// row's own room does.
export const CLEAR = space['2']

/// How much of the page's color a scrim has, from its faded end: [how far in, how much]. Little, as what is said in a bar
/// has a fill of its own: words beside it are read through this. Only under a status bar, which has none, is it `STATUS`.
const STOPS = [[0, 0], [8, 0.05], [16, 0.12], [28, 0.2]] as const
const LEAST = 0.25
const STATUS = 0.85
/// How much less a slim plate has at its top, and at its foot: room for a line at the largest its words grow.
const SLIM = 6

/// A bar over the conversation, at its `end`. `style` is the bar's own.
export function Bar({ end, style, onLayout, children }: { end: 'top' | 'bottom'; style?: StyleProp<ViewStyle>; onLayout?(event: LayoutChangeEvent): void; children: ReactNode }): ReactNode {
  const { thread } = useContext(Behind)
  if (SYSTEM && ScrollEdge) return <ScrollEdge end={end} thread={thread} pointerEvents="box-none" style={style} onLayout={onLayout}>{children}</ScrollEdge>
  return <View pointerEvents="box-none" style={style} onLayout={onLayout}><Scrim end={end} />{children}</View>
}

/// What a bar over the conversation says, on a fill of its own that the words behind don't show through. `style` is its
/// shape and room. The fill is the message box's: iOS's own `fill` is see-through, and Material's cards are its `bgCard`.
export function Plate({ testID, style, children }: { testID: string; style?: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  const { bgCard, fill, message, radius } = useTheme()
  const { slim } = useContext(Behind)
  const drawn: StyleProp<ViewStyle> = [{ borderRadius: radius.box, borderCurve: 'continuous' }, !GLASS && { backgroundColor: message.sendInside ? bgCard : fill }]
  if (!slim) return <Glass testID={testID} style={[drawn, style]}>{children}</Glass>
  return <View style={style}><Glass testID={testID} style={[drawn, styles.slim]}>{null}</Glass>{children}</View>
}

/// The page's color under a bar, fading out past it: one gradient, as strips side by side showed as bands, and layers one
/// over another (faded.tsx) drew a band darker than the page in the dark.
function Scrim({ end }: { end: 'top' | 'bottom' }): ReactNode {
  const { bgPanel } = useTheme()
  const dark = useColorScheme() === 'dark'
  const { over, status } = useContext(Behind)
  // A gradient takes a color's parts. iOS's own colors have none to give: these are systemGroupedBackground's.
  const page = typeof bgPanel === 'string' ? bgPanel : dark ? '#000000' : '#f2f2f7' // token-lint: allow the system's own page color
  const parts = [1, 3, 5].map(at => parseInt(page.slice(at, at + 2), 16)).join(', ')
  const color = (much: number): string => `rgba(${parts}, ${much})` // token-lint: allow parts of the page color above
  const drawn = STOPS.map(([at, much]) => `${color(much)} ${at}px`)
  // From the status bar's own foot up, once past the labels.
  const clock = TAIL + over - status
  drawn.push(...end === 'top' && status ? [`${color(LEAST)} ${clock - 8}px`, `${color(STATUS)} ${clock + 8}px`, `${color(STATUS)} 100%`] : [`${color(LEAST)} 100%`])
  const backgroundImage = `linear-gradient(${end === 'top' ? 'to top' : 'to bottom'}, ${drawn.join(', ')})`
  return <View testID={`scrim-${end}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
    style={[styles.scrim, end === 'top' ? { bottom: -TAIL } : { top: -TAIL }, { backgroundImage }]} />
}

const styles = StyleSheet.create({
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  slim: { position: 'absolute', top: SLIM, right: 0, bottom: SLIM, left: 0 },
})
