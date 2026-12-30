/// The app's own navigation: an Android tablet's rail, for which there is no system part, and the web export's bar.
/// Elsewhere the system's own bar is in the page (tabs.tsx).

import type { ReactNode } from 'react'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import type { Layout } from '@farcooler/glacier-core/select/layout'
import type { Place } from '@farcooler/glacier-core/select/navigation'
import { AppNav } from '../screens/AppNav'
import { useCount } from './strip'
import { PLACE_OF, ROOTS, TAB_IDS, tabOf, tabTitle } from './tab-names'
import type { TabWords } from './tabs'

/// With how many things wait on the person here beside Needs you.
export function Nav({ nav, words, workspace, place, onGo }: { nav: Layout['nav']; words: TabWords; workspace: string; place: Place; onGo(place: Place): void }): ReactNode {
  const count = useCount(workspace)
  return <AppNav nav={nav} label={words.tabBar} current={ROOTS[tabOf(place)]} onGo={id => onGo(PLACE_OF[TAB_IDS.find(tab => ROOTS[tab] === id)!])}
    items={TAB_IDS.map(tab => ({ id: ROOTS[tab], icon: PLACE_OF[tab], label: tabTitle(words, tab), ...(PLACE_OF[tab] === 'needs' && { count }) }))} />
}
