/// The keyboard (ov-2262): says which key commands there are now to the system (modules/fc-device/ios/Keys.swift, which
/// puts them in the menu bar and in the iPad's ⌘ list), does the one pressed (key-actions.ts), and draws the palette.
/// Only iOS has the part: elsewhere nothing here is drawn.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { agentIds } from '@farcooler/glacier-core/select/agents'
import { useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { appKeys, keyLabel, paletteMatch, type AppState } from '@farcooler/glacier-core/select/keys'
import { closeOpen, openIn, type Place } from '@farcooler/glacier-core/select/navigation'
import type { State } from '@farcooler/glacier-core/store/store'
import { FcDevice } from '../../modules/fc-device'
import { labelOf } from '../runner/link'
import { keysHere } from '../screens/keys-here'
import { Palette, type PaletteEntry } from '../screens/palette'
import { PaletteHere } from '../screens/palette-slot'
import { testSetup } from '../test-setup'
import { showBeside } from './beside'
import { act, CHAT_BOX, keyState, leave, type KeyApp } from './key-actions'
import { upByKey } from './place'
import type { Wired } from './stack'
import { SHEET, tabOf } from './tab-names'

/// Long enough for what was asked for to be on show, which a key then goes to.
const SHOWN_MS = 350
/// The commands the palette doesn't list: itself, and what only moves about a list or a box.
const UNLISTED = new Set(['palette', 'up', 'down', 'open', 'close', 'send'])
const TICKETS = 30

export function Keys({ app }: { app: Wired }): ReactNode {
  return FcDevice.setKeys ? <Commands app={app} /> : null
}

function Commands({ app }: { app: Wired }): ReactNode {
  const { loaded: { words }, connection: { source }, workspace, frame: { columns, beside, fits }, place } = app
  const here = useSyncExternalStore(keysHere.subscribe, keysHere.read, keysHere.read)
  const [palette, setPalette] = useState<{ mode: 'all' | 'workspaces'; query: string; chosen: number } | null>(null)
  // The stand-in has no workspaces, so the Mac's test run names some (ov-2306). Null in every other build.
  const spaces = useSyncExternalStore(source?.onStatus ?? none, () => source?.workspaces ?? testSetup?.spaces ?? null)
  const workspaces = useMemo(() => (spaces ?? []).map(each => ({ id: each.id, label: labelOf(each) })), [spaces])
  // A sheet is a route of the navigator's, which the app's model knows nothing of.
  const sheet = useSyncExternalStore(
    useCallback((changed: () => void) => place.container.addListener('state', changed), [place.container]),
    () => {
      if (!place.container.isReady()) return false
      const stack = place.container.getRootState()?.routes.find(({ name }) => name === tabOf(place.place))?.state
      return stack?.routes.at(stack.index ?? -1)?.name === SHEET
    },
  )
  const state: AppState = {
    palette: palette !== null, workspaces, workspace, onMac: !!FcDevice.onMac, beside: fits ? beside !== null : null,
    ...keyState({ here, chat: place.chat, over: place.over, sheet, open: closeOpen(place.nav) !== null, up: ![null, place.nav].includes(upByKey(place.nav)) }),
  }
  const screens = words.screens
  const keys = JSON.stringify(appKeys(state, screens))
  useEffect(() => FcDevice.setKeys!(keys), [keys])

  const commands: PaletteEntry[] = appKeys({ ...state, palette: false, box: false }, screens)
    .filter(key => key.enabled && !UNLISTED.has(key.id) && !key.id.startsWith('workspace:'))
    .map(key => ({ id: key.id, label: key.title, keys: keyLabel(key) }))
  const others: PaletteEntry[] = workspaces.flatMap((each, i) => each.id === workspace ? []
    : [{ id: `workspace:${each.id}`, label: each.label, keys: i < 9 ? keyLabel({ input: String(i + 1), mods: ['cmd'] }) : undefined }])

  const entries = useRef<readonly PaletteEntry[]>([])
  const run = (id: string): void => {
    setPalette(null)
    if (id.startsWith('ticket:') || id.startsWith('agent:')) leave(keyApp(false))
    if (id.startsWith('ticket:')) return place.link({ kind: 'ticket', id: id.slice('ticket:'.length) })
    if (id.startsWith('agent:')) {
      const [ticket, terminal] = id.slice('agent:'.length).split(' ')
      return place.link({ kind: 'ticket', id: ticket }, { part: 'terminal', agent: terminal })
    }
    act(id, keyApp(false))
  }
  const keyApp = (open: boolean): KeyApp => ({
    here: keysHere.read(), chat: place.chat, over: place.over, beside: fits ? beside !== null : null, place: place.place, columns, sheet,
    opened: place.open && 'id' in place.open.item ? place.open.item.id : null,
    openIn: to => !!openIn(place.nav, to as Place),
    workspaces: workspaces.map(each => each.id), workspace,
    palette: {
      open,
      show: mode => setPalette({ mode, query: '', chosen: 0 }),
      close: () => setPalette(null),
      step: by => setPalette(was => was && { ...was, chosen: Math.max(0, Math.min(entries.current.length - 1, was.chosen + by)) }),
      run: () => { const entry = entries.current[palette?.chosen ?? 0]; if (entry) run(entry.id) },
    },
    work: () => place.work(), down: place.down, toChat: place.toChat, used: place.used, showBeside: on => showBeside(app, on), back: place.backByKey, close: place.close, tab: place.tab,
    page: kind => place.link({ kind }),
    closeSheet: () => place.container.goBack(),
    closeTops: () => keysHere.closeTops(),
    show: id => { testSetup?.shown(id); source?.show(id) },
    focusChat: () => { setTimeout(() => keysHere.boxes.get(CHAT_BOX)?.focus(), SHOWN_MS) },
    focusSearch: () => { setTimeout(() => keysHere.search?.focus(), SHOWN_MS) },
  })

  /// The newest of what a press reads: the system says which key, in its own time.
  const press = useRef<(id: string) => void>(() => {})
  press.current = id => { testSetup?.note('key: pressed', { id }); act(id, keyApp(palette !== null)) }
  useEffect(() => {
    const heard = FcDevice.addListener?.('onKey', ({ id }) => press.current(id))
    return () => heard?.remove()
  }, [])

  const shown = (list: readonly PaletteEntry[]): ReactNode => {
    entries.current = list
    return <Palette entries={list} query={palette!.query} chosen={palette!.chosen} onRun={run} onClose={() => setPalette(null)}
      onQuery={query => setPalette(was => was && { ...was, query, chosen: 0 })} />
  }
  // Drawn over a sheet or a picture where one is up (screens/palette-slot.tsx).
  return <PaletteHere palette={!palette ? null
    : palette.mode === 'workspaces' ? shown(paletteMatch(others, palette.query))
    : <Everything workspace={workspace} commands={[...commands, ...others]} query={palette.query} shown={shown} />} />
}

const none = (): (() => void) => () => {}

/// The commands, and what the runner has: its agents, and once something is typed the workspace's tickets.
function Everything({ workspace, commands, query, shown }: {
  workspace: string; commands: readonly PaletteEntry[]; query: string; shown(list: readonly PaletteEntry[]): ReactNode
}): ReactNode {
  useTopic({ kind: 'agents', workspace })
  useTopic({ kind: 'search', workspace })
  const ids = useSelector(useMemo(() => (state: State) => agentIds(state, workspace).join(' '), [workspace]))
  const byId = useSelector(state => state.server.agent.byId)
  const found = useSelector(state => state.server.found.byId)
  const agents = ids.split(' ').flatMap(id => {
    const agent = byId.get(id)
    return agent?.ticket && !agent.orchestrator ? [{ id: `agent:${agent.ticket} ${agent.terminal}`, label: agent.label }] : []
  })
  const tickets = !query.trim() ? [] : paletteMatch(
    [...found.values()].filter(ticket => !ticket.workspace || ticket.workspace === workspace).map(ticket => ({ id: `ticket:${ticket.id}`, label: `${ticket.key} ${ticket.title}` })),
    query,
  ).slice(0, TICKETS)
  return shown([...paletteMatch([...commands, ...agents], query), ...tickets])
}
