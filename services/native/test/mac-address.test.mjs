// The addresses the Mac's window comes back to (ov-2263). Its pointer, trackpad, clipboard and scene delegate are
// Swift, which only a Mac runs.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { follow, fullScreen, launch, needsNow, openIn, shown, showPart, tapRow, tapStrip, tapTab, toWork } from '../../glacier-core/src/select/navigation.ts'
import { linkTo } from '../src/links.ts'
import { addressShowing, arrive } from '../src/mac/address.ts'

const start = () => launch({ workspaces: ['main', 'other'], last: 'main', columns: 2 })

test('a kept address says the ticket, its tab, the agent and the workspace, and reads back as it was', () => {
  const address = 'fcwindow://ticket/ov%201?tab=terminal&agent=t-9&workspace=other'
  assert.deepEqual(linkTo(address, []), { workspace: 'other', thing: { kind: 'ticket', id: 'ov 1' }, look: { part: 'terminal', agent: 't-9' } })
  assert.equal(addressShowing(follow(start(), linkTo(address, []))), address)
})

test('what the window showed is what it comes back to', () => {
  const again = shown => {
    const link = linkTo(addressShowing(shown), [])
    return addressShowing(follow(start(), link))
  }
  const chat = start()
  assert.equal(addressShowing(chat), 'fcwindow://orchestrator?workspace=main')
  const ticket = follow(start(), { workspace: 'other', thing: { kind: 'ticket', id: 'x' }, look: { part: 'changes' } })
  const list = follow(start(), { workspace: 'main', thing: { kind: 'list', place: 'landings' } })
  for (const shown of [chat, ticket, list]) assert.equal(again(shown), addressShowing(shown))
  assert.equal(openIn(follow(start(), linkTo(addressShowing(ticket), [])), 'board').part, 'changes')
})

/// Closed and opened again: the app as it launches, then what was written down.
const reopened = (nav, columns = 2) => arrive(launch({ workspaces: ['main', 'other'], last: 'main', columns }), linkTo(addressShowing(nav), []))
const listed = (place, columns = 2) => tapTab(toWork(launch({ workspaces: ['main', 'other'], last: 'main', columns })), place)

test('a row opened from any list reopens on that list, as the same page', () => {
  const rows = [
    ['needs', { kind: 'need', id: 'n 1', ticket: 't&1' }],
    ['needs', { kind: 'need', id: 'n2', ticket: null }],
    ['board', { kind: 'ticket', id: 't1' }],
    ['landings', { kind: 'landing', id: 'l1', ticket: 't1' }],
    ['landings', { kind: 'landing', id: 'l2', ticket: null }],
    ['home', { kind: 'agent', id: 'a1', ticket: 't1' }],
    ['home', { kind: 'plan' }], ['home', { kind: 'runner' }], ['home', { kind: 'account' }], ['home', { kind: 'device' }],
  ]
  for (const columns of [1, 2]) {
    for (const [place, item] of rows) {
      const nav = tapRow(listed(place, columns), item)
      const again = reopened(nav, columns)
      assert.deepEqual(shown(again).columns, shown(nav).columns, `${place} ${item.kind} in ${columns}`)
      assert.equal(shown(again).tab, place)
    }
  }
})

test('the tab of a ticket comes back too, and an engine step\'s row still has no terminal', () => {
  const step = tapRow(listed('home'), { kind: 'agent', id: 'a1', ticket: 't1' }, { agent: null })
  assert.equal(openIn(reopened(step), 'home').agent, null)
  const landing = showPart(tapRow(listed('board'), { kind: 'ticket', id: 't1' }), 'landing')
  assert.equal(openIn(reopened(landing), 'board').part, 'landing')
  const brief = showPart(tapRow(listed('needs'), { kind: 'need', id: 'n1', ticket: 't1' }), 'brief')
  assert.deepEqual(shown(reopened(brief)).columns[1].page, { kind: 'ticket', id: 't1', part: 'brief', agent: null, ask: 'n1' })
})

test('a question that opened by itself is the list, which opens it again', () => {
  const waiting = [{ id: 'n1', ticket: 't1' }]
  const nav = needsNow(listed('needs'), 'main', waiting, 0)
  assert.equal(openIn(nav, 'needs').chosen, false)
  assert.equal(addressShowing(nav), 'fcwindow://needs?workspace=main')
  assert.deepEqual(shown(needsNow(reopened(nav), 'main', waiting, 0)).columns, shown(nav).columns)
})

test('a chat keeps what is behind it, and whether it is over that', () => {
  const work = tapRow(listed('needs'), { kind: 'need', id: 'n1', ticket: 't1' })
  const over = tapStrip(work)
  assert.deepEqual(shown(reopened(over)), shown(over))
  const chat = fullScreen(follow(work, { workspace: 'main', thing: { kind: 'chat' } }))
  const again = reopened(chat)
  assert.equal(shown(again).level, 'chat')
  assert.deepEqual(shown(toWork(again)).columns, shown(toWork(chat)).columns)
})

test('only the app\'s own kept addresses may say a workspace: another app\'s link may not', () => {
  assert.deepEqual(linkTo('farcooler://ticket/x?workspace=other&agent=a&from=need&row=n', []), { workspace: null, thing: { kind: 'ticket', id: 'x' } })
  assert.deepEqual(linkTo('farcooler://orchestrator?behind=fcwindow%3A%2F%2Fboard&over=1', []), { workspace: null, thing: { kind: 'chat' } })
  assert.equal(linkTo('farcooler://need/n1', []), null)
})
