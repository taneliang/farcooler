/// The phone's fifth tab (ov-1931, ov-1918 P4): a bottom sheet holding what the four tabs don't reach, as the
/// sidebar has them: Plan, the Agents list, the runner and Settings (ov-1751 §3). Rows are the sidebar's own
/// (`SidebarItem`, `AgentRow`), at touch height.

import { Dialog } from '@base-ui/react/dialog'
import { useCallback, type MouseEvent, type ReactNode } from 'react'

import { IconButton, SidebarItem } from '../../ui'
import type { Entity } from '../protocol/messages'
import type { Screen } from '../route/route'
import { agentIds } from '../select/agents'
import { sameItems, useSelector } from '../select/hooks'
import type { State } from '../store/store'
import { AgentRow } from './Sidebar'
import type { ShellWords } from './words'

export function MoreSheet(props: {
  words: ShellWords
  open: boolean
  onClose(): void
  workspace: string
  runner: { label: string; detail: string }
  screen: Screen
  href(screen: Screen): string
  onGo(screen: Screen): void
  onOpenAgent(agent: Entity<'agent'>): void
  onRunner(): void
  onSettings(): void
}): ReactNode {
  const { words } = props
  const ids = useSelector(useCallback((state: State) => agentIds(state, props.workspace), [props.workspace]), sameItems)
  /// Close first, then act: the sheet's focus return must not undo where the action put it.
  const then = (act: () => void) => (): void => { props.onClose(); act() }
  return (
    <Dialog.Root open={props.open} onOpenChange={next => { if (!next) props.onClose() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="ui-scrim" />
        <Dialog.Popup className="g-more" data-ui="sheet">
          <header className="g-more-head">
            <Dialog.Title className="g-more-title">{words.more}</Dialog.Title>
            <Dialog.Close render={<IconButton icon="x" label={words.closePane} />} />
          </header>
          <div className="g-more-body">
            <SidebarItem icon="route" label={words.screens.plan} current={props.screen === 'plan'} href={props.href('plan')}
              onClick={(event: MouseEvent) => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                then(() => props.onGo('plan'))()
              }} />
            <h2 className="g-sb-heading">{words.agents}</h2>
            <div className="g-more-agents" role="group" aria-label={words.agents}>
              {ids.map(id => (
                <AgentRow key={id} id={id} active={false} rail={false} current={false}
                  onOpen={agent => then(() => props.onOpenAgent(agent))()} />
              ))}
            </div>
            <SidebarItem icon="server" label={props.runner.label} onClick={then(props.onRunner)} />
            <SidebarItem icon="settings-2" label={words.settings} onClick={then(props.onSettings)} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
