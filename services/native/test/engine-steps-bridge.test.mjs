// The app's own path to the engine's steps (ov-2237): its PushTransport never sees `runnerLink`, only `bridgedLink`,
// the DOM bridge, and the calls dom/GlacierCore.tsx answers on the component's side. Here, not in the web's tests,
// because the web may not read the app's runner or core folders.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PushTransport } from '@farcooler/glacier-core/protocol/push'
import { Store } from '@farcooler/glacier-core/store/store'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { runnerLink } from '@farcooler/web-client/glacier-link'

import { makeBridge } from '../src/core/bridge.ts'
import { bridgedLink } from '../src/runner/link.ts'
import { linkReads } from '../src/runner/link-reads.ts'

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('in the app, over the DOM bridge, the list follows the engine\'s steps as the plan\'s news says', async () => {
  let hear
  let steps = []
  let asked = 0
  const runner = {
    subscribe: listener => { hear = listener },
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    answer: async () => {},
    answerDecision: async () => {},
    workflow_call: async (_method, args) => {
      asked++
      const digest = steps.join()
      return JSON.stringify(JSON.parse(args).held === digest ? { digest } : { digest, agents: steps.map(id => ({ id })) })
    },
  }
  const project = {
    engineSteps: true,
    agents: request => {
      const { engine = [] } = JSON.parse(request)
      return JSON.stringify({ changes: { agent: { put: engine.map(({ id }) => ({ id, v: 1, terminal: id, label: id, glyph: 'run', rank: 0, step: true })) } } })
    },
    needs: () => '{"changes":{}}',
    reads: () => '{"first":[],"tabs":{}}',
    board: () => '{"changes":{}}',
  }
  const link = runnerLink(runner, project)
  const reads = linkReads(() => link)
  const calls = []
  const bridge = makeBridge((id, call, arg) => {
    calls.push(call)
    void reads[call](arg).then(out => bridge.answer({ id, out: JSON.stringify(out), computeMs: 0 }))
  })
  bridge.ready(1)
  const native = bridgedLink(bridge, 4)
  const transport = new PushTransport({ after: () => () => {} })
  transport.connect(native)
  link.subscribe(json => native.hear(json))
  const store = new Store()
  const sync = new Sync(store, transport)
  sync.want({ kind: 'agents', workspace: 'w' })
  const listed = () => [...store.read().server.agent.byId.keys()]
  const plan = async (next, workspace = 'w') => {
    steps = next
    hear(JSON.stringify({ kind: 'plan_changed', workspace }))
    await settle()
    await settle()
  }
  await settle()
  assert.deepEqual(listed(), [])
  await plan(['e1'])
  assert.deepEqual(listed(), ['e1'])
  await plan(['e2'])
  assert.deepEqual(listed(), ['e2'])

  // News that moved no step costs the small read, and none of the topic's. Another workspace's asks nothing.
  const linkReadCalls = () => calls.filter(call => call === 'linkRead').length
  const before = [asked, linkReadCalls()]
  await plan(['e2'])
  await plan(['e2'], 'other')
  assert.deepEqual([asked, linkReadCalls()], [before[0] + 1, before[1]])

  await plan([])
  assert.deepEqual(listed(), [])
  // Ends the lingering topic's timer, which would hold the process.
  sync.dispose()
})
