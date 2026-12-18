/// The orchestrator pane's frame in its four modes (ov-1751 §2, §4): docked
/// at 456 px beside the page; collapsed to a 48 px rail with the pane's icon
/// and one glyph for its most urgent state; overlaid as a sheet over the
/// page, with a dock button; and taking over the panel (first run, phone),
/// where it has no head and its thread keeps its measure. What is inside is
/// the pane's own (ov-1743): this draws the frame and the head.

import type { ReactNode } from 'react'

import { IconButton, Tooltip } from '../../ui'
import { StatusGlyph } from '../../ui/states'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { chord } from './keys'
import type { ShellWords } from './words'

export interface PaneProps {
  words: ShellWords
  mode: PaneMode
  mac: boolean
  /// There is room to dock it beside the page (not below 1100 px).
  canDock: boolean
  /// The orchestrator's row while it has something to say.
  urgent: Entity<'agent'> | null
  /// The pane's thread and composer.
  children: ReactNode
  onFold(): void
  onOpenSheet(): void
  onCloseSheet(): void
  onDock(): void
}

export function Pane(props: PaneProps): ReactNode {
  const { words, mode, mac } = props
  const rail = (
    <div className="g-pane-rail" data-drag>
      <Tooltip name={words.openPane} keys={chord(mac, 'j')}>
        <IconButton icon="message-square" label={words.openPane} aria-expanded={mode === 'overlay'} onClick={props.onOpenSheet} data-nodrag />
      </Tooltip>
      {props.urgent && <span className="g-pane-urgent" title={props.urgent.detail ?? props.urgent.label}>
        <StatusGlyph status={props.urgent.glyph} />
      </span>}
    </div>
  )
  if (mode === 'collapsed') return <aside className="g-pane" data-mode="collapsed" data-region="pane" aria-label={words.pane}>{rail}</aside>
  const head = mode === 'takeover' ? null : (
    <header className="g-head g-pane-head" data-drag>
      <h2>{words.orchestrator}</h2>
      {mode === 'overlay' && props.canDock && (
        <Tooltip name={words.dockPane}>
          <IconButton icon="panel-right" label={words.dockPane} onClick={props.onDock} data-nodrag />
        </Tooltip>
      )}
      <Tooltip name={mode === 'overlay' ? words.closePane : words.foldPane} keys={mode === 'overlay' ? 'Esc' : chord(mac, 'j', true)}>
        <IconButton icon={mode === 'overlay' ? 'x' : 'panel-right'} label={mode === 'overlay' ? words.closePane : words.foldPane}
          onClick={mode === 'overlay' ? props.onCloseSheet : props.onFold} data-nodrag />
      </Tooltip>
    </header>
  )
  return (
    <>
      {mode === 'overlay' && <aside className="g-pane" data-mode="collapsed" aria-label={words.pane}>{rail}</aside>}
      <aside className="g-pane" data-mode={mode} data-region="pane" aria-label={words.pane} data-sheet={mode === 'overlay' || undefined}>
        {head}
        <div className="g-pane-body">{props.children}</div>
      </aside>
    </>
  )
}
