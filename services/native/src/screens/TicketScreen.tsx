/// A ticket's page in the app (ov-2072): the shared screen (shared/Ticket.tsx)
/// under the navigator's header, with its Terminal and Changes drawn by the
/// web client's own in locked pages (dom/pages.tsx).
/// Its message box, its terminal and the review's own fields stay above the keyboard by the box round
/// the page (above-keyboard.tsx).

import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { fill, pageOf, type TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { stopFailure } from '@farcooler/web-client/chat-copy'
import { age } from '../age'
import type { RuleTable } from '../core/terminal-rules'
import type { TerminalHandle } from '../dom/GlacierTerminal'
import { ChangesPage, TerminalPage } from '../dom/pages'
import { CHANGES_CALLS, pagePort, TERMINAL_CALLS, type PageRunner, type Said } from '../runner/pages'
import { Ticket, type MenuAction } from '../shared/Ticket'
import { useTheme } from '../shared/theme'
import { ColumnSides } from './column'
import { shrinks, titled } from './large-title'
import { useOnShow } from './on-show'
import { Scrolled, ticketKit } from './ticket-kit'

export interface TicketScreenProps {
  ticket: string
  tab: string | null
  agent: string | null
  /// Show a tab, of `agent`'s when it names one.
  onTab(tab: string | null, agent?: string): void
  words: TicketWords
  thread: ThreadWords
  rules: RuleTable
  runner: PageRunner
  /// What the runner is called, in a sentence.
  runnerName: string
  /// The page is a phone's width.
  narrow: boolean
  notTaken(refusal: Refusal): string
  /// The header's title, once the ticket is read, and whether it is large (iOS).
  onTitle(title: string | undefined, large: boolean): void
  onReply(need: Entity<'need'>): void
  /// This ticket's questions are on show here, or no longer.
  onAsks(ticket: string | null): void
  /// A question or the review's Approve here has the window's one primary, or no longer.
  onPrimary(held: boolean): void
}

/// New Terminal opens a worktree and Copy link needs an address and a clipboard: the app has none of them yet.
const OFFERS: readonly MenuAction[] = ['files']

/// Where each ticket's review was left, for as long as the app runs: a page that closes takes its own storage with it.
const kept = new Map<string, Record<string, string>>()
/// The same of a terminal's new name that was typed and not saved: folding an iPhone Duo makes the page again (ov-2216).
const names = new Map<string, string>()
let opened = 0

export function TicketScreen(props: TicketScreenProps): ReactNode {
  const { ticket, words, rules, runner, narrow } = props
  // The navigator hands in new functions with every draw; what is drawn from them here isn't new.
  const latest = useRef(props)
  latest.current = props
  const onTab = useCallback((tab: string | null, agent?: string) => latest.current.onTab(tab, agent), [])
  // Its tab keeps it while another shows (wiring/tabs.tsx), and a page opened over it too. A sheet of its own hides nothing.
  const hidden = !useOnShow()
  // Its questions are Needs you's, which may not be on the stack.
  useTopic({ kind: 'needs' })
  const title = useSelector(useMemo(() => state => pageOf(ticket)(state)?.title, [ticket]))
  const [shrunk, setShrunk] = useState(false)
  // Another tab's list starts at rest.
  useEffect(() => setShrunk(false), [props.tab])
  const scrolled = useCallback((y: number) => setShrunk(was => shrinks(was, y)), [])
  // Small in one of two columns, as every title there is (header.tsx's headerOf).
  const column = useContext(ColumnSides) !== null
  const large = !column && !shrunk && titled(props.tab)
  useEffect(() => latest.current.onTitle(title, large), [title, large])
  const asked = useCallback((shown: boolean) => latest.current.onAsks(shown ? ticket : null), [ticket])
  const primary = useCallback((held: boolean) => latest.current.onPrimary(held), [])
  // A page taken away with its script can't say it let go.
  useEffect(() => () => primary(false), [primary])
  const terminal = useCallback((agent: Entity<'agent'>, page: Entity<'page'>) => (
    <Terminal key={agent.terminal} terminal={agent.terminal} bar={fill(words.terminal.bar, { key: page.key })} typing={words.terminal.typing} hidden={hidden} rules={rules} runner={runner} />
  ), [words, hidden, rules, runner])
  const changes = useCallback((page: Entity<'page'>, files: boolean) => page.workspace && page.review ? (
    <Changes key={`${page.worktree}:${files}`} workspace={page.workspace} ticket={ticket} files={files} links={page.review} narrow={narrow} closed={rules.said.closed!} runner={runner} onTab={onTab} onPrimary={primary} />
  ) : null, [ticket, narrow, rules, runner, onTab, primary])
  return (
    <Scrolled.Provider value={scrolled}><Ticket kit={ticketKit} ticket={ticket} hidden={hidden} tab={props.tab} onTab={onTab} agent={props.agent} onTerminal={agent => onTab('terminal', agent)} words={words} thread={props.thread}
      age={age} notTaken={props.notTaken} notStopped={word => stopFailure(word, props.runnerName)} onReply={props.onReply} onAsks={asked} onPrimary={primary} offers={OFFERS} typed={names}
      onMenu={async action => { if (action === 'files') onTab('files'); return true }} terminal={terminal} changes={changes} /></Scrolled.Provider>
  )
}

const useLink = (runner: PageRunner): number | null => useSyncExternalStore(runner.onLink, () => runner.link)

const refused = async (): Promise<Said> => ({ said: 'closed' })

/// Out of sight it holds nothing at the runner: its size, its stream and its writer go back, as when it closes, so a
/// desktop showing the terminal has it at its own size and may type. The page keeps what is on its screen and attaches
/// again once it shows.
function Terminal({ terminal, hidden, runner, ...props }: { terminal: string; bar: string; typing: string; hidden: boolean; rules: RuleTable; runner: PageRunner }): ReactNode {
  const handle = useRef<TerminalHandle>(null)
  const link = useLink(runner)
  // One for each time it shows. The page's script may not run while it is out of sight, so its `link` is new each time
  // too: that alone has it attach again.
  const [showing, port] = useMemo(() => {
    const id = String(++opened)
    return [id, hidden ? null : pagePort(runner, id, TERMINAL_CALLS, { terminal })] as const
  }, [runner, terminal, hidden])
  useEffect(() => {
    if (!port) return
    const deaf = port.listen(heard => handle.current?.heard?.(heard))
    return () => { deaf(); port.leave() }
  }, [port])
  return <TerminalPage ref={handle} {...props} edge={useTheme().edge} terminal={terminal} link={port && link !== null ? `${showing}/${link}` : null} ask={port?.ask ?? refused} style={styles.page} />
}

function Changes({ runner, onTab, onPrimary, ...props }: {
  workspace: string; ticket: string; files: boolean; links: NonNullable<Entity<'page'>['review']>; narrow: boolean; closed: string; runner: PageRunner; onTab(tab: string): void; onPrimary(held: boolean): void
}): ReactNode {
  const { workspace, ticket } = props
  const port = useMemo(() => pagePort(runner, String(++opened), CHANGES_CALLS, { workspace, ticket }), [runner, workspace, ticket])
  const [first] = useState(() => kept.get(ticket) ?? {})
  const keep = useCallback(async (key: string, value: string) => { kept.set(ticket, { ...kept.get(ticket), [key]: value }) }, [ticket])
  const toTab = useCallback(async (tab: 'files' | 'changes') => onTab(tab), [onTab])
  const primary = useCallback(async (held: boolean) => onPrimary(held), [onPrimary])
  useEffect(() => () => onPrimary(false), [onPrimary])
  return <ChangesPage {...props} edge={useTheme().edge} scale={useWindowDimensions().fontScale} primary={primary} link={useLink(runner)} kept={first} keep={keep} ask={port.ask} toTab={toTab} style={styles.page} />
}

const styles = StyleSheet.create({ page: { flex: 1 } })
