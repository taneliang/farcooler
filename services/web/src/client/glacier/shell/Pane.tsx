/// What the orchestrator pane's box holds, in its four modes (ov-1751 §2,
/// §4): beside the page or over it, a head and the thread; folded, the rail's
/// icon and one glyph for its most urgent state; with the whole panel (first
/// run, a phone), the thread alone. The box itself, and where it goes, is the
/// shared Frame's (ov-2025). What is inside is the pane's own (ov-1743).

import type { ReactNode } from 'react'

import { IconButton, Tooltip } from '../../ui'
import { StatusGlyph } from '../../ui/states'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { chord } from './keys'
import type { ShellWords } from './words'

export function PaneRail(props: {
  words: ShellWords
  mac: boolean
  /// The sheet is open.
  open: boolean
  /// The orchestrator's row while it has something to say.
  urgent: Entity<'agent'> | null
  onOpen(): void
}): ReactNode {
  const { words, urgent } = props
  return (
    <div className="g-pane-rail" data-drag>
      <Tooltip name={words.openPane} keys={chord(props.mac, 'j')}>
        <IconButton icon="message-square" label={words.openPane} aria-expanded={props.open} onClick={props.onOpen} data-nodrag />
      </Tooltip>
      {urgent && <span className="g-pane-urgent" title={urgent.detail ?? urgent.label}><StatusGlyph status={urgent.glyph} /></span>}
    </div>
  )
}

export function Pane(props: {
  words: ShellWords
  mode: PaneMode
  mac: boolean
  /// It can be docked beside the page (not while a terminal has the width).
  canDock: boolean
  /// The pane's thread and composer.
  children: ReactNode
  onFold(): void
  onCloseSheet(): void
  onDock(): void
}): ReactNode {
  const { words, mode, mac } = props
  const sheet = mode === 'overlay'
  return (
    <>
      {mode !== 'takeover' && (
        <header className="g-head g-pane-head" data-drag>
          <h2>{words.orchestrator}</h2>
          {sheet && props.canDock && (
            <Tooltip name={words.dockPane}>
              <IconButton icon="panel-right" label={words.dockPane} onClick={props.onDock} data-nodrag />
            </Tooltip>
          )}
          <Tooltip name={sheet ? words.closePane : words.foldPane} keys={sheet ? 'Esc' : chord(mac, 'j', true)}>
            <IconButton icon={sheet ? 'x' : 'panel-right'} label={sheet ? words.closePane : words.foldPane}
              onClick={sheet ? props.onCloseSheet : props.onFold} data-nodrag />
          </Tooltip>
        </header>
      )}
      <div className="g-pane-body">{props.children}</div>
    </>
  )
}
