/// The system's own sheet (ov-2109): the stack's `formSheet`, which is
/// UIKit's sheet on iOS and Material's bottom sheet on Android. Each is as tall
/// as what it holds, and swiping it down, Back and a press outside it close it.
///
/// Such a sheet is a route over the page, while what it holds is the page's: its
/// words are typed into the page's own state, so closing the sheet, a turn of
/// the device or another tab can't lose them. So a page says what its sheet
/// holds (`Sheet`), it is kept here by the page's route, and the route over the
/// page (`SheetScreen`) draws it.
///
/// - The route comes and goes with `open`. One sheet closing as another opens
///   changes what is in it: iOS shows no second one while the first is leaving.
/// - It is over its own page alone. When another tab shows, a page opens over
///   this one, or the chat or Workspaces comes over the work, the route goes and
///   the page's `open` stays, so the sheet is there again on the way back.
///   `Sheet` asks that itself (on-show.ts), so no caller has to.
/// - The orchestrator's pane is on no page, so it has no stack to open one in.
///   React Native's Modal is what ov-2088 falls back on, and only this and a
///   picture's whole screen (viewer.tsx) are one.
///   On a phone the pane has only system menus, so nothing reaches it unless
///   one of those fails to draw (system-part.tsx).

import { CommonActions, NavigationContext, NavigationRouteContext, StackActions } from '@react-navigation/native'
import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Modal, Platform } from 'react-native'

import { SHEET } from '../wiring/tab-names'
import { useCover } from './keys-here'
import { isShowing, onMoves, useOnShow, type Page } from './on-show'
import { PaletteSlot } from './palette-slot'
import { SheetPage, WEB_OPTIONS } from './sheet-page'

export interface SheetProps { open: boolean; onClose(): void; children: ReactNode }

/// `sheetGrabberVisible` is iOS's alone. Android's corners are square unless they are said: Material's bottom sheet has 28.
export const SHEET_OPTIONS: NativeStackNavigationOptions = {
  presentation: 'formSheet', headerShown: false, title: '',
  sheetAllowedDetents: 'fitToContents', sheetGrabberVisible: true, ...(Platform.OS === 'android' && { sheetCornerRadius: 28 }),
  ...WEB_OPTIONS,
}

/// The page's part of a sheet. `closed`: the person closed its route, and the page hasn't yet said it is closed too.
interface Owner { closed: boolean }
interface Shown { owner: Owner; children: ReactNode; onClose(): void }
/// What each page's sheet holds, by the page's route.
const shown = new Map<string, Shown>()
const hearers = new Set<() => void>()
const hear = (hearer: () => void): (() => void) => { hearers.add(hearer); return () => { hearers.delete(hearer) } }
const tell = (): void => { for (const hearer of [...hearers]) hearer() }
/// The sheets' routes the app takes away itself. Any other that goes was closed by the person.
const taken = new Set<string>()

type Dispatching = Page & { dispatch(action: object | ((state: never) => object)): void }

/// Puts the route over the page, or takes it away, by what the page has now.
function settle(page: Dispatching, key: string): void {
  const state = page.getState()
  if (!state) return
  const sheet = state.routes.find(route => route.name === SHEET && (route.params as { page?: string } | undefined)?.page === key)
  // One the person closed isn't put back in the moment before its page hears of it.
  const due = shown.get(key)?.owner.closed === false && isShowing(page, key)
  if (due && !sheet) page.dispatch(StackActions.push(SHEET, { page: key }))
  else if (!due && sheet) {
    taken.add(sheet.key!)
    // Not a pop: another page may be over it by now.
    page.dispatch((now: { routes: { key: string }[] }) => {
      const routes = now.routes.filter(route => route.key !== sheet.key)
      return CommonActions.reset({ ...now, routes, index: routes.length - 1 } as never)
    })
  }
}

export function Sheet(props: SheetProps): ReactNode {
  // Closed while what it is drawn on doesn't show, and open again once that is back (ov-2373).
  const shows = useOnShow()
  const open = props.open && shows
  return useContext(NavigationContext) ? <OverPage {...props} open={open} /> : <OverAll {...props} open={open} />
}

function OverPage({ open, onClose, children }: SheetProps): ReactNode {
  const page = useRef<Dispatching>(null!)
  page.current = useContext(NavigationContext) as unknown as Dispatching
  const key = useContext(NavigationRouteContext)!.key
  const [owner] = useState<Owner>(() => ({ closed: false }))
  // With each draw of the page, so what is typed there is drawn at once.
  useLayoutEffect(() => {
    if (!open) return
    shown.set(key, { owner, children, onClose })
    tell()
  })
  useEffect(() => {
    if (!open) return
    owner.closed = false
    const now = (): void => settle(page.current, key)
    const stop = onMoves(page.current, now)
    now()
    return () => {
      stop()
      if (shown.get(key)?.owner === owner) shown.delete(key)
      // After this pass: another sheet of the page's may be opening in it.
      setTimeout(now, 0)
    }
  }, [open, key, owner])
  return null
}

/// The route's own screen. `onEmpty` is for one that nobody opened, as when the web export is loaded again at one.
export function SheetScreen({ page, sheet, onEmpty }: { page: string; sheet: string; onEmpty(): void }): ReactNode {
  const now = useSyncExternalStore(hear, () => shown.get(page), () => undefined)
  useEffect(() => {
    if (!shown.has(page)) onEmpty()
    return () => {
      if (taken.delete(sheet)) return
      const closed = shown.get(page)
      if (!closed) return
      // Before the page is told: the stack says it moved in this same pass, and `open` is still true then.
      closed.owner.closed = true
      closed.onClose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, sheet])
  // What it held last stays while it leaves.
  const last = useRef<ReactNode>(null)
  if (now) last.current = now.children
  // After the sheet's content, whose height the system's sheet takes.
  return <><SheetPage onClose={() => shown.get(page)?.onClose()}>{last.current}</SheetPage><PaletteSlot /></>
}

function OverAll({ open, onClose, children }: SheetProps): ReactNode {
  useCover(open, onClose)
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <SheetPage over onClose={onClose}>{children}</SheetPage>
      {open && <PaletteSlot />}
    </Modal>
  )
}
