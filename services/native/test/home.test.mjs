// Home (ov-2095): what it lists, what each row leads to, and what a press of an answer is felt as.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import * as agents from '@farcooler/glacier-core/select/agents'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { nativeGlacier } from '../src/glacier.ts'
import { saysBriefly } from '../src/account/words.ts'
import { feltPages } from '../src/runner/pages.ts'
import { ICONS, SCREEN_ICONS } from '../src/shared/icons.ts'
import { ROOTS } from '../src/wiring/tab-names.ts'
import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')
const { agentWords, agentsListed, atWork, homeLines, WAY_ICONS } = load('src/screens/Home.tsx', {
  '@farcooler/glacier-core/select/agents': agents, '../shared/icons': { SCREEN_ICONS }, '../shared/theme': { space: {} }, 'react-native': { StyleSheet: { create: styles => styles } },
})
const WAYS = ['Plan', 'Runner', 'Account', 'Device']
const ways = ['head:ways', ...WAYS.map(id => `way:${id}`)]

test('Home has what no tab has: the agents at work, and the way to the rest', () => {
  assert.deepEqual(Object.keys(WAY_ICONS), WAYS)
  for (const icon of Object.values(WAY_ICONS)) assert.ok(ICONS[icon], icon)
  assert.deepEqual(homeLines(['x', 'y'], WAYS, true), ['head:agents', 'agent:x', 'agent:y', ...ways])
  assert.deepEqual(homeLines([], WAYS, true), ['head:agents', 'none:agents', ...ways])
  // A tab's own page has no row here (ov-2217).
  for (const page of Object.values(ROOTS)) assert.ok(!WAYS.includes(page), page)
})

test('a list not read yet never says that nothing is there', () => {
  assert.deepEqual(homeLines(null, WAYS, true), ['head:agents', 'reading:agents', ...ways])
  // With no connection, the line over the screen says why, and the ways on are still here.
  assert.deepEqual(homeLines(null, WAYS, false), ways)
  // What was read before the connection went stays.
  assert.deepEqual(homeLines(['x'], WAYS, false), ['head:agents', 'agent:x', ...ways])
})

test('an empty list still being read never says no agent is at work (ov-2237)', () => {
  const state = (status, cursor, ids = [], partial) => ({ topics: { 'agents:w': { status, cursor, partial } },
    server: { agent: { byId: new Map(ids.map((id, rank) => [id, { id, rank, workspace: 'w', terminal: id }])) } } })
  // The runner's word that there is none.
  assert.equal(agentsListed('w')(state('live', '1')), true)
  // A copy the app kept, or one being read again, with no agent in it.
  assert.equal(agentsListed('w')(state('resyncing', 'kept:5')), false)
  assert.equal(agentsListed('w')(state('opening', null)), false)
  // One whose engine steps aren't read yet.
  assert.equal(agentsListed('w')(state('live', '1', [], true)), false)
  assert.equal(agentsListed('w')(state('live', '1', ['a'], true)), true)
  // One with agents in it is shown meanwhile.
  assert.equal(agentsListed('w')(state('resyncing', 'kept:5', ['a'])), true)
})

test('a line never starts with the dot between who and what (ov-2237)', () => {
  assert.equal(agentWords('ov-1', 'A title', 'Builder paused').sub, 'ov-1\u00a0· Builder paused')
})

test('what Home says of the runner fits on a line, however the connection stands', () => {
  for (const status of [null, ...['live', 'stopped', 'lost', 'refused', 'dialing', 'closed', 'signing-in'].map(state => ({ state, why: 'host_key_changed', retryMs: 9000, workspaces: [] }))]) {
    const said = saysBriefly(status)
    assert.ok(said && said.length <= 30, `${status?.state}: ${said}`)
  }
  assert.equal(saysBriefly({ state: 'live', workspaces: [] }), 'Connected')
  assert.match(saysBriefly({ state: 'lost', why: 'lost', retryMs: 9000 }), /^Not connected/)
})

test('an agent at work is neither the orchestrator, a shell, one that stopped, nor another workspace\'s', () => {
  const each = [{ id: 'orch', orchestrator: true }, { id: 'one' }, { id: 'shell', shell: true }, { id: 'gone', stopped: true }, { id: 'other', workspace: 'v' }, { id: 'two' }]
  const byId = new Map(each.map((agent, rank) => [agent.id, { rank, workspace: 'w', terminal: agent.id, ...agent }]))
  assert.deepEqual(atWork('w')({ server: { agent: { byId } } }), ['one', 'two'])
})

test('an answer is felt as it is pressed, and once more when the runner refuses it', async () => {
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, { need: { put: ['a', 'b'].map(id => ({ id, v: 1, runner: '', group: 'yours', groupTitle: '', groupOrder: 0, rank: 0, key: '', title: id, about: '', body: id, counted: true, glyph: 'ask', since: 0, answers: [] })) } })
  let answer
  runner.onWrite = () => new Promise((done, fail) => { answer = { done, fail } })
  const felt = []
  const glacier = nativeGlacier(runner, what => felt.push(what))
  const press = { how: 'ask', ask: 'a', terminal: 't', option: 'yes' }
  const taken = glacier.actions.answer('a', press)
  assert.deepEqual(felt, ['answered'], 'before the runner has it')
  while (!answer) await null
  answer.done(null)
  assert.equal(await taken, true)
  assert.deepEqual(felt, ['answered'])
  answer = undefined
  const refused = glacier.actions.answer('b', press)
  while (!answer) await null
  answer.fail(Object.assign(new Error('refused'), { code: 'conflict' }))
  assert.equal(await refused, false)
  assert.deepEqual(felt, ['answered', 'answered', 'refused'])
  glacier.dispose()
})

test('approving changes is felt as an answer is, and nothing else a page asks', async () => {
  const felt = []
  let said = { out: '' }
  const pages = feltPages({ link: 3, onLink() {}, listen() {}, ask: async () => said }, what => felt.push(what))
  assert.equal(pages.link, 3)
  for (const call of ['pageReview', 'pageWrite', 'pageAttach']) await pages.ask(call, {})
  assert.deepEqual(felt, [])
  await pages.ask('pageApprove', {})
  said = { said: 'It has moved on.' }
  assert.deepEqual(await pages.ask('pageApprove', {}), said)
  assert.deepEqual(felt, ['answered', 'answered', 'refused'])
})

test('both systems play their own haptic for each, and the app asks for no permission to vibrate', () => {
  const swift = read('modules/fc-device/ios/FcDeviceModule.swift'), kotlin = read('modules/fc-device/android/src/main/java/dev/farcooler/device/FcDeviceModule.kt')
  for (const source of [swift, kotlin]) assert.match(source, /Function\("feel"\)[^]*what == "refused"/)
  assert.match(swift, /notificationOccurred\(\.error\)[^]*UIImpactFeedbackGenerator/)
  assert.match(kotlin, /HapticFeedbackConstants\.REJECT[^]*HapticFeedbackConstants\.CONFIRM/)
  assert.doesNotMatch(read('app.json'), /VIBRATE/)
  // One place each: the store's answers, and a page's approval.
  assert.match(read('src/wiring/connection.ts'), /FcDevice\.feel\?\./)
  assert.match(read('src/wiring/pages.ts'), /FcDevice\.feel\?\./)
})

test('an agent\'s row says which ticket, and one on none says its own name', () => {
  assert.deepEqual(agentWords('Claude · Opus', 'Keep the tab', 'Building'), { title: 'Keep the tab', sub: 'Claude · Opus\u00a0· Building' })
  assert.deepEqual(agentWords('Claude · Opus', 'Keep the tab', undefined), { title: 'Keep the tab', sub: 'Claude · Opus' })
  assert.deepEqual(agentWords('Claude · Opus', undefined, 'Building'), { title: 'Claude · Opus', sub: 'Building' })
  // A terminal named for its ticket isn't said twice.
  assert.deepEqual(agentWords('Keep the tab', 'Keep the tab', 'Building'), { title: 'Keep the tab', sub: 'Building' })
})

test('a developer\'s address is shown to no one who isn\'t connected (ov-2224)', () => {
  const origin = 'http://127.0.0.1:7433'
  const { runnerCalled } = load('src/screens/Runner.tsx', { 'react-native': { StyleSheet: { create: styles => styles } }, '../shared/theme': { space: {} }, '../runner/choice': { originOf: address => address.startsWith(origin) ? origin : null } })
  assert.equal(runnerCalled(null, false), null)
  for (const address of [`${origin}/#launch=abc`, 'http://192.168.1.4:9/odd']) assert.equal(runnerCalled({ address }, false), null, address)
  assert.deepEqual(runnerCalled({ address: `${origin}/#launch=abc` }, true), { title: 'Address', value: origin })
  assert.deepEqual(runnerCalled({ address: 'studio' }, false), { title: 'Name', value: 'studio' })
})
