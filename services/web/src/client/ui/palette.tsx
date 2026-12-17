/// The command palette (ov-1741). It takes the core's command list as it is
/// (workspace-layout.ts's actions: id, label, key, enabled) and teaches the
/// keys. What opens it, and the keys that do, belong to the shell.

import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useEffect, useId, useState, type KeyboardEvent } from 'react'

import { Icon, Spinner, StatusGlyph, type IconName, type Status } from './states'

export type PaletteCommand = {
  id: string
  label: string
  key: string | null
  enabled: boolean
  /// The heading it sits under; commands keep the order given.
  group?: string
  icon?: IconName
  status?: Status
  /// An id shown before the label, as a row on the Board has it.
  lead?: string
}

/// The commands whose words hold every letter of `query`, in order.
export function matching(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const wanted = [...query.toLowerCase().replace(/\s+/g, '')]
  return commands.filter(command => {
    let from = 0
    const words = command.label.toLowerCase()
    return wanted.every(letter => (from = words.indexOf(letter, from) + 1) > 0)
  })
}

/// What `query` shows of `matched` (the commands it matches): where a host
/// adds what it finds for itself, such as tickets.
export type Arrange = (query: string, matched: PaletteCommand[]) => PaletteCommand[]

function PaletteBody({ commands, loading, onRun, arrange }: { commands: PaletteCommand[]; loading: boolean; onRun: (id: string) => void; arrange?: Arrange }) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useId()
  const matched = matching(commands, query)
  const shown = arrange ? arrange(query, matched) : matched
  const live = shown.filter(command => command.enabled)
  const active = live[Math.min(at, live.length - 1)]
  const optionId = (command: PaletteCommand) => `${list}-${command.id}`
  useEffect(() => {
    if (active) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' })
  }, [active?.id])
  const keys = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step && live.length) {
      event.preventDefault()
      setAt((live.indexOf(active!) + step + live.length) % live.length)
    } else if (event.key === 'Enter' && active && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onRun(active.id)
    }
  }
  return <>
    <div className="ui-palette-search">
      <Icon of="search" />
      <input className="ui-palette-input" data-ui="input" role="combobox" aria-expanded="true" aria-controls={list}
        aria-activedescendant={active ? optionId(active) : undefined} aria-label="Search commands" placeholder="Search"
        autoComplete="off" spellCheck={false} value={query}
        onChange={event => { setQuery(event.target.value); setAt(0) }} onKeyDown={keys} />
      {loading && <Spinner />}
    </div>
    {/* A listbox holds options: with none to show it is a plain box, and says so (ov-1919). */}
    <div className="ui-palette-list" id={list} role={shown.length || loading ? 'listbox' : undefined} aria-label="Commands" aria-busy={loading || undefined}>
      {shown.map((command, i) => <div key={command.id} role="presentation">
        {command.group && command.group !== shown[i - 1]?.group && <p className="ui-palette-group" role="presentation">{command.group}</p>}
        <div className="ui-palette-item" id={optionId(command)} role="option" aria-selected={command === active}
          aria-disabled={!command.enabled || undefined} onClick={() => { if (command.enabled) onRun(command.id) }}>
          {command.status ? <StatusGlyph status={command.status} /> : command.icon && <Icon of={command.icon} />}
          {command.lead && <span className="ui-row-id">{command.lead}</span>}
          <span className="ui-palette-label">{command.label}</span>
          {command.key && <span className="ui-keys">{command.key}</span>}
        </div>
      </div>)}
      {!shown.length && <p className="ui-palette-none" role={loading ? undefined : 'status'}>{loading ? 'Loading…' : 'No command matches'}</p>}
    </div>
  </>
}

export function CommandPalette({ open, onClose, commands, onRun, loading = false, focusAfter, arrange }: {
  open: boolean; onClose: () => void; commands: PaletteCommand[]; onRun: (id: string) => void; loading?: boolean
  /// Where the focus goes as it closes; null is back to the opener.
  focusAfter?: () => HTMLElement | null
  arrange?: Arrange
}) {
  return <BaseDialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="ui-scrim" />
      <BaseDialog.Popup className="ui-palette" aria-label="Command palette" finalFocus={focusAfter && (() => focusAfter() ?? true)}>
        <PaletteBody commands={commands} loading={loading} onRun={onRun} arrange={arrange} />
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  </BaseDialog.Root>
}
