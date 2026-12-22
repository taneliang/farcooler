import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { webcrypto } from 'node:crypto'
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
const require = createRequire(import.meta.url)
const { WorkflowSessionPort, workflowJSON } = require(path.resolve(process.argv[2], 'workflow-session.js'))
const fixture = JSON.parse(fs.readFileSync('crates/client/src/testdata/workflow-presentation.json', 'utf8'))[0].response.card
const maximum = '18446744073709551615'
const snapshot = JSON.stringify({ host: 'actual-host', presentation: fixture }).replace(/"revision":\d+/, '"revision":18446744073709551614').replace(/"epoch":\d+/, '"epoch":'+maximum)
assert.equal(workflowJSON(snapshot).presentation.epoch, maximum)
assert.equal(workflowJSON('{"label":"max 18446744073709551615 \\\"123\\\"","negative":-18446744073709551615}').negative, '-'+maximum)
const data = new Map()
const saved = () => [...data.values()].flatMap(raw => JSON.parse(JSON.parse(raw).payload).entries)
const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) }
let actualHost = 'actual-host'
let account = 'account', available = true, sessionID = 1, preparations = 0, submits = [], fail = true
const prepared = { schema: 1, workspace: fixture.workspace, json: '{"mutation":{"epoch":'+maximum+'},"id":"opaque"}' }
const session = { generation: 1, async workflow_call(method, raw) {
  const args = JSON.parse(raw)
  if (method === 'workflow.snapshot') { assert.equal(args.style, 'web'); return snapshot.replace('actual-host', actualHost) }
  if (method === 'workflow.prepare_selection') {
    preparations++; assert.equal(args.style, 'web')
    assert.equal(args.revision, '18446744073709551614'); assert.equal(args.epoch, maximum)
    assert.deepEqual(args.action, fixture.runs[0].actions[0])
    assert.equal(saved().some(e => e.attempts === 0), true)
    return JSON.stringify({ kind: 'Mutation', prepared })
  }
  assert.equal(method, 'workflow.submit_action')
  assert.deepEqual(args.prepared, prepared, 'opaque Prepared must cross submit unchanged')
  assert.equal(saved().some(e => e.prepared?.json.includes(maximum)), true, 'prepared persisted before submit')
  submits.push({ sessionID: this.generation, raw })
  if (fail) throw new Error('discarded answer')
  return '{"receipt":{"revision":'+maximum+'}}'
} }
let activeSession = session
const current = () => available ? {account,host:'configured-alias',session:activeSession} : null
const exclusive = async (_key, body) => body()
let port = new WorkflowSessionPort(current, storage, exclusive)
const view = await port.read(fixture.workspace)
assert.equal(view.revision, '18446744073709551614')
const [item, action] = [fixture.runs[0].item, fixture.runs[0].actions[0]]
const press = on => on.dispatch(fixture.workspace, item, action)
const unsettled = () => saved().filter(e => e.phase === 'prepared' || e.phase === 'preparing').length
await assert.rejects(press(port))
assert.equal(preparations, 1); assert.equal(unsettled(), 1)
// Reconnect the same adapter, then restore a new process object. Each
// transport records its own identity, so a stale captured Session is detectable.
sessionID = 2; activeSession = {generation:2,workflow_call:session.workflow_call}
await port.read(fixture.workspace); assert.equal(submits.length, 1, 'reconnect/read cannot replay')
await assert.rejects(press(port))
port = new WorkflowSessionPort(current, storage, exclusive); sessionID = 3; activeSession = {generation:3,workflow_call:session.workflow_call}
await port.read(fixture.workspace); assert.equal(submits.length, 2, 'process restoration cannot replay')
await assert.rejects(press(port))
assert.equal(unsettled(), 1, 'three failed invocations cannot permanently ban the identical retained command')
fail = false
assert.equal(await press(port), '{"receipt":{"revision":'+maximum+'}}')
assert.equal(submits.length, 4); assert.equal(new Set(submits.map(s=>s.raw)).size, 1); assert.equal(preparations, 1)
assert.deepEqual(submits.map(s=>s.sessionID), [1,2,3,3]); assert.equal(unsettled(), 0)
assert.equal(await press(port), '{"receipt":{"revision":'+maximum+'}}'); assert.equal(submits.length, 4, 'an answered press is not resent')
account = 'other-account'; fail = true; await port.read(fixture.workspace); await assert.rejects(press(port)); assert.equal(preparations, 2, 'another account has its own journal')
account = 'account'; actualHost = 'different-actual-server'; await port.read(fixture.workspace)
await assert.rejects(press(port)); assert.equal(preparations, 3, 'same alias on a different actual server has its own journal')
available = false; await assert.rejects(port.read(fixture.workspace))
// A storage refusal prevents even prepare (and therefore every submit).
let calls = 0
const brokenSession = { async workflow_call() { calls++; return snapshot } }
const broken = new WorkflowSessionPort(() => ({ account: 'a', host: 'h', session: brokenSession }),
  { getItem: () => null, setItem: () => { throw new Error('disk full') } }, exclusive)
await broken.read(fixture.workspace)
await assert.rejects(press(broken)); assert.equal(calls, 1)
console.log('PASS lossless max-u64 snapshot/identity, whole Action, persisted-before-submit, discarded reply, process restoration, current-session resend, account isolation, storage refusal, no lifecycle replay')

// A lost prepare answer: nothing was submitted, so the next press starts over.
let lostPrepares = 0
const lostData = new Map()
const lostSession = {async workflow_call(method) {if(method === 'workflow.snapshot')return snapshot;lostPrepares++;throw Error('prepare reply lost')}}
const lostCurrent = () => ({account:'prepare-loss',host:'alias',session:lostSession})
const lostStorage = {getItem:k=>lostData.get(k)??null,setItem:(k,v)=>lostData.set(k,v)}
let lostPort = new WorkflowSessionPort(lostCurrent,lostStorage,exclusive)
await lostPort.read(fixture.workspace);await assert.rejects(press(lostPort))
lostPort = new WorkflowSessionPort(lostCurrent,lostStorage,exclusive);await lostPort.read(fixture.workspace)
await assert.rejects(press(lostPort));assert.equal(lostPrepares,2)
const [corruptKey,corruptValue]=[...lostData.entries()][0]
lostData.set(corruptKey,corruptValue.replace('preparing','complete'))
await assert.rejects(press(lostPort),/integrity/);assert.equal(lostPrepares,2)
console.log('PASS a lost prepare answer is prepared again, and a corrupt journal refuses')
