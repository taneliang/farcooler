/// The runner's sheet (ov-1778): index.html's `#runner-sheet`, filled by `RunnerSheet` as glacier-host.tsx fills it,
/// and opened with `showModal()` as `openSheet` opens it. The runners not set up in this browser are the
/// `#side-unenrolled` list it lends in, drawn as add-runner.ts's `drawUnenrolled` draws it.
///
/// The owner's screenshot of Dec 17 (ov-1919) is `SwitchOpen` at 768 px: the sheet clipped on its left, its label cut
/// to "ner", and the runners' list drawn outside it.

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { RunnerSheet } from '../../src/client/shell/shell'
import { ShellStore, type ShellState } from '../../src/client/shell/store'
import { LONG, many, WORD, type Meta, type Story } from './story'

export default { title: 'Glacier/Runner sheet', sheet: 'runner-sheet side-unenrolled' } satisfies Meta

type Runner = { name: string; heard: string; from?: string }

function Sheet({ state, unenrolled = [] }: { state: Partial<ShellState>; unenrolled?: Runner[] }): ReactNode {
  const [store] = useState(() => {
    const made = new ShellStore()
    made.set({ screen: 'work', runner: { id: 'carson', label: 'Carson', health: 'Connected directly', runtime: 'Runtime 1.92 · 3 agents' }, ...state })
    return made
  })
  const body = document.getElementById('runner-sheet-body')!
  useLayoutEffect(() => {
    const list = document.getElementById('side-unenrolled-list')!
    list.replaceChildren(...unenrolled.map(runner => {
      const item = document.createElement('li')
      const name = document.createElement('strong')
      name.textContent = runner.name
      const heard = document.createElement('span')
      heard.textContent = runner.heard
      item.append(name, heard)
      if (runner.from) {
        const from = document.createElement('span')
        from.textContent = runner.from
        item.append(from)
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'quiet'
      button.textContent = 'Set Up'
      button.setAttribute('aria-label', `Set up ${runner.name}`)
      item.append(button)
      return item
    }))
    document.getElementById('side-unenrolled')!.hidden = unenrolled.length === 0
    const sheet = document.getElementById('runner-sheet') as HTMLDialogElement
    // As glacier-host.tsx's openSheet: Close closes it.
    sheet.onclick = event => { if ((event.target as Element).closest('[data-close]')) sheet.close() }
    if (!sheet.open) sheet.showModal()
  }, [unenrolled])
  return <>
    <button type="button" id="open-sheet" onClick={() => (document.getElementById('runner-sheet') as HTMLDialogElement).showModal()}>Carson</button>
    {createPortal(<RunnerSheet store={store} close={() => (document.getElementById('runner-sheet') as HTMLDialogElement).close()} />, body)}
  </>
}

const TWO = [{ id: 'cosmo', label: 'Cosmo' }, { id: 'carson', label: 'Carson' }]
const AWAY: Runner[] = [{ name: 'Mira', heard: 'Last heard 2 days ago' }, { name: 'Studio', heard: 'Last heard 5 hours ago', from: 'Connected from Lisbon, Portugal' }]

export const OneRunner: Story = { window: true, render: () => <Sheet state={{ runners: [] }} /> }
export const Switch: Story = { window: true, render: () => <Sheet state={{ runners: TWO }} unenrolled={AWAY} /> }
/// The owner's screenshot: the switch open over the list of runners to set up.
export const SwitchOpen: Story = { window: true, click: '#runner-picker', render: () => <Sheet state={{ runners: TWO }} unenrolled={AWAY} /> }
export const SwitchFocused: Story = { window: true, focus: '#runner-picker', render: () => <Sheet state={{ runners: TWO }} /> }
export const LongText: Story = {
  window: true, click: '#runner-picker',
  render: () => <Sheet state={{ runner: { id: WORD, label: WORD, health: LONG, runtime: LONG }, runners: [{ id: 'cosmo', label: LONG }, { id: WORD, label: WORD }] }}
    unenrolled={[{ name: WORD, heard: 'Last heard 2 days ago', from: LONG }]} />,
}
export const ManyRunners: Story = {
  window: true, click: '#runner-picker',
  render: () => <Sheet state={{ runners: many(30, i => ({ id: `r${i}`, label: `Runner ${i + 1}` })), runner: { id: 'r4', label: 'Runner 5', health: 'Connected through a relay', runtime: '' } }}
    unenrolled={many(12, i => ({ name: `Away ${i + 1}`, heard: 'Last heard 3 weeks ago' }))} />,
}
export const Connecting: Story = { window: true, render: () => <Sheet state={{ runners: TWO, runner: { id: 'carson', label: 'Carson', health: 'Connecting…', runtime: '' } }} /> }
export const Lost: Story = { window: true, render: () => <Sheet state={{ runners: TWO, runner: { id: 'carson', label: 'Carson', health: 'Lost the runner. Reconnecting in 8 s.', runtime: '' } }} /> }
export const ThisComputer: Story = { window: true, render: () => <Sheet state={{ local: true, runners: [] }} /> }
export const Keyboard: Story = { window: true, keys: { opener: '#runner-picker', role: 'listbox' }, render: () => <Sheet state={{ runners: TWO }} /> }
