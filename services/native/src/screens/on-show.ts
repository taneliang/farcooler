/// Whether the page this is drawn on is the one showing. Its tab keeps it while another shows (wiring/tabs.tsx), and a
/// menu, a sheet or a question of its would stay over that one, so each asks. A system sheet is a route of its own over
/// the page (sheet.tsx), and the page still shows under it: its terminal, and what is read there, go on. The
/// chat is on no page, and shows whenever it is up.

import { NavigationContext, NavigationRouteContext } from '@react-navigation/native'
import { useCallback, useContext, useSyncExternalStore } from 'react'

import { PaneShows } from '../shared/shows'
import { shownRoute } from '../wiring/tab-names'
import { BesideList } from './column'

export interface Page {
  addListener(event: string, listener: () => void): () => void
  getState(): { index?: number; routes: readonly { key?: string; name: string; params?: object }[] } | undefined
  getParent(): Page | undefined
  isFocused(): boolean
}

/// Calls `changed` with each move that can show the page or hide it.
export function onMoves(page: Page, changed: () => void): () => void {
  const tab = page.getParent()
  const stops = [page.addListener('state', changed), page.addListener('focus', changed), page.addListener('blur', changed)]
  if (tab) stops.push(tab.addListener('focus', changed), tab.addListener('blur', changed))
  return () => { for (const stop of stops) stop() }
}

/// Whether the page with this route's key is on top of its tab, a sheet of its aside, and its tab is the one chosen.
export const isShowing = (page: Page, key: string): boolean =>
  shownRoute(page.getState())?.key === key && (page.getParent()?.isFocused() ?? true)

export function useOnShow(): boolean {
  const page = useContext(NavigationContext) as Page | undefined
  const key = useContext(NavigationRouteContext)?.key
  // A list shows for as long as its tab does while what is opened from it goes beside it (ov-2216).
  const beside = useContext(BesideList)
  const on = useCallback((changed: () => void) => page ? onMoves(page, changed) : () => {}, [page])
  // Under the chat nothing of the work shows (ov-2243).
  const under = !useContext(PaneShows)
  const shows = (): boolean => !under && (!page || key === undefined || (beside ? page.getParent()?.isFocused() ?? true : isShowing(page, key)))
  return useSyncExternalStore(on, shows, shows)
}
