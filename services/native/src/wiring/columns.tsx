/// A tab's list, and beside it what was opened from it (ov-2216).
///
/// Each tab is one stack, as it was: its first page is the list, and what is opened goes on top. Where the window has
/// two columns that one stack is drawn as two of the system's, side by side: the list, and everything over it, or that
/// nothing is opened. So folding and opening the display changes no page, and the list is never made again. What was
/// opened is, as it moves from one of the system's stacks to the other: what is typed in it is in the store.
///
/// Which page is there is the model's to say (place.ts), and nothing here changes it.
///
/// The system's own split view (react-native-screens' SplitHost) isn't used: reports/ov-2216 says why.

import { createNavigatorFactory, StackRouter, useNavigationBuilder } from '@react-navigation/native'
import { NativeStackView, type createNativeStackNavigator, type NativeStackNavigatorProps } from '@react-navigation/native-stack'
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'

import type { Columns } from '@farcooler/glacier-core/select/layout'
import { BesideList, ColumnSides } from '../screens/column'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { openedAt } from './tab-names'

/// Where the two columns are in a tab's page, whose own room starts at `left`. Null where there is one.
export const ColumnsHere = createContext<{ readonly columns: Columns; readonly left: number } | null>(null)
/// What is under the list, and with one column under what is open over it too: the strip, where it is ours (strip.tsx).
export const Foot = createContext<ReactNode>(null)

type ViewProps = ComponentProps<typeof NativeStackView>
type Built = ViewProps & { render(children: ReactNode): ReactNode }
type State = ViewProps['state']

const part = (state: State, routes: State['routes']): State => ({ ...state, routes, index: routes.length - 1, preloadedRoutes: [] })

function ColumnsNavigator({ id, initialRouteName, UNSTABLE_routeNamesChangeBehavior, children, layout, screenListeners, screenOptions, screenLayout, UNSTABLE_router, ...rest }: NativeStackNavigatorProps): ReactNode {
  const { state, describe, descriptors, navigation, render } = useNavigationBuilder(StackRouter, {
    id, initialRouteName, UNSTABLE_routeNamesChangeBehavior, children, layout, screenListeners, screenOptions, screenLayout, UNSTABLE_router,
  } as never) as unknown as Built
  const here = useContext(ColumnsHere)
  const t = useTheme()
  const at = here ? openedAt(state.routes) : -1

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
    return first === undefined ? descriptors : { ...descriptors, [first]: { ...descriptors[first], options: { ...descriptors[first].options, animation: 'none' as const } } }
  }, [descriptors, open])
  const foot = useContext(Foot)
  const [first, second] = boxes(here)
  // One over the other, each has both of the window's sides.
  const [listSides, openSides] = !here ? [null, null] : here.columns.stack ? [BOTH, BOTH] : [LEFT, RIGHT]
  return render(
    <View style={[styles.fill, here?.columns.stack ? styles.stacked : styles.beside]} collapsable={false}>
      <View testID="column-list" style={[first, here && !here.columns.stack && !here.columns.gap && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }]} collapsable={false}>
        <ColumnSides.Provider value={listSides}><BesideList.Provider value={here !== null}><NativeStackView {...rest} state={list} navigation={forList} descriptors={descriptors} describe={describe} /></BesideList.Provider>{foot}</ColumnSides.Provider>
      </View>
      {here && (
        <View testID="column-open" style={[second, { backgroundColor: t.bgPanel }]} collapsable={false}>
          <ColumnSides.Provider value={openSides}>
            {open ? <NativeStackView key="open" {...rest} state={open} navigation={forOpen} descriptors={beside} describe={describe} />
              : <View testID="nothing-opened" style={styles.nothing}>
                <Text style={[t.type.body, { color: t.textMuted }]}>Nothing opened</Text>
                {HINTS[state.routes[0].name] && <Text style={[t.type.detail, styles.hint, { color: t.textMuted }]}>{HINTS[state.routes[0].name]}</Text>}
              </View>}
          </ColumnSides.Provider>
        </View>
      )}
    </View>,
  )
}

/// What fills the empty side, by the list's page (ov-2280). Needs you opens its first question by itself, so with
/// nothing open there, there is nothing to choose.
const HINTS: Readonly<Record<string, string>> = { Board: 'Choose a ticket in the list.', Landings: 'Choose a landing in the list.', Home: 'Choose a page or an agent in the list.' }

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
  nothing: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space['6'], gap: space['2'] },
  hint: { textAlign: 'center' },
})
