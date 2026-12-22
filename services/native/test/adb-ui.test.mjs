import assert from 'node:assert/strict'
import test from 'node:test'

import { middleOf } from '../scripts/adb-ui.mjs'

// uiautomator's shape: a testID as resource-id, and a sheet's button label as a node of its own.
const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.farcooler.spike" bounds="[0,0][1080,2400]"><node index="1" text="Continue" resource-id="" package="dev.farcooler.spike" bounds="[0,0][10,10]" /><node index="2" text="" resource-id="pane-box" package="dev.farcooler.spike" bounds="[40,2000][900,2100]" /></node><node text="Continue" resource-id="" package="com.android.credentialmanager" bounds="[700,1800][900,1900]" /><node text="gone" resource-id="flat" package="x" bounds="[0,0][0,0]" /></hierarchy>`

test('a node is found by its id, or by its text in one package only', () => {
  assert.equal(middleOf(XML, { 'resource-id': 'pane-box' }), '470 2050')
  assert.equal(middleOf(XML, { text: 'Continue', package: 'com.android.credentialmanager' }), '800 1850')
  assert.equal(middleOf(XML, { 'resource-id': 'pane-send' }), null)
  assert.equal(middleOf(XML, { 'resource-id': 'flat' }), null) // nothing to tap in an empty box
  assert.equal(middleOf('', { text: 'Continue' }), null)
})
