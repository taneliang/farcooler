/// The phone's tab bar (ov-1751 §3, phone): Needs you, Board, the orchestrator as Home, Landings, and More
/// (ov-1931), a sheet with Plan, Agents, the runner and Settings. The tab you came from stays lit under an open
/// ticket; Plan lights More. The Needs you count is a badge on its icon.

import { useState, type MouseEvent, type ReactNode } from 'react'

import { Icon, Linking } from '../../ui/states'
import type { Screen } from '../route/route'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { needCount } from '@farcooler/glacier-core/select/agents'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { MoreSheet } from './MoreSheet'
import type { ShellWords } from './words'

export const PHONE_TABS: readonly Screen[] = Object.freeze(['needs', 'board', 'home', 'landings'] as const)

const ICONS = Object.freeze({ needs: 'inbox', board: 'kanban', home: 'message-square', landings: 'git-merge', plan: 'route' } as const)

export function TabBar(props: {
  words: ShellWords
  screen: Screen | null
  href(screen: Screen): string
  onGo(screen: Screen): void
  /// The connection is coming back and the page has no top bar to say it in: a ticket's (ov-1909).
  busy?: string
  workspace: string
  runner: { label: string; detail: string }
  onOpenAgent(agent: Entity<'agent'>): void
  onRunner(): void
  onSettings(): void
}): ReactNode {
  const needs = useSelector(needCount)
  const [more, setMore] = useState(false)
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
      <button type="button" className="g-tab" aria-haspopup="dialog" aria-expanded={more} aria-current={props.screen === 'plan' ? 'page' : undefined} onClick={() => setMore(true)}>
        <Icon of="ellipsis" />
        <span>{props.words.more}</span>
      </button>
      <MoreSheet words={props.words} open={more} onClose={() => setMore(false)} workspace={props.workspace} runner={props.runner}
        screen={props.screen} href={props.href} onGo={props.onGo} onOpenAgent={props.onOpenAgent} onRunner={props.onRunner} onSettings={props.onSettings} />
      <Linking words={props.busy} />
    </nav>
  )
}
