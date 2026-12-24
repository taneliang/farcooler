/// A question open on Needs you beside the pane shrinks to its line in the thread, so the window draws it once.
/// On its own ticket's page it does too.

import { useCallback, useState } from 'react'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { Loaded } from './loaded'
import type { usePlace } from './place'

export function useQuestion(words: Loaded['words'], dock: number | null, { nav, page, setOpen }: ReturnType<typeof usePlace>) {
  const [asking, setAsking] = useState<string | null>(null)
  const [pagePrimary, setPagePrimary] = useState(false)
  const onTicketPage = useCallback((need: Entity<'need'>) => dock !== null && page === 'Ticket' && asking !== null && need.task === asking, [dock, page, asking])
  const openOnNeeds = useCallback((need: Entity<'need'>) => (dock !== null && page === 'Needs') || onTicketPage(need), [dock, page, onTicketPage])
  const openWhere = useCallback((need: Entity<'need'>) => onTicketPage(need) ? words.thread.openOnTicket : undefined, [onTicketPage, words])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => { if (onTicketPage(need)) return; setOpen(false); if (nav.isReady()) nav.navigate('Needs') }, [nav, setOpen, onTicketPage])
  return { setAsking, setPagePrimary, openOnNeeds, openWhere, onOpenNeeds, pagePrimary: dock !== null && page === 'Ticket' && pagePrimary }
}
