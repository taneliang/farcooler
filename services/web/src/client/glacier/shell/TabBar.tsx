/// The phone's tab bar (ov-1751 §3, phone): Needs you, Board, the
/// orchestrator as Home, Landings. Plan is reached from the palette and
/// G then P. The tab you came from stays lit under an open ticket.

import type { MouseEvent, ReactNode } from 'react'

import { Icon, Linking } from '../../ui/states'
import type { Screen } from '../route/route'
import { useSelector } from '../select/hooks'
import { needCount } from '../select/agents'
import type { ShellWords } from './words'

export const PHONE_TABS: readonly Screen[] = Object.freeze(['needs', 'board', 'home', 'landings'] as const)

const ICONS = Object.freeze({ needs: 'inbox', board: 'kanban', home: 'message-square', landings: 'git-merge', plan: 'route' } as const)

export function TabBar(props: {
  words: ShellWords
  screen: Screen
  href(screen: Screen): string
  onGo(screen: Screen): void
  /// The connection is coming back and the page has no top bar to say it in: a ticket's (ov-1909).
  busy?: string
}): ReactNode {
  const needs = useSelector(needCount)
  return (
    <nav className="g-tabbar" aria-label={props.words.tabBar} data-region="tabs">
      {PHONE_TABS.map(screen => (
        <a key={screen} href={props.href(screen)} className="g-tab" aria-current={props.screen === screen ? 'page' : undefined}
          onClick={(event: MouseEvent) => {
            if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            props.onGo(screen)
          }}>
          <Icon of={ICONS[screen]} />
          <span>{props.words.screens[screen]}</span>
          {screen === 'needs' && needs > 0 && <span className="g-tab-count" title={props.words.count(needs)}>{needs}</span>}
        </a>
      ))}
      <Linking words={props.busy} />
    </nav>
  )
}
