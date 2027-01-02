/// The four tabs (ov-2091), which are the lists of a workspace's Work (docs/app-navigation.md), and which of the app's
/// screens each starts at. The orchestrator is none of them: it is a chat over them all (ov-2243). A screen that isn't here
/// is reached from Home: Plan, the runner, Account and this device (ov-2095). No React Native here, so the links' and the
/// navigation's tests read it too.

import type { Place } from '@farcooler/glacier-core/select/navigation'
import type { TabName } from '../shared/icons'

/// The page each tab starts at.
export const ROOTS = { NeedsTab: 'Needs', BoardTab: 'Board', LandingsTab: 'Landings', HomeTab: 'Home' } as const
export type TabId = keyof typeof ROOTS
export const TAB_IDS = Object.keys(ROOTS) as TabId[]

/// Each tab's list, as the model has it, which names its icon too.
export const PLACE_OF = { NeedsTab: 'needs', BoardTab: 'board', LandingsTab: 'landings', HomeTab: 'home' } as const satisfies Record<TabId, Place & TabName>
export const tabOf = (place: Place): TabId => TAB_IDS.find(tab => PLACE_OF[tab] === place)!

/// The list whose page a tab starts at, by that page's name. Null for any other page.
export const placeOfRoot = (page: string): Place | null => { const tab = TAB_IDS.find(tab => ROOTS[tab] === page); return tab ? PLACE_OF[tab] : null }

/// A tab's name, on the bar and to VoiceOver and TalkBack: the core's words.
export const tabTitle = (words: { screens: Record<Place, string> }, tab: TabId): string => words.screens[PLACE_OF[tab]]

interface State { index?: number; routes: readonly { key?: string; name: string; state?: State; params?: object }[] }

/// What the chat's button says (ov-2269): how many things need the person while any does, else the list last open.
export const chatButtonWords = (needing: number, words: { screens: Record<Place, string> }, place: Place): string =>
  needing > 99 ? '99+ need you' : needing > 1 ? `${needing} need you` : needing === 1 ? '1 needs you' : words.screens[place]
/// Every such label, for the longest to size the button: it is as wide for one as for another.
export const chatButtonLabels = (words: { screens: Record<Place, string> }): string[] => ['99+ need you', ...TAB_IDS.map(tab => tabTitle(words, tab))]

/// The route a page's sheet is on, over it (screens/sheet.tsx). It is no page: where the app is, is the page under it.
export const SHEET = 'Sheet'
export const shownRoute = (state: State | undefined): State['routes'][number] | undefined =>
  state?.routes.slice(0, (state.index ?? state.routes.length - 1) + 1).filter(route => route.name !== SHEET).at(-1)

/// Where what was opened starts in a tab's stack: over the first page and any sheet of its. -1 with nothing open.
export const openedAt = (routes: readonly { name: string }[]): number => routes.findIndex(({ name }, i) => i > 0 && name !== SHEET)
