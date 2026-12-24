/// What one screen opens on another: a ticket, a landing, and a question with its reply begun.

import { useCallback, useMemo } from 'react'

import type { nativeGlacier } from '../glacier'
import type { usePlace } from './place'

type Glacier = ReturnType<typeof nativeGlacier>

export function useOpening(glacier: Glacier, { go, openTicket }: ReturnType<typeof usePlace>) {
  const onOpenTicket = useCallback((id: string) => openTicket({ id }), [openTicket])
  const { ticketOn, replyTo } = useMemo(() => ticketFinder(glacier), [glacier])
  // The thread's line for a landing opens it on Landings, as on the web.
  const onOpenLanding = useCallback((id: string) => {
    glacier.actions.activate('landings', `landing:${id}`)
    glacier.actions.open(id, true)
    go('Landings')
  }, [glacier, go])
  return { onOpenTicket, onOpenLanding, ticketOn, replyTo }
}

/// The ticket an agent is on, by its terminal, and a question opened on Needs you with its reply begun.
function ticketFinder({ store, actions }: Glacier) {
  return {
    ticketOn: (terminal: string): string | null => [...store.read().server.agent.byId.values()].find(agent => agent.terminal === terminal)?.ticket ?? null,
    replyTo(need: string): void {
      actions.activate('needs', need)
      actions.reply(need, store.read().ui.replies[need] ?? '')
    },
  }
}
