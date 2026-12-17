/// Settings (ov-1778): index.html's `#settings`, as app.ts fills it and glacier-host.tsx's openSheet opens it.

import { useLayoutEffect } from 'react'

import { LONG, WORD, type Meta, type Story } from './story'

export default { title: 'Glacier/Settings sheet', sheet: 'settings' } satisfies Meta

function Sheet({ who, push = false, pushFailed = false, open = true }: { who: string; push?: boolean; pushFailed?: boolean; open?: boolean }) {
  useLayoutEffect(() => {
    document.getElementById('who')!.textContent = who
    document.getElementById('web-push')!.hidden = !push
    document.getElementById('web-push-note')!.hidden = !pushFailed
    const sheet = document.getElementById('settings') as HTMLDialogElement
    sheet.onclick = event => { if ((event.target as Element).closest('[data-close]')) sheet.close() }
    if (open && !sheet.open) sheet.showModal()
  }, [who, push, pushFailed, open])
  return <button type="button" id="opener" onClick={() => (document.getElementById('settings') as HTMLDialogElement).showModal()}>Settings</button>
}

export const Signed: Story = { window: true, render: () => <Sheet who="ada@example.com" push /> }
export const Empty: Story = { window: true, render: () => <Sheet who="" /> }
export const PushFailed: Story = { window: true, render: () => <Sheet who="ada@example.com" push pushFailed /> }
export const LongText: Story = { window: true, render: () => <Sheet who={`${WORD}@${WORD}.example.com ${LONG}`} push pushFailed /> }
export const Focus: Story = { window: true, focus: '#show-account', render: () => <Sheet who="ada@example.com" push /> }
export const Keyboard: Story = { keys: { opener: '#opener', role: 'dialog' }, render: () => <Sheet who="ada@example.com" open={false} /> }
