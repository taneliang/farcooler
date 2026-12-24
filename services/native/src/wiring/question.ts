/// A question open on Needs you beside the pane shrinks to its line in the thread, so the window draws it once.
/// On its own ticket's page it does too.
///
/// Each tab keeps its ticket's page while another tab shows (tabs.tsx), so what a page has is kept by its route, and
/// only the one showing counts.

import { useCallback, useState } from 'react'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { Loaded } from './loaded'
import type { usePlace } from './place'

/// What a ticket's page has: the ticket whose questions are on show there, and whether it holds the window's one primary.
interface OnPage { asking: string | null; primary: boolean }
const NOTHING: OnPage = { asking: null, primary: false }

export function useQuestion(words: Loaded['words'], dock: number | null, { page, pageKey, go }: ReturnType<typeof usePlace>) {
  const [has, setHas] = useState<Readonly<Record<string, OnPage>>>({})
  /// A ticket's page, by its route's key, says what it has now. One that has nothing is let go.
  const say = useCallback((route: string, part: Partial<OnPage>) => setHas(was => {
    const { [route]: before = NOTHING, ...others } = was
    const now = { ...before, ...part }
    if (now.asking === before.asking && now.primary === before.primary) return was
    return now.asking === null && !now.primary ? others : { ...others, [route]: now }
  }), [])
  const { asking, primary } = (dock !== null && page === 'Ticket' && pageKey !== undefined && has[pageKey]) || NOTHING
  const onTicketPage = useCallback((need: Entity<'need'>) => asking !== null && need.task === asking, [asking])
  const openOnNeeds = useCallback((need: Entity<'need'>) => (dock !== null && page === 'Needs') || onTicketPage(need), [dock, page, onTicketPage])
  const openWhere = useCallback((need: Entity<'need'>) => onTicketPage(need) ? words.thread.openOnTicket : undefined, [onTicketPage, words])
  const onOpenNeeds = useCallback((need: Entity<'need'>) => { if (!onTicketPage(need)) go('Needs') }, [go, onTicketPage])
  return { say, openOnNeeds, openWhere, onOpenNeeds, pagePrimary: primary }
}
