/// Landings (ov-1759; ov-1751 §3, landings.html), the one screen (ov-2073):
/// the gate and how far it is, what waits, what failed and why, then what
/// reached main, day by day. React Native primitives, drawn natively on
/// Android and iOS and through react-native-web on the web.
///
/// - The gate's landing is the page's one filled card, with its steps.
/// - A row opens in place to its commits, each of which leads to its ticket's
///   changes. In the app each group is the system's own kind of card (group.ts), and a phone's row has what is said
///   beside a title on a line under it. Retry is on a failed row; the rare repairs are in a row's ⋯
///   menu, read from the runner when it opens, and each asks before it acts.
/// - The topic holds the newest page and hears every change as it happens, and
///   older days are read as the list nears its end (glacier-landings-link.ts).
///   Each row selects its own landing, so a change draws that row and no
///   other.
/// - The keyboard, on the web: J / K (and the arrows) through every row, Enter
///   opens and closes it, Tab goes to the active row's own buttons.
///
/// What differs by platform is the kit the host hands in (`LandingsKit`), and
/// the look, as in Board.tsx. A row's own elements are `box`, `words` and
/// `press`: a screen of them is drawn on every switch, in 16 ms. What a narrow
/// row leaves out is glacier.css's on the web and `useFits`'s natively, by the
/// same widths.
///
/// Every word is the core's (R-112).

import { createElement, Fragment, memo, useCallback, useMemo, useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import type { Entity, Repair } from '@farcooler/glacier-core/protocol/messages'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { landingRowOf, landingsView, openedOf, repairingOf, sameLandings, type LandingLine } from '@farcooler/glacier-core/select/landings'
import { boardRowHeight } from '@farcooler/glacier-core/select/layout'
import type { BoardListProps } from './Board'
import { DOT_IN, headOf, lineUnder, MARK, partOf, wordsAt, ring } from './group'
import { look } from './look'
import { useLarge } from './large'
import { box, lines as allOf, title as titled, words as say } from './plain'
import { Hand } from './hand'
import { Selectable } from './selectable'
import { Text } from './text'
import { space, useTheme, type Theme } from './theme'
import { useTouch } from './touch'
import { WEB } from './web'

/// The page's own words, from the core (`glacierLandingsWords`).
export interface LandingsWords {
  label: string
  loading: string
  empty: string
  steps: string
  retry: string
  retryHint: string
  /// The ⋯ button, and what its menu says while it looks, when there is nothing, and when it couldn't.
  menu: string
  looking: string
  nothing: string
  unread: string
  openChanges: string
  /// The way out of a repair's question, and what is said when the runner never answered one.
  keep: string
  /// The way out of the ⋯ menu, where it is a sheet.
  cancel: string
  unconfirmed: string
}

type Landing = Entity<'landingRow'>
type Commit = Landing['commits'][number]

/// The Board's list, of rows as tall as what they hold; `rowHeight` is a closed one's, with a title of one line.
export type LandingsListProps = Omit<BoardListProps, 'lines' | 'heads' | 'headHeight'> & { lines: readonly LandingLine[]; /** What the app has over the rows, as their first. */ above?: ReactNode }

/// A line of a ⋯ menu.
export type RepairEntry =
  | { separator: true; id: string }
  | { separator?: false; id: string; label: string; disabled?: boolean; loading?: boolean; danger?: boolean }

/// What each platform draws its own way. `stop` is 0 on the keyboard's row, whose buttons are the tab stops, else -1.
export interface LandingsKit {
  List: ComponentType<LandingsListProps>
  Glyph: ComponentType<{ status: Landing['glyph']; progress?: number; label?: string; tip?: boolean }>
  Loading: ComponentType<{ label: string }>
  /// The symbol over an empty page's words, where the platform has one there.
  EmptyMark?: ComponentType
  /// A row's own mark, where it is centred on the title's first line and not the `Glyph` itself.
  RowGlyph?: LandingsKit['Glyph']
  /// A row's button: `retry` is the quiet one beside its line.
  Button: ComponentType<{ label: string; retry?: boolean; hint?: string; busy?: boolean; stop: 0 | -1; onPress(): void }>
  Menu: ComponentType<{ label: string; cancel: string; stop: 0 | -1; entries: RepairEntry[]; onOpenChange(open: boolean): void; onSelect(id: string): void }>
  /// A repair's question: the landing's key and title, what the repair does, and the field for its reason where it asks for one.
  Question: ComponentType<{
    title: string; landing: Landing; text: string; field: string | null; value: string; onChange(value: string): void
    keep: string; destructive: boolean; disabled: boolean; onSubmit(): void; onClose(): void
  }>
}

export interface LandingsProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: LandingsWords
  kit: LandingsKit
  /// Open a landed ticket's changes.
  onChanges(commit: Commit): void
  /// The age of a timestamp, as the gate card shows it.
  age(ms: number): string
  /// The page is a phone's width: 48 px rows, without the id.
  narrow?: boolean
  /// The app's (ov-2243): a landing opens on its page and not in the list, which has whose it is over it (`above`). `chosen`
  /// is the one open beside it. A row only opens: Retry and the ⋯ menu are on its page.
  beside?: { above: ReactNode; chosen: string | null; onChoose(landing: string): void }
  /// The reasons typed and not sent, by the question, where the host keeps them for longer than the page is there.
  typed?: Map<string, string>
}

/// What a closed row has the room to say.
interface Fits { rounds: boolean; /** The most of a line, in px, that a title is kept beside a long reason. */ title: number }

/// What every row is given: the same object for as long as the page's props are.
interface Shared {
  words: LandingsWords
  kit: LandingsKit
  t: Theme
  s: Styles
  narrow: boolean
  /// The person's text is large (large.ts).
  large: boolean
  fits: Fits
  age(ms: number): string
  onChanges(commit: Commit): void
  /// Undefined for a landing with a page to itself, which is always open.
  onToggle?(id: string): void
  beside: boolean
  /// Ask about `repair` before it is sent.
  onRepair(landing: Landing, repair: Repair): void
}

export function Landings(props: LandingsProps): ReactNode {
  const { workspace, words, kit, beside } = props
  const { actions, store, sync } = useGlacier()
  const t = useTheme()
  const s = stylesFor(t)
  const touch = useTouch()
  const narrow = !!props.narrow
  const large = useLarge()
  const [width, setWidth] = useState(0)
  const fits = useFits(narrow, width)
  useTopic({ kind: 'landings', workspace })
  const topicKey = `landings:${workspace}`
  const view = useSelector(useMemo(() => landingsView(workspace), [workspace]), sameLandings)
  const { lines, heads, last } = view
  const activeKey = useSelector(state => state.ui.active.landings ?? null)
  const next = useSelector(state => (state.topics[topicKey]?.status === 'live' ? state.topics[topicKey].more : null))
  const toggle = useCallback((id: string) => {
    actions.activate('landings', `landing:${id}`)
    if (beside) beside.onChoose(id)
    else actions.open(id, !openedOf(id)(store.read()))
  }, [actions, store, beside])
  const [shared, asked] = useShared(props, { t, s, narrow, large, fits, beside: !!beside, onToggle: toggle })
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    if (!line.startsWith('head:')) return <LandingRow id={idOf(line)} active={active} chosen={beside?.chosen === idOf(line)} shared={shared}
      // Where it is in its group's card. The web's rows have none, and nothing here for one to draw again for.
      {...(!WEB && { first: i === 0 || lines[i - 1].startsWith('head:'), last: lines[i + 1]?.startsWith('head:') ?? true })} />
    const head = heads[idOf(line)]
    return <GroupHead id={idOf(line)} title={head.title} count={next !== null && idOf(line) === last ? null : head.count} s={s} />
  }, [lines, heads, last, next, shared, s, beside?.chosen])
  const more = useCallback(() => {
    // A page that fails is asked for again on the next scroll.
    void sync.older({ kind: 'landings', workspace }).catch(() => {})
  }, [sync, workspace])
  return (
    <View {...look(s.screen, { c: 'g-screen g-landings g-rn', role: 'region', 'aria-labelledby': 'g-landings-title', data: { phone: narrow || undefined } })}
      onLayout={WEB ? undefined : (event: { nativeEvent: { layout: { width: number } } }) => setWidth(event.nativeEvent.layout.width)}>
      {WEB && (
        <View {...look(undefined, { c: 'g-head g-board-head', data: { drag: true } })}>
          <Text {...look(undefined, { role: 'heading', 'aria-level': 1, nativeID: 'g-landings-title' })}>{props.title}</Text>
        </View>
      )}
      <Body topicKey={topicKey} empty={!lines.length} more={next !== null} words={words} kit={kit} s={s}>
        <Minutes>
          <kit.List
            label={words.label}
            above={beside?.above}
            lines={lines}
            row={row}
            rowHeight={boardRowHeight(narrow, touch)}
            activeKey={activeKey}
            onActive={key => actions.activate('landings', key)}
            onOpen={i => { if (!lines[i].startsWith('head:')) toggle(idOf(lines[i])) }}
            onNearEnd={more}
            nextPage={next}
          />
        </Minutes>
      </Body>
      {asked && <RepairQuestion key={`${asked.landing.id} ${asked.repair.label}`} workspace={workspace} {...asked} words={words} kit={kit} />}
    </View>
  )
}

/// What a page's landings are given, and the question a repair asks before it is sent.
function useShared({ words, kit, age, onChanges, typed: kept }: LandingsProps, { t, s, narrow, large, fits, beside, onToggle }: Pick<Shared, 't' | 's' | 'narrow' | 'large' | 'fits' | 'beside' | 'onToggle'>): [Shared, Omit<Parameters<typeof RepairQuestion>[0], 'workspace' | 'words' | 'kit'> | null] {
  const [asked, setAsked] = useState<{ landing: Landing; repair: Repair } | null>(null)
  /// The reasons typed and not sent, by the question: closing one loses nothing.
  const [own] = useState(() => new Map<string, string>())
  const shared = useMemo<Shared>(() => ({
    words, kit, t, s, narrow, large, fits, beside, age, onChanges, onToggle, onRepair: (landing, repair) => setAsked({ landing, repair }),
  }), [words, kit, t, s, narrow, large, fits, beside, age, onChanges, onToggle])
  return [shared, asked && { ...asked, typed: kept ?? own, onClose: () => setAsked(null) }]
}

/// One landing with a page to itself (the app's, ov-2216): what an opened row has in the list.
export function LandingItem(props: Omit<LandingsProps, 'title' | 'beside'> & { id: string }): ReactNode {
  const { id, workspace, words, kit } = props
  const t = useTheme()
  const s = stylesFor(t)
  const narrow = !!props.narrow
  const [shared, asked] = useShared({ ...props, title: '' }, { t, s, narrow, large: useLarge(), fits: useFits(narrow, 0), beside: false, onToggle: undefined })
  useTopic({ kind: 'landings', workspace })
  const there = useSelector(useCallback(state => landingRowOf(id)(state) !== undefined, [id]))
  const live = useSelector(state => state.topics[`landings:${workspace}`]?.status === 'live')
  if (!there) return <View {...look([s.screen, s.middle])}>{live ? <Text {...look(s.emptyText)}>{words.empty}</Text> : <kit.Loading label={words.loading} />}</View>
  return (
    <View testID="landing-page">
      <Minutes><LandingRow id={id} active={false} first last shared={shared} /></Minutes>
      {asked && <RepairQuestion key={`${asked.landing.id} ${asked.repair.label}`} workspace={workspace} {...asked} words={words} kit={kit} />}
    </View>
  )
}

const idOf = (line: LandingLine): string => line.slice(line.indexOf(':') + 1)

/// What a closed row's width has the room for: on the web glacier.css says, by the same widths (ov-1978, ov-2025).
const ROOM: Fits = { rounds: true, title: 0 }
const useWebFits = (_narrow: boolean, _width: number): Fits => ROOM
const useNativeFits = (narrow: boolean, width: number): Fits => {
  const rounds = !narrow && width >= 720
  // About half of a row's line, which is the page less its margins and buttons.
  const title = Math.round(width * 0.42)
  return useMemo(() => ({ rounds, title }), [rounds, title])
}
const useFits = WEB ? useWebFits : useNativeFits

/// The list's box, busy until the topic is live, with the loading rows or the empty note over the list while it has
/// none. Its own component so that the topic going live doesn't draw the list (as the Board's, ov-1834).
function Body(props: { topicKey: string; empty: boolean; more: boolean; words: LandingsWords; kit: LandingsKit; s: Styles; children: ReactNode }): ReactNode {
  const { s, words } = props
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  const note = !props.empty ? null : live && !props.more
    ? <View {...look(s.center, { c: 'ui-empty' })}>{props.kit.EmptyMark && <props.kit.EmptyMark />}<Text {...look(s.emptyText, { c: 'ui-empty-title', role: 'paragraph' })}>{words.empty}</Text></View>
    : <props.kit.Loading label={words.loading} />
  return <View {...look(s.body, { c: 'g-body', 'aria-busy': !live })}>{WEB && note}{props.children}{!WEB && note}</View>
}

const GroupHead = memo(function GroupHead(props: { id: string; title: string; count: number | null; s: Styles }): ReactNode {
  const { s } = props
  return box(s.head, { className: 'g-landings-head', 'data-group': props.id, role: 'presentation' },
    allOf(s.headText, undefined, props.title),
    props.count !== null && say(s.headCount, { className: 'g-group-count' }, props.count))
})

/// A part of a row that is pressed: a plain <button> on the web, as plain.ts's parts are; in the app a Pressable, whose
/// name is `label` where its words alone don't say its state, and whose hint is the web's tooltip.
const press = (style: (object | false)[], s: Styles, web: ButtonHTMLAttributes<HTMLButtonElement>, label: string | undefined, onPress: () => void, ...children: ReactNode[]): ReactNode =>
  WEB ? createElement('button', { type: 'button', ...web, onClick: onPress }, ...children) : (
    <Pressable onPress={onPress} android_ripple={s.ripple} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={web.title} aria-expanded={web['aria-expanded'] as boolean | undefined} aria-selected={web['aria-selected'] as boolean | undefined}
      style={(now: { pressed: boolean }) => [...style, now.pressed && s.pressed]}>{createElement(Fragment, null, ...children)}</Pressable>
  )

/// The same of a landing with a page to itself, whose line opens nothing.
const still: typeof press = (style, _s, _web, label, _onPress, ...children) =>
  createElement(View, { style, accessible: true, accessibilityLabel: label }, ...children)

/// What came of a repair, said aloud as it comes.
const saying = (style: object, failed: boolean, ...children: ReactNode[]): ReactNode => WEB
  ? say(undefined, { as: 'p', className: 'g-landing-said', 'data-failed': failed || undefined, role: 'status' }, ...children)
  : createElement(Selectable, { style, accessibilityLiveRegion: 'polite' }, ...children)

/// A title with a reason after it, off a phone, in the app: it keeps the width of its own words, up to `most`, so a long
/// reason is cut before it is (ov-2018), and only when the two don't fit. Yoga has no min-content, so the words are there
/// twice: once unseen, whose width is the least the box has, and once over them, as wide as the box grows.
const besideReason = (s: Styles, title: string, most: number): ReactNode => box(s.titleBox, undefined,
  createElement(Text, { style: [s.titleWords, { maxWidth: most }], numberOfLines: 1, 'aria-hidden': true }, title),
  say([s.titleWords, s.titleOver], undefined, title))

/// The line a phone's row had its reason on, once the row is open and says it whole further down: its room is
/// kept, so the title stays where it was pressed (ov-2170).
const keptLine = (s: Styles): ReactNode => createElement(Text, { style: [s.note, s.unseen], numberOfLines: 1, 'aria-hidden': true }, '\u00a0')

/// One landing: the gate's card, or a row, opened or not. It renders when its own landing, its opening or its last
/// repair changes, and at no other time.
const LandingRow = memo(function LandingRow({ id, active, chosen, first, last, shared }: { id: string; active: boolean; /** It is open beside the list. */ chosen?: boolean; first?: boolean; last?: boolean; shared: Shared }): ReactNode {
  const { words, kit, t, s, narrow, large, fits, beside, onToggle } = shared
  const landing = useSelector(useMemo(() => landingRowOf(id), [id]))
  const unfolded = useSelector(useMemo(() => openedOf(id), [id]))
  // On a page of its own it always is, and never in a list with that page beside it.
  const opened = !onToggle || (unfolded && !beside)
  const repairing = useSelector(useMemo(() => repairingOf(id), [id]))
  const { actions } = useGlacier()
  if (!landing) return null
  const { steps, commits, note, title, meta, rounds, time } = landing
  const at = { workspace: landing.workspace, landing: id }
  // The row's own buttons are stops only on the keyboard's row: the list is one stop.
  const stop = active ? 0 : -1
  // Faint words are too quiet on an opened row's fill, as on the web.
  const quiet = opened && s.quiet
  const under = narrow || large ? s.underNarrow : s.under
  const reasoned = !!note && !steps && !time
  const reason = reasoned && !opened
  const more = meta && say([s.meta, quiet], { className: 'g-landing-meta' }, meta)
  const why = reason && (large ? allOf : say)(s.note, { className: 'g-landing-note', title: note }, note)
  const when = steps ? <Age since={landing.since} age={shared.age} style={[s.time, quiet]} /> : !!time && say([s.time, quiet], { className: 'g-landing-time' }, time)
  const retry = landing.retry && !beside && <kit.Button retry label={words.retry} hint={words.retryHint} stop={stop} busy={repairing?.sending} onPress={() => void actions.repair(at, null, words.unconfirmed)} />
  const repairs = landing.repairs && !beside
  const Mark = kit.RowGlyph ?? kit.Glyph
  const cells = [
    <Mark status={landing.glyph} progress={landing.progress} label={landing.detail} />,
    (WEB || !(narrow || large)) && say([s.id, quiet], { className: 'g-key' }, landing.key),
    // On a phone what is said beside a title is on a line under it. In large text everything is.
    large ? box(s.words, undefined, allOf(s.titleOwn, undefined, title), more, opened && rounds && allOf([s.meta, quiet], undefined, rounds), why, when)
      : !WEB && narrow ? box(s.words, undefined, titled(s.titleOwn, undefined, title), (more || reasoned) && box(s.sub, undefined, more, why || (reasoned && keptLine(s))))
        : !WEB && reason ? besideReason(s, title, fits.title) : titled(s.title, { className: 'g-title', title }, title),
    !large && (WEB || !narrow) && more,
    !large && rounds && (fits.rounds || (opened && !narrow)) && say([s.meta, quiet], { className: 'g-landing-meta g-landing-rounds' }, rounds),
    !large && (WEB || !narrow) && why,
    !large && when,
  ]
  // Natively the mark and what is at the row's end are on the title's first line, however many it has (ov-2223).
  const line = (onToggle ? press : still)([s.line, (large || !retry) && !repairs && s.lineLast], s, { className: 'g-landing-line', tabIndex: -1, ...(beside ? { 'aria-selected': !!chosen } : { 'aria-expanded': opened }) },
    [landing.detail, title, meta, rounds, note, time].filter(Boolean).join(', '), () => onToggle?.(id),
    ...(WEB ? cells : [box(s.parts, undefined, ...cells), <Hand key="hand" what={{ ticket: commits.length === 1 ? commits[0].task : undefined, key: landing.key, title }} open={onToggle && (() => onToggle(id))} />]))
  const row = box([!!steps && s.gate, opened && s.openedFoot, ((opened && onToggle && !steps) || chosen) && s.opened], {
    className: 'g-landing-row', 'data-landing': landing.key, 'data-gate': steps ? true : undefined, 'data-opened': opened || undefined, 'data-active': active || undefined,
  },
    box(s.top, { className: 'g-landing-top' },
      line,
      !large && retry,
      repairs && <Repairs landing={landing} stop={stop} shared={shared} />),
    large && retry && box([under, s.acts], undefined, retry),
    steps && box([s.steps, under], { as: 'ol', className: 'g-gate-steps', 'aria-label': words.steps },
      ...steps.map(step => box(s.step, { as: 'li', 'data-now': step.now || undefined, 'aria-current': step.now ? 'step' : undefined },
        <kit.Glyph status={step.glyph} progress={step.glyph === 'run' ? 0.5 : undefined} tip={false} />,
        WEB ? step.title : say([s.stepText, step.now && s.now], undefined, step.title)))),
    note && (steps || opened) && (WEB ? say(undefined, { as: 'p', className: 'g-landing-said' }, note) : <Selectable style={[s.said, under]}>{note}</Selectable>),
    !!repairing?.said && saying([s.said, under, !repairing.ok && s.failed], !repairing.ok, repairing.said, repairing.detail && (WEB ? say(undefined, undefined, ' ', repairing.detail) : ` ${repairing.detail}`)),
    opened && box(under, { className: 'g-commits' },
      ...commits.map(commit => <CommitLine key={commit.task} commit={commit} several={commits.length > 1} stop={stop} shared={shared} />),
      commits.length === 1 && box(s.acts, { className: 'g-landing-acts' }, <kit.Button label={words.openChanges} stop={stop} onPress={() => shared.onChanges(commits[0])} />)))
  if (WEB) return row
  const rule = lineUnder(t, !!last)
  return <View style={[partOf(t, !!first, !!last), active && ring(t)]}>{row}{rule && <View style={rule} />}</View>
})

/// One ticket's commit, which opens the ticket's changes; `several` says which ticket it is.
function CommitLine({ commit, several, stop, shared }: { commit: Commit; several: boolean; stop: 0 | -1; shared: Shared }): ReactNode {
  const { s, narrow, large, words } = shared
  return press([s.commit, large && s.commitLarge], s, { className: 'g-commit', tabIndex: stop, title: words.openChanges }, undefined, () => shared.onChanges(commit),
    say(s.sha, { as: 'code' }, commit.sha),
    (large ? allOf : say)(large ? s.commitWords : s.commitTitle, { className: 'g-commit-title' }, several ? `${commit.key} ${commit.title}` : commit.title),
    several && commit.rounds && (WEB || !narrow) && say([s.meta, s.quiet], { className: 'g-landing-meta g-landing-rounds' }, commit.rounds))
}

/// How long the gate has been at its step, on the beat of the `Minutes` around the list.
function Age(props: { since: number; age(ms: number): string; style: object }): ReactNode {
  return say(props.style, { className: 'g-landing-time' }, useAge(props.age, props.since))
}

/// A row's ⋯ menu. What it offers is asked each time it opens, and dropped as it closes.
function Repairs({ landing, stop, shared }: { landing: Landing; stop: 0 | -1; shared: Shared }): ReactNode {
  const { words, kit } = shared
  const { actions } = useGlacier()
  const [offers, setOffers] = useState<readonly Repair[] | null | 'looking'>('looking')
  const entries: RepairEntry[] = offers === 'looking' ? [{ id: 'looking', label: words.looking, loading: true }]
    : offers === null ? [{ id: 'unread', label: words.unread, disabled: true }]
      : !offers.length ? [{ id: 'nothing', label: words.nothing, disabled: true }]
        : offers.flatMap((offer, i): RepairEntry[] => [
          ...(offer.destructive && i > 0 && !offers[i - 1].destructive ? [{ separator: true as const, id: 'destructive' }] : []),
          { id: String(i), label: offer.label, danger: offer.destructive },
        ])
  return <kit.Menu label={words.menu} cancel={words.cancel} stop={stop} entries={entries}
    onOpenChange={open => {
      setOffers('looking')
      if (open) void actions.repairs({ workspace: landing.workspace, landing: landing.id }, landing.glyph === 'fail').then(setOffers)
    }}
    onSelect={entry => {
      const offer = Array.isArray(offers) ? (offers as readonly Repair[])[Number(entry)] : undefined
      if (offer) shared.onRepair(landing, offer)
    }}
  />
}

/// What a repair does, before it is sent, and the reason it records where it asks for one.
export function RepairQuestion({ workspace, landing, repair, typed, words, kit, onClose }: {
  workspace: string; landing: Landing; repair: Repair; typed?: Map<string, string>; words: LandingsWords; kit: LandingsKit; onClose(): void
}): ReactNode {
  const { actions } = useGlacier()
  const key = `${landing.id} ${repair.label}`
  const [reason, setReason] = useState(typed?.get(key) ?? '')
  const asks = repair.reasonLabel !== null
  return (
    <kit.Question title={repair.label} landing={landing} text={repair.confirm} field={repair.reasonLabel} value={reason} onChange={value => { typed?.set(key, value); setReason(value) }}
      keep={words.keep} destructive={repair.destructive} disabled={asks && !reason.trim()} onClose={onClose}
      onSubmit={() => {
        // What came of it is said on the landing's row.
        void actions.repair({ workspace, landing: landing.id }, repair, words.unconfirmed, asks ? reason.trim() : undefined)
        typed?.delete(key)
        onClose()
      }} />
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// How wide a row's id is.
const ID = 60

/// The native look, by the system's own (theme.ts); the web's is glacier.css.
const make = (t: Theme) => ({ ...headOf(t), ripple: t.ripple ? { color: t.ripple } : undefined, ...StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  body: { flex: 1 },
  middle: { alignItems: 'center', justifyContent: 'center', gap: space['3'] },
  center: { position: 'absolute', pointerEvents: 'none', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, alignItems: 'center', justifyContent: 'center', gap: space['3'], padding: space['6'] },
  // Over its card's own fill: the system's for a chosen row is a tint.
  opened: { backgroundColor: t.bgSelected },
  openedFoot: { paddingBottom: space['2'] },
  quiet: { color: t.textMuted },
  gate: { paddingBottom: space['4'] },
  top: { flexDirection: 'row', alignItems: 'center', paddingRight: space['2'] },
  line: { flex: 1, minWidth: 0, minHeight: t.list.row, flexDirection: 'row', alignItems: 'center', paddingLeft: space['4'], paddingRight: space['2'], paddingVertical: t.list.pad ?? space['2'] },
  // The mark is at the top, and the words go on the title's first baseline.
  parts: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: space['3'] },
  // With no button after it, what the line ends with is at the card's own margin. A button's own room does that for its mark.
  lineLast: { marginRight: -space['2'], paddingRight: space['4'] },
  pressed: t.ripple ? {} : { backgroundColor: t.bgPressed },
  // Only the title and the reason give way to a line's width.
  id: { ...t.type.meta, flexShrink: 0, width: ID, color: t.textFaint, fontVariant: ['tabular-nums'] },
  title: { ...t.type.body, flex: 1, color: t.text },
  words: { flex: 1, minWidth: 0, gap: space['0'] },
  titleOwn: { ...t.type.body, color: t.text },
  sub: { flexDirection: 'row', gap: space['2'] },
  titleBox: { flexGrow: 1, flexShrink: 0, alignItems: 'flex-start' },
  titleWords: { ...t.type.body, color: t.text, opacity: 0 },
  titleOver: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 1 },
  meta: { ...t.type.meta, flexShrink: 0, color: t.textFaint },
  note: { ...t.type.meta, flexShrink: 1, color: t.textMuted },
  unseen: { opacity: 0 },
  time: { ...t.type.meta, flexShrink: 0, color: t.textFaint, fontVariant: ['tabular-nums'] },
  // What is under a row's line starts where its title does.
  under: { paddingLeft: wordsAt(MARK) + ID + space['3'], paddingRight: space['4'] },
  underNarrow: { paddingLeft: wordsAt(MARK), paddingRight: space['4'] },
  steps: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space['4'], rowGap: space['1'], marginLeft: -DOT_IN },
  step: { flexDirection: 'row', alignItems: 'center', gap: space['2'] },
  stepText: { ...t.type.meta, color: t.textFaint },
  now: { color: t.text },
  said: { ...t.type.detail, color: t.textMuted, paddingVertical: space['1'] },
  failed: { color: t.dangerText },
  commit: { flexDirection: 'row', alignItems: 'center', gap: space['3'], minHeight: t.touch },
  sha: { ...t.type.mono, color: t.textMuted },
  commitTitle: { ...t.type.detail, flex: 1, color: t.textMuted },
  // Its sha is over its title.
  commitLarge: { flexDirection: 'column', alignItems: 'flex-start', gap: 0, paddingVertical: space['2'] },
  commitWords: { ...t.type.detail, color: t.textMuted },
  acts: { flexDirection: 'row', gap: space['2'], paddingTop: space['1'] },
}) })
