/// Where the app is: the tab, the page on it, and whether the orchestrator has
/// its place on a phone (ov-2091, from ov-2088's TabFrame).
///
/// The orchestrator is not inside its tab: that tab is empty, and the one pane
/// is laid over it (shell.tsx). Docked beside the page it needs no tab, so a
/// phone turned to where it docks goes to the tab it was last on, and turned
/// back is on the orchestrator again, unless a tab was chosen meanwhile.
///
/// With two columns (ov-2216) it is on show beside a list only while nothing is open there, so what leads to it, or opens
/// the display with it showing, closes that.
///
/// - iOS's tab for it goes while it is docked. Android's bar can't lose the tab
///   it is on, nor show one added later (ov-2120), so there it stays, unseen.
/// - The app opens on Needs you (ov-2117). Android's Back on a tab's first page
///   goes there, and from there leaves the app, which Android then shows under
///   the finger (predictive back).

import { StackActions, useNavigationContainerRef, type NavigatorScreenParams } from '@react-navigation/native'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BackHandler, Keyboard, Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { useOrchestratorLink } from './linking'
import type { Screens } from './stack'
import { openedAt, PAGE_TABS, placeOf, ROOTS, tabOf, type PageTab, type TabId } from './tab-names'

export type Tabs = { Orchestrator: undefined } & Record<PageTab, NavigatorScreenParams<Screens> | undefined>

/// Whether a tab can go while it is the one showing.
export const TABS_CAN_GO = Platform.OS === 'ios'

/// `dock` is the pane's width beside the page, null where it has a tab, and `columns` whether what is opened takes its place there; `launch` is useOrchestratorLink's.
export function usePlace(dock: number | null, columns: boolean, launch: boolean) {
  const nav = useNavigationContainerRef<Tabs>()
  const docked = dock !== null
  const [at, setAt] = useState<ReturnType<typeof placeOf>>(null)
  const tab = useRef<TabId | null>(null)
  /// The tab the page beside the orchestrator is on, and whether the orchestrator is what shows once it isn't docked: not until someone asks for it.
  const last = useRef<PageTab>('NeedsTab')
  const open = useRef(false)
  const ready = useRef(false)
  /// Docking is taking the app off the orchestrator's tab: a move that nobody asked for.
  const leaving = useRef(false)
  const was = useRef(docked)
  const seen = useRef<ReturnType<typeof placeOf>>(null)
  if (docked !== was.current) {
    leaving.current = docked && tab.current === 'Orchestrator'
    was.current = docked
  }

  /// The navigator's word on where it is now.
  const moved = useCallback((): void => {
    const now = nav.isReady() ? placeOf(nav.getRootState()) : null
    if (!now) return
    // A tab that goes or comes back is a change too, and so is a page's stack being made: neither is a move.
    const before = seen.current
    const still = before?.tab === now.tab && before.page === now.page && (!before.key || (before.key === now.key && before.params === now.params))
    seen.current = now
    tab.current = now.tab
    if (now.tab === 'Orchestrator') open.current = true
    else if (leaving.current && now.tab === last.current) leaving.current = false
    // iOS's bar, its tab gone, is on its first until the app is moved on. Any other tab was asked for meanwhile, by a link say.
    else if (!still && !(leaving.current && TABS_CAN_GO && now.tab === PAGE_TABS[0])) {
      leaving.current = false
      last.current = now.tab
      open.current = false
    }
    setAt(was => was?.tab === now.tab && was.page === now.page && was.root === now.root && was.key === now.key ? was : now)
  }, [nav])
  /// Closes what is open over a tab's list, which leaves the second column to the orchestrator.
  const close = useCallback((id: TabId | null): void => {
    const stack = nav.isReady() ? nav.getRootState()?.routes.find(({ name }) => name === id)?.state : undefined
    if (stack?.key && openedAt(stack.routes) > 0) nav.dispatch({ ...StackActions.popToTop(), target: stack.key })
  }, [nav])
  const beside = useRef(columns)
  beside.current = columns
  useEffect(() => {
    // The display opened on the orchestrator, so that is what stays on show, and not what its tab before had open. Done
    // at once, after the list's own effects: a link that opens a page there meanwhile comes later, and is left alone.
    if (docked && beside.current && open.current) close(last.current)
    const due = (): boolean => docked ? leaving.current : open.current
    if (!due()) return
    // On iOS the navigator has the tab again only after this pass.
    // A link, a notification or a press may have moved the app by then, and it stays there.
    const timer = setTimeout(() => { if (due() && nav.isReady()) nav.navigate(docked ? last.current : 'Orchestrator') }, 0)
    return () => clearTimeout(timer)
  }, [docked, nav, close])

  /// To the orchestrator, or to a tab's first page.
  const go = useCallback((id: string): void => {
    const to = tabOf(id)
    if (to === 'Orchestrator') {
      if (!was.current && nav.isReady()) nav.navigate('Orchestrator')
      else if (beside.current && !leaving.current) {
        close(tab.current)
        // Taken in now, so that it isn't heard later as a move to the list.
        moved()
      }
      open.current = true
    } else if (to) {
      open.current = leaving.current = false
      if (nav.isReady()) nav.navigate(to, { screen: ROOTS[to], pop: true })
    }
  }, [nav, close, moved])
  /// A press on our own bar, as the system's takes it: a tab is as it was left, and the one showing goes to its first page.
  const press = useCallback((id: string): void => {
    const to = tabOf(id)
    if (!to || to === tab.current || to === 'Orchestrator') return go(id)
    open.current = leaving.current = false
    if (nav.isReady()) nav.navigate(to)
  }, [nav, go])
  /// A ticket, on the tab showing where it has them, else on the Board's. Back is then to that tab.
  const openTicket = useCallback((params: Screens['Ticket']): void => {
    if (!nav.isReady()) return
    const on = tab.current && tab.current !== 'Orchestrator' ? tab.current : 'BoardTab'
    open.current = leaving.current = false
    nav.navigate(on, { screen: 'Ticket', params, initial: false })
  }, [nav])
  /// A tab's question or landing, beside its list.
  const openOn = useCallback(<Name extends 'Need' | 'Landing'>(tab: PageTab, screen: Name, params: Screens[Name]): void => {
    if (!nav.isReady()) return
    open.current = leaving.current = false
    nav.navigate(tab, { screen, params, initial: false, pop: true } as NavigatorScreenParams<Screens>)
  }, [nav])
  /// Account, over Home.
  const openAccount = useCallback((): void => {
    if (!nav.isReady()) return
    open.current = leaving.current = false
    nav.navigate('HomeTab', { screen: 'Account', initial: false, pop: true })
  }, [nav])

  const asked = useRef(false)
  useOrchestratorLink(launch, useCallback(() => {
    if (ready.current) go('orchestrator')
    else asked.current = true
  }, [go]))
  const onReady = useCallback((): void => {
    moved()
    ready.current = true
    if (asked.current) go('orchestrator')
  }, [moved, go])

  const whole = !docked && at?.tab === 'Orchestrator'
  /// Something is open over the first page of the tab showing, a sheet aside: with two columns, beside it.
  const opened = !!at && at.tab !== 'Orchestrator' && at.page !== ROOTS[at.tab]
  // A tab left with the keyboard up would keep it over the next one.
  useEffect(() => { if (at && !docked && !whole) Keyboard.dismiss() }, [at?.tab, docked, whole])

  // Docked, Android's first tab is the orchestrator's empty one, so its Back is ours there.
  const root = at?.root === true
  useEffect(() => {
    if (TABS_CAN_GO || !docked || !root) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab.current === 'NeedsTab') BackHandler.exitApp()
      else go('Needs')
      return true
    })
    return () => back.remove()
  }, [docked, root, go])
  const leaves = root && at?.tab === 'NeedsTab'
  useEffect(() => { FcDevice.backLeaves?.(leaves) }, [leaves])

  return { nav, tab: at?.tab ?? null, page: at?.page, pageKey: at?.key, whole, opened, onReady, moved, go, press, openTicket, openOn, openAccount }
}
