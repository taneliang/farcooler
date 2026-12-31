// The Mac's first open (ov-2302): when it asks for a sign-in before showing anything, what Return presses there, and that
// only asking there gets the stand-in runner's lists.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { asking, lasting, next, returnKeys, sampling, welcomes } from '../src/mac/welcome.ts'

const app = resolve(import.meta.dirname, '..')
const me = {}, out = { mac: true, address: null, remote: false, phone: null, sample: null, run: false }

test('a Mac with no runner in use asks first, and no other device does', () => {
  assert.equal(welcomes(out), true)
  assert.equal(welcomes({ ...out, phone: me }), true, 'signed in with no runner chosen would show the stand-in too')
  assert.equal(welcomes({ ...out, mac: false }), false, 'the iPhone, the iPad and Android open as they did')
  assert.equal(welcomes({ ...out, phone: me, remote: true }), false)
  assert.equal(welcomes({ ...out, address: 'http://127.0.0.1:1/#t' }), false, 'a runner link that was said yes to')
  assert.equal(welcomes({ ...out, run: true }), false, "the walks' launches")
})

test('sample data lasts until someone signs in or out', () => {
  const signedOut = asking(null), signedIn = asking(me)
  assert.equal(welcomes({ ...out, sample: signedOut }), false)
  assert.equal(welcomes({ ...out, phone: me, sample: signedOut }), true, 'signing in ends it')
  assert.equal(sampling({ phone: me, sample: signedIn }), true)
  assert.equal(welcomes({ ...out, sample: signedIn }), true, 'signing out ends it')
  assert.equal(sampling({ phone: null, sample: null }), false)
})

test('sample data asked for signed out does not come back on signing out', () => {
  // As App.tsx holds it: asked for, then kept or dropped at each change of who is signed in.
  let sample = asking(null)
  for (const phone of [null, me]) sample = lasting(sample, phone)
  assert.equal(sample, null, 'signing in drops it')
  sample = lasting(sample, null)
  assert.equal(welcomes({ ...out, sample }), true, 'signed out again, the app opens on signing in')
  const still = asking(null)
  assert.equal(lasting(still, null), still, 'and it stays while nobody signs in')
})

test('Return signs in, then uses the passkey, then opens the first runner', () => {
  assert.deepEqual(next(null, null), { kind: 'sign-in' })
  assert.deepEqual(next(me, []), { kind: 'passkey' })
  assert.deepEqual(next(me, [{ id: 'a' }, { id: 'b' }]), { kind: 'runner', id: 'a' })
  assert.deepEqual(JSON.parse(returnKeys('Sign In')), [{ id: 'welcome', input: 'return', mods: [], menu: 'go', title: 'Sign In', enabled: true, typing: false }])
  assert.deepEqual(JSON.parse(returnKeys(null)), [])
  // The system's part takes these names, and builds that menu (ios/Keys.swift).
  const swift = readFileSync(join(app, 'modules/fc-device/ios/Keys.swift'), 'utf8')
  assert.match(swift, /case "return": return "\\r"/)
  assert.match(swift, /\("go", "Go"\)/)
})

test('the app asks before it draws, and labels the sample lists over every screen', () => {
  const app_ = readFileSync(join(app, 'src/App.tsx'), 'utf8')
  assert.match(app_, /if \(sample !== lasting\(sample, runner\.phone\)\) setSample\(null\)/)
  assert.match(app_, /welcome \? <Welcome [^]*?: <Main /)
  assert.match(app_, /after=\{<>[^\n]*\{MAC && source === null && <SampleData \/>\}<\/>\}/)
})
