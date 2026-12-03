// Connect a Runner and Add Runner, for connect-capture.mjs (ov-1612): the
// page's own markup, stylesheet and screen code (src/client/connect.ts,
// add-runner.ts) over relay answers the capture hands in. `window.stage` says
// how far to walk the screen: `empty`, `asking` (looked, from another
// country), `done` (Connect Runner pressed), `refused` (a wrong code), or
// `add-runner` (the two steps, with long-named runners not set up here).

import init from 'fc-web'

import { drawUnenrolled } from '../../src/client/add-runner'
import { connectCommand, connectScreen } from '../../src/client/connect'
import { say } from '../../src/client/say'
import { harnessShell } from './harness-shell'

await init({ module_or_path: '/farcooler_web.wasm' })

const w = window as any
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const stage: string = w.stage
const screen = stage === 'add-runner' ? 'runner-add' : 'connect'
harnessShell({ screen: screen as any })
for (const id of ['status', 'runner-add', 'connect', 'enroll', 'compare', 'join', 'work']) $(id)?.toggleAttribute('hidden', id !== screen)

if (stage === 'add-runner') {
  $('add-connect-command').textContent = connectCommand('farcooler-canary')
  $('join-command').textContent = w.joinCommand
  $<HTMLButtonElement>('join-copy').disabled = false
  $('join-fingerprint').textContent = 'SHA256:0f8XqPj2cR8m3Y1n6Lw0Vb4tKz9Hs5Ue7Ga2Di3Fo4'
  $('unenrolled').hidden = false
  drawUnenrolled($('unenrolled-list'), w.unenrolled, null, w.now)
} else {
  connectScreen({
    $,
    show: () => {},
    call: async (route: string) => (route === 'connect/look' ? w.look : w.confirm),
    cli: 'farcooler-canary',
    now: () => w.now,
    addBrowser: () => {},
    back: () => {},
    say,
  })
  if (stage !== 'empty') {
    $<HTMLInputElement>('connect-code').value = 'wdjb mjht'
    $<HTMLFormElement>('connect-form').requestSubmit()
    await new Promise(resolve => setTimeout(resolve, 50))
    if (stage === 'done') {
      $<HTMLButtonElement>('connect-confirm').click()
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
}
w.done = true
