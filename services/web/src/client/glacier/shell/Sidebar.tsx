/// The sidebar (ov-1751 §2): the workspace switcher, Search, the four
/// screens, the Agents list, and the runner and Settings at the foot. At
/// 1280 px and up it is 232 px wide; from 1100 to 1279 (and below) it folds
/// to a 72 px rail of icons, agent glyphs and the Needs you count.
///
/// It is one tab stop with the arrows inside it (ov-1751 §4): every control
/// in it is a stop of one rover, and the Agents list is one of them. The
/// list is virtualized and reads the shared store through selectors, so a
/// board of any size, or an agent changing, costs the sidebar one row.

import { memo, useCallback, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import { Button, IconButton, SidebarItem, Tooltip } from '../../ui'
import { Icon, Linking, StatusGlyph } from '../../ui/states'
import { VirtualList } from '../components/list/VirtualList'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { State } from '@farcooler/glacier-core/store/store'
import type { Route, Screen } from '../route/route'
import { agentIds, agentOf, agentOfTicket, glyphOf, launchOf, needCount } from '@farcooler/glacier-core/select/agents'
import { sameItems, useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { SCREEN_ORDER } from './commands'
import { chord, GO_KEYS } from './keys'
import type { SidebarMode } from '@farcooler/glacier-core/select/layout'
import type { ShellWords } from './words'

/// An agent's row is a sidebar item's height: --row-h, or --touch-h under a finger (shell.css).
export const AGENT_ROW_HEIGHT = 28
export const AGENT_ROW_HEIGHT_TOUCH = 44

const COARSE = '(pointer: coarse)'
const watchPointer = (changed: () => void): (() => void) => {
  const query = matchMedia(COARSE)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}
const coarsePointer = (): boolean => matchMedia(COARSE).matches

const ICONS = Object.freeze({ needs: 'inbox', board: 'kanban', plan: 'route', landings: 'git-merge', home: 'house' } as const)

export interface SidebarProps {
  words: ShellWords
  mode: Exclude<SidebarMode, 'none'>
  route: Route
  /// A screen's own address, for a new tab.
  href(screen: Screen): string
  /// The screen showing: `route.screen`, as the window shows it. Null on a
  /// first run, when the orchestrator has the panel and nothing is current.
  screen: Screen | null
  /// The terminal the page shows, when it shows one: its row is lit (ov-1778).
  terminal?: string | null
  /// The workspace's lost terminals, offered on one line under Agents.
  lost?: number
  /// A first run says no count: nothing has happened yet.
  firstRun: boolean
  workspace: string
  /// The workspace's id: its Agents list lists only its own rows.
  here?: string
  runner: { label: string; detail: string; busy?: string }
  mac: boolean
  /// This is the sidebar F6 reaches (the sheet's, while one is open).
  region: boolean
  /// The desktop window draws the traffic lights over the top strip.
  lights: boolean
  onGo(screen: Screen): void
  onSearch(): void
  onSwitch(): void
  onSettings(): void
  onRunner?(): void
  onLost?(): void
  onToggle(): void
  onOpenAgent(agent: Entity<'agent'>): void
}

export function Sidebar(props: SidebarProps): ReactNode {
  const { words, mode, route, mac } = props
  const rail = mode === 'rail'
  const rowHeight = useSyncExternalStore(watchPointer, coarsePointer) ? AGENT_ROW_HEIGHT_TOUCH : AGENT_ROW_HEIGHT
  const { actions, store } = useGlacier()
  const needs = useSelector(needCount)
  const ids = useSelector(useCallback((state: State) => agentIds(state, props.here), [props.here]), sameItems)
  const ticketAgent = useSelector(useCallback(agentOfTicket(route.ticket, route.agent), [route.ticket, route.agent]))
  // The last restart the runner refused, said under the list: a row has no room for the sentence.
  const refused = useSelector(state => ids.map(id => state.ui.launches[id]?.failed).find(Boolean) ?? null)
  const list = 'sidebar:agents'
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const root = useRef<HTMLElement>(null)
  const listbox = useRef<HTMLDivElement | null>(null)
  /// Which stop holds the tab stop: the one focused last.
  const [stop, setStop] = useState('screen:' + (props.screen ?? 'board'))
  const stops = (): HTMLElement[] => [...root.current!.querySelectorAll<HTMLElement>('[data-stop], .g-sb-list .v-list')]
  const move = (from: HTMLElement, step: -1 | 1): void => {
    const all = stops()
    const next = all[all.indexOf(from) + step]
    if (!next) return
    next.focus()
    // Entering the list lands on its first row, not past it.
    if (next === listbox.current && activeKey === null && ids.length) actions.activate(list, ids[step === 1 ? 0 : ids.length - 1])
  }
  const arrows = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-stop]')
    if (!target || target === listbox.current) return
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    move(target, step)
  }
  const stopProps = (id: string) => ({ 'data-stop': id, tabIndex: stop === id ? 0 : -1, onFocus: () => setStop(id) })
  const link = (screen: Screen, event: MouseEvent): void => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    props.onGo(screen)
  }
  const item = (screen: Screen, count?: number): ReactNode => {
    const keys = Object.keys(GO_KEYS).find(k => GO_KEYS[k] === screen)
    const label = words.screens[screen]
    return (
      <div className="g-sb-slot" key={screen}>
        <Tooltip name={label} keys={keys ? ['G', keys.toUpperCase()].join(' ') : undefined}>
          <SidebarItem
            {...stopProps('screen:' + screen)}
            icon={ICONS[screen]}
            label={label}
            count={count || undefined}
            collapsed={rail}
            titled={false}
            current={props.screen === screen && !ticketAgent && !route.ticket}
            href={props.href(screen)}
            onClick={(event: MouseEvent) => link(screen, event)}
          />
        </Tooltip>
        {rail && !!count && <span className="g-rail-count" title={words.count(count)}>{count}</span>}
      </div>
    )
  }
  const keyOf = useCallback((i: number) => ids[i], [ids])
  const row = useCallback((i: number, active: boolean) => (
    <AgentRow id={ids[i]} active={active} rail={rail} current={ids[i] === ticketAgent || (!!props.terminal && ids[i] === props.terminal)} onOpen={props.onOpenAgent} />
  ), [ids, rail, ticketAgent, props.terminal, props.onOpenAgent])
  const lost = props.lost ?? 0
  return (
    <nav ref={root} className="g-sidebar" data-region={props.region ? 'sidebar' : undefined} data-mode={mode} aria-label={words.sidebar} onKeyDown={arrows}>
      <div className="g-sb-top" data-drag data-lights={props.lights || undefined}>
        {!(rail && props.lights) && (
          <Tooltip name={rail ? words.showSidebar : words.hideSidebar} keys={chord(mac, '\\')}>
            <IconButton {...stopProps('toggle')} icon="panel-left" label={rail ? words.showSidebar : words.hideSidebar} onClick={props.onToggle} />
          </Tooltip>
        )}
      </div>
      {!rail && (
        <button type="button" {...stopProps('switch')} className="g-switch" data-ui="switch" data-nodrag title={`${words.switchWorkspace} (${chord(mac, 'o')})`} onClick={props.onSwitch}>
          <span className="g-switch-name">{props.workspace}</span>
          <Icon of="chevrons-up-down" />
        </button>
      )}
      <div className="g-sb-group" role="group">
        <Tooltip name={words.search} keys={chord(mac, 'k')}>
          <SidebarItem {...stopProps('search')} icon="search" label={words.search} collapsed={rail} titled={false} onClick={props.onSearch} />
        </Tooltip>
        {SCREEN_ORDER.map(screen => item(screen, screen === 'needs' && !props.firstRun ? needs : undefined))}
      </div>
      <div className="g-sb-agents">
        <h2 className="g-sb-heading"><span>{words.agents}</span></h2>
        <div className="g-sb-list">
          <VirtualList
            label={words.agents}
            idPrefix="g-agent"
            count={ids.length}
            keyOf={keyOf}
            row={row}
            rowHeight={rowHeight}
            activeKey={activeKey}
            onActive={key => actions.activate(list, key)}
            onOpen={index => {
              const agent = store.read().server.agent.byId.get(ids[index])
              if (agent) props.onOpenAgent(agent)
            }}
            tabIndex={stop === 'agents' ? 0 : -1}
            listRef={listbox}
            onFocus={() => setStop('agents')}
            onEdge={step => move(listbox.current!, step)}
          />
        </div>
        {refused && <p className="g-sb-refused" role="alert">{refused}</p>}
        {lost > 0 && props.onLost && (
          <Tooltip name={words.lost(lost)}>
            <SidebarItem {...stopProps('lost')} icon="square-terminal" label={words.lost(lost)} collapsed={rail} titled={false} onClick={props.onLost} />
          </Tooltip>
        )}
      </div>
      <div className="g-sb-foot">
        <Tooltip name={props.runner.detail}>
          <SidebarItem {...stopProps('runner')} icon="server" label={props.runner.label} collapsed={rail} titled={false} onClick={props.onRunner ?? props.onSettings} />
        </Tooltip>
        <Linking words={props.runner.busy} />
        <Tooltip name={words.settings} keys={chord(mac, ',')}>
          <IconButton {...stopProps('settings')} icon="settings-2" label={words.settings} onClick={props.onSettings} />
        </Tooltip>
      </div>
    </nav>
  )
}

/// One agent: its status glyph and the core's words for it; in the rail,
/// the glyph alone, with the words as its tooltip. It selects its own
/// entity, so an agent changing renders one row.
export const AgentRow = memo(function AgentRow(props: {
  id: string; active: boolean; rail: boolean; current: boolean; onOpen(agent: Entity<'agent'>): void
}): ReactNode {
  const select = useCallback(agentOf(props.id), [props.id])
  const agent = useSelector(select)
  const glyph = useSelector(useCallback(glyphOf(props.id), [props.id]))
  const launch = useSelector(useCallback(launchOf(props.id), [props.id]))
  const { actions } = useGlacier()
  if (!agent || !glyph) return null
  const stopped = agent.stopped
  const restart = stopped?.restart
  return (
    <div className="ui-sidebar-item g-agent" data-ui="sidebar-item" data-terminal={agent.terminal}
      data-kind={agent.orchestrator ? 'orchestrator' : agent.shell ? 'shell' : 'agent'} data-active={props.active || undefined} data-collapsed={props.rail || undefined}
      aria-current={props.current ? 'page' : undefined} data-stopped={stopped ? true : undefined}
      title={stopped ? `${agent.label} · ${stopped.state}` : agent.detail ?? agent.label} onClick={() => props.onOpen(agent)}>
      {agent.shell ? <Icon of="square-terminal" /> : agent.orchestrator ? <Icon of="message-square" />
        : <StatusGlyph status={glyph} progress={agent.progress} />}
      {!props.rail && <span className="ui-sidebar-label">{agent.label}</span>}
      {!props.rail && stopped && <span className="g-agent-state">{stopped.state}</span>}
      {!props.rail && restart && !agent.orchestrator && (
        <Button variant="ghost" className="g-agent-restart" tabIndex={-1} aria-label={restart.name} title={restart.refused ?? restart.name}
          disabled={!!restart.refused} loading={launch?.sending} onClick={(event: MouseEvent) => {
            event.stopPropagation()
            void actions.restart(agent.terminal)
          }}>{restart.label}</Button>
      )}
    </div>
  )
})
