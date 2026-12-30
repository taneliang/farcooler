/// A tab's list, and beside it what was opened from it (ov-2216).
///
/// Each tab is one stack, as it was: its first page is the list, and what is opened goes on top. Where the window has
/// two columns that one stack is drawn as two of the system's, side by side: the list, and everything over it. With
/// nothing over it the second column has an empty page with the orchestrator's name in its header, and the one pane is laid
/// under that (shell.tsx): both titles are then the system's own, in one style and at one height (ov-2228). So folding
/// and opening the display changes no page, Back, links and notifications work as they do on a phone, and the list is
/// never made again. What was opened is, as it moves from one of the system's stacks to the other: what is typed in it
/// is in the store.
///
/// The system's own split view (react-native-screens' SplitHost) isn't used: reports/ov-2216 says why.

import { CommonActions, createNavigatorFactory, StackActions, StackRouter, useIsFocused, useNavigation, useNavigationBuilder } from '@react-navigation/native'
import { NativeStackView, type createNativeStackNavigator, type NativeStackNavigatorProps } from '@react-navigation/native-stack'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, View, type ViewStyle } from 'react-native'

import type { Columns } from '@farcooler/glacier-core/select/layout'
import { BesideList, ColumnSides, type Opened } from '../screens/column'
import { HEADER, InSides, toOrchestrator } from '../screens/header'
import { useTheme } from '../shared/theme'
import { Room } from './bars'
import { useFrontPass } from './settled'
import type { Screens } from './stack'
import { openedAt } from './tab-names'

/// Where the two columns are in a tab's page, whose own room starts at `left`. Null where there is one.
export const ColumnsHere = createContext<{ readonly columns: Columns; readonly left: number; readonly orchestrator: string; /** The window's, for which the second is measured. */ readonly size: string; /** How far down the second column's header ends. */ onHead(end: number): void } | null>(null)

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

  // The one showing goes to its first page on another press of its tab, as React Navigation's own stack has it. The
  // system's bar does it by itself.
  useEffect(() => {
    let frame: number | undefined
    const stop = (navigation as unknown as { addListener(type: 'tabPress', heard: (event: { defaultPrevented?: boolean; data?: { origin?: string } }) => void): () => void }).addListener('tabPress', event => {
      const showing = navigation.isFocused()
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const now = navigation.getState()
        if (showing && event.data?.origin !== 'native' && now.index > 0 && !event.defaultPrevented) navigation.dispatch({ ...StackActions.popToTop(), target: now.key })
      })
    })
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      stop()
    }
  }, [navigation])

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

  const orchestrator = here?.orchestrator
  const beside = useMemo(() => {
    if (!open || orchestrator === undefined) return descriptors
    const close = (): void => navigation.dispatch({ ...StackActions.popToTop(), target: state.key })
    return { ...descriptors, ...Object.fromEntries(open.routes.map(({ key }, i) => {
      const descriptor = descriptors[key]
      return [key, { ...descriptor, options: { ...descriptor.options, ...toOrchestrator(orchestrator, close, i > 0 ? navigation.goBack : null) } }]
    })) }
  }, [descriptors, open, orchestrator, navigation, state.key])

  // The orchestrator's page is none of the tab's, so nothing can close it, and no link or Back finds it.
  const onHead = here?.onHead, size = here?.size
  // Its bar is made anew after a fold or a turn: one that kept the old size centred the title under the clock (ov-2234).
  const pass = useFrontPass(size ?? '', useIsFocused())
  const empty = useMemo(() => {
    if (orchestrator === undefined || !onHead) return null
    // The tab in front alone: one behind it has no height, and would lay the pane over the title.
    const said = ({ y }: { y: number }): void => { if (navigation.isFocused()) onHead(y) }
    const route = { key: `${state.key} orchestrator`, name: 'Orchestrator' }
    return {
      state: { ...state, routes: [route], index: 0, preloadedRoutes: [] } as State,
      descriptors: { [route.key]: { route, navigation, options: { ...HEADER, title: orchestrator }, render: () => <ColumnSides.Provider value={RIGHT}><InSides><Room key={pass} bar={false} onRoom={said} /></InSides></ColumnSides.Provider> } } as unknown as ViewProps['descriptors'],
    }
  }, [state.key, navigation, orchestrator, pass, onHead])

  const opened = open?.routes[0]
  const say = useMemo(() => here && { opened: opened ? { name: opened.name, params: opened.params as Opened['params'] } : null }, [!here, opened])
  const [first, second] = boxes(here)
  // One over the other, each has both of the window's sides.
  const [listSides, openSides] = !here ? [null, null] : here.columns.stack ? [BOTH, BOTH] : [LEFT, RIGHT]
  return render(
    <View style={[styles.fill, here?.columns.stack ? styles.stacked : styles.beside]} collapsable={false}>
      <View testID="column-list" style={[first, here && !here.columns.stack && !here.columns.gap && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border }]} collapsable={false}>
        <ColumnSides.Provider value={listSides}><BesideList.Provider value={say}><NativeStackView {...rest} state={list} navigation={forList} descriptors={descriptors} describe={describe} /></BesideList.Provider></ColumnSides.Provider>
      </View>
      {here && (
        <View testID="column-open" style={[second, { backgroundColor: t.bgPanel }]} collapsable={false}>
          <ColumnSides.Provider value={openSides}>
            {open ? <NativeStackView key="open" {...rest} state={open} navigation={forOpen} descriptors={beside} describe={describe} />
              : empty && <NativeStackView key={`empty ${pass}`} {...rest} state={empty.state} navigation={forOpen} descriptors={empty.descriptors} describe={describe} />}
          </ColumnSides.Provider>
        </View>
      )}
    </View>,
  )
}

const [LEFT, RIGHT, BOTH] = [{ left: true, right: false }, { left: false, right: true }, { left: true, right: true }]

/// The two boxes. Each reaches the window's own side, and its page keeps clear of what the system has there (header.tsx's InSides).
function boxes(here: { columns: Columns; left: number } | null): [ViewStyle, ViewStyle] {
  if (!here) return [styles.fill, styles.fill]
  const { columns: { list, gap, stack }, left } = here
  return stack ? [styles.fill, { height: stack.top, marginBottom: stack.gap }] : [{ width: left + list }, { flex: 1, minWidth: 0, marginLeft: gap }]
}

export const createColumnsNavigator = createNavigatorFactory(ColumnsNavigator as never) as unknown as typeof createNativeStackNavigator

/// Opens a page from a list: beside it, in place of what is open there, or on a phone over it.
export type Open = <Name extends keyof Screens>(name: Name, params: Screens[Name]) => void

/// For a tab's list: `open`, and what is open beside it. `opened` is undefined where it has the window.
export function FromList({ children }: { children(open: Open, opened: Opened | null | undefined): ReactNode }): ReactNode {
  const navigation = useNavigation()
  const beside = useContext(BesideList)
  const columns = beside !== null
  const open = useMemo((): Open => (name, params) => {
    if (!columns) return (navigation as unknown as { navigate(name: string, params?: object): void }).navigate(name, params)
    // Not a navigate, which would also bring its tab to the front: a list may open what it held as the display opens, unseen.
    navigation.dispatch(state => {
      const [list, was] = state.routes
      return CommonActions.reset({ ...state, index: 1, routes: [list, { ...(was?.name === name && { key: was.key }), name, params }] } as never)
    })
  }, [navigation, columns])
  return children(open, beside ? beside.opened : undefined)
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  beside: { flexDirection: 'row' },
  // What was opened is over the fold, and the list under it.
  stacked: { flexDirection: 'column-reverse' },
})
