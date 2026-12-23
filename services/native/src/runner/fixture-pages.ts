/// The embedded pages' runner while the app is on the stand-in one (ov-2072):
/// a terminal that shows a few lines and echoes what is typed, and a review
/// that takes a verdict (../fixture-ticket.ts).

import { reviewed, SCREEN } from '../fixture-ticket'
import type { Heard, PageRunner } from './pages'
import { fromBase64, toBase64 } from './wire'

export function fixturePages(): PageRunner {
  const listeners = new Set<(heard: Heard) => void>()
  const print = (stream: string, text: string | Uint8Array): void => {
    const data = toBase64(typeof text === 'string' ? new TextEncoder().encode(text) : text)
    for (const listener of [...listeners]) listener({ kind: 'output', stream, data })
  }
  return {
    link: 1,
    onLink: () => () => {},
    async ask(call, body) {
      const asked = body as { terminal: string; stream: string; data: string; request: string }
      if (call === 'pageTerminals') return { out: JSON.stringify([{ id: asked.terminal, columns: 80, rows: 24 }]) }
      if (call === 'pageWriter') return { out: JSON.stringify({ writable: true, label: 'Writer', reason: '', action: null }) }
      if (call === 'pageAttach') print(asked.stream, SCREEN)
      if (call === 'pageWrite') print(asked.stream, fromBase64(asked.data))
      if (call === 'pageReview') return { out: JSON.stringify(reviewed(JSON.parse(asked.request))) }
      return { out: '' }
    },
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
