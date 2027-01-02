/// A ticket's page (ov-1757; ov-1751 §3, ticket.html), the one screen
/// (ov-2072): where you follow one agent. React Native primitives, drawn
/// natively on Android and iOS and through react-native-web on the web. The
/// title, the state line, then four tabs: Activity, Terminal, Brief and
/// Changes. On the web a head is above them (Back to the Board, Stop, ⋯);
/// natively the title is the navigator's header's alone (ov-2224), the key is
/// in the quiet line under it, Stop is beside the state, ⋯ is in the header,
/// and the Brief has the whole name, which a header may cut short.
/// Above 1440 px the Brief stands beside the Activity and has no tab.
///
/// - The page reads `ticket:<id>` (its record and newest notes) and, while an
///   agent is on it, that agent's thread. Both stay open whatever the tab, so
///   switching tabs reads nothing; a change arrives as the runner's event.
/// - A ticket can have several agents. Everything here (the thread, the
///   Terminal tab, the composer, Stop, Rename, Close, Restart) is about one:
///   the one asked for (`agent`), else the newest (`agentOfTicket`).
/// - The page reads the agents on the ticket itself (`ticketAgents`), by their
///   link to it (ov-2114): no workspace's Agents list is sure to have them.
///   The app may be on another one, and a ticket that moved left its agent's
///   terminal in the workspace it was opened in.
/// - With no agent on it, the Terminal tab offers to start one (ov-2033), and
///   its terminal takes the offer's place there once it runs. Until they
///   have been read the tab says so, and offers nothing.
/// - Terminal and Changes are the caller's to draw (`terminal`, `changes`):
///   pages of the web's own, which the app embeds. A terminal is made when its
///   tab opens and gone when it closes, and this screen never touches one.
/// - The composer messages the agent while one runs, and adds a note when
///   none does; its placeholder says which. A browser that may only look has
///   no composer, Stop, Terminal or Changes.
///
/// What differs by platform is the kit the host hands in (`TicketKit`), and
/// the look, as in Needs.tsx. The Activity's rows are plain elements on the
/// web (plain.ts): a screen of them is drawn on every switch, in 16 ms.
///
/// Every word is the core's: the entities' own, and `words`.

import { Fragment, createElement, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactElement, type ReactNode, type RefObject } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import type { Entity, Press, Topic } from '@farcooler/glacier-core/protocol/messages'
import { agentOf, agentOfTicket, agentsRead, glyphOf, launchOf } from '@farcooler/glacier-core/select/agents'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { useCompose, usePosting, type Compose, type Posting } from '@farcooler/glacier-core/select/compose'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { BRIEF_BESIDE_MIN } from '@farcooler/glacier-core/select/layout'
import type { Attachment, Over } from '@farcooler/glacier-core/protocol/transport'
import { overAsks, refusedOf, rowsOf, type ThreadWords } from '@farcooler/glacier-core/select/thread'
import { outLine, toNotes, toThread, withOutgoing } from '@farcooler/glacier-core/select/outgoing'
import { activityView, changedFiles, fill, noteOf, pageOf, sameActivity, type ActivityView, type TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { Launch, Refusal, State } from '@farcooler/glacier-core/store/store'
import { DOT_IN, headOf, lineUnder, MARK, partOf, wordsAt } from './group'
import type { Beside, IconName } from './icons'
import { Nothing } from './Nothing'
import { look } from './look'
import { useLarge } from './large'
import { Selectable } from './selectable'
import { box, lines, words as say } from './plain'
import { Text } from './text'
import { shownFrom } from './shown-from'
import { space, useTheme, type Theme } from './theme'
import { together } from './together'
import { WEB } from './web'

type Page = Entity<'page'>
type Agent = Entity<'agent'>
type Glyph = Agent['glyph']

/// What a question's card is told by the page around it.
export interface Asks {
  /// The pane's words, for its Reply.
  words?: ThreadWords
  /// The question is another ticket's, open elsewhere.
  openOnNeeds(need: Entity<'need'>): boolean
  /// Another question on the page has the window's one primary.
  pagePrimary?: boolean
  /// An answer that sends nothing (the agent's terminal, a review's changes) opens a tab, when the page has it.
  hasPlace(press: Press): boolean
  onPlace(press: Press): void
  onPrimary(held: boolean): void
  onReply(need: Entity<'need'>): void
  notTaken(refusal: Refusal): string
  age(ms: number): string
}

export interface ActivityListProps {
  /// The list's accessible name.
  label: string
  /// The lines, oldest first: the list starts at the newest and stays there as they arrive.
  lines: readonly string[]
  row(index: number, active: boolean): ReactNode
  /// The keyboard's row, by its line.
  activeKey: string | null
  onActive(line: string): void
  /// Enter on the keyboard's row.
  onOpen(index: number): void
  /// The view is near the oldest line: page older ones in.
  onNearStart(): void
  /// The app's, where the ticket was opened for something (ov-2362): what is over the lines on the one page that scrolls. That,
  /// where the ticket is, and the tabs; the way to older lines than these; and what is said where there are none.
  /// Another `top`, by its key, starts the page anew, and so does one that `reply` says was just asked for.
  over?: { top: ReactElement; state: ReactNode; tabs: ReactNode; reply?: RefObject<boolean>; onEarlier?(): void; empty: ReactNode }
}

export type MenuEntry =
  | { separator: true; id: string }
  | { separator?: false; id: string; label: string; icon: IconName; danger?: boolean }

export interface TicketDialogProps {
  title: string
  primary: string
  /// The ways out: the button beside the primary, and the ✕'s name.
  dismiss: string
  close: string
  busy: boolean
  disabled: boolean
  /// The primary ends something: the app's alert says so in red.
  destructive: boolean
  /// One field, or a sentence; `failed` is why the last try didn't do it.
  field?: { label: string; value: string; onChange(value: string): void }
  body?: string
  failed: string | null
  onClose(): void
  onSubmit(): void
}

/// What each platform draws its own way.
export interface TicketKit {
  List: ComponentType<ActivityListProps>
  /// What a row says and the files it draws: a reply is Markdown, anything else as written.
  Body: ComponentType<{ row: Entity<'row'>; terminal: string | null; words?: ThreadWords; active: boolean }>
  /// A part of the Brief in words, or a note: Markdown, a table among it (ov-2268). `quiet` for what is said less loudly.
  Words: ComponentType<{ text: string; quiet?: boolean }>
  /// Turns nobody typed, in a row: one quiet line that opens to what each says (ov-2229).
  Quiet: ComponentType<{ rows: readonly Entity<'row'>[]; open: boolean; onToggle(): void; terminal: string | null; words?: ThreadWords; active: boolean }>
  Question: ComponentType<{ id: string; active: boolean; asks: Asks }>
  /// The message box and its Send. Its state is glacier-core's (select/compose.ts); the box is the platform's.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  /// `files`, the pane's words, draws the files waiting beside the message (ov-2112), and `attach` lets more be added.
  Composer: ComponentType<{ compose: Compose<any>; label: string; sendLabel: string; files?: ThreadWords; attach?: boolean }>
  /// The app's (ov-2236): a message sent from the box that the thread has no row of yet, and what became of one that arrived.
  Outgoing?: ComponentType<{ id: string; posting: Pick<Posting<unknown>, 'draftKey' | 'again' | 'takeBack' | 'remove' | 'past'>; refused?: Readonly<Record<string, string>>; over?: ThreadWords['over'] }>
  Delivered?: ComponentType
  /// The app's: what the Activity and the box are in, which goes with a keyboard that is swiped away.
  /// `still` where they are on a page with more over them, which the keyboard isn't to push out of sight.
  Follows?: ComponentType<{ still?: boolean; children: ReactNode }>
  /// Round what is centred in the Activity's place: the part of it that a keyboard leaves in sight.
  Clear?: ComponentType<{ children: ReactNode }>
  /// Round what is drawn only while the page has the room: what the agent does now, which the state line says too.
  Spare?: ComponentType<{ children: ReactNode }>
  Tabs: ComponentType<{ label: string; items: readonly { id: string; label: string; count?: number }[]; value: string; onChange(tab: string): void }>
  Menu: ComponentType<{ label: string; entries: readonly MenuEntry[]; onSelect(id: string): void }>
  Dialog: ComponentType<TicketDialogProps>
  Picker: ComponentType<{ label: string; items: readonly { id: string; label: string; unavailable?: boolean }[]; value: string; disabled: boolean; onChange(id: string): void }>
  /// `primary`: the window's one filled button; `large`: what a card is there to have pressed. The web draws both as any other.
  Button: ComponentType<{ label: string; name?: string; tip?: string; primary?: boolean; large?: boolean; ghost?: boolean; retry?: boolean; disabled?: boolean; loading?: boolean; onPress(): void }>
  Back: ComponentType<{ label: string; onPress(): void }>
  /// Words left in the agent's box (ov-2235), as they were typed: a filled block, no taller than a part of the screen. The app
  /// asks about them at the message itself.
  Quote?: ComponentType<{ label: string; children: string }>
  /// A box that scrolls, with a name.
  Scroll: ComponentType<{ className: string; label?: string; children: ReactNode }>
  Glyph: ComponentType<{ status: Glyph; progress?: number; label?: string; tip?: boolean }>
  /// `like` is the style of the words beside it, which it follows; the web's follows them by its stylesheet.
  /// `over` turns it upside down, in the app; the web's turns by its stylesheet.
  Icon: ComponentType<{ of: IconName; like: Beside; over?: boolean }>
  Loading: ComponentType<{ label: string }>
  /// What the title and state over the tabs are in, in the app: large text would leave the tab under them no room.
  Over?: ComponentType<{ children: ReactNode }>
  /// Round all that and the tabs, in the app, which gives its height to the message box where a keyboard leaves too little
  /// for both. `yields`, it is the Activity's, and on show.
  Head?: ComponentType<{ yields: boolean; children: ReactNode }>
  /// The symbol over an empty place's words, where the platform has one there.
  EmptyMark?: ComponentType<{ of: IconName }>
}

export type MenuAction = 'worktree' | 'files' | 'copy'

export interface TicketProps {
  kit: TicketKit
  /// The ticket, by id, and the runner it is on when that isn't the one in front.
  ticket: string
  runner?: string
  /// The tab showing, by the core's id; null for Activity. `files` is Changes at its file browser.
  tab: string | null
  onTab(tab: string | null): void
  /// The agent asked for, by its terminal, and a question's Open Terminal: that terminal's tab.
  agent: string | null
  onTerminal(terminal: string): void
  words: TicketWords
  /// The pane's words, for a question's card.
  thread?: ThreadWords
  /// Where the web's crumb goes, and its name.
  crumb?: { label: string; href?: string; go(): void }
  /// Back, as a phone's arrow and its name, on the web.
  back?: { label: string; go(): void }
  phone?: boolean
  /// The page is kept while another is on show (the app's tabs): what arrives meanwhile isn't read until it is back.
  hidden?: boolean
  age(ms: number): string
  notTaken?(refusal: Refusal): string
  notStopped?(word: string): string
  /// A question's Reply: where it is written (Needs you).
  onReply?(need: Entity<'need'>): void
  /// A question here starts or stops holding the window's one primary, and the questions start or stop being drawn.
  onPrimary?(held: boolean): void
  onAsks?(shown: boolean): void
  /// What the app opened the ticket for, a question or a landing (ov-2243): the start of one page with the Activity (ov-2362).
  top?: ReactElement
  /// That question, which the Activity then leaves out. It has the window's one primary.
  asked?: string | null
  /// The line that page was left at, which is among those it starts with.
  had?(): string | undefined
  /// The ticket's worktree while the page is open, for a New Terminal opened from it; null for none.
  onWorktree?(worktree: string | null): void
  /// What of the ⋯ menu's own actions the host can do: all of them when it doesn't say.
  offers?: readonly MenuAction[]
  /// The names typed and not saved, by the terminal, where the host keeps them for longer than the page is there.
  typed?: Map<string, string>
  /// Resolves whether it was done: Copy link says so only then.
  onMenu(action: MenuAction, page: Page): Promise<boolean>
  /// The agent's terminal, drawn while its tab is open.
  terminal(agent: Agent, page: Page): ReactNode
  /// The review, at the changes or at the files.
  changes(page: Page, files: boolean): ReactNode
}

const onResize = (notify: () => void): (() => void) => {
  window.addEventListener('resize', notify)
  return () => window.removeEventListener('resize', notify)
}
const beside = (): boolean => window.innerWidth >= BRIEF_BESIDE_MIN
/// No iPad is as wide as the web's Brief needs.
const useBeside: () => boolean = WEB ? () => useSyncExternalStore(onResize, beside, beside) : () => false

/// A refusal or a failure in words, which a Mac selects a part of (ov-2263). The web's are text, which a browser selects.
const Said = WEB ? Text : Selectable

/// An element of one kind on the web, in the browser's own tag, and words that can be selected natively.
const text = (tag: string, style: object | undefined, web?: Record<string, unknown>, ...children: ReactNode[]): ReactElement =>
  WEB ? createElement(tag, web, ...children) : createElement(Selectable, { style }, ...children)

export function Ticket(props: TicketProps): ReactNode {
  const { ticket, runner = '', words, kit, phone, hidden = false, onTab, agent: chosen } = props
  const { actions } = useGlacier()
  const s = stylesFor(useTheme())
  const topic = useMemo(() => ({ kind: 'ticket', id: ticket, ...(runner ? { runner } : {}) }) as const, [ticket, runner])
  useTopic(topic)
  const page = useSelector(useMemo(() => pageOf(ticket), [ticket]))
  useTopic(runner ? null : { kind: 'ticketAgents', ticket })
  const read = useSelector(useMemo(() => agentsRead(ticket), [ticket]))
  // Kept here: the offer goes while the agents are read again, and what was picked on it stays.
  const [picked, pick] = useState<string | null>(null)
  const agentId = useSelector(useMemo(() => agentOfTicket(runner ? null : ticket, chosen), [ticket, runner, chosen]))
  const agent = useSelector(useMemo(() => agentOf(agentId ?? ''), [agentId]))
  const terminal = agent?.terminal ?? null
  useTopic(terminal ? { kind: 'thread', terminal } : null)
  const review = page?.review
  const counted = page?.worktree && review?.changes ? { kind: 'changed', ticket, worktree: page.worktree } as const : null
  useTopic(counted)
  const files = useSelector(useMemo(() => changedFiles(ticket), [ticket]))
  const wide = useBeside() && !phone
  const Over = kit.Over ?? Fragment
  const Above = kit.Head ?? Bare
  const Together = kit.Follows ?? ActivityBox

  // On show: read on every device, as far as the runner's clock had it.
  const seen = page?.seen
  const workspace = page?.workspace
  useEffect(() => {
    if (seen && workspace && !hidden) actions.seen(workspace, ticket, seen)
  }, [actions, seen, workspace, ticket, hidden])

  const { onWorktree } = props
  const worktree = page?.worktree ?? null
  useEffect(() => {
    onWorktree?.(worktree)
    return () => onWorktree?.(null)
  }, [onWorktree, worktree])

  const tabs = useMemo(() => (page?.tabs ?? []).filter(tab => !(wide && tab.id === 'brief'))
    .map(tab => (tab.id === 'changes' && files ? { ...tab, count: files } : tab)), [page?.tabs, wide, files])
  // A tab this ticket doesn't offer (a link to Changes, to a reader; Brief once it is beside) is the first.
  const asked = props.tab === 'files' && review?.files ? 'files' : props.tab
  const lit = asked === 'files' ? 'changes' : asked
  const tab = asked === 'files' ? 'files' : tabs.find(each => each.id === lit)?.id ?? 'activity'

  // Until the ticket is read, it isn't known to have the tab asked for.
  const top = tab === 'activity' && (page || lit === null || lit === 'activity') ? props.top : undefined

  const view = useSelector(useMemo(
    () => activityView(ticket, terminal, { ticket: `ticket:${ticket}${runner ? `@${runner}` : ''}`, thread: terminal && `thread:${terminal}` }, runner),
    [ticket, terminal, runner]), sameActivity)
  const running = !!agent && !agent.stopped
  // Each is about the agent it was asked of, whichever the page shows by then.
  const [notStopped, setNotStopped] = useState<{ terminal: string; words: string } | null>(null)
  const stop = async (): Promise<void> => {
    if (!terminal) return
    setNotStopped(null)
    const word = await actions.stop(terminal)
    const words = word === null ? undefined : props.notStopped?.(word)
    if (words) setNotStopped({ terminal, words })
  }
  const [dialog, setDialog] = useState<{ what: 'rename' | 'close'; agent: Agent } | null>(null)
  /// The names typed and not saved, by the terminal: closing Rename loses nothing.
  const [own] = useState(() => new Map<string, string>())
  const typed = props.typed ?? own
  const [copied, setCopied] = useState(0)
  const since = useState<string | null>()
  const { onReply: toReply } = props, reply = useRef(false)
  const onReply = useMemo(() => toReply && ((need: Parameters<typeof toReply>[0]) => { reply.current = true; toReply(need) }), [toReply])

  if (page?.missing) {
    return (
      <View {...look(s.screen, { c: 'g-screen g-ticket-page g-rn', role: 'region', data: { phone: phone || undefined } })}>
        {WEB && <Head {...props} title="" />}
        <View {...look(s.body, { c: 'g-ticket-body' })}>
          {top ? <kit.List label={words.activity} lines={NO_LINES} row={() => null} activeKey={null} onActive={none} onOpen={none} onNearStart={none}
            over={{ top, state: null, tabs: null, empty: <Empty within title={words.goneTitle} line={page.missing} of="file-text" kit={kit} /> }} />
            : <Empty title={words.goneTitle} line={page.missing} of="file-text" kit={kit} />}
        </View>
      </View>
    )
  }

  const entries: MenuEntry[] = []
  if (page) {
    const { menu } = words
    const does = (action: MenuAction): boolean => !props.offers || props.offers.includes(action)
    if (page.worktree && does('worktree')) entries.push({ id: 'worktree', label: menu.worktree, icon: 'workflow' })
    if (review?.files && does('files')) entries.push({ id: 'files', label: menu.files, icon: 'file-text' })
    if (does('copy')) entries.push({ id: 'copy', label: menu.copy, icon: 'link' })
    if (agent && page.control) {
      if (entries.length) entries.push({ separator: true, id: 'line' })
      entries.push({ id: 'rename', label: menu.rename, icon: 'pencil' }, { id: 'close', label: menu.close, icon: 'x', danger: true })
    }
  }
  // The terminal takes the keyboard, so its tab names the agent it opened on: another one starting or stopping can't
  // put a different terminal under what is being typed.
  const openTab = (id: string): void => {
    if (id === 'terminal' && terminal) props.onTerminal(terminal)
    else onTab(id === 'activity' ? null : id)
  }
  const choose = (id: string): void => {
    if (id === 'rename' || id === 'close') return agent && setDialog({ what: id, agent })
    if (page) void props.onMenu(id as MenuAction, page).then(done => { if (id === 'copy') setCopied(n => (done ? n + 1 : 0)) })
  }
  const state = page && <Minutes><StateLine page={page} agent={agent} age={props.age} kit={kit} s={s} /></Minutes>
  const halt = <kit.Button ghost tip={words.stopTip} label={words.stop} onPress={() => void stop()} />
  const controls = <>
    {copied > 0 && <Text key={copied} {...look(s.muted, { c: 'g-copied', role: 'status' })}>{words.copied}</Text>}
    {running && view.working && page?.control && (WEB ? halt : <View style={s.halt}>{halt}</View>)}
    {entries.length > 0 && <kit.Menu label={words.more} entries={entries} onSelect={choose} />}
  </>
  const where = <View style={s.top}><View style={s.fill}>{state}</View>{controls}</View>
  const whyNot = notStopped && notStopped.terminal === terminal && view.working && <Said {...look([s.failed, s.notStopped], { c: 'g-not-sent', role: 'alert' })} accessibilityRole={WEB ? undefined : 'alert'}>{notStopped.words}</Said>
  const bar = <View {...look(s.tabs, { c: 'g-ticket-tabs' })}><kit.Tabs label={words.tabs} items={tabs} value={lit === 'changes' ? 'changes' : tab} onChange={openTab} /></View>
  return (
    <View {...look(s.screen, { c: 'g-screen g-ticket-page g-rn', role: 'region', 'aria-labelledby': 'g-ticket-key', 'aria-busy': !page || undefined, data: { phone: phone || undefined, tab } })}>
      {WEB && <Head {...props} title={page?.key ?? ''}>{controls}</Head>}
      {!page && !top ? <kit.Loading label={words.loading} /> : <>
        {page && !top && <Above yields={tab === 'activity' && !hidden}>
        {WEB ? <Text {...look(undefined, { c: 'g-ticket-title', role: 'heading', 'aria-level': 2 })}>{page.title}</Text> : <Over>{where}</Over>}
        {WEB && state}
        {whyNot}
        {bar}
        </Above>}
        <View {...look(s.body, { c: 'g-ticket-body', role: 'tabpanel', 'aria-label': tabs.find(each => each.id === lit)?.label ?? tabs[0]?.label })}>
          {tab === 'activity' && (
            <View {...look(s.body, { c: 'g-ticket-split', data: { wide: wide || undefined } })}>
              {wide && page && <Brief page={page} words={words} kit={kit} s={s} />}
              <Together still={!!top}>
                <Activity key={top ? 'page' : terminal ?? ''} over={top && { top, state: page && <>{where}{whyNot}</>, tabs: page && bar, reply, unread: !page }} had={props.had} since={since} ticket={ticket} topic={topic} terminal={terminal} view={view} words={words} thread={props.thread} age={props.age} kit={kit} s={s} runner={runner} to={running ? terminal ?? undefined : undefined} control={!!page?.control}
                  notTaken={props.notTaken} onPrimary={props.onPrimary} onAsks={props.onAsks} asked={props.asked} onReply={onReply} places={page?.tabs ?? NO_TABS} onTab={onTab} onTerminal={props.onTerminal} />
                {agent?.stopped && <Stopped agent={agent} words={words} kit={kit} s={s} />}
                {page?.control && <TicketComposer ticket={ticket} runner={runner} page={page} agent={running ? agent : undefined} words={words} thread={props.thread} kit={kit} s={s} />}
              </Together>
            </View>
          )}
          {page && tab === 'brief' && <Brief page={page} words={words} kit={kit} s={s} />}
          {page && tab === 'terminal' && (running ? props.terminal(agent, page)
            : agent ? <Stopped agent={agent} words={words} kit={kit} s={s} />
              : !read ? <Empty title={words.terminal.unreadTitle} line={words.terminal.unread} of="square-terminal" kit={kit} />
              : page.start ? <StartAgent ticket={ticket} start={page.start} picked={picked} pick={pick} words={words} onPrimary={props.onPrimary} kit={kit} s={s} /> : <Empty title={words.terminal.noneTitle} line={words.terminal.none} of="square-terminal" kit={kit} />)}
          {page && (tab === 'changes' || tab === 'files') && props.changes(page, tab === 'files')}
        </View>
        {dialog && <TerminalDialog key={dialog.what} what={dialog.what} agent={dialog.agent} typed={typed} words={words} kit={kit} onClose={() => setDialog(null)} />}
      </>}
    </View>
  )
}

const NO_TABS: Page['tabs'] = []
const NO_LINES: readonly string[] = []

const Bare: NonNullable<TicketKit['Head']> = ({ children }) => children

/// The web's head: on a desktop the Board, then the ticket's key; on a phone
/// Back and the key, in the top bar's place.
function Head(props: Pick<TicketProps, 'crumb' | 'back' | 'phone' | 'kit'> & { title: string; children?: ReactNode }): ReactNode {
  const { crumb, back, phone, kit } = props
  return (
    <View {...look(undefined, { c: 'g-head g-ticket-head', data: { drag: true } })}>
      {phone ? back && <kit.Back label={back.label} onPress={back.go} /> : crumb && <>
        <Text {...look(undefined, {
          c: 'g-crumb', href: crumb.href,
          onClick: (event: MouseEvent) => {
            if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            crumb.go()
          },
        })}>{crumb.label}</Text>
        {props.title ? <Text {...look(undefined, { c: 'g-crumb-sep', 'aria-hidden': true })}>/</Text> : null}
      </>}
      <Text {...look(undefined, { role: 'heading', 'aria-level': 1, nativeID: 'g-ticket-key' })}>{props.title}</Text>
      <View {...look(undefined, { c: 'g-ticket-actions' })}>{props.children}</View>
    </View>
  )
}

/// What an empty place says. `within` is for one in a page's own flow, and not over a list.
function Empty({ title, line, of, kit, within }: { title: string; line: string; of: IconName; kit: TicketKit; within?: boolean }): ReactNode {
  return <Nothing over={!within} mark={kit.EmptyMark && <kit.EmptyMark of={of} />} title={title} line={line} />
}

/// Where the ticket is: the agent's own line while one builds it, else the
/// board's; which agent; the branch; and since when.
function StateLine({ page, agent, age, kit, s }: { page: Page; agent?: Agent; age(ms: number): string; kit: TicketKit; s: Styles }): ReactNode {
  const glyph = useSelector(useMemo(() => glyphOf(agent?.id ?? ''), [agent?.id]))
  const own = page.live && agent && glyph
  const state = own ? (glyph === agent.glyph ? agent.doing : agent.calmDoing ?? agent.doing) ?? page.state : page.state
  if (!WEB) {
    // The state, then the rest as one line of words, which wraps as words do.
    const rest = [page.key, agent && (agent.harness ?? agent.label), page.branch && <Text>{page.branch}</Text>, page.since && <SinceWords since={page.since} age={age} />].filter(Boolean)
    return (
      <View style={s.meta}>
        <View style={s.state}><kit.Glyph status={own ? glyph : page.glyph} progress={own ? agent.progress : undefined} /><Text style={s.stateText}>{state}</Text></View>
        {rest.length > 0 && <Text style={s.metaText}>{rest.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>)}</Text>}
      </View>
    )
  }
  return (
    <View {...look(undefined, { c: 'g-ticket-meta' })}>
      {box(undefined, { className: 'g-ticket-state' },
        <kit.Glyph key="glyph" status={own ? glyph : page.glyph} progress={own ? agent.progress : undefined} label={state} tip={false} />, lines(undefined, undefined, state))}
      {agent && lines(undefined, undefined, agent.harness ?? agent.label)}
      {page.branch && lines(undefined, { className: 'g-ticket-branch' }, page.branch)}
      {page.since && say(undefined, undefined, <SinceWords since={page.since} age={age} />)}
    </View>
  )
}

function SinceWords({ since, age }: { since: NonNullable<Page['since']>; age(ms: number): string }): ReactNode {
  const old = useAge(age, since.at)
  // The core's word for under a minute has no number in it, and no place in "… ago".
  const words = /^\d/.test(old) ? fill(since.ago, { age: old }) : since.now
  // "ago" is never on a line of its own.
  return WEB ? words : together(words)
}

function Brief({ page, words, kit, s }: { page: Page; words: TicketWords; kit: TicketKit; s: Styles }): ReactNode {
  /// A list's line on the web, whose bullets are its own. Whether a criterion is met is said to a screen reader.
  const item = (key: number, line: string, met?: boolean): ReactNode => (
    <Text key={key} {...look(undefined, { role: 'listitem', data: { met: met || undefined } })}>
      {line}{met !== undefined && say(undefined, { className: 'g-said' }, met ? words.done : words.open)}
    </Text>
  )
  return (
    <kit.Scroll className="g-brief" label={page.tabs.find(tab => tab.id === 'brief')?.label}>
      {!WEB && <Name title={page.title} s={s} />}
      {page.brief.map(section => WEB ? (
        <View key={section.id} {...look(undefined, { c: 'g-brief-part' })}>
          <Text {...look(undefined, { role: 'heading', 'aria-level': 3 })}>{section.title}</Text>
          {section.lines && (section.lines.length === 1
            ? <View {...look(undefined, { data: { quiet: section.quiet || undefined } })}><kit.Words text={section.lines[0]} /></View>
            : <View {...look(undefined, { role: 'list' })}>{section.lines.map((line, i) => item(i, line))}</View>)}
          {section.criteria && <View {...look(undefined, { role: 'list' })}>{section.criteria.map((each, i) => item(i, each.text, each.met))}</View>}
        </View>
      ) : <Section key={section.id} section={section} words={words} kit={kit} s={s} />)}
    </kit.Scroll>
  )
}

/// The ticket's whole name, in the app: the header that titles the page has one line for it.
function Name({ title, s }: { title: string; s: Styles }): ReactNode {
  const t = useTheme()
  return <View style={[partOf(t, true, true), s.name]}><Selectable style={s.text}>{title}</Selectable></View>
}

/// A part of the Brief in the app: its name over a group of rows, a line to each.
function Section({ section, words, kit, s }: { section: Page['brief'][number]; words: TicketWords; kit: TicketKit; s: Styles }): ReactNode {
  const t = useTheme()
  const rows: { text: string; met?: boolean }[] = [...(section.lines ?? []).map(text => ({ text })), ...(section.criteria ?? [])]
  return (
    <View>
      <View style={s.head}><Text style={s.headText} accessibilityRole="header">{section.title}</Text></View>
      {rows.map(({ text, met }, i) => {
        const last = i === rows.length - 1
        const under = lineUnder(t, last, met === undefined ? 0 : MARK)
        return (
          <View key={i} style={partOf(t, i === 0, last)}>
            <View style={s.item}>
              {/* The mark says whether it is met, and the words are left to be read as drawn, their links opened (ov-2268). */}
              {met !== undefined && <View accessible accessibilityRole="image" accessibilityLabel={met ? words.done : words.open}><kit.Icon of={met ? 'check' : 'circle'} like={met ? s.met : s.mark} /></View>}
              <View style={s.fill}><kit.Words text={text} quiet={met || section.quiet} /></View>
            </View>
            {under && <View style={under} />}
          </View>
        )
      })}
    </View>
  )
}

/// No agent on the ticket: why its terminal isn't here, and Start agent with the one picked (ov-2033). It opens in the
/// ticket's worktree, or in one the core makes and names for the ticket. In the app the choices are buttons too, so they
/// have a row of their own and Start agent comes after them, filled: it holds the window's one primary while it can start.
function StartAgent({ ticket, start, picked, pick, words, onPrimary, kit, s }: { ticket: string; start: NonNullable<Page['start']>; picked: string | null; pick(agent: string): void; words: TicketWords; onPrimary?(held: boolean): void; kit: TicketKit; s: Styles }): ReactNode {
  const { actions } = useGlacier()
  const launch = useSelector(useMemo(() => launchOf(ticket), [ticket]))
  // With none to pick, the first still names itself: a value no option has draws an empty box.
  const agent = picked ?? (start.agents.find(each => !each.unavailable) ?? start.agents[0])?.id ?? ''
  const off = !!start.refused || !!launch?.sending
  const primary = (!WEB && !start.refused) || undefined
  useEffect(() => {
    if (!primary) return
    onPrimary?.(true)
    return () => onPrimary?.(false)
  }, [primary, onPrimary])
  const go = <kit.Button key="go" primary={primary} large label={start.label} disabled={off} loading={launch?.sending} onPress={() => void actions.startAgent(ticket, agent)} />
  const choices = <kit.Picker key="choices" label={start.agent} items={start.agents} value={agent} disabled={off} onChange={pick} />
  return (
    <Seat line={words.terminal.none} why={start.refused} failed={failedOf(launch, words)} s={s}>
      {WEB ? [go, choices] : [choices, go]}
    </Seat>
  )
}

/// Why a start or restart failed. The runner's refusals are sentences already; `closed` is the transport's own word for no
/// connection to send it on.
const failedOf = (launch: Launch | undefined, words: TicketWords): string | null =>
  launch?.failed === 'closed' ? words.terminal.unsent : launch?.failed ?? null

/// An agent that stopped: its state, and the one action that brings it back.
function Stopped({ agent, words, kit, s }: { agent: Agent; words: TicketWords; kit: TicketKit; s: Styles }): ReactNode {
  const { actions } = useGlacier()
  const launch = useSelector(useMemo(() => launchOf(agent.terminal), [agent.terminal]))
  const restart = agent.stopped?.restart
  return (
    <Seat line={`${agent.label} · ${agent.stopped?.state}`} why={restart?.refused} failed={failedOf(launch, words)} s={s}>
      {restart && <kit.Button large label={restart.label} name={restart.name} disabled={!!restart.refused} loading={launch?.sending} onPress={() => void actions.restart(agent.terminal)} />}
    </Seat>
  )
}

function Seat({ line, why, failed, s, children }: { line: string; why?: string; failed?: string | null; s: Styles; children?: ReactNode }): ReactNode {
  return (
    <View {...look([partOf(useTheme(), true, true), s.seat], { c: 'g-seat g-ticket-stopped' })}>
      <Text {...look(s.text, { role: 'status' })} accessibilityLiveRegion={WEB ? undefined : 'polite'}>{line}</Text>
      {children && <View {...look(s.actions, { c: 'g-seat-actions' })}>{children}</View>}
      {why && <Said {...look(s.muted, { c: 'g-seat-why', role: 'paragraph' })}>{why}</Said>}
      {failed && <Said {...look(s.failed, { c: 'g-seat-why', role: 'alert' })} accessibilityRole={WEB ? undefined : 'alert'}>{failed}</Said>}
    </View>
  )
}

/// The web's box round the Activity and its message box.
const ActivityBox = ({ children }: { children: ReactNode }): ReactNode => <View {...look(undefined, { c: 'g-ticket-activity' })}>{children}</View>

/// The ticket's message box, to its agent at `to`, or a note on the ticket with none. A message sent from the app's leaves the
/// box for the Activity at once (ov-2236); the web's stays in it until it went.
const useMessages = (ticket: string, runner: string, to: string | undefined): Compose<unknown> & Partial<Pick<Posting<unknown>, 'again' | 'takeBack' | 'remove' | 'past'>> => {
  const { actions } = useGlacier()
  const send = useCallback(async (text: string, pasted: readonly string[], files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void, over?: Over) =>
    to ? actions.say(to, text, pasted, files, unheard, waiting, over) : files.length ? 'no_agent' : actions.note(ticket, runner, text, unheard),
  [actions, to, ticket, runner])
  return useBox(`ticket:${ticket}`, to ? toThread(to) : toNotes(ticket), send, to)
}
type Send = (text: string, pasted: readonly string[], files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void, over?: Over) => Promise<string | null>
const useBox: (key: string, to: string, send: Send, terminal?: string) => Compose<unknown> & Partial<Posting<unknown>> = WEB
  ? (key, _to, send, terminal) => useCompose<unknown>(key, send, terminal)
  : (key, to, send, terminal) => usePosting<unknown>(key, to, (text, files, unheard, waiting, over) => send(text, [], files, unheard, waiting, over), terminal)

/// A message of the app's between the box and its row.
function Sent({ id, ticket, runner, to, control, refused, over, kit }: { id: string; ticket: string; runner: string; to?: string; control: boolean; refused?: ThreadWords['refused']; over?: ThreadWords['over']; kit: TicketKit }): ReactNode {
  const { draftKey, again = null, takeBack = none, remove = none, past = null } = useMessages(ticket, runner, to)
  return kit.Outgoing && <kit.Outgoing id={id} posting={{ draftKey, again: control ? again : null, takeBack, remove, past: control ? past : null }} refused={refused} over={over} />
}

/// One line: a message to the agent, or a note on the ticket when none runs.
/// In the app files go with a message (ov-2112). A note takes none: ones still
/// waiting as the agent stops hold it back, saying so, until they are taken out.
export function TicketComposer(props: { ticket: string; runner: string; page: Page; agent?: Agent; words: TicketWords; thread?: ThreadWords; kit: TicketKit; s: Styles }): ReactNode {
  const { ticket, runner, page, agent, words, kit, s } = props
  const to = agent?.terminal
  const compose = useMessages(ticket, runner, to)
  const { draft } = compose
  const refused = refusedOf(draft, to || draft.files?.length || draft.notAttached ? words.refused : {}, to ? words.notSent : words.notAdded)
  const box = <kit.Composer key="box" compose={compose} sendLabel={words.send} label={fill(to ? words.message : words.note, { key: page.key })}
    files={WEB ? undefined : props.thread} attach={!WEB && !!to} />
  const { over } = compose
  const past = props.thread?.over
  const asks = over && past && draft.over ? overAsks(draft.over, past) : null
  const why = asks ? (
    <View key="why" {...look(s.asks, { c: 'g-not-sent', data: { over: true }, role: 'alertdialog', 'aria-label': asks.ask })} accessibilityRole={WEB ? undefined : 'alert'}>
      <Text {...look(s.text)}>{asks.ask}</Text>
      {!!draft.over?.words && kit.Quote && <kit.Quote label={past!.held}>{draft.over.words}</kit.Quote>}
      <View {...look(s.actions, { c: 'g-not-sent-ways' })}>
        <kit.Button primary label={asks.yes} loading={draft.sending} onPress={over!.go} />
        <kit.Button ghost label={past!.cancel} disabled={draft.sending} onPress={over!.cancel} />
      </View>
    </View>
  ) : refused && (
    <View key="why" {...look(over && past ? s.asks : s.notSent, { c: 'g-not-sent', role: 'alert' })} accessibilityRole={WEB ? undefined : 'alert'}>
      <Said {...look(over && past ? s.failed : [s.failed, s.fill])}>{refused}</Said>
      {over && past ? <View {...look(s.actions, { c: 'g-not-sent-ways' })}>{over.ways.map(how => (
        <kit.Button key={how} label={past[how]} loading={draft.looking === how} disabled={!!draft.looking || draft.sending} onPress={() => over.pick(how)} />
      ))}</View> : draft.notSent && <kit.Button ghost retry label={words.retry} loading={draft.sending} onPress={compose.submit} />}
    </View>
  )
  // In the app nothing comes between the box and the keyboard under it.
  return WEB ? [box, why] : [why, box]
}

export function TerminalDialog(props: { what: 'rename' | 'close'; agent: Agent; typed?: Map<string, string>; words: TicketWords; kit: Pick<TicketKit, 'Dialog'>; onClose(): void }): ReactNode {
  const { what, agent, typed, words, kit, onClose } = props
  const { actions } = useGlacier()
  const [name, setName] = useState(typed?.get(agent.terminal) ?? agent.label)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const there = useRef(true)
  useEffect(() => { there.current = true; return () => { there.current = false } }, [])
  const submit = async (): Promise<void> => {
    setBusy(true)
    setFailed(null)
    const why = await actions.terminal(what === 'rename' ? { action: 'rename', terminal: agent.terminal, name: name.trim() } : { action: 'close', terminal: agent.terminal })
    if (why === null && what === 'rename') typed?.delete(agent.terminal)
    if (!there.current) return
    setBusy(false)
    if (why === null) onClose()
    else setFailed(why)
  }
  return (
    <kit.Dialog title={words[what].title} primary={words[what].save} dismiss={words.dialog.cancel} close={words.dialog.dismiss} busy={busy} disabled={what === 'rename' && !name.trim()} destructive={what === 'close'} failed={failed} onClose={onClose} onSubmit={() => void submit()}
      {...(what === 'rename' ? { field: { label: words.rename.field, value: name, onChange: value => { typed?.set(agent.terminal, value); setName(value) } } } : { body: words.close.body })} />
  )
}

// ---- The Activity -----------------------------------------------------------

/// Fewer lines than this may not fill a tall window, and a list that doesn't
/// scroll never asks for more itself.
const FILL_LINES = 40

const none = (): void => {}

/// What a call answered, when it said anything.
const answerOf = (row: Entity<'row'>): string | undefined => row.detail?.result?.trim() ? row.detail.result : undefined

/// What happened on a ticket (ov-1757): one virtualized list, anchored at its
/// newest line and paged back from there. The agent's prose, one line per
/// tool call, the ticket's notes among them, then each question open on it as
/// its card, and the faint last line saying what the agent is on now.
///
/// A call's line opens to what it answered; a failed one shows it unasked.
/// Each line selects its own entity, so a row growing redraws that row.
function Activity(props: Pick<TicketProps, 'thread' | 'age' | 'notTaken' | 'onPrimary' | 'onAsks' | 'asked' | 'onReply' | 'onTab' | 'onTerminal' | 'words' | 'kit'> & {
  ticket: string
  runner: string
  /// The running agent's terminal, where a message goes, and whether one can be sent.
  to?: string
  control: boolean
  topic: Extract<Topic, { kind: 'ticket' }>
  terminal: string | null
  view: ActivityView
  /// What the page has over the lines, and whether the ticket is yet to be read.
  over?: Pick<NonNullable<ActivityListProps['over']>, 'top' | 'state' | 'tabs' | 'reply'> & { unread: boolean }
  had?(): string | undefined
  /// The line it starts at under those (shown-from.ts), which is kept while another tab shows.
  since: readonly [string | null | undefined, (line: string | null) => void]
  /// The page's tabs: a question's answer that only opens one is drawn when it is there.
  places: Page['tabs']
  s: Styles
}): ReactNode {
  const { ticket, topic, terminal, view, words, kit, s, onAsks, onTab, onTerminal, places } = props
  const { actions, store, sync } = useGlacier()
  const { quiet, older } = view
  const Spare = kit.Spare ?? Fragment
  const Clear = kit.Clear ?? Fragment
  const { asked, runner, to, control } = props
  const out = useSelector(useMemo(() => (state: State) => state.ui.drafts[`ticket:${ticket}`]?.out, [ticket]))
  const all = useMemo(() => withOutgoing(asked ? view.lines.filter(line => line !== `need:${asked}`) : view.lines, out, to ? toThread(to) : toNotes(ticket)), [view.lines, asked, out, to, ticket])
  // Under a question, the newest of them, and the rest once they are asked for.
  const { over, since: [from, setFrom] } = props
  const [had] = useState(() => props.had?.())
  const start = over ? shownFrom(all, from, had) : 0
  const lines = useMemo(() => start ? all.slice(start) : all, [all, start])
  useEffect(() => { if (over && from === undefined && start) setFrom(all[start]) }, [over, from, start, all, setFrom])
  const list = `ticket:${ticket}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  // Calls opened or closed by hand: the rest show what they answered only when they failed.
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({})
  const isOpen = useCallback((row: Entity<'row'>) => !!answerOf(row) && (opened[row.id] ?? row.state === 'fail'), [opened])
  const toggle = useCallback((id: string) => {
    const row = rowOf(id)(store.read())
    const opens = view.moves[id]?.length > 1 || !!row && (!!row.quiet || !!answerOf(row))
    if (opens) setOpened(was => ({ ...was, [id]: !(was[id] ?? row?.state === 'fail') }))
  }, [store, view.moves])
  useEffect(() => {
    onAsks?.(true)
    return () => onAsks?.(false)
  }, [onAsks])

  const page = useCallback((): void => {
    if (!older) return
    const from: Topic | null = older === 'notes' ? topic : terminal ? { kind: 'thread', terminal } : null
    // A page that fails is asked for again on the next scroll.
    if (from) void sync.older(from).catch(none)
  }, [older, topic, terminal, sync])
  useEffect(() => { if (all.length < FILL_LINES) page() }, [all.length, page])
  const earlier = useCallback((): void => { if (start) setFrom(null); else page() }, [start, page, setFrom])

  const asks: Asks = useMemo(() => ({
    words: props.thread,
    // Only this ticket's questions are drawn here, so only they can hold the primary.
    openOnNeeds: need => need.task !== ticket,
    pagePrimary: !!asked,
    onPrimary: props.onPrimary ?? none,
    onReply: props.onReply ?? none,
    hasPlace: press => places.some(place => place.id === (press.how === 'changes' ? 'changes' : 'terminal')),
    onPlace: press => { if (press.how === 'open') onTerminal(press.terminal); else onTab('changes') },
    notTaken: props.notTaken ?? (() => ''),
    age: props.age,
  }), [props.thread, ticket, props.onPrimary, props.onReply, onTab, onTerminal, props.notTaken, props.age, places, asked])

  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    // What is over and under a row says where it is in its group's card. The web's rows have none.
    const [before, after] = WEB ? [] : [lines[i - 1], lines[i + 1]]
    const moves = view.moves[line]
    if (moves?.length > 1) return <Moves run={moves} before={before} after={after} active={active} open={!!opened[line]} toggle={() => toggle(line)} words={words} age={props.age} kit={kit} s={s} />
    // A run of one keeps the line's key, which may have been another note's.
    if (line.startsWith('note:')) return <Note id={(moves?.[0] ?? line).slice('note:'.length)} before={before} after={after} active={active} age={props.age} kit={kit} s={s} />
    if (line.startsWith('need:')) return <kit.Question id={line.slice('need:'.length)} active={active} asks={asks} />
    if (line.startsWith(outLine(''))) return <Sent id={line.slice(outLine('').length)} ticket={ticket} runner={runner} to={to} control={control} refused={words.refused} over={props.thread?.over} kit={kit} />
    if (quiet[line]) return <Quiet id={line} run={quiet[line]} active={active} open={!!opened[line]} toggle={toggle} terminal={terminal} thread={props.thread} kit={kit} s={s} />
    return <Row id={line} ticket={ticket} before={before} after={after} active={active} age={props.age} isOpen={isOpen} toggle={toggle} words={words} terminal={terminal} thread={props.thread} kit={kit} s={s} />
  }, [lines, quiet, view.moves, opened, asks, props.age, isOpen, toggle, words, terminal, props.thread, kit, s, ticket, runner, to, control])
  const live = useSelector(state => state.topics[`ticket:${ticket}${topic.runner ? `@${topic.runner}` : ''}`]?.status === 'live')

  const empty = live && !lines.length && !view.doing && <Empty within={!!over} title={words.emptyTitle} line={words.empty} of="message-square" kit={kit} />
  return <>
    <View {...look(s.body, { c: 'g-activity-list' })}>
      {empty && !over && <Clear>{empty}</Clear>}
      <Minutes>
        <kit.List label={words.activity} lines={lines} row={row} activeKey={activeKey} onActive={line => actions.activate(list, line)} onNearStart={page} onOpen={i => toggle(lines[i])}
          over={over && { ...over, onEarlier: start || older ? earlier : undefined, empty: over.unread ? <kit.Loading label={words.loading} /> : empty || null }} />
      </Minutes>
    </View>
    {view.doing && <Spare><Text {...look(s.doing, { c: 'g-doing g-activity-doing', role: 'status' })} accessibilityLiveRegion={WEB ? undefined : 'polite'}>{view.doing}…</Text></Spare>}
  </>
}

/// Whether a line of the Activity is a row in a group's card: a call or a note, and not what is said or asked.
const inGroup = (line: string | undefined) => (state: State): boolean =>
  line !== undefined && (line.startsWith('note:') || (!line.startsWith('need:') && rowOf(line)(state)?.kind === 'tool'))

interface Part { style: (object | false)[]; under: object | null }
const useNativePart = (before: string | undefined, after: string | undefined, s: Styles, mark = MARK): Part | null => {
  const t = useTheme()
  const first = !useSelector(useMemo(() => inGroup(before), [before]))
  const last = !useSelector(useMemo(() => inGroup(after), [after]))
  return { style: [partOf(t, first, last), first && s.clearTop, last && s.clearFoot], under: lineUnder(t, last, mark) }
}
/// A row's part of its group's card, in the app.
const usePart: typeof useNativePart = WEB ? () => null : useNativePart

const Quiet = memo(function Quiet(props: {
  id: string; run: readonly string[]; active: boolean; open: boolean; toggle(id: string): void; terminal: string | null; thread?: ThreadWords; kit: TicketKit; s: Styles
}): ReactNode {
  const { id, run, active, kit } = props
  const rows = useSelector(useMemo(() => rowsOf(run), [run]), sameItems)
  return box(props.s.said, { className: 'g-act-line g-call', 'data-kind': 'notice', 'data-active': active },
    <kit.Quiet key="quiet" rows={rows} open={props.open} onToggle={() => props.toggle(id)} terminal={props.terminal} words={props.thread} active={active} />)
})

const Row = memo(function Row(props: {
  id: string; ticket: string; before?: string; after?: string; active: boolean; age(ms: number): string; isOpen(row: Entity<'row'>): boolean; toggle(id: string): void; words: TicketWords
  terminal: string | null; thread?: ThreadWords; kit: TicketKit; s: Styles
}): ReactNode {
  const { active, kit, s } = props
  const large = useLarge()
  const row = useSelector(useMemo(() => rowOf(props.id), [props.id]))
  const delivered = useSelector(useMemo(() => (state: State) => state.ui.drafts[`ticket:${props.ticket}`]?.delivered === props.id, [props.ticket, props.id]))
  const part = usePart(props.before, props.after, s)
  if (!row) return null
  if (row.kind !== 'tool') {
    const turn = row.kind === 'turn'
    return box(turn ? s.turnLine : s.said, { className: 'g-act-line', 'data-kind': row.kind, 'data-active': active },
      box(turn ? s.turn : undefined, { className: 'g-act-words' }, <kit.Body key="body" row={row} terminal={props.terminal} words={props.thread} active={active} />),
      row.note ? say(s.time, { className: 'g-row-note' }, row.note) : delivered && kit.Delivered && <kit.Delivered />)
  }
  const open = props.isOpen(row)
  const answer = answerOf(row)
  const age = row.at !== undefined && <Age key="age" at={row.at} age={props.age} s={s} />
  // In large text its age is under it, and a line of it would be a word: three say which call it was.
  const tool = <Text key="tool" style={large ? s.toolWords : s.tool} numberOfLines={open ? undefined : large ? 3 : 1}>{row.verb && `${row.verb} `}<Text style={row.verb ? s.code : undefined}>{row.text}</Text></Text>
  const parts = [
    row.state === 'fail' ? <kit.Glyph key="mark" status="fail" /> : <kit.Icon key="mark" of={row.icon ?? 'square-terminal'} like={s.callMark} />,
    WEB ? createElement('span', { key: 'tool', className: 'g-act-tool', title: row.text }, row.verb && `${row.verb} `, row.verb ? createElement('code', null, row.text) : row.text)
      : large ? <View key="words" style={s.fill}>{tool}{age}</View> : tool,
    !large && age,
  ]
  const line = !answer ? box(s.act, { className: 'g-act' }, ...parts)
    : WEB ? createElement('button', { type: 'button', className: 'g-act', tabIndex: -1, 'aria-expanded': open, onClick: () => props.toggle(row.id) }, ...parts)
      : <Pressable onPress={() => props.toggle(row.id)} android_ripple={s.ripple} accessibilityRole="button" aria-expanded={open}
        style={({ pressed }: { pressed: boolean }) => [s.act, pressed && s.pressed]}>{parts}</Pressable>
  return box(part?.style, { className: 'g-act-line', 'data-kind': 'tool', 'data-state': row.state, 'data-active': active },
    line, part?.under && <View style={part.under} />, open && text('pre', s.output, { className: 'g-act-out', 'aria-label': props.words.output }, answer))
})

const Note = memo(function Note(props: { id: string; before?: string; after?: string; active: boolean; age(ms: number): string; kit: TicketKit; s: Styles }): ReactNode {
  const { kit, s } = props
  const note = useSelector(useMemo(() => noteOf(props.id), [props.id]))
  const large = useLarge()
  // A quiet note has no mark, so its words, and the line under it, start at the card's own side. The web keeps its column.
  const part = usePart(props.before, props.after, s, note?.quiet ? 0 : MARK)
  if (!note) return null
  const age = <Age key="age" at={note.at} age={props.age} s={s} />
  return box(part?.style, { className: 'g-act-line', 'data-kind': 'note', 'data-quiet': note.quiet || undefined, 'data-active': props.active },
    box(s.act, { className: 'g-act' },
      note.quiet ? WEB && box(s.noMark) : note.done ? <kit.Glyph key="mark" status="done" /> : <kit.Icon key="mark" of="message-square" like={s.mark} />,
      box(s.fill, { className: 'g-act-note' },
        note.quiet ? text('p', s.muted, undefined, note.text) : <kit.Words key="words" text={note.text} />,
        note.by && say(s.time, { className: 'g-act-by' }, note.by),
        large && age),
      !large && age),
    part?.under && <View style={part.under} />)
})

/// The runner's moves in a row, as one line that opens to each (ov-2270): a ticket that goes round twice says so once.
const Moves = memo(function Moves(props: {
  run: readonly string[]; before?: string; after?: string; active: boolean; open: boolean; toggle(): void; words: TicketWords; age(ms: number): string; kit: TicketKit; s: Styles
}): ReactNode {
  const { run, open, s } = props
  const notes = useSelector(useMemo(() => (state: State) => run.map(line => noteOf(line.slice('note:'.length))(state)).filter(note => note !== undefined), [run]), sameItems)
  const large = useLarge()
  const part = usePart(props.before, props.after, s, 0)
  const last = notes.at(-1)
  if (!last) return null
  const age = <Age key="age" at={last.at} age={props.age} s={s} />
  const parts = [
    WEB && <View key="mark" {...look(s.noMark)} />,
    <View key="words" {...look(s.fill, { c: 'g-act-note' })}>
      <View {...look(s.folded, { c: 'g-act-fold' })}>
        {text('p', open ? s.unfolded : s.foldWords, undefined, fill(props.words.moves, { said: last.text, n: notes.length }))}
        <props.kit.Icon of="chevron-down" like={s.time} over={open} />
      </View>
      {large && age}
    </View>,
    !large && age,
  ]
  const line = WEB ? createElement('button', { type: 'button', className: 'g-act', tabIndex: -1, 'aria-expanded': open, onClick: props.toggle }, ...parts)
    : <Pressable onPress={props.toggle} android_ripple={s.ripple} accessibilityRole="button" aria-expanded={open}
      style={({ pressed }: { pressed: boolean }) => [s.act, pressed && s.pressed]}>{parts}</Pressable>
  return box(part?.style, { className: 'g-act-line', 'data-kind': 'note', 'data-quiet': true, 'data-active': props.active },
    line, open && notes.map(note => (
      <View key={note.id} {...look(s.act, { c: 'g-act g-act-move' })}>
        {WEB && <View {...look(s.noMark)} />}
        <View {...look(s.moved, { c: 'g-act-note' })}>{text('p', s.muted, undefined, note.text)}</View>
        <Age at={note.at} age={props.age} s={s} />
      </View>
    )), part?.under && <View style={part.under} />)
})

function Age({ at, age, s }: { at: number; age(ms: number): string; s: Styles }): ReactNode {
  return say(s.time, { className: 'g-time' }, useAge(age, at))
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// The native look, by the system's own (theme.ts); the web's is glacier.css.
const make = (t: Theme) => {
  // A quieter size beside what is read, on its line.
  const beside = { lineHeight: t.type.body.lineHeight }
  return { ...headOf(t), ripple: t.ripple ? { color: t.ripple } : undefined, ...StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.bgPanel },
    top: { flexDirection: 'row', alignItems: 'flex-start', paddingTop: space['2'] },
    // A ghost button's words end where the page's content does.
    halt: { marginRight: t.edge - space['4'] },
    name: { marginTop: space['2'], padding: space['4'] },
    meta: { gap: space['0'], paddingHorizontal: t.edge },
    state: { flexDirection: 'row', alignItems: 'flex-start', gap: space['2'], marginLeft: -DOT_IN },
    stateText: { ...t.type.body, flexShrink: 1, minWidth: 0, color: t.text },
    metaText: { ...t.type.detail, color: t.textMuted },
    tabs: { paddingHorizontal: t.edge, paddingVertical: space['3'] },
    body: { flex: 1, minHeight: 0 },
    fill: { flex: 1, minWidth: 0 },
    text: { ...t.type.body, color: t.text },
    /// Over `text`, for a line said quietly at the size of those beside it.
    quiet: { color: t.textMuted },
    muted: { ...t.type.detail, color: t.textMuted },
    time: { ...t.type.meta, ...beside, color: t.textFaint, fontVariant: ['tabular-nums'] },
    failed: { ...t.type.detail, color: t.dangerText },
    /// Under the state line, on its edge.
    notStopped: { paddingHorizontal: t.edge, paddingTop: space['2'] },
    item: { flexDirection: 'row', gap: space['3'], minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: Math.floor((t.touch - t.type.body.lineHeight) / 2) },
    mark: { ...t.type.body, width: MARK, color: t.textFaint, textAlign: 'center' },
    met: { ...t.type.body, width: MARK, color: t.okText, textAlign: 'center' },
    // In a group's card (group.ts).
    seat: { marginVertical: space['3'], padding: space['4'], gap: space['2'] },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space['2'], width: '100%' },
    asks: { gap: space['2'], paddingHorizontal: t.edge, paddingBottom: space['2'] },
    notSent: { flexDirection: 'row', alignItems: 'center', gap: space['2'], paddingHorizontal: t.edge, paddingBottom: space['2'] },
    doing: { ...t.type.meta, color: t.textFaint, paddingHorizontal: t.edge, paddingVertical: space['2'] },
    // On the cards' edge, as the orchestrator's thread is (ov-2223).
    said: { paddingHorizontal: t.edge, paddingVertical: space['2'], gap: space['1'] },
    turnLine: { alignItems: 'flex-end', paddingHorizontal: t.edge, paddingVertical: space['2'], gap: space['0'] },
    turn: { maxWidth: '88%', borderRadius: t.radius.bubble, paddingHorizontal: space['3'], paddingVertical: space['2'], backgroundColor: t.bgCard },
    // Calls and notes, one after another, are a group's rows: clear of what is said before and after them.
    clearTop: { marginTop: space['2'] },
    clearFoot: { marginBottom: space['2'] },
    act: { flexDirection: 'row', alignItems: 'flex-start', gap: space['3'], minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: Math.floor((t.touch - t.type.body.lineHeight) / 2) },
    pressed: t.ripple ? {} : { backgroundColor: t.bgPressed },
    noMark: { width: MARK },
    // The moves' one line, its chevron after its words as a check-in's is; the moves it opens are set in under it.
    folded: { flexDirection: 'row', alignItems: 'center', gap: space['2'] },
    foldWords: { ...t.type.detail, flexShrink: 1, color: t.textMuted },
    unfolded: { ...t.type.detail, flexShrink: 1, color: t.text },
    moved: { flex: 1, minWidth: 0, paddingLeft: space['5'] },
    // Beside `tool`, fainter.
    callMark: { ...t.type.detail, ...beside, color: t.textFaint },
    tool: { ...t.type.detail, ...beside, flex: 1, color: t.textMuted },
    toolWords: { ...t.type.detail, ...beside, color: t.textMuted },
    code: { fontFamily: t.type.mono.fontFamily, fontSize: t.type.mono.fontSize, color: t.text },
    output: { ...t.type.monoSmall, marginLeft: wordsAt(MARK), marginRight: space['4'], marginBottom: space['3'], padding: space['3'], borderRadius: t.radius.code, backgroundColor: t.fill, color: t.textMuted },
  }) }
}
