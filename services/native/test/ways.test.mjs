// No dead end (ov-2366): in every state the app can come to, buttons in sight lead to Workspaces, to the lists and to the chat,
// in two presses at most. The owner was in the chat over the lists on an open iPhone Duo, with no button to another workspace.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as nav from '@farcooler/glacier-core/select/navigation'
import { load } from './load.mjs'

const { besides, launch, needsNow, shown, WAYS, waysOf } = nav
const need = { id: 'n', ticket: null }, ITEMS = [{ kind: 'need', ...need }, { kind: 'ticket', id: 't' }]

/// What each button does: what the app calls for it (src/wiring/place.ts).
const at = s => s.at ?? s.order[0]
const PRESS = {
  arrow: nav.toWorkspaces, switch: nav.holdStrip, strip: nav.tapStrip, button: nav.toWork,
  show: s => nav.listHides(s, s.spaces[s.at].place, false), row: s => nav.tapWorkspace(s, at(s)), pick: s => nav.pickWorkspace(s, at(s)),
}

/// Every action there is, on two workspaces. `a` has a question and a ticket, and `b` nothing.
const ACTIONS = {
  ...Object.fromEntries(['fullScreen', 'toWork', 'toWorkspaces', 'tapStrip', 'swipeDown', 'holdStrip', 'ask', 'unask', 'fold', 'unfold', 'signOut'].map(name => [name, nav[name]])),
  ...Object.fromEntries(['back', 'backByKey', 'closeOpen'].map(name => [name, s => nav[name](s) ?? s])),
  'toWork, needing': s => nav.toWork(s, true), 'swipeStrip on': s => nav.swipeStrip(s, 1), 'swipeStrip back': s => nav.swipeStrip(s, -1),
  'turn to 1': s => nav.turn(s, 1), 'turn to 2': s => nav.turn(s, 2), 'showPart': s => nav.showPart(s, 'changes'),
  // Only a window with two columns has room for the chat's own.
  'besides on': s => s.columns === 2 ? besides(s, true) : s, 'besides off': s => besides(s, false), 'used chat': s => nav.used(s, true), 'used work': s => nav.used(s, false),
  'type chat': s => nav.type(s, 'chat', 'x'), 'type ticket': s => nav.type(s, 'ticket:t', 'x'), 'scrolled chat': s => nav.scrolled(s, 'chat', { line: 'x', into: 0 }), 'sent': s => nav.sent(s, 'a', 'chat'),
  answer: s => nav.answer(s, 'n'), 'no workspaces': s => nav.workspacesNow(s, []),
  'launch': s => launch({ workspaces: ['a', 'b'], last: 'a', columns: s.columns, kept: s }), 'launch on none': s => launch({ workspaces: ['a', 'b'], last: null, columns: s.columns }),
  'the account': s => nav.follow(s, { workspace: null, thing: { kind: 'account' } }), 'Workspaces by a link': s => nav.follow(s, { workspace: null, thing: { kind: 'workspaces' } }),
  ...Object.fromEntries(nav.PLACES.map(place => [`tab ${place}`, s => nav.tapTab(s, place)])),
  // One tab is enough: each keeps its own, as a test below has it.
  'needs hidden': s => nav.listHides(s, 'needs', true), 'needs shown': s => nav.listHides(s, 'needs', false),
  ...Object.fromEntries(ITEMS.flatMap(item => [
    [`row ${item.kind}`, s => s.at === 'a' ? nav.tapRow(s, item) : s], [`gone ${item.kind}`, s => nav.gone(s, 'a', item)],
  ])),
  ...Object.fromEntries([['none', []], ['one', [need]], ['the orchestrator\'s', [{ ...need, orchestrator: true }]]].map(([name, waits]) => [`waits ${name}`, s => needsNow(s, 'a', waits, s.opens)])),
  ...Object.fromEntries(['a', 'b'].flatMap(w => [
    [`tapWorkspace ${w}`, s => nav.tapWorkspace(s, w)], [`pick ${w}`, s => nav.pickWorkspace(s, w)], [`only ${w}`, s => nav.workspacesNow(s, [w])], [`both, ${w} first`, s => nav.workspacesNow(s, w === 'a' ? ['a', 'b'] : ['b', 'a'])],
    [`link chat ${w}`, s => nav.follow(s, { workspace: w, thing: { kind: 'chat' } })], [`link list ${w}`, s => nav.follow(s, { workspace: w, thing: { kind: 'list', place: 'board' } })],
  ])),
  ...Object.fromEntries(ITEMS.map(item => [`link ${item.kind}`, s => nav.follow(s, { workspace: 'a', thing: item })])),
}
/// Those that leave no mark on where anything is, or that say the same of a part of the model that has its own action here.
const ASIDE = { scrolledIn: 'scrolled chat', searches: 'type chat' }

/// A state by what decides what shows, now and after any one action: each workspace's level and list, and what is open in that
/// list. Two that differ only in what is open in a list behind, in words typed or in how far something is scrolled are one.
const key = s => JSON.stringify([s.columns, s.beside, !!s.hidden.needs, s.full, s.at, s.listing, s.menu, s.order, s.order.map(id => {
  const { level, over, place, lists, waiting } = s.spaces[id], { open } = lists[place]
  return [level, over, place, open && [open.chosen, open.gone], id === s.at && waiting?.map(({ orchestrator }) => !!orchestrator)]
})])

/// Every state there is a way into, with how: from the app opening at one, two and three columns, by every action on each.
function everywhere() {
  const starts = [1, 2, 3].map(columns => besides(needsNow(launch({ workspaces: ['a', 'b'], last: 'a', columns: Math.min(columns, 2) }), 'a', [need], 0), columns === 3))
  const all = new Map(starts.map((s, i) => [key(s), { s, how: null, name: `${i + 1} columns` }]))
  for (const from of all.values()) for (const [name, act] of Object.entries(ACTIONS)) {
    const s = act(from.s)
    if (s === from.s) continue
    const id = key(s)
    if (!all.has(id)) all.set(id, { s, how: from, name })
  }
  return [...all.values()]
}
const story = ({ how, name }) => how ? `${story(how)}, ${name}` : name
const ALL = everywhere()

/// Why there is no way in sight from `s`, or null. `ways` is what is in sight.
function deadEnd(s, ways) {
  for (const goal of ['workspaces', 'lists', 'chat', 'list']) {
    // Signed out, or before the first workspace, there are no lists and no chat.
    if (goal !== 'workspaces' && !s.order.length) continue
    let now = s
    // A list out of sight is one press more than the way to the lists, which are as they were left.
    const most = goal === 'list' ? 3 : 2
    for (let presses = 0; ways(now)[goal] !== 'here'; presses++) {
      const way = ways(now)[goal], by = way === 'lists' ? ways(now).lists : way
      if (!by) return `no way in sight to ${goal}`
      if (presses === most) return `${goal} is more than ${most} presses away`
      const next = PRESS[by](now)
      if (next === now) return `${by} does nothing on the way to ${goal}`
      now = next
    }
  }
  return null
}

test('from every state, at one, two and three columns, buttons in sight lead to Workspaces, the lists and the chat', () => {
  const size = s => s.beside ? 3 : s.columns, at = new Set(ALL.map(({ s }) => `${size(s)} ${nav.screenOf(s)}${s.menu ? ', menu' : ''}`))
  assert.deepEqual([...at].sort(), [
    '1 chat', '1 lists', '1 lists, menu', '1 over', '1 workspaces',
    '2 both', '2 full', '2 item', '2 item, menu', '2 lists', '2 lists, menu', '2 over', '2 workspaces',
    '3 beside', '3 beside, menu', '3 both', '3 itemBeside', '3 itemBeside, menu', '3 workspaces',
  ], 'the walk comes to every screen at each size')
  for (const each of ALL) assert.equal(deadEnd(each.s, waysOf), null, story(each))
})

test('the walk does every action of the model', () => {
  const reads = ['levelOf', 'isOver', 'countOf', 'needRows', 'placeOf', 'pageOf', 'screenOf', 'waysOf', 'openIn', 'shown', 'askable', 'listAway', 'takesBeside']
  const code = Object.values(ACTIONS).map(act => act.toString()).join(), missing = Object.keys(nav).filter(name => typeof nav[name] === 'function' && !reads.includes(name) && !(name in ACTIONS) && !(name in ASIDE)
    && !new RegExp(`\\b${name}\\(`).test(code))
  assert.deepEqual(missing, [])
})

test('the walk finds the dead end there was: the chat over the lists, opened from the strip, had no way to Workspaces', () => {
  // As the chat's head was drawn before ov-2366, and the strip led no further than to it. Nor was there a menu with one workspace.
  const before = s => s.menu || nav.screenOf(s) !== 'over' ? waysOf(s) : { ...waysOf(s), workspaces: null }
  const found = ALL.flatMap(each => { const why = deadEnd(each.s, before); return why ? [{ ...each, why }] : [] })
  assert.ok(found.length > 0)
  // The owner's: two columns, the lists, the strip. From the lists too, as their only way is through that chat.
  assert.deepEqual([...new Set(found.map(({ s, why }) => `${nav.screenOf(s)}: ${why}`))].sort(), ['item: no way in sight to workspaces', 'lists: no way in sight to workspaces', 'over: no way in sight to workspaces'])
  assert.ok(found.some(each => story(each) === '2 columns, toWork, tapStrip'), story(found[0]))
})

test('the ways are of what shows', () => {
  for (const each of ALL) {
    const { s } = each, { columns, over, strip, menu, ways } = shown(s), kinds = columns.map(({ kind }) => kind)
    if (menu) { assert.deepEqual(ways, { workspaces: 'here', lists: 'pick', chat: 'pick', list: 'lists' }); continue }
    // With two columns. With one, what is open is over its list, and the system's own Back is there.
    if (s.columns === 2 && over === null) assert.equal(ways.list === 'here', kinds.includes('list'), story(each))
    assert.deepEqual([ways.workspaces === 'here', ways.chat === 'here', ways.lists === 'here', ways.chat === 'strip'],
      [kinds.includes('workspaces'), over !== null || kinds.includes('chat'), over === null && shown(s).level === 'work', strip], story(each))
  }
})

test('a list hidden is its own tab\'s, until the system says it shows, and the button that shows it is there only where it is out of sight', () => {
  let s = nav.toWork(nav.unfold(launch({ workspaces: ['a', 'b'], last: 'a', columns: 2 })))
  const was = s = nav.tapTab(s, 'board')
  s = nav.listHides(s, 'board', true)
  assert.equal(nav.listHides(s, 'board', true), s)
  const sees = of => [nav.screenOf(of), waysOf(of).list, shown(of).columns.map(({ kind }) => kind).join(' ')]
  assert.deepEqual(sees(s), ['item', 'show', 'nothing'])
  assert.deepEqual(sees(besides(s, true)), ['itemBeside', 'show', 'nothing chat'])
  // Another tab has its list, and so has this one where it can't be hidden. Each comes back to it as it was.
  for (const [there, back] of [[nav.tapTab(s, 'landings'), to => nav.tapTab(to, 'board')], [nav.fold(s), nav.unfold], [nav.turn(s, 2, true), to => nav.turn(to, 2)]]) {
    assert.deepEqual(sees(there).slice(0, 2), ['lists', 'here'])
    assert.equal(nav.screenOf(back(there)), 'item')
  }
  // The chat over it comes first, and another workspace has the same tab as it is.
  assert.deepEqual([nav.screenOf(nav.tapStrip(s)), nav.screenOf(nav.swipeDown(nav.tapStrip(s)))], ['over', 'item'])
  assert.deepEqual(nav.listHides(s, 'board', false), was)
  assert.deepEqual(launch({ workspaces: ['a'], last: 'a', columns: 2, kept: s }).hidden, {})
})

test('what is drawn for each screen is what the model has on show', () => {
  const ways = load('src/wiring/ways.ts', { '@farcooler/glacier-core/select/navigation': { WAYS } })
  for (const each of ALL) {
    const { s } = each, screen = nav.screenOf(s), { columns, level, over } = shown(s), kinds = columns.map(({ kind }) => kind), up = level !== 'work' || over !== null
    assert.equal(ways.isUp(screen), up, story(each))
    assert.equal(ways.isAside(screen), level === 'work' && s.beside, story(each))
    assert.equal(ways.hasChat(screen), over !== null || kinds.includes('chat'), story(each))
    if (up && !over) assert.equal(ways.frontOf(screen, s.columns), kinds.length === 2 ? 'both' : kinds[0] === 'workspaces' ? 'list' : 'chat', story(each))
  }
})

test('the chat over the lists goes to Workspaces by its arrow, and the lists are as they were left', () => {
  for (const columns of [1, 2]) for (const full of [false, true]) {
    let s = launch({ workspaces: ['a', 'b'], last: 'a', columns, kept: { full, spaces: {} } })
    s = nav.tapStrip(nav.tapRow(nav.tapTab(nav.toWork(s), 'board'), { kind: 'ticket', id: 't' }))
    const was = shown(nav.swipeDown(s)), there = nav.toWorkspaces(s), kinds = shown(there).columns.map(({ kind }) => kind)
    assert.deepEqual(kinds, columns === 1 ? ['workspaces'] : ['workspaces', 'chat'])
    assert.deepEqual(shown(nav.toWork(nav.tapWorkspace(there, 'a'))), was)
    assert.equal(nav.tapWorkspace(there, 'b').at, 'b')
    // On the lists, and on Workspaces, there is no such arrow.
    for (const none of [nav.swipeDown(s), there]) assert.equal(nav.toWorkspaces(none), none)
  }
})

test('the chat\'s head has each button that the model says, with one workspace too', () => {
  const ways = load('src/wiring/ways.ts', { '@farcooler/glacier-core/select/navigation': { WAYS } })
  const native = { StyleSheet: { create: of => of }, View: 'View', useWindowDimensions: () => ({ height: 900, fontScale: 1 }) }
  const { Chat } = load('src/wiring/chat.tsx', {
    react: { createContext: () => ({ Provider: 'Provider' }), useRef: current => ({ current }), useState: value => [value, () => {}], useMemo: make => make(), useCallback: made => made }, 'react-native': native,
    '@farcooler/glacier-core/select/layout': { READING: 672 }, '@farcooler/glacier-core/select/chats': { elsewhere: () => 0 }, '../screens/Connection': { SaidBeside: {}, MarkAt: { Provider: 'Provider' } }, '../shared/shows': { PaneShows: {} },
    '../screens/head-button-drawn': { GROWS: 2, HeadMark: 'HeadMark' }, '../screens/head-button': { HeadButton: 'HeadButton' }, '../screens/keyboard': { useKeyboard: () => 0 }, '../screens/header': { HEAD: 60 }, '../screens/behind': { Behind: {} },
    '../shared/theme': { space: {}, useTheme: () => ({ type: {} }) }, './strip': { useCount: () => 0 }, './ways': ways,
  })
  const all = node => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...Object.values(node.props).flatMap(all)] : []
  const BUTTONS = { arrow: 'to-workspaces', switch: 'chat-spaces', button: 'HeadButton' }
  for (const screen of Object.keys(WAYS).filter(ways.hasChat)) for (const rows of [[{ id: 'w' }], [{ id: 'w' }, { id: 'x' }]]) {
    const app = { place: { screen }, workspace: 'w', spaces: { rows }, loaded: { words: { screens: {}, chats: { elsewhere: {} } } } }
    const drawn = all(Chat({ app, slide: {}, part: { insets: {}, width: 400 } })).map(({ type, props }) => props.id ?? type)
    const wanted = [WAYS[screen].workspaces, WAYS[screen].lists].filter(way => way !== 'here').map(way => BUTTONS[way])
    assert.deepEqual(drawn.filter(id => Object.values(BUTTONS).includes(id)), wanted, screen)
  }
})
