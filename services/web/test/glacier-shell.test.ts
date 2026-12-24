// Glacier's frame as pure logic (ov-1742): the widths and the pane's four
// modes, the keyboard map, the palette reaching every screen, navigation
// without a reload, F6's regions, and what the frame remembers. The DOM side
// (focus, the Electron hooks, the screenshots) is test/browser/shell-part.mjs.

import { describe, expect, it } from 'vitest'

import { recall } from '../src/client/glacier/app'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { SCREENS, type Route } from '../src/client/glacier/route/route'
import { agentIds, agentOfTicket, needCount, orchestratorUrgent } from '@farcooler/glacier-core/select/agents'
import { boardRowHeight, DOCK_MIN, layoutOf, narrowPage, paneMode, rowHeight, sidebarMode } from '@farcooler/glacier-core/select/layout'
import { commandRoute, paletteCommands, SCREEN_ORDER } from '../src/client/glacier/shell/commands'
import { trafficPosition, TRAFFIC_RAIL, TRAFFIC_W } from '../src/client/glacier/shell/desktop'
import { nextRegion } from '../src/client/glacier/shell/focus'
import { chord, G_WINDOW_MS, Keymap, type Press } from '../src/client/glacier/shell/keys'
import { Navigator, type Win } from '../src/client/glacier/shell/navigator'
import type { ShellWords } from '../src/client/glacier/shell/words'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import type { Transport } from '@farcooler/glacier-core/protocol/transport'

const press = (key: string, extra: Partial<Press> = {}): Press => ({
  key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, timeStamp: 1000, ...extra,
})

/// A layout by its size; the devices are ov-1910 §2's.
const at = (width: number, height = 1000) => layoutOf(width, height)

describe('widths and the pane', () => {
  it('has five bands, and the same layout object for every size that draws the same', () => {
    expect([320, 559, 560, 759, 760, 1023, 1024, 1279, 1280, 2000].map(width => at(width).band).join('')).toBe('aabbccddee')
    expect(at(1300)).toBe(at(1700))
    expect(at(390, 844)).toBe(at(440, 956))
  })

  it('has tabs on a phone, a rail from 744, the full sidebar from 1280, and a rail where a phone lies on its side', () => {
    expect([390, 669, 743, 744, 1023, 1024, 1279, 1280].map(width => sidebarMode(at(width)))).toEqual(
      ['none', 'none', 'none', 'rail', 'rail', 'rail', 'rail', 'full'])
    expect(sidebarMode(at(1280), true)).toBe('rail')
    // The height rule: the Duo folded sideways, and an iPhone on its side. A narrow split keeps its tabs.
    expect(sidebarMode(at(594, 368))).toBe('rail')
    expect(sidebarMode(at(594, 480))).toBe('none')
    expect(sidebarMode(at(844, 390))).toBe('rail')
    expect(sidebarMode(at(385, 400))).toBe('none')
  })

  it('docks the orchestrator from 744 px, wider as the window is, and never under it', () => {
    for (const [width, height] of [[390, 844], [669, 867], [594, 368], [743, 1133]]) expect(at(width, height).dock).toBeNull()
    expect([744, 834, 951, 952, 1024, 1032, 1100, 1133, 1210, 1279, 1280, 1376].map(width => at(width).dock)).toEqual(
      [340, 340, 340, 360, 360, 360, 400, 400, 400, 400, 456, 456])
  })

  it('draws phone rows where the page is under 560 px: a phone, or beside the pane on a small tablet', () => {
    const rail = 72 + 8
    for (let width = DOCK_MIN; width < 1280; width++) expect(narrowPage(at(width), 'docked'), `${width}`).toBe(width - rail - at(width).dock! < 560)
    expect(narrowPage(at(834), 'collapsed')).toBe(false)
    expect(narrowPage(at(390), 'takeover')).toBe(true)
    expect([rowHeight(true, true), rowHeight(false, true), rowHeight(false, false)]).toEqual([48, 44, 36])
    // The Board's have room for two lines of a title.
    expect([boardRowHeight(true, true), boardRowHeight(false, true), boardRowHeight(false, false)]).toEqual([48, 44, 40])
  })

  const ui = { paneHome: null, sheet: false, paneHold: false } as const
  it('shows the pane docked wherever it fits, unless the person folded it', () => {
    for (const width of [744, 1024, 1280]) expect(paneMode(ui, at(width), false)).toBe('docked')
    expect(paneMode({ ...ui, paneHome: 'collapsed' }, at(1280), false)).toBe('collapsed')
  })

  it('a sheet overlays, first run and the phone take over, a held width folds the pane', () => {
    expect(paneMode({ ...ui, sheet: true, paneHome: 'collapsed' }, at(1280), false)).toBe('overlay')
    expect(paneMode(ui, at(1280), true)).toBe('takeover')
    expect(paneMode(ui, at(390), false)).toBe('takeover')
    expect(paneMode({ ...ui, paneHold: true }, at(1280), false)).toBe('collapsed')
    // Holding never overrides what is shown over the page.
    expect(paneMode({ ...ui, paneHold: true, sheet: true }, at(1280), false)).toBe('overlay')
  })

  it('⌘⇧J folds a docked pane and docks a folded one, and remembers which', () => {
    const store = new Store()
    const actions = new Actions(store, {} as Transport)
    actions.togglePane('docked')
    expect(store.read().ui.paneHome).toBe('collapsed')
    actions.togglePane('collapsed')
    expect(store.read().ui.paneHome).toBe('docked')
    actions.setSheet(true)
    actions.togglePane('overlay')
    expect(store.read().ui).toMatchObject({ paneHome: 'docked', sheet: false })
    actions.holdPane(true)
    expect(paneMode(store.read().ui, at(1280), false)).toBe('collapsed')
    expect(store.read().ui.paneHome).toBe('docked')
  })

  it('remembers the pane and the sidebar, and takes nothing it does not know', () => {
    const saved = JSON.stringify({ paneHome: 'collapsed', sidebarFolded: true })
    expect(recall({ getItem: () => saved, setItem() {} })).toEqual({ paneHome: 'collapsed', sidebarFolded: true })
    expect(recall({ getItem: () => '{"paneHome":"overlay","sidebarFolded":"yes"}', setItem() {} })).toEqual({})
    expect(recall({ getItem: () => 'not json', setItem() {} })).toEqual({})
    expect(recall({ getItem() { throw new Error('blocked') }, setItem() {} })).toEqual({})
    expect(recall(null)).toEqual({})
  })
})

describe('the keyboard map', () => {
  it('⌘ on a Mac, Ctrl elsewhere', () => {
    const mac = new Keymap(true)
    const other = new Keymap(false)
    expect(mac.handle(press('k', { metaKey: true }), 'page')).toEqual({ do: 'palette' })
    expect(mac.handle(press('k', { ctrlKey: true }), 'page')).toBeNull()
    expect(other.handle(press('k', { ctrlKey: true }), 'page')).toEqual({ do: 'palette' })
    expect(other.handle(press('k', { metaKey: true }), 'page')).toBeNull()
    expect(chord(true, 'k')).toBe('⌘K')
    expect(chord(false, 'j', true)).toBe('Ctrl+Shift+J')
  })

  it('every chord does its one thing', () => {
    const keys = new Keymap(true)
    const meta = (key: string, shiftKey = false) => keys.handle(press(key, { metaKey: true, shiftKey }), 'page')
    expect(meta('j')).toEqual({ do: 'composer' })
    expect(meta('J', true)).toEqual({ do: 'pane' })
    expect(meta('o')).toEqual({ do: 'workspace' })
    expect(meta('\\')).toEqual({ do: 'sidebar' })
    expect(meta('[')).toEqual({ do: 'back' })
    expect(meta(',')).toEqual({ do: 'settings' })
    expect(meta('x')).toBeNull()
    expect(meta('k', true)).toBeNull()
  })

  it('F6 and ⇧F6 cycle the regions, from anywhere', () => {
    const keys = new Keymap(true)
    for (const context of ['page', 'field', 'terminal'] as const) {
      expect(keys.handle(press('F6'), context)).toEqual({ do: 'region', step: 1 })
      expect(keys.handle(press('F6', { shiftKey: true }), context)).toEqual({ do: 'region', step: -1 })
    }
  })

  it('G then I, B, P or L goes to that screen, within a second and a half', () => {
    const keys = new Keymap(true)
    const go = (second: string, at = 1000) => {
      expect(keys.handle(press('g', { timeStamp: 1000 }), 'page')).toEqual({ do: 'armed' })
      return keys.handle(press(second, { timeStamp: at }), 'page')
    }
    expect(go('i')).toEqual({ do: 'go', screen: 'needs' })
    expect(go('b')).toEqual({ do: 'go', screen: 'board' })
    expect(go('p')).toEqual({ do: 'go', screen: 'plan' })
    expect(go('l')).toEqual({ do: 'go', screen: 'landings' })
    expect(go('i', 1000 + G_WINDOW_MS)).toEqual({ do: 'go', screen: 'needs' })
    expect(go('i', 1000 + G_WINDOW_MS + 1)).toBeNull()
    expect(go('x')).toBeNull()
    // The old Needs-you key, G then N, is gone (ov-1751 §4).
    expect(go('n')).toBeNull()
    // A second G does not stay armed.
    keys.handle(press('g'), 'page')
    keys.handle(press('x'), 'page')
    expect(keys.handle(press('i', { timeStamp: 1100 }), 'page')).toBeNull()
  })

  it('bare keys are for the page: a text field and a terminal keep them', () => {
    const keys = new Keymap(true)
    for (const context of ['field', 'terminal'] as const) {
      expect(keys.handle(press('g'), context)).toBeNull()
      expect(keys.handle(press('?', { shiftKey: true }), context)).toBeNull()
    }
    expect(keys.handle(press('?', { shiftKey: true }), 'page')).toEqual({ do: 'help' })
    // Holding G down does not arm it over and over.
    expect(keys.handle(press('g', { repeat: true, timeStamp: 5000 }), 'page')).toBeNull()
    // A key being composed (an IME) is nobody's shortcut.
    expect(keys.handle(press('k', { metaKey: true, isComposing: true }), 'page')).toBeNull()
  })

  it('a field keeps its text but ⌘ chords still work; a terminal off a Mac keeps Ctrl', () => {
    const mac = new Keymap(true)
    const other = new Keymap(false)
    expect(mac.handle(press('k', { metaKey: true }), 'field')).toEqual({ do: 'palette' })
    expect(mac.handle(press('k', { metaKey: true }), 'terminal')).toEqual({ do: 'palette' })
    expect(other.handle(press('k', { ctrlKey: true }), 'field')).toEqual({ do: 'palette' })
    expect(other.handle(press('k', { ctrlKey: true }), 'terminal')).toBeNull()
    expect(other.handle(press('o', { ctrlKey: true }), 'terminal')).toBeNull()
    // The Alt+Shift layer is the way in from a terminal.
    expect(other.handle(press('K', { altKey: true, shiftKey: true }), 'terminal')).toEqual({ do: 'palette' })
    expect(other.handle(press('O', { altKey: true, shiftKey: true }), 'terminal')).toEqual({ do: 'composer' })
  })
})

describe('regions', () => {
  it('F6 goes sidebar, page, pane and round, over what is drawn', () => {
    const all = ['sidebar', 'page', 'pane'] as const
    expect(nextRegion('sidebar', 1, all)).toBe('page')
    expect(nextRegion('pane', 1, all)).toBe('sidebar')
    expect(nextRegion('sidebar', -1, all)).toBe('pane')
    expect(nextRegion('page', 1, ['page', 'pane'])).toBe('pane')
    expect(nextRegion('sidebar', 1, ['page', 'pane'])).toBe('page')
    expect(nextRegion(null, 1, all)).toBe('sidebar')
    expect(nextRegion(null, -1, all)).toBe('pane')
    expect(nextRegion('page', 1, [])).toBeNull()
  })
})

const words: ShellWords = {
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator pane', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the pane', openPane: 'Open the pane', dockPane: 'Dock the pane', closePane: 'Close the pane',
  hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace', back: 'Back', tabBar: 'Sections', more: 'More',
  palette: { go: 'Go to', tickets: 'Tickets', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator', tools: 'Workspace' },
  help: { title: 'Keyboard map', close: 'Done', rebind: 'Change Shortcuts…' },
  keys: { palette: 'Palette', composer: 'Composer', pane: 'Pane', sidebar: 'Sidebar', workspace: 'Workspace', back: 'Back', settings: 'Settings', help: 'Help', region: 'Region', go: 'Go' },
  runner: 'Runner',
  lost: n => `${n} lost terminals`,
  count: n => `${n} need you`,
}

const agent = (id: string, extra: Partial<Entity<'agent'>> = {}): Entity<'agent'> =>
  ({ id, v: 1, terminal: `t-${id}`, label: `Agent ${id}`, glyph: 'run', rank: 1, ...extra })

describe('the palette', () => {
  const base = {
    words, mac: true, screens: SCREEN_ORDER, agents: [agent('a')], workspaces: [{ id: 'w1', label: 'One' }, { id: 'w2', label: 'Two' }],
    workspace: 'w1', paneDocked: true, canGoBack: false, sidebar: true,
  }

  it('reaches every screen, each with its G key', () => {
    const commands = paletteCommands(base)
    for (const screen of SCREENS.filter(s => s !== 'home')) {
      const command = commands.find(c => c.id === `g:${screen}`)
      expect(command, screen).toMatchObject({ enabled: true, group: 'Go to', label: words.screens[screen] })
      expect(commandRoute(command!.id)).toEqual({ run: 'go', screen })
    }
    expect(commands.find(c => c.id === 'g:needs')!.key).toBe('G I')
    expect(commands.find(c => c.id === 'g:landings')!.key).toBe('G L')
  })

  it('a phone has Home as well', () => {
    expect(paletteCommands({ ...base, screens: ['home', ...SCREEN_ORDER] }).some(c => c.id === 'g:home')).toBe(true)
  })

  it('opens an agent, switches to another workspace only, and teaches the window keys', () => {
    const commands = paletteCommands(base)
    expect(commandRoute('a:a')).toEqual({ run: 'agent', id: 'a' })
    expect(commands.find(c => c.id === 'w:w1')!.enabled).toBe(false)
    expect(commands.find(c => c.id === 'w:w2')).toMatchObject({ enabled: true })
    expect(commandRoute('w:w2')).toEqual({ run: 'workspace', id: 'w2' })
    expect(commands.find(c => c.id === 'pane')).toMatchObject({ label: 'Fold the pane', key: '⌘⇧J' })
    expect(commands.find(c => c.id === 'composer')!.key).toBe('⌘J')
    expect(commands.find(c => c.id === 'sidebar')!.key).toBe('⌘\\')
    expect(commands.find(c => c.id === 'back')).toMatchObject({ key: '⌘[', enabled: false })
    expect(commandRoute('back')).toEqual({ run: 'window', id: 'back' })
    expect(paletteCommands({ ...base, paneDocked: false }).find(c => c.id === 'pane')!.label).toBe('Open the pane')
    expect(paletteCommands({ ...base, canGoBack: true }).find(c => c.id === 'back')!.enabled).toBe(true)
  })
})

/// A window that records what the History API was asked to do.
function fakeWindow(href: string): Win & { log: string[]; pop(): void; stateStack: unknown[]; at: number } {
  const stack: { url: string; state: unknown }[] = [{ url: href, state: null }]
  let at = 0
  let pop: (() => void) | null = null
  const win = {
    log: [] as string[],
    stateStack: [] as unknown[],
    get at() { return at },
    location: { get href() { return stack[at].url } },
    history: {
      get state() { return stack[at].state },
      pushState(state: unknown, _t: string, url: string) { stack.splice(at + 1); stack.push({ url, state }); at++; win.log.push('push') },
      replaceState(state: unknown, _t: string, url: string) { stack[at] = { url, state }; win.log.push('replace') },
      back() { at = Math.max(0, at - 1); win.log.push('back'); pop?.() },
    },
    addEventListener(_t: 'popstate', listener: () => void) { pop = listener },
    removeEventListener() { pop = null },
    pop() { pop?.() },
  }
  return win as never
}

describe('navigation without a reload', () => {
  const route = (extra: Partial<Route> = {}): Route => ({ workspace: 'w', screen: 'board', ticket: null, tab: null, agent: null, ...extra })

  it('moves with pushState and tells its readers, and never assigns the location', () => {
    const win = fakeWindow('https://app.test/?workspace=w&view=board')
    const nav = new Navigator(win)
    let told = 0
    nav.subscribe(() => told++)
    nav.screen(route(), 'plan')
    expect(nav.read()).toBe('https://app.test/?workspace=w&view=plan')
    nav.go(route({ ticket: 'ov-1743' }))
    expect(nav.read()).toContain('ticket=ov-1743')
    expect(win.log).toEqual(['push', 'push'])
    expect(told).toBe(2)
    // The same place again is not a new entry.
    nav.go(route({ ticket: 'ov-1743' }))
    expect(win.log).toEqual(['push', 'push'])
  })

  it('a tab opens its screen: the terminal the page showed is dropped', () => {
    const nav = new Navigator(fakeWindow('https://app.test/?workspace=w&terminal=shell'))
    nav.screen(route({ screen: 'home' }), 'board')
    expect(nav.read()).toBe('https://app.test/?workspace=w&view=board')
  })

  it('⌘[ goes back inside the app, and out of a ticket opened straight onto', () => {
    const win = fakeWindow('https://app.test/?workspace=w&view=board&ticket=t')
    const nav = new Navigator(win)
    // Nothing of ours under it: the ticket closes in place.
    expect(nav.back(route({ ticket: 't' }))).toBe(true)
    expect(nav.read()).toBe('https://app.test/?workspace=w&view=board')
    expect(win.log).toEqual(['replace'])
    expect(nav.back(route())).toBe(false)
    nav.screen(route(), 'needs')
    expect(nav.depth).toBe(1)
    let told = 0
    nav.subscribe(() => told++)
    expect(nav.back(route({ screen: 'needs' }))).toBe(true)
    expect(win.log.at(-1)).toBe('back')
    expect(told).toBe(1)
    expect(nav.read()).toBe('https://app.test/?workspace=w&view=board')
  })
})

describe('the sidebar and pane data', () => {
  it('Needs you counts what waits, and the agents come in the core\'s order', () => {
    const store = new Store()
    store.apply({
      need: { put: [{ id: 'n1', v: 1, kind: 'k', text: 't', since: 0 }, { id: 'n2', v: 1, kind: 'k', text: 't', since: 0 }] },
      agent: { put: [agent('z', { rank: 3 }), agent('a', { rank: 2, ticket: 'ov-1743' }), agent('o', { rank: 1, orchestrator: true, urgent: true })] },
    })
    const state = store.read()
    expect(needCount(state)).toBe(2)
    expect(agentIds(state)).toEqual(['o', 'a', 'z'])
    expect(agentOfTicket('ov-1743')(state)).toBe('a')
    expect(agentOfTicket(null)(state)).toBeNull()
    expect(agentOfTicket('ov-0')(state)).toBeNull()
    expect(orchestratorUrgent()(state)?.id).toBe('o')
  })

  it('a ticket with several agents shows the newest running one, else the newest stopped, unless one is asked for', () => {
    const stopped = { stopped: { state: 'Failed' } }
    const of = (agents: Entity<'agent'>[]) => {
      const store = new Store()
      store.apply({ agent: { put: agents } })
      return (asked?: string) => agentOfTicket('t', asked)(store.read())
    }
    const terminal = (id: string) => agent(id).terminal
    const live = of([agent('a1', { ticket: 't' }), agent('a3', { ticket: 't', ...stopped }), agent('a2', { ticket: 't' }), agent('b', { ticket: 'u' })])
    expect([live(), live(terminal('a1')), live(terminal('a3'))]).toEqual(['a2', 'a1', 'a3'])
    // One that isn't on this ticket, or is gone, is no choice.
    expect([live(terminal('b')), live('gone')]).toEqual(['a2', 'a2'])
    const ended = of([agent('a1', { ticket: 't', ...stopped }), agent('a2', { ticket: 't', ...stopped })])
    expect([ended(), ended(terminal('a1'))]).toEqual(['a2', 'a1'])
  })

  it('a workspace lists its own agents and the shells of none, not a workspace left a moment ago (ov-1778)', () => {
    const store = new Store()
    store.apply({ agent: { put: [agent('m', { rank: 1, workspace: 'main' }), agent('b', { rank: 2, workspace: 'billing' }), agent('s', { rank: 3 })] } })
    expect(agentIds(store.read(), 'billing')).toEqual(['b', 's'])
    expect(agentIds(store.read(), 'sandbox')).toEqual(['s'])
    expect(agentIds(store.read())).toEqual(['m', 'b', 's'])
  })

  it('one agent changing replaces that agent and nothing else', () => {
    const store = new Store()
    store.apply({ agent: { put: [agent('a'), agent('b')] } })
    const before = store.read().server.agent.byId
    store.apply({ agent: { put: [{ ...agent('a'), v: 2, glyph: 'ask' }] } })
    const after = store.read().server.agent.byId
    expect(after.get('b')).toBe(before.get('b'))
    expect(after.get('a')).not.toBe(before.get('a'))
  })
})

describe('the desktop window', () => {
  it('puts the traffic lights in the middle of the rail', () => {
    // 72 px rail, three lights 52 px wide: 10 px each side (ov-1751 §4).
    expect(TRAFFIC_RAIL.x * 2 + TRAFFIC_W).toBe(72)
    expect(trafficPosition('rail')).toEqual(TRAFFIC_RAIL)
    expect(trafficPosition('full').x).toBe(16)
  })
})
