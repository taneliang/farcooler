/// Glacier's ticket page (ov-1757) in the app: what `glacier/screens/Ticket`
/// draws, joined to the places only the app can reach. The terminal and the
/// review are mounted by app.ts (`mountTerminal`, `mountChanges`) into hosts
/// made here when their tab opens, and taken away when it closes.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { fill, Ticket, type Entity, type Refusal, type ThreadWords, type TicketWords } from './glacier/app'
import type { ChangesAt, ShellStore } from './shell/store'

export interface TicketDeps {
  words: TicketWords
  age(ms: number): string
}

export interface TicketPageProps {
  deps: TicketDeps
  store: ShellStore
  thread: ThreadWords
  ticket: string
  runner?: string
  tab: string | null
  onTab(tab: string | null): void
  crumb: { label: string; href?: string; go(): void }
  back: { label: string; go(): void }
  phone: boolean
  /// The ticket's own address, for Copy link.
  href(key: string): string
  /// A terminal wants its columns: the pane folds while one shows.
  holdPane(hold: boolean): void
  onReply(need: Entity<'need'>): void
  notTaken(refusal: Refusal): string
  notStopped(word: string): string
}

export function TicketPage(props: TicketPageProps): ReactNode {
  const { deps, store, ticket, runner, onTab, holdPane, href } = props
  const onPrimary = useCallback((held: boolean) => store.set({ pagePrimary: held }), [store])
  const onAsks = useCallback((shown: boolean) => store.set({ pageAsks: shown ? ticket : null }), [store, ticket])
  const terminal = useCallback((agent: Entity<'agent'>, page: Entity<'page'>) => (
    <TicketTerminal key={agent.terminal} terminal={agent.terminal} ticket={page.key} words={deps.words} store={store} holdPane={holdPane} />
  ), [deps, store, holdPane])
  const changes = useCallback((page: Entity<'page'>, files: boolean) => {
    // The review reads a ticket from the board it is on.
    const workspace = page.workspace ?? store.read().space
    if (!workspace || !page.review) return null
    return <TicketChanges key={`${page.worktree}:${files}`} store={store} workspace={workspace} ticket={ticket} files={files} links={page.review} toTab={onTab} />
  }, [store, ticket, onTab])
  return (
    <Ticket ticket={ticket} runner={runner} tab={props.tab} onTab={onTab} words={deps.words} thread={props.thread} crumb={props.crumb} back={props.back}
      phone={props.phone} age={deps.age} notTaken={props.notTaken} notStopped={props.notStopped} onReply={props.onReply} onPrimary={onPrimary} onAsks={onAsks}
      onMenu={(action, page) => {
        if (action === 'worktree' && page.worktree) store.handlers.openWorktree(page.worktree)
        else if (action === 'files') onTab('files')
        else if (action === 'runs') store.handlers.tool('workflow')
        else if (action === 'copy') void navigator.clipboard?.writeText(href(page.key)).catch(() => {})
      }}
      terminal={terminal} changes={changes} />
  )
}

function TicketTerminal({ terminal, ticket, words, store, holdPane }: {
  terminal: string; ticket: string; words: TicketWords; store: ShellStore; holdPane(hold: boolean): void
}): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ columns: number; rows: number } | null>(null)
  const [typing, setTyping] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    holdPane(true)
    return () => holdPane(false)
  }, [holdPane])
  useEffect(() => {
    if (!host.current) return
    return store.handlers.mountTerminal(host.current, {
      terminal, typing: setTyping, note: setNote, size: (columns, rows) => setSize({ columns, rows }),
    })
  }, [store, terminal])
  return (
    <div className="g-term" data-typing={typing || undefined}>
      <div className="g-term-bar">
        <span>{size && fill(words.terminal.bar, { key: ticket, ...size })}</span>
        {typing && <span>{words.terminal.typing}</span>}
      </div>
      {note && <p className="g-term-note" role="status">{note}</p>}
      <div className="g-term-host" ref={host} />
    </div>
  )
}

function TicketChanges({ store, workspace, ticket, files, links, toTab }: Omit<ChangesAt, 'toTab'> & { store: ShellStore; toTab(tab: string): void }): ReactNode {
  const host = useRef<HTMLDivElement>(null)
  // The page's entity is a new object each time it changes; the words are the same ones.
  const words = JSON.stringify(links)
  useEffect(() => {
    if (!host.current) return
    return store.handlers.mountChanges(host.current, { workspace, ticket, files, links: JSON.parse(words) as ChangesAt['links'], toTab })
  }, [store, workspace, ticket, files, words, toTab])
  return <div className="g-changes" ref={host} />
}
