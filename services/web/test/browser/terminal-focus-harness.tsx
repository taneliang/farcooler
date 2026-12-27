/// The app's terminal (`PaneView`) beside its command palette and a draft, over a runner that answers an attach only
/// when told to. terminal-focus-part.mjs drives `window.__focus`.

import type { WebRunner } from 'fc-web'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'

import { PaneView } from '../../src/client/terminal'
import { CommandPalette } from '../../src/client/ui/palette'

const COMMANDS = [{ id: 'open', label: 'Open Terminal', key: null, enabled: true }]
let answer: (() => void) | null = null
let sent = ''
const runner = {
  terminals: async () => '[]',
  attach: () => new Promise(done => {
    answer = () => done({ write: async (bytes: Uint8Array) => { sent += new TextDecoder().decode(bytes) }, resize: async () => {}, close() {}, free() {} })
  }),
} as unknown as WebRunner

let view: PaneView | null = null
const attach = (resuming: boolean): void => {
  answer = null
  void view!.attach(runner, 't-1', () => {}, resuming)
}

function Page() {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" id="row" onClick={() => attach(false)}>Terminal</button>
    <button type="button" id="palette" onClick={() => setOpen(true)}>Search</button>
    <textarea id="draft" aria-label="Draft" />
    <CommandPalette open={open} onClose={() => setOpen(false)} commands={COMMANDS} onRun={() => { setOpen(false); attach(false) }}
      focusAfter={() => document.querySelector<HTMLElement>('.xterm-helper-textarea')} />
  </>
}

createRoot(document.getElementById('root')!).render(<Page />)
const host = document.getElementById('terminal')!
view = new PaneView(host, {
  inputChange: (previous, next) => JSON.stringify({ changed: previous !== next, flush: next === 'writable', discard: false, problem: null }),
  keyAction: (_input, attaching) => attaching ? 'buffer' : 'write',
}, () => {})
view.setInput('writable')

Object.assign(window, { __focus: {
  resume: () => attach(true),
  asked: () => answer !== null,
  answer: () => answer!(),
  sent: () => sent,
} })
