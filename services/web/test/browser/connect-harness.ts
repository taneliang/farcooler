// Connect a Runner and Open Your Runners, for connect-part.mjs (ov-1612): the
// page's own markup, stylesheet and screen code (src/client/connect.ts,
// add-runner.ts) over relay answers the capture hands in. `window.stage` says
// how far to walk the screen: `empty`, `asking` (looked), `done` (Connect Runner pressed), `refused` (a wrong code), or
// `runners` (long-named runners not open here), or `already` (a code for a
// runner the account lists).

import init from 'fc-web'

import { drawUnenrolled } from '../../src/client/add-runner'
import { connectScreen } from '../../src/client/connect'
import { say } from '../../src/client/say'
import { harnessShell } from './harness-shell'

await init({ module_or_path: '/farcooler_web.wasm' })

const w = window as any
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const stage: string = w.stage
const screen = stage === 'runners' ? 'runners' : 'connect'
harnessShell({ screen: screen as any })
for (const id of ['status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work']) $(id)?.toggleAttribute('hidden', id !== screen)

if (stage === 'runners') {
  $('unenrolled').hidden = false
  drawUnenrolled($('unenrolled-list'), w.unenrolled, () => {}, w.now, 'open')
} else {
  connectScreen({
    $,
    show: () => {},
    call: async (route: string) => (route === 'connect/look' ? w.look : w.confirm),
    cli: 'farcooler-canary',
    now: () => w.now,
    letIn: () => {},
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
