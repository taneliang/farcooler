/// Lost Terminals (ov-1778): index.html's `#lost-sheet`, its rows as work-screen.ts draws them, each with Recover.

import { useLayoutEffect } from 'react'

import { LONG, many, WORD, type Meta, type Story } from './story'

export default { title: 'Glacier/Lost terminals sheet', sheet: 'lost-sheet' } satisfies Meta

type Lost = { badge?: string; title: string; state: string; recover?: string; disabled?: string }

function Sheet({ lost, open = true, refused = '' }: { lost: Lost[]; open?: boolean; refused?: string }) {
  useLayoutEffect(() => {
    const list = document.getElementById('lost-terminals')!
    list.replaceChildren(...lost.map((t, i) => {
      const link = document.createElement('a')
      link.className = 'terminal-choice'
      link.href = `#terminal-${i}`
      link.title = `${t.title} · ${t.state}`
      if (t.badge) {
        const badge = document.createElement('span')
        badge.className = 'terminal-badge'
        badge.textContent = t.badge
        link.append(badge)
      }
      const name = document.createElement('span')
      name.textContent = t.title
      link.append(name)
      link.setAttribute('aria-label', t.title)
      link.setAttribute('aria-description', t.state)
      const row = document.createElement('div')
      row.className = 'lost-terminal'
      row.append(link)
      if (t.recover) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'quiet'
        button.textContent = t.recover
        button.setAttribute('aria-label', `${t.recover} ${t.title}`)
        if (t.disabled) {
          button.disabled = true
          button.title = t.disabled
        }
        row.append(button)
      }
      return row
    }))
    list.hidden = lost.length === 0
    const note = document.getElementById('lost-note')!
    note.textContent = refused
    note.hidden = !refused
    const sheet = document.getElementById('lost-sheet') as HTMLDialogElement
    sheet.onclick = event => { if ((event.target as Element).closest('[data-close]')) sheet.close() }
    if (open && !sheet.open) sheet.showModal()
  }, [lost, open, refused])
  return <button type="button" id="opener" onClick={() => (document.getElementById('lost-sheet') as HTMLDialogElement).showModal()}>2 lost terminals</button>
}

const TWO: Lost[] = [{ badge: 'ov-1731', title: 'Native-hold reaps tmux', state: 'Lost', recover: 'Recover' }, { title: 'Shell', state: 'Lost', recover: 'Recover' }]

export const Some: Story = { window: true, render: () => <Sheet lost={TWO} /> }
export const Empty: Story = { window: true, render: () => <Sheet lost={[]} /> }
export const Disabled: Story = { window: true, render: () => <Sheet lost={[{ ...TWO[0], disabled: 'The runner is restarting. Try again in a minute.' }]} /> }
export const Refused: Story = { window: true, render: () => <Sheet lost={TWO} refused="This browser has read-only access to the runner. A device with control access can open the terminal and make changes." /> }
export const LongText: Story = { window: true, render: () => <Sheet lost={[{ badge: WORD, title: LONG, state: 'Lost', recover: 'Recover' }, { title: WORD, state: 'Lost', recover: 'Recover' }]} /> }
export const ManyItems: Story = { window: true, render: () => <Sheet lost={many(30, i => ({ badge: `ov-${1800 + i}`, title: `Terminal ${i + 1}`, state: 'Lost', recover: 'Recover' }))} /> }
export const Focus: Story = { window: true, focus: '.lost-terminal button', render: () => <Sheet lost={TWO} /> }
export const Keyboard: Story = { keys: { opener: '#opener', role: 'dialog' }, render: () => <Sheet lost={TWO} open={false} /> }
