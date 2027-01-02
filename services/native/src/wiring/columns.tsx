/// A tab's list, and beside it what was opened from it (ov-2216).
///
/// Each tab is one stack, as it was: its first page is the list, and what is opened goes on top. Where the window has
/// two columns that one stack is drawn as two of the system's, side by side: the list, and everything over it, or that
/// nothing is opened. So folding and opening the display changes no page, and the list is never made again. What was
/// opened is, as it moves from one of the system's stacks to the other: what is typed in it is in the store.
///
/// The Board with nothing opened is a table over both (ov-2357): the one column it is in has all the room, and what is
/// opened from it takes the right of that. The list is the same one throughout, so its rows and its place are too. Not on a
/// display that is partly folded: nothing lies on a fold then (ov-2272), so the columns stay parted at it.
///
/// Which page is there is the model's to say (place.ts), and nothing here changes it.
///
/// On a Mac and iPhone Duo the two are the columns of the system's own split view (split.tsx, ov-2285;
/// screens/split.ts says where). On an iPad, Android, the web and before iOS 26 they are ours, drawn here. A display folded across,
/// as a laptop is, has one over the other, which no split view does: there too they are ours, in its one column.

import { createNavigatorFactory, NavigationHelpersContext, PreventRemoveContext, StackRouter, useIsFocused, useNavigationBuilder } from '@react-navigation/native'
import { NativeStackView, type createNativeStackNavigator, type NativeStackNavigationOptions, type NativeStackNavigatorProps } from '@react-navigation/native-stack'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-screens/experimental'

import type { Columns } from '@farcooler/glacier-core/select/layout'
import { isTable } from '@farcooler/glacier-core/select/navigation'
import { BesideList, ColumnSides, ListRoom } from '../screens/column'
import { Connected, SaidBeside } from '../screens/Connection'
import { headerStart, marked } from '../screens/header'
import { ListTop } from '../screens/kept-list'
import { KitButton } from '../screens/kit-button'
import { EmptyMark } from '../screens/needs-kit'
import { SPLIT } from '../screens/split'
import { SCREEN_ICONS, TAB_ICONS, type IconName } from '../shared/icons'
import { Nothing } from '../shared/Nothing'
import { useTheme } from '../shared/theme'
import { SplitColumns, type Shown } from './split'
import { STRIP_ROOM } from './strip-room'
import { openedAt, PLACE_OF, type TabId } from './tab-names'
import type { Out } from './ways'

/// Where the two columns are in a tab's page, whose own room starts at `left` and is `width` wide. Null where there is one.
export const ColumnsHere = createContext<{ readonly columns: Columns; readonly left: number; readonly width: number; /** Closes what is opened in the tab in front. */ close?(): void } | null>(null)
/// What is under the list, and with one column under what is open over it too: the strip, where it is ours (strip.tsx).
/// While the person has the list hidden it is under what is opened, the one column on show, and is still the way to the chat.
export const Foot = createContext<Out<'chat'> | null>(null)
/// The chat's own column, and the window's told whether the list of the tab in front is hidden: with the list on show it
/// says a lost connection, else the chat beside does, else what is beside the list's place (ov-2345).
export const ChatBeside = createContext<{ readonly on: boolean; listAway(away: boolean): void }>({ on: false, listAway: () => {} })
/// Set only by the trial of the system's own split view (ov-2274, test-setup/Split.tsx): what is opened is handed `to` its
/// column there, and not drawn beside the list. `back` is the button at the start of its header, where it needs one.
export interface Away { to(id: string, opened: { on: boolean; page: ReactNode } | null): void; readonly back: NativeStackNavigationOptions | null }
export const OpenAway = createContext<Away | null>(null)

type ViewProps = ComponentProps<typeof NativeStackView>
type Built = ViewProps & { render(children: ReactNode): ReactNode }
type State = ViewProps['state']

const part = (state: State, routes: State['routes']): State => ({ ...state, routes, index: routes.length - 1, preloadedRoutes: [] })

function ColumnsNavigator({ id, initialRouteName, UNSTABLE_routeNamesChangeBehavior, children, layout, screenListeners, screenOptions, screenLayout, UNSTABLE_router, ...rest }: NativeStackNavigatorProps): ReactNode {
  const { state, describe, descriptors: said, navigation, render } = useNavigationBuilder(StackRouter, {
    id, initialRouteName, UNSTABLE_routeNamesChangeBehavior, children, layout, screenListeners, screenOptions, screenLayout, UNSTABLE_router,
  } as never) as unknown as Built
  // Each page's header, with the mark that it is being read again where it says so.
  const descriptors = useMemo(() => Object.fromEntries(Object.entries(said).map(([key, each]) => {
    const options = marked(each.options)
    return [key, options === each.options ? each : { ...each, options }]
  })) as typeof said, [said])
  const here = useContext(ColumnsHere)
  const away = useContext(OpenAway)
  const t = useTheme()
  const at = here ? openedAt(state.routes) : -1
  const split = SPLIT && !away
  /// The two are the split view's, and else in one box.
  const apart = split && here !== null && !here.columns.stack
  /// The list has both columns. The trial's columns are never one.
  const gives = here !== null && !away && !here.columns.gap && !here.columns.stack && TABLES.has(state.routes[0].name)
  const table = gives && at < 0
  const two = apart && !table
  const [hidden, setHidden] = useState(false)
  const shown = useRef<Shown | null>(null)
  /// The list is out of sight. Which it is, is what the system last said: should it be wrong, the strip and the way back are
  /// still on show beside the list, and a press puts both right.
  const alone = two && hidden
  const bring = useCallback((): void => { shown.current?.show(); setHidden(false) }, [])
  // The table is the list on show, and a ticket opened from it goes beside it.
  useLayoutEffect(() => { if (table && hidden) bring() }, [table, hidden, bring])
  const close = gives && at >= 0 ? here.close : undefined
  const start = useMemo(() => !alone && !close ? null : headerStart([
    ...(close ? [{ of: 'x', title: 'Close', id: 'close-opened', onPress: close } as const] : []),
    ...(alone ? [{ of: 'panel-left', title: SHOW_LIST, id: 'show-list', onPress: bring } as const] : []),
  ]), [alone, bring, close])
  const { on: chatBeside, listAway } = useContext(ChatBeside)
  const focused = useIsFocused()
  useLayoutEffect(() => { if (focused) listAway(alone) }, [focused, alone, listAway])

  const list = useMemo(() => here ? part(state, at < 0 ? state.routes : state.routes.slice(0, at)) : state, [state, at, !here])
  const open = useMemo(() => at < 0 ? null : part(state, state.routes.slice(at)), [state, at])

  /// Each of the system's stacks is told of its own pages alone. One whose page has gone to the other is told by the
  /// system that it was closed, and would take it off the tab.
  const drawn = useRef({ list, open })
  useLayoutEffect(() => { drawn.current = { list, open } }, [list, open])
  const [forList, forOpen] = useMemo(() => (['list', 'open'] as const).map(side => ({
    ...navigation,
    getState: () => {
      const now = navigation.getState() as State, own = drawn.current[side]
      return part(now, now.routes.filter(({ key }) => own?.routes.some(route => route.key === key)))
    },
  })), [navigation])

  // What is chosen takes the last one's place, and moves no page. Over it, a page comes as on a phone.
  const beside = useMemo(() => {
    const first = open?.routes[0].key
    return first === undefined ? descriptors : { ...descriptors, [first]: { ...descriptors[first], options: { ...descriptors[first].options, animation: 'none' as const, ...away?.back, ...start } } }
  }, [descriptors, open, away, start])
  const wide = !here ? null : table || here.columns.stack ? here.width : here.columns.list
  const room = useMemo(() => wide === null ? null : { width: wide, beside: at >= 0 }, [wide, at < 0])
  const foot = useContext(Foot)?.drawn
  const [first, second] = boxes(away || apart || table ? null : here)
  // One over the other, each has both of the window's sides.
  // So has each of the split view's, which lays one under the other and says so by its safe area.
  const [listSides, openSides] = !here || away ? [null, null] : here.columns.stack || apart || table ? [BOTH, BOTH] : [LEFT, RIGHT]
  // It has the connection's line for when neither a list nor the chat is there to say it.
  const nothing = (
    <Connected topic="needs">
      <Nothing testID="nothing-opened" mark={<EmptyMark of={MARKS[state.routes[0].name] ?? SCREEN_ICONS.needs} />} title="Nothing opened" line={HINTS[state.routes[0].name]}>
        {alone && <KitButton id="show-list" variant="ghost" label={SHOW_LIST} onPress={bring} />}
      </Nothing>
    </Connected>
  )
  // Another press of the tab takes the list to its top, and what is beside it stays as it is read (docs/app-navigation.md).
  const opened = open ? <ListTop.Provider value={0}><NativeStackView key="open" {...rest} state={open} navigation={forOpen} descriptors={beside} describe={describe} /></ListTop.Provider>
    : apart ? <SafeAreaView edges={BOTH} style={styles.fill}>{nothing}</SafeAreaView> : nothing
  const beneath = <View testID="column-open" style={[second, { backgroundColor: t.bgPanel }]} collapsable={false}><ColumnSides.Provider value={openSides}><SaidBeside.Provider value={here !== null && (!alone || chatBeside)}>{opened}</SaidBeside.Provider>{alone && foot}</ColumnSides.Provider></View>
  const box = (
    <View style={[styles.fill, here?.columns.stack ? styles.stacked : styles.beside]} collapsable={false}>
      <View testID="column-list" style={[first, here && !away && !apart && !table && !here.columns.stack && !here.columns.gap && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }]} collapsable={false}>
        <ColumnSides.Provider value={listSides}><BesideList.Provider value={here !== null}><ListRoom.Provider value={room}><NativeStackView {...rest} state={list} navigation={forList} descriptors={descriptors} describe={describe} /></ListRoom.Provider></BesideList.Provider>{!alone && foot}</ColumnSides.Provider>
      </View>
      {away && <Handed id={state.key} to={away.to}>{opened}</Handed>}
      {here && !away && !apart && !table && beneath}
    </View>
  )
  return render(split ? <SplitColumns two={two} width={here?.columns.list ?? 0} fold={two ? here.columns.gap : 0} foot={here ? STRIP_ROOM : 0} alone={alone} list={box} open={beneath} onHidden={setHidden} shown={shown} /> : box)
}

/// The tabs whose list is a table.
const TABLES = { has: (name: string): boolean => isTable(PLACE_OF[`${name}Tab` as TabId]) }

/// What fills the empty side, by the list's page (ov-2280). Needs you opens its first question by itself, so with
/// nothing open there, there is nothing to choose.
const HINTS: Readonly<Record<string, string>> = { Board: 'Choose a ticket in the list.', Landings: 'Choose a landing in the list.', Home: 'Choose a page or an agent in the list.' }

const SHOW_LIST = 'Show the list'
/// The symbol of the list it was to be opened from.
const MARKS: Readonly<Record<string, IconName>> = { Board: SCREEN_ICONS.board, Landings: SCREEN_ICONS.landings, Home: TAB_ICONS.home }

/// What is opened, given to a column that is elsewhere in the tree, with what the navigator has round its pages.
function Handed({ id, to, children }: { id: string; to: Away['to']; children: ReactNode }): ReactNode {
  const helpers = useContext(NavigationHelpersContext), prevent = useContext(PreventRemoveContext), on = useIsFocused()
  useLayoutEffect(() => to(id, { on, page: <NavigationHelpersContext.Provider value={helpers}><PreventRemoveContext.Provider value={prevent}>{children}</PreventRemoveContext.Provider></NavigationHelpersContext.Provider> }), [id, to, on, helpers, prevent, children])
  useLayoutEffect(() => () => to(id, null), [id, to])
  return null
}

const [LEFT, RIGHT, BOTH] = [{ left: true, right: false }, { left: false, right: true }, { left: true, right: true }]

/// The two boxes. Each reaches the window's own side, and its page keeps clear of what the system has there (header.tsx's InSides).
function boxes(here: { columns: Columns; left: number } | null): [ViewStyle, ViewStyle] {
  if (!here) return [styles.fill, styles.fill]
  const { columns: { list, gap, stack }, left } = here
  return stack ? [styles.fill, { height: stack.top, marginBottom: stack.gap }] : [{ width: left + list }, { flex: 1, minWidth: 0, marginLeft: gap }]
}

export const createColumnsNavigator = createNavigatorFactory(ColumnsNavigator as never) as unknown as typeof createNativeStackNavigator

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  beside: { flexDirection: 'row' },
  // What was opened is over the fold, and the list under it.
  stacked: { flexDirection: 'column-reverse' },
})
