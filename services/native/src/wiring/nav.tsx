/// The app's own navigation, and what is in it.

import type { ComponentProps, ReactNode } from 'react'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { AppNav } from '../screens/AppNav'
import type { Wired } from './stack'
import { TABS, tabsFor, tabTitles } from './tab-names'
import type { TabWords } from './tabs'

/// Ours: an Android tablet's rail and an open foldable's bar, for which there is no system part, and the web export's bar. Elsewhere the system's own
/// bar is in the page (tabs.tsx).
export const navOf = ({ loaded: { words }, frame: { layout, dock }, place: { tab, press } }: Pick<Wired, 'frame' | 'place'> & { loaded: { words: TabWords } }, onLeave: () => void): ReactNode => {
  const titles = tabTitles(words)
  return <Nav nav={layout.nav} label={words.tabBar} current={tab && TABS[tab].nav} onGo={id => { onLeave(); press(id) }}
    items={tabsFor(dock !== null, true).map(each => ({ id: TABS[each].nav, icon: TABS[each].icon, label: titles[each] }))} />
}

/// The navigation, with how many things wait on the person beside Needs you, as on the web.
function Nav(props: ComponentProps<typeof AppNav>): ReactNode {
  const count = useSelector(needCount)
  return <AppNav {...props} items={props.items.map(item => item.id === 'Needs' ? { ...item, count } : item)} />
}
