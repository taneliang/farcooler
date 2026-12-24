/// The app's own navigation, and what is in it.

import type { ComponentProps, ReactNode } from 'react'

import { needCount } from '@farcooler/glacier-core/select/agents'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { AppNav } from '../screens/AppNav'
import type { Wired } from './stack'

export const navOf = ({ loaded: { words }, frame: { layout, dock }, place: { page, whole, go } }: Wired, onLeave: () => void): ReactNode => (
  <Nav nav={layout.nav} label={words.tabBar} current={whole ? 'orchestrator' : page ?? null} onGo={id => { onLeave(); go(id) }} items={[
    ...(dock === null ? [{ id: 'orchestrator', icon: 'home' as const, label: words.screens.home }] : []),
    { id: 'Needs', icon: 'needs', label: words.screens.needs }, { id: 'Board', icon: 'board', label: words.screens.board },
    { id: 'Landings', icon: 'landings', label: words.screens.landings }, { id: 'Home', icon: 'more', label: words.more },
  ]} />
)

/// The navigation, with how many things wait on the person beside Needs you, as on the web.
function Nav(props: ComponentProps<typeof AppNav>): ReactNode {
  const count = useSelector(needCount)
  return <AppNav {...props} items={props.items.map(item => item.id === 'Needs' ? { ...item, count } : item)} />
}
