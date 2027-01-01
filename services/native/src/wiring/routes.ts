/// The navigator's pages, made to follow the model (ov-2243). Where the app is, is glacier-core's select/navigation.ts and
/// nothing else: `follow` gives the navigator the state that shows it, and `heard` tells the model what the person did
/// through the system's own parts, which move the navigator first: a tab of the system's bar, and the swipe or the button Back.
///
/// Each tab's stack is its list, and over it the one thing open there. A page's sheet (screens/sheet.tsx) is over either,
/// and the model knows nothing of it: it stays with its page.
///
/// No React Native here: the Node tests run this.

import { back, openIn, pageOf, tapTab, type Nav, type Open, type Place } from '@farcooler/glacier-core/select/navigation'
import { openedAt, PLACE_OF, ROOTS, tabOf, type TabId } from './tab-names'

export interface Route { readonly key?: string; readonly name: string; readonly params?: object; readonly state?: Routes }
export interface Routes { readonly index?: number; readonly routes: readonly Route[] }

const PAGES = { need: 'Need', landing: 'Landing', plan: 'Plan', runner: 'Runner', account: 'Account', device: 'Device' } as const

/// The page of what is open, as a screen and what it is given. A ticket's says what of it was asked for: the question
/// (`ask`) or the landing it was opened from is at its top.
export function routeOf(open: Open): { name: string; params?: Record<string, string> } {
  const page = pageOf(open)
  if (page.kind === 'ticket') {
    const landing = open.item.kind === 'landing' && !open.gone ? open.item.id : null
    const part = page.part === 'landing' ? null : page.part
    return { name: 'Ticket', params: { id: page.id, ...(part && { tab: part }), ...(page.agent && { agent: page.agent }), ...(page.ask && { ask: page.ask }), ...(landing && { landing }) } }
  }
  if (page.kind === 'check') {
    const [name, run] = page.id.split('?')
    return { name, params: run ? { run: '1' } : {} }
  }
  return { name: PAGES[page.kind], ...('id' in page && { params: { id: page.id } }) }
}
const wanted = (nav: Nav, place: Place): ReturnType<typeof routeOf> | null => {
  const open = openIn(nav, place)
  return open && routeOf(open)
}

const idOf = (params: object | undefined): unknown => (params as { id?: unknown } | undefined)?.id
const same = (a: object = {}, b: object = {}): boolean => {
  const said = (of: object): string => JSON.stringify(Object.entries(of).filter(([, value]) => value !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)))
  return said(a) === said(b)
}
const isTab = (name: string): name is TabId => name in ROOTS

/// Each page added has a key of its own. The navigator gives one only to a stack it hasn't made yet, and a page with none is
/// taken for one that always shows (screens/on-show.ts).
let made = 0

/// The navigator's state that shows `nav`, or null where `state` does. What stays keeps its key, so it isn't made again,
/// and what takes the place of a page of its own kind has that one's: nothing slides in for a row chosen beside its list.
/// A tab that was never on show has no stack yet, and the navigator forgets pages it is given. It gets its own as it comes on
/// show: asked for before, they were asked for again each time it said that it had none, and the app never opened (ov-2246).
export function follow<S extends Routes>(nav: Nav, state: S): S | null {
  if (nav.at === null) return null
  let moved = false
  const on = tabOf(nav.spaces[nav.at].place)
  const routes = state.routes.map((tab): Route => {
    if (!isTab(tab.name) || (!tab.state && tab.name !== on)) return tab
    const want = wanted(nav, PLACE_OF[tab.name])
    // One not shown yet has no pages.
    const stack: Routes = tab.state ?? { routes: [{ name: ROOTS[tab.name] }] }
    const at = openedAt(stack.routes), was = at < 0 ? null : stack.routes[at]
    if (want ? was?.name === want.name && same(was.params, want.params) : !was) return tab
    moved = true
    const list = at < 0 ? stack.routes : stack.routes.slice(0, at)
    const open = !want ? [] : was?.name !== want.name ? [{ ...want, key: `${want.name}-opened-${++made}` }] : [{ ...was, params: want.params }, ...(idOf(was.params) === idOf(want.params) ? stack.routes.slice(at + 1) : [])]
    const pages = [...list, ...open]
    return { ...tab, state: { ...stack, routes: pages, index: pages.length - 1 } }
  })
  const index = state.routes.findIndex(({ name }) => name === on)
  return moved || index !== (state.index ?? 0) ? { ...state, routes, index } : null
}

/// What the person did, from where the navigator is now: `nav` itself where it is as the model has it.
export function heard(nav: Nav, state: Routes): Nav {
  const tab = state.routes[state.index ?? 0]
  if (nav.at === null || !tab || !isTab(tab.name)) return nav
  const place = PLACE_OF[tab.name]
  if (place !== nav.spaces[nav.at].place) return tapTab(nav, place)
  // With one column what is open was over the list, and the system has closed it.
  return nav.columns === 1 && wanted(nav, place) && tab.state && openedAt(tab.state.routes) < 0 ? back(nav) ?? nav : nav
}

