/// The question a runner link asks before anything is sent to its address
/// (ov-2045; runner/choice.ts holds the rules): the system's alert (ask.tsx). Back cancels.

import type { ReactNode } from 'react'

import { originOf } from '../runner/choice'
import { Ask } from './ask'

export function AskRunner({ asked, onConnect, onCancel }: { asked: string; onConnect: () => void; onCancel: () => void }): ReactNode {
  const origin = originOf(asked)
  return (
    <Ask id="ask-runner" title={origin ? 'Connect to another runner?' : "This link can't be used"} about={origin ?? undefined}
      text={origin
        ? 'A link asked for this. The app would show what this address sends, and send it what you type. Connect only if you just started farcooler web yourself.'
        : "Its address isn't one that farcooler web prints. You're still on the same runner."}
      dismiss={origin ? 'Cancel' : 'Close'} primary={origin ? 'Connect' : null} onClose={onCancel} onSubmit={onConnect} />
  )
}
