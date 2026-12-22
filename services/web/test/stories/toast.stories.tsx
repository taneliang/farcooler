/// Toast (ov-1741): only for what isn't on screen; one at a time; an error stays and carries its fix.

import { useEffect, useState } from 'react'

import { createNotifier, Toasts, type Notice } from '../../src/client/ui'
import { LONG, NONE, type Meta, type Story } from './story'

export default { title: 'UI/Toast' } satisfies Meta

function Shown({ notice }: { notice: Notice }) {
  const [notifier] = useState(createNotifier)
  useEffect(() => { notifier.notify(notice) }, [notifier, notice])
  return <Toasts notifier={notifier} />
}

export const Info: Story = { window: true, render: () => <Shown notice={{ title: 'Copied the branch name.' }} /> }
export const Loading: Story = { window: true, render: () => <Shown notice={{ title: 'Reconnecting to studio…', kind: 'loading' }} /> }
export const Failed: Story = { window: true, render: () => <Shown notice={{ title: 'Lost the runner. Reconnecting…', kind: 'error', action: { label: 'Retry now', run: NONE } }} /> }
export const LongText: Story = { window: true, render: () => <Shown notice={{ title: LONG, kind: 'error', action: { label: 'Retry the whole thing now', run: NONE } }} /> }
/// The connection's, after a passkey the browser refused: what the browser said comes with it (ov-1903), in Chrome's own words.
export const RefusedPasskey: Story = { window: true, render: () => <Shown notice={{ title: 'Can’t connect to studio. Far Cooler didn’t get your passkey, so it didn’t connect to studio. Try again, then touch your passkey when your browser asks. NotAllowedError: The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client. [60.0 s, uv discouraged, PRF, with no recent tap, page hidden]', kind: 'error', stays: true, action: { label: 'Reconnect', run: NONE } }} /> }
