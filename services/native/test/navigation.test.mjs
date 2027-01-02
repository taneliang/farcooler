// The app's navigation as one state machine (ov-2242): each row of docs/app-navigation.md's table is a test of the same
// name, with one column and with two, and random sequences hold the rules that no row may break.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'

import {
  answer, ask, askable, back, backByKey, besides, closeOpen, countOf, fold, follow, fullScreen, gone, holdStrip, launch, levelOf, needRows, needsNow as needsRead, pickWorkspace, placeOf, PLACES, scrolled, sent,
  showPart, shown, signOut, swipeDown, swipeStrip, tapRow, tapStrip, tapTab, tapWorkspace, toWork, toWorkspaces, turn, type, unask, unfold, used, workspacesNow,
} from '@farcooler/glacier-core/select/navigation'
import { workspaceNames } from '@farcooler/glacier-core/select/workspace-names'
import { chatButtonWords } from '../src/wiring/tab-names.ts'

/// What waits, read just now, unless the read `begun` earlier.
const needsNow = (s, workspace, waiting, begun = s.opens) => needsRead(s, workspace, waiting, begun)

const photo = { id: 'n1', ticket: 't5' }, key = { id: 'n2', ticket: 't7' }, login = { id: 'n3', ticket: null }, plan = { id: 'n4', ticket: null, orchestrator: true }
const need = ({ id, ticket }) => ({ kind: 'need', id, ticket })
const ticket = id => ({ kind: 'ticket', id })

/// `fc` was last on, with three questions and the orchestrator's own; `verdela` has one; `idea` has none.
const opens = (columns, more = {}) => {
  let s = launch({ workspaces: ['fc', 'verdela', 'idea'], last: 'fc', columns, ...more })
  s = needsNow(s, 'fc', [photo, key, login, plan])
  s = needsNow(s, 'verdela', [{ id: 'v1', ticket: 'v9' }])
  return needsNow(s, 'idea', [])
}
const board = columns => tapTab(toWork(opens(columns)), 'board')

/// What shows, in a few words: each column, then what is over them.
const say = s => {
  const { columns, over, menu } = shown(s)
  return [...columns.map(c => {
    switch (c.kind) {
      case 'workspaces': return 'workspaces'
      case 'chat': return `chat ${c.workspace}`
      case 'list': return `${c.place} ${c.workspace}`
      case 'page': return [c.page.kind, c.page.id, c.page.part, c.page.ask && `ask ${c.page.ask}`, c.gone && 'gone'].filter(Boolean).join(' ')
      default: return 'nothing'
    }
  }), ...(over ? [`over: chat ${over}`] : []), ...(menu ? ['menu'] : [])].join(' | ')
}
const shows = (s, words) => assert.equal(say(s), words)

const rows = []
/// One row of the table: `run` is given the number of columns.
const row = (name, run) => {
  rows.push(name)
  for (const columns of [1, 2]) test(`${name}, ${columns === 1 ? 'one column' : 'two columns'}`, () => run(columns))
}
const either = (columns, one, two) => columns === 1 ? one : two

row('The app opens', columns => {
  shows(opens(columns), either(columns, 'chat fc', 'workspaces | chat fc'))
  shows(launch({ workspaces: ['fc'], last: 'gone', columns }), either(columns, 'workspaces', 'workspaces | nothing'))
  // What was kept is behind the chat.
  const kept = type(tapRow(board(columns), ticket('t5')), 'ticket:t5', 'half a')
  const again = launch({ workspaces: ['fc', 'verdela'], last: 'fc', columns, kept: { ...kept, full: true } })
  shows(again, 'chat fc')
  shows(toWork(again), either(columns, 'ticket t5', 'board fc | ticket t5'))
  assert.equal(again.spaces.fc.typed['ticket:t5'], 'half a')
})

row('A workspace', columns => {
  shows(tapWorkspace(opens(columns), 'verdela'), either(columns, 'chat verdela', 'workspaces | chat verdela'))
  // Left at its work, it is there still.
  const left = back(back(swipeStrip(board(columns), 1)) ?? board(columns)) ?? swipeStrip(board(columns), 1)
  shows(tapWorkspace(left, 'fc'), either(columns, 'board fc', 'board fc | nothing'))
})

row('Full screen', columns => {
  const full = fullScreen(opens(columns))
  shows(full, 'chat fc')
  assert.equal(full.full, columns === 2)
  shows(fullScreen(full), either(columns, 'chat fc', 'workspaces | chat fc'))
  shows(tapWorkspace(full, 'idea'), 'chat idea')
  // Kept through work, and through a fold.
  if (columns === 2) for (const s of [back(toWork(full)), unfold(fold(full))]) shows(s, 'chat fc')
})

row("The chat's arrow", columns => {
  const there = either(columns, 'workspaces', 'workspaces | chat fc')
  shows(toWorkspaces(tapStrip(board(columns))), there)
  shows(toWorkspaces(fullScreen(opens(columns))), there)
  // None on the lists. Those are behind the chat as they were.
  const lists = board(columns)
  assert.equal(toWorkspaces(lists), lists)
  shows(toWork(tapWorkspace(toWorkspaces(tapStrip(board(columns))), 'fc')), either(columns, 'board fc', 'board fc | nothing'))
})

row("The chat's button", columns => {
  const { screens } = { screens: { needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home' } }
  shows(toWork(opens(columns)), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  shows(toWork(tapWorkspace(opens(columns), 'idea')), either(columns, 'needs idea', 'needs idea | nothing'))
  // It says how many need the person, else the list last open.
  assert.deepEqual([0, 1, 3, 100].map(needing => chatButtonWords(needing, { screens }, 'board')), ['Board', '1 needs you', '3 need you', '99+ need you'])
  // With nothing waiting it opens that list as it was left; else Needs you, in one tap, over whatever was last open.
  const left = tapRow(board(columns), ticket('t5')), home = tapStrip(left)
  shows(toWork(home, false), say(left))
  for (const from of [home, back(back(left) ?? left) ?? left]) shows(toWork(from, true), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  // An item left open in Needs you is closed for its list, with one column.
  const asked = tapStrip(tapRow(toWork(opens(columns)), need(login)))
  shows(toWork(asked, true), either(columns, 'needs fc', 'needs fc | need n3'))
  shows(toWork(asked, false), either(columns, 'need n3', 'needs fc | need n3'))
})

row('A row', columns => {
  const s = tapRow(board(columns), ticket('t5'))
  shows(s, either(columns, 'ticket t5', 'board fc | ticket t5'))
  shows(tapRow(s, ticket('t6')), either(columns, 'ticket t6', 'board fc | ticket t6'))
  shows(tapRow(toWork(opens(columns)), need(key)), either(columns, 'ticket t7 ask n2', 'needs fc | ticket t7 ask n2'))
  shows(tapRow(toWork(opens(columns)), need(login)), either(columns, 'need n3', 'needs fc | need n3'))
  const landings = tapTab(board(columns), 'landings')
  shows(tapRow(landings, { kind: 'landing', id: 'l1', ticket: 't5' }), either(columns, 'ticket t5 landing', 'landings fc | ticket t5 landing'))
  shows(tapRow(landings, { kind: 'landing', id: 'l2', ticket: null }), either(columns, 'landing l2', 'landings fc | landing l2'))
  shows(tapRow(tapTab(landings, 'home'), { kind: 'plan' }), either(columns, 'plan', 'home fc | plan'))
  assert.equal(shown(tapRow(tapTab(landings, 'home'), { kind: 'agent', id: 'a1', ticket: 't5' })).columns.at(-1).page.agent, 'a1')
  // An engine step's row has no terminal to choose (ov-2237).
  assert.equal(shown(tapRow(tapTab(landings, 'home'), { kind: 'agent', id: 's1', ticket: 't5' }, { agent: null })).columns.at(-1).page.agent, null)
})

row('A tab', columns => {
  const s = tapRow(board(columns), ticket('t5'))
  const away = tapTab(s, 'landings')
  shows(away, either(columns, 'landings fc', 'landings fc | nothing'))
  shows(tapTab(away, 'board'), either(columns, 'ticket t5', 'board fc | ticket t5'))
})

row('The same tab', columns => {
  const down = scrolled(tapRow(scrolled(board(columns), 'list', { line: 't4', into: 3 }), ticket('t5')), 'page', { line: 'x', into: 1 })
  const s = tapTab(down, 'board')
  shows(s, either(columns, 'board fc', 'board fc | ticket t5'))
  assert.equal(s.spaces.fc.lists.board.spot, null)
})

row('A link', columns => {
  for (const s of [opens(columns), tapStrip(board(columns))]) {
    shows(follow(s, { workspace: 'fc', thing: need(key) }), either(columns, 'ticket t7 ask n2', 'needs fc | ticket t7 ask n2'))
    shows(follow(s, { workspace: 'verdela', thing: ticket('v3'), look: { part: 'changes' } }), either(columns, 'ticket v3 changes', 'board verdela | ticket v3 changes'))
    shows(follow(s, { workspace: 'verdela', thing: { kind: 'chat' } }), either(columns, 'chat verdela', 'workspaces | chat verdela'))
  }
  // From a landing's page to a ticket of its.
  const landing = follow(opens(columns), { workspace: 'fc', thing: { kind: 'landing', id: 'l2', ticket: null } })
  shows(follow(landing, { workspace: 'fc', thing: ticket('t5'), look: { part: 'changes' } }), either(columns, 'ticket t5 changes', 'board fc | ticket t5 changes'))
})

row('A notification', columns => {
  const s = fullScreen(opens(columns))
  shows(follow(s, { workspace: 'verdela', thing: need({ id: 'v1', ticket: 'v9' }) }), either(columns, 'ticket v9 ask v1', 'needs verdela | ticket v9 ask v1'))
  shows(follow(s, { workspace: 'fc', thing: { kind: 'list', place: 'needs' } }), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  shows(follow(s, { workspace: null, thing: { kind: 'account' } }), either(columns, 'account', 'home fc | account'))
  shows(follow(s, { workspace: 'fc', thing: need(plan) }), 'chat fc')
  shows(follow(s, { workspace: null, thing: { kind: 'workspaces' } }), either(columns, 'workspaces', 'workspaces | nothing'))
  // It opened the app, so what waits is read only after: a question of the orchestrator's is in the chat then too.
  const cold = follow(launch({ workspaces: ['fc'], last: null, columns }), { workspace: 'fc', thing: need(plan) })
  shows(needsNow(cold, 'fc', [photo, plan]), either(columns, 'chat fc', 'workspaces | chat fc'))
  shows(follow(launch({ workspaces: ['fc'], last: null, columns }), { workspace: null, thing: { kind: 'account' } }), either(columns, 'account', 'home fc | account'))
})

row("The strip's tap", columns => {
  const s = tapStrip(tapRow(board(columns), ticket('t5')))
  shows(s, either(columns, 'ticket t5 | over: chat fc', 'board fc | ticket t5 | over: chat fc'))
  assert.equal(shown(s).tab, null)
  assert.equal(levelOf(s), 'work')
})

row('Its swipe sideways', columns => {
  const s = tapRow(board(columns), ticket('t5')), next = swipeStrip(s, 1)
  shows(next, either(columns, 'needs verdela', 'needs verdela | ticket v9 ask v1'))
  shows(swipeStrip(next, -1), either(columns, 'ticket t5', 'board fc | ticket t5'))
  shows(swipeStrip(s, -1), either(columns, 'needs idea', 'needs idea | nothing'))
  const alone = workspacesNow(s, ['fc'])
  assert.equal(swipeStrip(alone, 1), alone)
})

row('Its long press', columns => {
  const s = holdStrip(board(columns))
  shows(s, either(columns, 'board fc | menu', 'board fc | nothing | menu'))
  shows(back(s), either(columns, 'board fc', 'board fc | nothing'))
  shows(pickWorkspace(s, 'idea'), either(columns, 'needs idea', 'needs idea | nothing'))
})

row('Ask', columns => {
  const s = ask(type(tapRow(board(columns), ticket('t5')), 'chat', 'why?'))
  shows(s, either(columns, 'ticket t5 | over: chat fc', 'board fc | ticket t5 | over: chat fc'))
  assert.deepEqual([s.spaces.fc.about, s.spaces.fc.typed.chat], ['t5', 'why?'])
  assert.equal(unask(s).spaces.fc.about, null)
  // Sent, wherever the person is by then.
  const done = sent(swipeStrip(swipeDown(s), 1), 'fc', 'chat').spaces.fc
  assert.deepEqual([done.about, done.typed.chat], [null, undefined])
  // With no ticket on show it is the tap.
  assert.equal(ask(board(columns)).spaces.fc.about, null)
  // So it is after an Ask on one, too.
  const later = tapTab(swipeDown(s), 'home')
  assert.deepEqual([askable(swipeDown(s)), askable(later)], ['t5', null])
  assert.deepEqual(ask(later), tapStrip(later))
})

row('Swipe down', columns => {
  const s = scrolled(tapRow(board(columns), ticket('t5')), 'page', { line: 'x', into: 4 })
  assert.deepEqual(swipeDown(tapStrip(s)), s)
  assert.deepEqual(toWork(tapStrip(s)), s)
  assert.equal(swipeDown(opens(columns)).spaces.fc.level, 'chat')
})

row('Back', columns => {
  const path = []
  for (let s = tapStrip(tapRow(board(columns), ticket('t5'))); s; s = back(s)) path.push(say(s))
  assert.deepEqual(path, either(columns, ['ticket t5 | over: chat fc', 'ticket t5', 'board fc', 'chat fc', 'workspaces'],
    ['board fc | ticket t5 | over: chat fc', 'board fc | ticket t5', 'workspaces | chat fc']))
  shows(back(fullScreen(opens(2))), 'workspaces | chat fc')
  // A list has no arrow, though Android's own Back goes to the chat; what one column has over its list has one.
  for (const place of PLACES) {
    const list = tapTab(board(columns), place)
    assert.equal(shown(list).back, false, place)
    assert.equal(levelOf(back(list)), 'chat', place)
  }
  assert.equal(shown(tapRow(board(columns), ticket('t5'))).back, columns === 1)
  assert.equal(shown(tapStrip(tapRow(board(columns), ticket('t5')))).back, false)
})

/// On a Mac ⌘[ from a ticket beside the Board went to the chat, and Escape was not offered (ov-2328, run 53101244585).
for (const columns of [1, 2]) test(`Back and Escape by a key close what is open and leave the list, ${columns === 1 ? 'one column' : 'two columns'}`, () => {
  for (const close of [backByKey, closeOpen]) {
    shows(close(tapRow(board(columns), ticket('t5'))), either(columns, 'board fc', 'board fc | nothing'))
    shows(close(tapStrip(tapRow(board(columns), ticket('t5')))) ?? board(columns), either(columns, close === backByKey ? 'ticket t5' : 'board fc', close === backByKey ? 'board fc | ticket t5' : 'board fc | nothing'))
  }
  // With nothing open, Back goes up and Escape has nothing to do.
  assert.equal(levelOf(backByKey(board(columns))), 'chat')
  assert.equal(closeOpen(board(columns)), null)
  // Needs you's first question opens by itself beside its list: a later one closes to it, and it stays, as it would only open again.
  const needs = tapTab(toWork(opens(columns)), 'needs')
  shows(backByKey(tapRow(needs, need(key))), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  assert.equal(closeOpen(needs), null)
  if (columns === 2) assert.equal(backByKey(needs), needs)
  // Android's own Back is as it was.
  shows(back(tapRow(board(2), ticket('t5'))), 'workspaces | chat fc')
})

row('An answer', columns => {
  let s = type(tapRow(toWork(opens(columns)), need(photo)), 'ticket:t5', 'small')
  s = answer(s, 'n1')
  shows(s, either(columns, 'ticket t7 ask n2', 'needs fc | ticket t7 ask n2'))
  assert.equal(countOf(s, 'fc'), 3)
  s = answer(s, 'n2')
  shows(s, either(columns, 'need n3', 'needs fc | need n3'))
  s = answer(s, 'n3')
  shows(s, either(columns, 'needs fc', 'needs fc | nothing'))
  // Refused, it is back with its words, and nothing on show is taken away.
  assert.equal(s.spaces.fc.typed['ticket:t5'], 'small')
  shows(needsNow(s, 'fc', [photo, plan]), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  // On the ticket's page, from the Board, nothing moves.
  shows(answer(tapRow(board(columns), ticket('t5')), 'n1'), either(columns, 'ticket t5', 'board fc | ticket t5'))
})

row('Fold', columns => {
  const s = tapRow(board(columns), ticket('t5'))
  shows(fold(s), 'ticket t5')
  shows(fold(opens(columns)), 'chat fc')
  // Nobody opened the first question, so the list is what they were on. It is the same one when the display opens.
  shows(fold(toWork(opens(columns))), 'needs fc')
  shows(unfold(fold(toWork(opens(columns)))), 'needs fc | ticket t5 ask n1')
  // Workspaces, opened: the chat beside it is what they are on once they use it, and not before. No column moves as they do,
  // even where full screen was chosen.
  for (const full of [false, true]) {
    const chat = full ? fold(fullScreen(opens(2))) : opens(1), both = unfold(back(chat))
    shows(both, 'workspaces | chat fc')
    shows(fold(both), 'workspaces')
    shows(fold(scrolled(both, 'workspaces', { line: 'idea', into: 0 })), 'workspaces')
    for (const used of [scrolled(both, 'chat', { line: 'm1', into: 2 }), type(both, 'chat', 'a')]) {
      shows(used, 'workspaces | chat fc')
      shows(fold(used), 'chat fc')
      shows(unfold(fold(used)), 'workspaces | chat fc')
    }
    shows(tapWorkspace(both, 'idea'), full ? 'chat idea' : 'workspaces | chat idea')
  }
  // Once they typed in it, they have.
  if (columns === 2) shows(fold(type(toWork(opens(2)), 'ticket:t5', 'a')), 'ticket t5 ask n1')
})

row('Open', columns => {
  shows(unfold(tapRow(board(columns), ticket('t5'))), 'board fc | ticket t5')
  shows(unfold(board(columns)), 'board fc | nothing')
  shows(unfold(opens(columns)), 'workspaces | chat fc')
  if (columns === 1) shows(unfold(back(opens(1))), 'workspaces | chat fc')
})

row('Turn', columns => {
  for (const s of [opens(columns), tapStrip(tapRow(board(columns), ticket('t5')))]) {
    assert.equal(turn(s, columns), s)
    assert.deepEqual(turn(turn(s, 3 - columns), columns), s)
  }
})

row('A workspace that is gone', columns => {
  const was = tapRow(board(columns), ticket('t5'))
  const empty = either(columns, 'workspaces', 'workspaces | nothing')
  shows(workspacesNow(was, ['verdela', 'idea']), empty)
  shows(workspacesNow(was, ['fc', 'idea']), say(was))
  shows(follow(was, { workspace: 'never', thing: ticket('x') }), empty)
  // The one it was on is as it was.
  shows(tapWorkspace(follow(was, { workspace: 'never', thing: ticket('x') }), 'fc'), say(was))
})

row('A thing that is gone', columns => {
  const moved = gone(tapRow(board(columns), ticket('t5')), 'fc', ticket('t5'))
  shows(moved, either(columns, 'ticket t5 gone', 'board fc | ticket t5 gone'))
  shows(tapTab(tapTab(moved, 'home'), 'board'), either(columns, 'board fc', 'board fc | nothing'))
  // An agent that ended, or a landing withdrawn, leaves the ticket it opened: that one is still there.
  for (const [place, item, page] of [['home', { kind: 'agent', id: 'a1', ticket: 't5' }, 'ticket t5'], ['landings', { kind: 'landing', id: 'l1', ticket: 't5' }, 'ticket t5 landing']]) {
    const s = gone(tapRow(tapTab(board(columns), place), item), 'fc', item)
    shows(s, either(columns, page, `${place} fc | ${page}`))
    shows(tapTab(tapTab(s, 'board'), place), either(columns, `${place} fc`, `${place} fc | nothing`))
  }
  // A landing with a page of its own has nothing else to show.
  const landing = { kind: 'landing', id: 'l2', ticket: null }
  shows(gone(tapRow(tapTab(board(columns), 'landings'), landing), 'fc', landing), either(columns, 'landing l2 gone', 'landings fc | landing l2 gone'))
  // Behind another list it is only closed.
  const behind = gone(tapTab(tapRow(board(columns), ticket('t5')), 'home'), 'fc', ticket('t5'))
  shows(tapTab(behind, 'board'), either(columns, 'board fc', 'board fc | nothing'))
  // Answered on another device: the next doesn't come under the finger. Its ticket is only a ticket.
  const asked = tapRow(toWork(opens(columns)), need(login))
  shows(needsNow(asked, 'fc', [photo, key]), either(columns, 'need n3 gone', 'needs fc | need n3 gone'))
  shows(needsNow(tapRow(asked, need(photo)), 'fc', [key]), either(columns, 'ticket t5', 'needs fc | ticket t5'))
  // A link to an old question: it is gone once the list has been read since.
  const old = follow(opens(columns), { workspace: 'fc', thing: need({ id: 'old', ticket: null }) })
  shows(needsNow(old, 'fc', [photo, key]), either(columns, 'need old gone', 'needs fc | need old gone'))
})

row('Sign out', columns => {
  const s = signOut(type(tapRow(board(columns), ticket('t5')), 'chat', 'secret'))
  shows(s, either(columns, 'workspaces', 'workspaces | nothing'))
  assert.deepEqual([s.spaces, s.order], [{}, []])
  assert.equal(follow(s, { workspace: null, thing: { kind: 'account' } }), s)
})

after(() => {
  const page = readFileSync(new URL('../../../docs/app-navigation.md', import.meta.url), 'utf8')
  assert.deepEqual([...page.matchAll(/^\| \*\*(.+?)\*\*/gm)].map(([, name]) => name), rows, 'the table and these tests have the same rows, in one order')
})

test('a thing that is gone is closed by every way of leaving it', () => {
  const link = (workspace, thing) => s => follow(s, { workspace, thing })
  // Each way out, and the way in again.
  const ways = {
    'the chat': [s => back(s.columns === 1 ? back(s) ?? s : s), s => toWork(s)],
    'a swipe': [s => swipeStrip(s, 1), s => swipeStrip(s, -1)],
    'the menu': [s => pickWorkspace(holdStrip(s), 'idea'), s => pickWorkspace(s, 'fc')],
    'a tab': [s => tapTab(s, 'home'), (s, place) => tapTab(s, place)],
    'a link to its chat': [link('fc', { kind: 'chat' }), s => toWork(s)],
    'a link to another workspace': [link('verdela', ticket('v3')), s => pickWorkspace(s, 'fc')],
    'a link to its Home': [link('fc', { kind: 'plan' }), (s, place) => tapTab(s, place)],
    'a link to Workspaces': [link(null, { kind: 'workspaces' }), s => tapWorkspace(s, 'fc')],
    'a link to no workspace': [link('never', ticket('x')), s => tapWorkspace(s, 'fc')],
    'a launch': [s => launch({ workspaces: s.order, last: 'fc', columns: s.columns, kept: s }), s => toWork(s)],
  }
  for (const [name, [out, into]] of Object.entries(ways)) for (const columns of [1, 2]) {
    const is = (s, one, two) => assert.equal(say(s), either(columns, one, two), `${name}, ${columns}`)
    const again = (s, place) => into(out(s), place)
    // The first question, unasked with two columns, then one the person opened: on show as it goes.
    const unasked = needsNow(toWork(opens(columns)), 'fc', [key])
    is(unasked, 'needs fc', 'needs fc | ticket t5')
    is(again(unasked, 'needs'), 'needs fc', 'needs fc | ticket t7 ask n2')
    const chosen = needsNow(tapRow(toWork(opens(columns)), need(login)), 'fc', [key])
    is(chosen, 'need n3 gone', 'needs fc | need n3 gone')
    is(again(chosen, 'needs'), 'needs fc', 'needs fc | ticket t7 ask n2')
    // On the Board.
    const moved = gone(tapRow(board(columns), ticket('t5')), 'fc', ticket('t5'))
    is(again(moved, 'board'), 'board fc', 'board fc | nothing')
    // It goes after the person has left.
    if (name === 'a launch') continue
    is(into(needsNow(out(toWork(opens(columns))), 'fc', [key]), 'needs'), 'needs fc', 'needs fc | ticket t7 ask n2')
    is(into(gone(out(tapRow(board(columns), ticket('t5'))), 'fc', ticket('t5')), 'board'), 'board fc', 'board fc | nothing')
  }
})

test('the chat over the work, the menu and a fold leave nothing', () => {
  for (const columns of [1, 2]) {
    const s = tapRow(toWork(opens(columns)), need(login)), read = at => needsNow(at, 'fc', [key]), was = read(s)
    for (const after of [swipeDown(tapStrip(was)), swipeDown(read(tapStrip(s))), back(holdStrip(was)), turn(turn(was, 3 - columns), columns)]) assert.deepEqual(after, was)
  }
  // Folded, the one opened unasked is not on show, so the next read closes it.
  const folded = fold(needsNow(toWork(opens(2)), 'fc', [key]))
  shows(unfold(folded), 'needs fc | ticket t5')
  shows(unfold(needsNow(folded, 'fc', [key])), 'needs fc | ticket t7 ask n2')
})

test('a question newer than the list as last read is asked, not gone', () => {
  for (const columns of [1, 2]) for (const [asked, page, after] of [[{ id: 'n9', ticket: null }, 'need n9', 'need n9 gone'], [{ id: 'n9', ticket: 't9' }, 'ticket t9 ask n9', 'ticket t9']]) {
    const link = { workspace: 'fc', thing: need(asked) }, on = words => either(columns, words, `needs fc | ${words}`)
    const warm = opens(columns), kept = tapRow(toWork(warm), need(login))
    // Tapped in the running app, and from a launch that kept what was last read.
    for (const before of [warm, kept, launch({ workspaces: ['fc'], last: 'fc', columns, kept })]) {
      const s = follow(before, link)
      shows(s, on(page))
      // A read that was under way knows nothing of it. The next one does.
      const late = needsNow(s, 'fc', [photo], before.opens)
      shows(late, on(page))
      shows(needsNow(late, 'fc', [photo, asked]), on(page))
      shows(needsNow(late, 'fc', [photo]), on(after))
      // Tapped again, it is asked until the list is read again.
      shows(follow(needsNow(late, 'fc', [photo]), link), on(page))
      // It can be answered before any read has it.
      const done = answer(s, 'n9')
      shows(done, on('ticket t5 ask n1'))
      shows(needsNow(done, 'fc', [photo]), on('ticket t5 ask n1'))
    }
    // Before anything was read at all, there is no next.
    shows(answer(follow(launch({ workspaces: ['fc'], last: null, columns }), link), 'n9'), either(columns, 'needs fc', 'needs fc | nothing'))
    // Kept over a launch, the first read of that launch says whether it is still there.
    const again = launch({ workspaces: ['fc'], last: 'fc', columns, kept: follow(kept, link) })
    shows(toWork(again), on(page))
    shows(toWork(needsNow(again, 'fc', [photo])), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
  }
})

test("the orchestrator's question, once known for one, moves nobody who has left it", () => {
  for (const columns of [1, 2]) {
    const cold = follow(launch({ workspaces: ['fc', 'verdela'], last: null, columns }), { workspace: 'fc', thing: need(plan) })
    const read = s => needsNow(s, 'fc', [photo, plan])
    // Still on it, with the strip's menu open: the chat, and no menu.
    const chat = read(holdStrip(cold))
    shows(chat, either(columns, 'chat fc', 'workspaces | chat fc'))
    assert.equal(chat.menu, false)
    // Typing in a ticket of the Board.
    const typing = type(tapRow(tapTab(cold, 'board'), ticket('t1')), 'ticket:t1', 'half')
    shows(read(typing), say(typing))
    assert.equal(read(typing).spaces.fc.typed['ticket:t1'], 'half')
    shows(tapTab(read(typing), 'needs'), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
    // In the chat over the work: it stays over it, and the work is there under it.
    shows(read(tapStrip(cold)), either(columns, 'needs fc | over: chat fc', 'needs fc | ticket t5 ask n1 | over: chat fc'))
    // In another workspace, from the question or from the Board: this one's work is kept.
    for (const s of [cold, typing]) {
      const away = swipeStrip(s, 1), after = read(away)
      shows(after, say(away))
      assert.deepEqual([after.spaces.fc.level, after.spaces.fc.place], ['work', s.spaces.fc.place])
    }
  }
})

test("a question that isn't known to be an agent's isn't opened by itself, nor followed to the chat", () => {
  const early = { ...plan, orchestrator: undefined, unsure: true }
  for (const columns of [1, 2]) {
    const s = needsNow(toWork(launch({ workspaces: ['fc'], last: 'fc', columns })), 'fc', [early])
    shows(s, either(columns, 'needs fc', 'needs fc | nothing'))
    assert.equal(countOf(s, 'fc'), 1)
    shows(needsNow(s, 'fc', [plan]), either(columns, 'needs fc', 'needs fc | nothing'))
    // Opened by itself, and then the orchestrator's: it closes, and the next opens.
    const first = needsNow(toWork(launch({ workspaces: ['fc'], last: 'fc', columns })), 'fc', [{ ...plan, orchestrator: false }, photo])
    shows(needsNow(first, 'fc', [plan, photo]), either(columns, 'needs fc', 'needs fc | ticket t5 ask n1'))
    // Answered from its notification, the list's first comes after it.
    shows(answer(tapRow(needsNow(s, 'fc', [early, photo]), need(early)), 'n4'), 'ticket t5 ask n1'.replace(/^/, columns === 2 ? 'needs fc | ' : ''))
  }
})

test('each workspace keeps its place, item, scroll and typed words', () => {
  for (const columns of [1, 2]) {
    let s = tapRow(scrolled(board(columns), 'list', { line: 't4', into: 9 }), ticket('t5'))
    s = type(scrolled(s, 'page', { line: 'x', into: 2 }), 'ticket:t5', 'half')
    const was = s.spaces.fc
    s = back(back(swipeStrip(s, 1)) ?? s) ?? s
    s = type(tapWorkspace(s, 'idea'), 'chat', 'other')
    assert.deepEqual(s.spaces.fc, was)
  }
})

// Random sequences, the same ones each time.

const random = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const ALL = ['a', 'b', 'c', 'd']
/// Every id says whose it is, so a thing beside another workspace's list is seen.
const items = w => [
  need({ id: `${w}-n1`, ticket: `${w}-t1` }), need({ id: `${w}-n2`, ticket: null }), ticket(`${w}-t1`), ticket(`${w}-t2`),
  { kind: 'landing', id: `${w}-l1`, ticket: `${w}-t1` }, { kind: 'landing', id: `${w}-l2`, ticket: null }, { kind: 'agent', id: `${w}-a1`, ticket: `${w}-t2` },
  { kind: 'plan' }, { kind: 'runner' }, { kind: 'account' }, { kind: 'device' },
]

/// `read` is told when the newest read of each workspace began.
function moves(r, read = {}) {
  const pick = from => from[Math.floor(r() * from.length)], some = from => from.filter(() => r() < 0.6)
  const thing = w => r() < 0.7 ? pick(items(w)) : pick([{ kind: 'chat' }, { kind: 'list', place: pick(PLACES) }, need({ id: `${w}-n3`, ticket: null })])
  const waits = w => some([{ id: `${w}-n1`, ticket: `${w}-t1` }, { id: `${w}-n2`, ticket: null }, { id: `${w}-n3`, ticket: null, orchestrator: true }])
  const w = pick(ALL)
  return {
    tapWorkspace: s => tapWorkspace(s, w), fullScreen, toWork, toWorkspaces, tapStrip, swipeDown, holdStrip, ask, unask, fold, unfold,
    besides: s => besides(s, s.columns === 2 && r() < 0.6), used: s => used(s, r() < 0.5),
    tapRow: s => {
      const { level, tab, columns } = shown(s)
      // Only a row that is there.
      const list = columns.find(c => c.kind === 'list')
      if (level !== 'work' || !tab || !list) return s
      const those = tab === 'needs' ? needRows(s.spaces[s.at]).map(need) : items(s.at).filter(item => placeOf(item) === tab)
      return those.length ? tapRow(s, pick(those)) : s
    },
    tapTab: s => tapTab(s, pick(PLACES)), showPart: s => showPart(s, pick(['changes', 'terminal', null])),
    follow: s => r() < 0.9 ? follow(s, { workspace: w, thing: thing(w) }) : follow(s, { workspace: null, thing: { kind: pick(['account', 'runner', 'device', 'workspaces']) } }),
    swipeStrip: s => swipeStrip(s, pick([1, -1])), pickWorkspace: s => pickWorkspace(s, w), back: s => back(s) ?? s,
    answer: s => answer(s, `${w}-n${pick([1, 2, 3])}`), needsNow: s => {
      // It may have begun before the last things were opened.
      const begun = r() < 0.5 ? s.opens : Math.max(0, s.opens - Math.floor(r() * 3))
      read[w] = Math.max(read[w] ?? 0, begun)
      return needsNow(s, w, waits(w), begun)
    },
    gone: s => gone(s, w, pick(items(w))),
    workspacesNow: s => r() < 0.3 ? workspacesNow(s, some(ALL)) : workspacesNow(s, ALL), turn: s => turn(s, pick([1, 2])),
    type: s => type(s, pick(['chat', 'search', `ticket:${w}-t1`]), 'x'), sent: s => sent(s, w, 'chat'),
    scrolled: s => scrolled(s, pick(['workspaces', 'chat', 'list', 'page']), { line: 'x', into: 1 }),
    signOut: s => r() < 0.1 ? launch({ workspaces: ALL, last: pick([w, null]), columns: signOut(s).columns, ...(r() < 0.5 && { kept: s }) }) : s,
  }
}

function holds(s, read) {
  const now = shown(s), { columns, over, level, tab } = now
  assert.ok(columns.length === 1 || (columns.length === 2 && s.columns === 2) || (columns.length === 3 && s.beside))
  assert.ok(!s.beside || s.columns === 2)
  assert.equal(level, levelOf(s))
  // One workspace's things alone.
  const whose = new Set(columns.flatMap(c => c.kind === 'workspaces' ? [] : c.workspace ?? []).concat(over ?? []))
  assert.ok(whose.size <= 1 && [...whose].every(w => w === s.at))
  const kinds = columns.map(c => c.kind)
  if (level === 'work') {
    assert.ok(!kinds.includes('workspaces') && kinds.indexOf('chat') === (s.beside ? 2 : -1), 'the orchestrator is a column in Work only as the last, by itself')
    assert.equal(now.strip, !s.beside && over === null, 'a strip, but not beside the chat')
    assert.equal(over === null, tab !== null)
    const page = columns.find(c => c.kind === 'page'), list = columns.find(c => c.kind === 'list')
    if (page) {
      assert.equal(placeOf(page.item), page.place)
      for (const { id } of [page.item, page.page]) assert.ok(id === undefined || id.startsWith(`${s.at}-`), 'an item is of the workspace on show')
      // A question that is no longer one isn't at the top of its ticket.
      if (page.page.ask) assert.ok(needRows(s.spaces[s.at]).some(({ id }) => id === page.page.ask) || s.spaces[s.at].lists.needs.open.nth > (read[s.at] ?? -1))
    }
    if (s.columns === 2) {
      assert.deepEqual(kinds.slice(0, 2), ['list', page ? 'page' : 'nothing'])
      assert.deepEqual(list.chosen, page?.item ?? null)
      if (page) assert.equal(page.place, list.place)
      else if (list.place === 'needs') assert.equal(needRows(s.spaces[s.at]).length, 0, 'Needs you has the first one open')
    }
  } else {
    assert.ok(!kinds.includes('list') && !kinds.includes('page') && over === null && tab === null && !now.menu)
  }
  // What has gone is kept only at the list the person is at.
  for (const [id, space] of Object.entries(s.spaces)) for (const place of PLACES) {
    if (space.lists[place].open?.gone) assert.ok(id === s.at && level === 'work' && place === space.place, `${place} of ${id} keeps what has gone`)
  }
  // Using the chat that shows moves no column, and a fold then keeps it.
  if (kinds.includes('chat') && !s.beside) for (const used of [type(s, 'chat', 'y'), scrolled(s, 'chat', { line: 'y', into: 2 })]) {
    assert.deepEqual(shown(used).columns, columns)
    assert.equal(levelOf(fold(used)), 'chat')
  }
  // An arrow only where Back goes somewhere, and in the lists only from what one column has over its list. Back goes
  // somewhere else each time, and ends.
  const path = []
  for (let at = s, next; (next = back(at)); at = next) {
    const see = shown(at)
    assert.equal(see.back, see.level === 'work' ? at.columns === 1 && see.over === null && see.columns[0].kind === 'page' : true)
    assert.notDeepEqual({ ...shown(next), back: null }, { ...see, back: null })
    path.push(next)
    assert.ok(path.length <= 6)
  }
  assert.equal(shown(path.at(-1) ?? s).back, false)
  if (!s.beside) assert.notEqual(levelOf(path.at(-1) ?? s), 'work')
  // A fold and back changes nothing but the columns.
  if (s.beside) return
  const other = turn(s, 3 - s.columns)
  assert.deepEqual([other.at, levelOf(other), other.spaces[s.at]?.place], [s.at, levelOf(s), s.spaces[s.at]?.place])
  if (s.columns === 2) assert.deepEqual(unfold(other), s)
  else assert.deepEqual(shown(fold(other)), now)
}

test('beside the lists the chat has the last column to itself, and every action keeps it there', () => {
  let s = besides(opens(2, { kept: { full: true, spaces: {} } }), true)
  shows(s, 'needs fc | ticket t5 ask n1 | chat fc')
  assert.deepEqual([shown(s).strip, shown(s).over, shown(s).back], [false, null, false])
  s = tapRow(tapTab(s, 'board'), ticket('t9'))
  for (const change of [tapStrip, ask, swipeDown, toWork, s => back(s) ?? s, s => swipeStrip(s, 1), s => follow(s, { workspace: null, thing: { kind: 'chat' } })]) shows(change(s), 'board fc | ticket t9 | chat fc')
  shows(tapTab(s, 'landings'), 'landings fc | nothing | chat fc')
  // Back has nowhere up to go. By a key it closes the ticket, and leaves the list.
  assert.equal(back(s), null)
  shows(backByKey(s), 'board fc | nothing | chat fc')
  assert.equal(backByKey(backByKey(s)), null)
})

test('Ask beside the lists puts the ticket on the message, and moves nothing', () => {
  const s = tapRow(tapTab(besides(opens(2), true), 'board'), ticket('t9'))
  assert.equal(askable(s), 't9')
  assert.equal(ask(s).spaces.fc.about, 't9')
  assert.deepEqual(shown(ask(s)), shown(s))
})

test('crossing the size and back keeps what is opened and typed, and shows what was used last', () => {
  const s = type(tapRow(tapTab(besides(opens(2), true), 'board'), ticket('t9')), 'chat', 'half a')
  const { lists, typed } = s.spaces.fc
  for (const [change, two, one] of [[s => used(s, false), 'board fc | ticket t9', 'ticket t9'], [s => used(s, true), 'board fc | ticket t9 | over: chat fc', 'ticket t9 | over: chat fc']]) {
    const now = change(s), less = besides(now, false), least = fold(now)
    shows(less, two)
    shows(least, one)
    for (const again of [besides(less, true), besides(unfold(least), true)]) {
      shows(again, 'board fc | ticket t9 | chat fc')
      assert.deepEqual([again.spaces.fc.lists, again.spaces.fc.typed], [lists, typed])
    }
  }
  // Just opened, or used and then nothing else: the chat it opened on.
  shows(besides(besides(opens(2, { kept: { full: true, spaces: {} } }), true), false), 'chat fc')
})

test('beside the chat, what a key does in the work is what was used last, with no touch on it', () => {
  const wide = () => besides(opens(2, { kept: { full: true, spaces: {} } }), true)
  for (const start of [wide(), used(wide(), true), used(tapTab(wide(), 'board'), true)]) for (const s of [tapTab(start, 'board'), tapTab(tapTab(start, 'landings'), 'board')]) {
    shows(besides(s, false), 'board fc | nothing')
    shows(fold(s), 'board fc')
    shows(turn(s, 1), 'board fc')
  }
  // The same list again, a part of its ticket, and what is open closed.
  shows(besides(tapTab(wide(), 'needs'), false), 'needs fc | ticket t5 ask n1')
  const open = used(tapRow(tapTab(wide(), 'board'), ticket('t9')), true)
  assert.equal(shown(besides(showPart(open, 'changes'), false)).over, null)
  shows(besides(closeOpen(open), false), 'board fc | nothing')
})

test('no sequence of actions breaks a rule', () => {
  const seen = new Set()
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed), done = [], read = {}
    let s = launch({ workspaces: ALL, last: seed % 5 ? 'a' : null, columns: 1 + seed % 2 })
    for (let i = 0; i < 120; i++) {
      const all = moves(r, read), name = Object.keys(all)[Math.floor(r() * Object.keys(all).length)]
      const next = all[name](s)
      done.push(name)
      // A launch reads everything anew.
      if (name === 'signOut' && next !== s) for (const id of ALL) delete read[id]
      try {
        holds(next, read)
        // Whoever comes to a list from elsewhere finds nothing there that has gone.
        const from = s.spaces[s.at], to = next.spaces[next.at]
        if (levelOf(next) === 'work' && (levelOf(s) !== 'work' || s.at !== next.at || from.place !== to.place)) assert.ok(!to.lists[to.place].open?.gone, 'arrived at what has gone')
      } catch (e) { e.message = `seed ${seed}, after ${done.slice(-12).join(', ')}: ${e.message}`; throw e }
      // What the runner says moves nobody, but from the orchestrator's own question to its chat.
      if (name === 'needsNow' || name === 'gone') for (const id of s.order) {
        const asked = id === s.at && shown(s).columns.some(c => c.kind === 'page' && c.item.id === `${id}-n3`)
        if (!asked) assert.deepEqual([next.spaces[id].level, next.spaces[id].place], [s.spaces[id].level, s.spaces[id].place], `seed ${seed}: ${name} moved ${id}`)
      }
      if (next !== s) seen.add(name)
      s = next
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(moves(random(0))).sort(), 'every action did something')
})

test("a workspace's name", () => {
  const of = (id, name, repository, runner = 'mini', prefix = id) => ({ id, name, repository, runner, prefix })
  const called = (...those) => [...workspaceNames(those)].sort(([a], [b]) => a < b ? -1 : 1).map(([, { name, detail }]) => detail ? `${name} (${detail})` : name)
  // Main goes by its repository, and any other by its own.
  assert.deepEqual(called(of('a', 'Main', 'farcooler'), of('b', 'Billing', 'farcooler'), of('c', 'Main', 'verdela'), of('d', ' ', 'lovubot')), ['farcooler', 'Billing', 'verdela', 'lovubot'])
  // Two of one name: by the repository, the runner, or, for two clones, the prefix.
  assert.deepEqual(called(of('a', 'Billing', 'farcooler'), of('b', 'Billing', 'verdela')), ['Billing (farcooler)', 'Billing (verdela)'])
  assert.deepEqual(called(of('a', 'Main', 'farcooler', 'mini'), of('b', 'Main', 'farcooler', 'studio')), ['farcooler (mini)', 'farcooler (studio)'])
  assert.deepEqual(called(of('a', 'Main', 'farcooler', 'mini', 'ov'), of('b', 'Main', 'farcooler', 'mini', 'fc')), ['farcooler (ov)', 'farcooler (fc)'])
  assert.deepEqual(called(of('a', 'Main', 'x', 'mini', 'ov'), of('b', 'Main', 'x', 'mini', 'fc'), of('c', 'Main', 'x', 'studio', 'ov')), ['x (mini · ov)', 'x (mini · fc)', 'x (studio · ov)'])
  assert.deepEqual(called(of('a', 'Main', '')), ['Main'])
})

test('beside the chat its head lists the workspaces, and one chosen shows its lists with its own chat beside them', () => {
  const s = tapTab(besides(opens(2, { kept: { full: true, spaces: {} } }), true), 'board'), menu = holdStrip(s)
  assert.deepEqual([shown(menu).menu, shown(menu).strip], [true, false])
  assert.deepEqual(back(menu), s)
  const other = menu.order.find(id => id !== s.at), there = pickWorkspace(menu, other), { columns, menu: still } = shown(there)
  assert.deepEqual([columns.at(-1), still], [{ kind: 'chat', workspace: other }, false])
  assert.ok(columns.every(column => !column.workspace || column.workspace === other))
  assert.deepEqual(shown(pickWorkspace(there, s.at)), shown(s))
})

test('Workspaces, in a window that grew to have the chat\'s own column, stays as the chat beside it is used', () => {
  const s = besides(turn(back(opens(1)), 2), true), kinds = s => shown(s).columns.map(({ kind }) => kind)
  assert.deepEqual(kinds(s), ['workspaces', 'chat'])
  assert.deepEqual(kinds(type(s, 'chat', 'x')), ['workspaces', 'chat'])
  assert.deepEqual(kinds(tapWorkspace(s, s.at)), ['list', 'page', 'chat'])
})
