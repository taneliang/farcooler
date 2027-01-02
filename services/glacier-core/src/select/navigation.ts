/// Where the app is, as one pure state machine (ov-2242): docs/app-navigation.md in code, with a function for each row
/// of its table. It draws nothing and knows no navigator: the app's is made to follow it (services/native's wiring/place.ts).
///
/// Three levels: Workspaces, a workspace's Chat, and that workspace's Work. Each workspace has a `Space` of its own, so
/// nothing of one can be beside another's. A list has at most one thing open and nothing is stacked, so Back always goes
/// up: from the thing to its list, to the chat, to Workspaces.
///
/// How many columns there are is `columns` alone, and whether the chat has one more of its own `beside` (ov-2273). What they
/// hold is `shown`'s to work out, so a fold changes nothing else.
///
/// Every function takes a state and gives the next. One that has nothing to do where the app is gives the same object.

import { nextOpen } from './needs'

/// The lists of a workspace's Work, in the tabs' order.
export type Place = 'needs' | 'board' | 'landings' | 'home'
export const PLACES: readonly Place[] = Object.freeze(['needs', 'board', 'landings', 'home'] as const)

/// What of a ticket shows; null is the page's own choice.
export type Part = 'activity' | 'terminal' | 'brief' | 'changes' | 'files' | 'landing'

/// A row that opens something, by its own id. `ticket` is the ticket whose page it opens.
export type Item =
  | { readonly kind: 'need'; readonly id: string; readonly ticket: string | null }
  | { readonly kind: 'ticket'; readonly id: string }
  /// A landing of one ticket is on that ticket's page. One of several, or of none, has its own.
  | { readonly kind: 'landing'; readonly id: string; readonly ticket: string | null }
  | { readonly kind: 'agent'; readonly id: string; readonly ticket: string }
  | { readonly kind: HomePage }
  /// A test build's own page, by its name.
  | { readonly kind: 'check'; readonly id: string }
export type HomePage = 'plan' | 'runner' | 'account' | 'device'
/// What of the item's ticket to show, where whoever opens it says. `agent` is null for an engine step's row, which is an
/// agent's but has no terminal to show (ov-2237).
export interface Look { readonly part?: Part; readonly agent?: string | null }

/// What a link or a notification leads to. `list` is a notification about several things, and `workspaces` one about several workspaces'.
export type Thing = Item | { readonly kind: 'workspaces' } | { readonly kind: 'list'; readonly place: Place } | { readonly kind: 'chat' }
/// `workspace` is null for what is no workspace's: the account, the runner, this device.
export interface Link { readonly workspace: string | null; readonly thing: Thing; readonly look?: Look }

/// Something that waits for the person. The orchestrator's own question (`orchestrator`), where it can be answered
/// here, is asked in its chat, and counts, but is no row of Needs you: beside that list it would be the orchestrator as a
/// column. While it isn't known whose a question is (`unsure`), it is no row either, and only the person opens it, as
/// from a notification.
export interface Need { readonly id: string; readonly ticket: string | null; readonly orchestrator?: boolean; readonly unsure?: boolean }

/// The one page each thing has. `ask` is the question at the top of a ticket opened for it.
export type Page =
  | { readonly kind: 'ticket'; readonly id: string; readonly part: Part | null; readonly agent: string | null; readonly ask: string | null }
  | { readonly kind: 'need' | 'landing' | 'check'; readonly id: string }
  | { readonly kind: HomePage }

/// Where something is scrolled to: a row, and how much of it is past, from 0 to 1. Null is its start.
export interface Spot { readonly line: string; readonly into: number }

export interface Open {
  readonly item: Item
  readonly part: Part | null
  readonly agent: string | null
  readonly spot: Spot | null
  /// The person opened it. False for the first question, which two columns open by themselves: with one, the list still shows.
  readonly chosen: boolean
  /// It has left its list. It stays while the person is at that list, and a page of its own says so. Leaving closes it (`left`).
  readonly gone: boolean
  /// Which of the launch's openings this was (`Nav.opens`): a read of the list begun before it can't say that it is gone.
  /// 0 for one opened from a list just read, or kept from an earlier launch: any read can.
  readonly nth: number
}
export interface List { readonly spot: Spot | null; readonly open: Open | null }

/// A field the person types in, by what it is about.
export type Box = 'chat' | 'search' | `ticket:${string}` | `need:${string}` | `landing:${string}`

/// All that is one workspace's.
export interface Space {
  readonly level: 'chat' | 'work'
  /// The chat is open over the work, by the strip. The level is still Work. While the chat is beside the work this and the
  /// level only say which of the two was used last, which is what shows once there is no room for both.
  readonly over: boolean
  readonly place: Place
  readonly lists: { readonly [P in Place]: List }
  readonly chat: Spot | null
  /// The ticket the message being written starts with.
  readonly about: string | null
  readonly typed: Readonly<Partial<Record<Box, string>>>
  /// What waits for the person, in Needs you's order; null until it has been read.
  readonly waiting: readonly Need[] | null
}

export interface Nav {
  readonly columns: 1 | 2
  /// The chat has a column of its own, the last, beside the list and the item: there is room, and the person hasn't hidden it.
  readonly beside: boolean
  /// The display is folded across, as a laptop is: two columns are one over the other, and neither can be hidden.
  readonly across: boolean
  /// The lists the person has hidden with the system's own split view, by tab. Only the system says so (`listHides`), and a
  /// fold leaves it as it was. Which of them that takes off the screen is `listAway`'s to say (ov-2370).
  readonly hidden: Readonly<Partial<Record<Place, true>>>
  /// The chat has the whole display where there is room for two columns: the person's choice, kept.
  readonly full: boolean
  /// Every workspace, in the order Workspaces lists them.
  readonly order: readonly string[]
  readonly spaces: Readonly<Record<string, Space>>
  /// The workspace on show. Null: none is, so Workspaces shows.
  readonly at: string | null
  /// The person went back to Workspaces from `at`'s chat. With two columns the chat is beside it, even where `full` is
  /// chosen, and this lasts until the person uses that chat (`inChat`) or goes anywhere: folded before then, Workspaces shows.
  readonly listing: boolean
  /// The strip's list of workspaces is open, over the work. Beside the chat it is opened from the chat's head.
  readonly menu: boolean
  /// How many times something has been opened since the launch. Whoever reads what waits notes it first, for `needsNow`.
  readonly opens: number
  /// Where Workspaces is scrolled to.
  readonly spot: Spot | null
}

const EMPTY_LIST: List = Object.freeze({ spot: null, open: null })
const EMPTY: Space = Object.freeze({
  level: 'chat', over: false, place: 'needs', lists: Object.freeze({ needs: EMPTY_LIST, board: EMPTY_LIST, landings: EMPTY_LIST, home: EMPTY_LIST }),
  chat: null, about: null, typed: Object.freeze({}), waiting: null,
})

// Reading it.

const here = (s: Nav): Space | null => s.at === null ? null : s.spaces[s.at]
export const levelOf = (s: Nav): 'workspaces' | 'chat' | 'work' => s.listing ? 'workspaces' : s.beside && here(s) ? 'work' : here(s)?.level ?? 'workspaces'
/// The chat is over the work. One with a column of its own never is.
export const isOver = (s: Nav): boolean => !s.beside && levelOf(s) === 'work' && here(s)!.over
/// A tab's list is out of sight: what is open in it has its column too.
export const listAway = (s: Pick<Nav, 'columns' | 'across' | 'hidden'>, place: Place): boolean => s.columns === 2 && !s.across && !!s.hidden[place]
/// How many things need the person in a workspace: all of it that Workspaces says.
export const countOf = (s: Nav, workspace: string): number => s.spaces[workspace]?.waiting?.length ?? 0
/// Needs you's rows, in order.
export const needRows = (space: Space): Need[] => (space.waiting ?? []).filter(need => !need.orchestrator && !need.unsure)

/// The list an item is a row of.
export const placeOf = ({ kind }: Item): Place =>
  kind === 'need' ? 'needs' : kind === 'ticket' ? 'board' : kind === 'landing' ? 'landings' : 'home'

export function pageOf({ item, part, agent, gone }: Open): Page {
  if (item.kind === 'ticket') return { kind: 'ticket', id: item.id, part, agent, ask: null }
  if ('ticket' in item && item.ticket !== null) return { kind: 'ticket', id: item.ticket, part, agent, ask: item.kind === 'need' && !gone ? item.id : null }
  return 'id' in item ? { kind: item.kind as 'need' | 'landing' | 'check', id: item.id } : { kind: item.kind }
}

export type Column =
  | { readonly kind: 'workspaces'; readonly chosen: string | null }
  | { readonly kind: 'chat'; readonly workspace: string }
  | { readonly kind: 'list'; readonly workspace: string; readonly place: Place; readonly chosen: Item | null }
  /// `item` is the row it was opened from. `gone`: the page says that it isn't there any more. A ticket's page opened
  /// from a question, a landing or an agent doesn't when only that has gone.
  | { readonly kind: 'page'; readonly workspace: string; readonly place: Place; readonly item: Item; readonly page: Page; readonly gone: boolean }
  /// "Nothing opened".
  | { readonly kind: 'nothing' }

// The ways out (ov-2366): from everywhere a button in sight leads to Workspaces, to the lists and to the chat.

/// What the window shows, of everything it can: `over` is the chat over the lists, `beside` the chat in its own column after them,
/// `both` Workspaces and the chat, and `full` the chat alone where there is room for both. `item` and `itemBeside` are `lists` and
/// `beside` with the list hidden, so what is opened from it is there alone.
export type Screen = 'workspaces' | 'both' | 'chat' | 'full' | 'over' | 'lists' | 'item' | 'beside' | 'itemBeside'
/// Each place there is a way to, and how: by a button, or none as it is on show (`here`). There is no word for no way at all, so
/// that none can be left out. Each button leads there in two presses at most: the strip opens the chat, whose arrow goes on.
export interface Ways {
  /// The arrow in the chat's head, the button there that lists the workspaces, or the strip.
  readonly workspaces: 'here' | 'arrow' | 'switch' | 'strip'
  /// The chat's button, or a workspace in Workspaces (`row`) or in the menu of them (`pick`).
  readonly lists: 'here' | 'button' | 'row' | 'pick'
  readonly chat: 'here' | 'strip' | 'row' | 'pick'
  /// The list itself, which can be hidden where the work is on show: a button at the start of what is opened shows it (`show`).
  /// From anywhere else the way to the lists comes first (`lists`).
  readonly list: 'here' | 'show' | 'lists'
}
/// A new kind of screen doesn't compile until it has its four here, and the app draws its buttons from these (wiring/ways.ts).
export const WAYS = Object.freeze({
  workspaces: { workspaces: 'here', lists: 'row', chat: 'row', list: 'lists' },
  both: { workspaces: 'here', lists: 'button', chat: 'here', list: 'lists' },
  chat: { workspaces: 'arrow', lists: 'button', chat: 'here', list: 'lists' },
  full: { workspaces: 'arrow', lists: 'button', chat: 'here', list: 'lists' },
  over: { workspaces: 'arrow', lists: 'button', chat: 'here', list: 'lists' },
  lists: { workspaces: 'strip', lists: 'here', chat: 'strip', list: 'here' },
  item: { workspaces: 'strip', lists: 'here', chat: 'strip', list: 'show' },
  beside: { workspaces: 'switch', lists: 'here', chat: 'here', list: 'here' },
  itemBeside: { workspaces: 'switch', lists: 'here', chat: 'here', list: 'show' },
} as const satisfies Readonly<Record<Screen, Ways>>)
/// The menu of the workspaces is over all else, and what is under it is out of reach.
const MENU: Ways = Object.freeze({ workspaces: 'here', lists: 'pick', chat: 'pick', list: 'lists' })

/// What the window shows, whatever menu is over it.
export function screenOf(s: Nav): Screen {
  const level = levelOf(s)
  if (level === 'work') {
    const away = listAway(s, here(s)!.place)
    return s.beside ? away ? 'itemBeside' : 'beside' : isOver(s) ? 'over' : away ? 'item' : 'lists'
  }
  if (s.columns === 1) return level
  return s.at === null ? 'workspaces' : level === 'chat' && s.full ? 'full' : 'both'
}
export const waysOf = (s: Nav): Ways => s.menu ? MENU : WAYS[screenOf(s)]

export interface Shown {
  /// The buttons in sight that lead elsewhere.
  readonly ways: Ways
  readonly level: 'workspaces' | 'chat' | 'work'
  /// One or two, the left one first, and after them the chat where it has a column of its own.
  readonly columns: readonly Column[]
  /// The workspace whose chat is over them, from the strip.
  readonly over: string | null
  /// The tab lit; null where there is none.
  readonly tab: Place | null
  /// The strip is there: on every list, but not while the chat is beside it.
  readonly strip: boolean
  readonly menu: boolean
  /// Whether there is a back button. Where there is none, Android's own Back may still go somewhere (`back`).
  readonly back: boolean
}

/// What is open and on show: with one column, only what the person opened is.
const openOn = (s: Nav): Open | null => levelOf(s) === 'work' ? openIn(s, here(s)!.place) : null
/// What `place` of the workspace on show has open, as it would show there.
export const openIn = (s: Nav, place: Place): Open | null => {
  const open = here(s)?.lists[place].open ?? null
  return s.columns === 2 || open?.chosen ? open : null
}

export function shown(s: Nav): Shown {
  const level = levelOf(s), space = here(s)
  // In a list's level an arrow only undoes a step: from what one column has over its list. At a list the strip is the way
  // to the chat, though the system's own Back goes there too.
  const arrow = level === 'work' ? s.columns === 1 && !isOver(s) && !!openOn(s) : back(s) !== null
  const rest = { ways: waysOf(s), level, over: isOver(s) ? s.at : null, tab: level === 'work' && !isOver(s) ? space!.place : null, strip: onStrip(s) && !s.beside, menu: s.menu, back: arrow }
  if (level !== 'work') {
    const list: Column = { kind: 'workspaces', chosen: s.columns === 2 ? s.at : null }
    const chat: Column = s.at === null ? { kind: 'nothing' } : { kind: 'chat', workspace: s.at }
    const columns = s.columns === 1 ? [level === 'chat' ? chat : list] : level === 'chat' && s.full ? [chat] : [list, chat]
    return { ...rest, columns }
  }
  const workspace = s.at!, { place } = space!, open = openOn(s), its = open && pageOf(open)
  const page: Column = open && its ? { kind: 'page', workspace, place, item: open.item, page: its, gone: open.gone && its.kind === open.item.kind } : { kind: 'nothing' }
  if (s.columns === 1) return { ...rest, columns: [open ? page : { kind: 'list', workspace, place, chosen: null }] }
  const list: Column = { kind: 'list', workspace, place, chosen: open?.item ?? null }
  return { ...rest, columns: [...(listAway(s, place) ? [] : [list]), page, ...(s.beside ? [{ kind: 'chat', workspace } as const] : [])] }
}

// Changing it.

const opened = (item: Item, look: Look = {}, chosen = true): Open => ({
  item, part: look.part ?? (item.kind === 'landing' && item.ticket !== null ? 'landing' : null), agent: look.agent !== undefined ? look.agent : item.kind === 'agent' ? item.id : null, spot: null, chosen, gone: false, nth: 0,
})
const needItem = ({ id, ticket }: Need): Item => ({ kind: 'need', id, ticket })
const sameItem = (a: Item, b: Item): boolean => a.kind === b.kind && (a as { id?: string }).id === (b as { id?: string }).id

const withSpace = (s: Nav, workspace: string, part: Partial<Space>): Nav => ({ ...s, spaces: { ...s.spaces, [workspace]: { ...s.spaces[workspace], ...part } } })
const withList = (space: Space, place: Place, part: Partial<List>): Pick<Space, 'lists'> => ({ lists: { ...space.lists, [place]: { ...space.lists[place], ...part } } })
/// Changes the thing open in the list showing.
const withOpen = (s: Nav, part: Partial<Open>): Nav => {
  const space = here(s)!, open = space.lists[space.place].open!
  return withSpace(s, s.at!, withList(space, space.place, { open: { ...open, ...part } }))
}

/// With two columns, Needs you has its first question open where nothing else is.
function settled(s: Nav): Nav {
  const space = here(s)
  if (s.columns === 1 || levelOf(s) !== 'work' || space!.place !== 'needs' || space!.lists.needs.open) return s
  const [first] = needRows(space!)
  return first ? withSpace(s, s.at!, withList(space!, 'needs', { open: opened(needItem(first), {}, false) })) : s
}

/// The person is at `place` of `workspace`'s Work. The chat over the work, the menu and a fold don't take them from it.
const isAt = (s: Nav, workspace: string, place: Place): boolean => s.at === workspace && levelOf(s) === 'work' && here(s)!.place === place
/// From `s` to `to`. If that leaves a list, what had gone from it is closed. Every way out of a list comes through here.
function left(s: Nav, to: Nav): Nav {
  const space = here(s)
  if (!space || levelOf(s) !== 'work' || isAt(to, s.at!, space.place)) return to
  const now = to.spaces[s.at!]
  return now?.lists[space.place].open?.gone ? withSpace(to, s.at!, withList(now, space.place, { open: null })) : to
}

/// `workspace` on show, with `part` of it changed.
const enter = (s: Nav, workspace: string, part: Partial<Space>): Nav => settled(left(s, withSpace({ ...s, at: workspace, listing: false, menu: false }, workspace, part)))
/// The person uses the chat that shows beside Workspaces, so it is what they are on, and what a fold keeps. If they had come
/// back to Workspaces from a full screen, that ends here: else the column would go from beside them at the first letter. So it
/// would where the window has since grown to have the chat's own column, so there they stay until the person goes anywhere.
const inChat = (s: Nav): Nav => s.listing && s.columns === 2 && !s.beside ? { ...s, listing: false, full: false } : s
/// No workspace on show: Workspaces, with nothing beside it.
const leave = (s: Nav): Nav => left(s, { ...s, at: null, listing: false, menu: false })

/// `item` open in its own list of `workspace`. One that is open already stays as it is, unless a part of it is asked for.
/// A question that isn't in the list as last read may have been asked since, so only a later read says that it is gone.
function opens(s: Nav, workspace: string, item: Item, look?: Look): Nav {
  const space = s.spaces[workspace], place = placeOf(item), was = space.lists[place].open, nth = s.opens + 1
  const open = was && sameItem(was.item, item) && !look?.part && !look?.agent ? { ...was, chosen: true, gone: false } : opened(item, look)
  return enter({ ...s, opens: nth }, workspace, { level: 'work', over: false, place, ...withList(space, place, { open: { ...open, nth } }) })
}

// Opening the app, and the account.

/// The app as it opens: the chat of the workspace it was last on, or Workspaces where there is none. `kept` is the state
/// as it was written down: what it had open, typed and scrolled is behind each chat, but nothing that had gone. What waited
/// is only what was last known, until it is read again. A read begun before a launch is not for the state after it.
export function launch({ workspaces, last, columns, kept }: { workspaces: readonly string[]; last: string | null; columns: 1 | 2; kept?: Pick<Nav, 'full' | 'spaces'> }): Nav {
  const still = ({ spot, open }: List): List => ({ spot, open: open && !open.gone ? { ...open, nth: 0 } : null })
  const spaces = Object.fromEntries(workspaces.map(id => {
    const space = kept?.spaces[id] ?? EMPTY, { needs, board, landings, home } = space.lists
    return [id, { ...space, level: 'chat', over: false, lists: { needs: still(needs), board: still(board), landings: still(landings), home: still(home) } } as Space]
  }))
  return { columns, beside: false, across: false, hidden: {}, full: kept?.full ?? false, order: workspaces, spaces, at: last !== null && workspaces.includes(last) ? last : null, listing: false, menu: false, opens: 0, spot: null }
}
/// Signed out: Workspaces, with none in it, which offers to sign in. Nothing of the account is left. Signing in is `launch`.
export const signOut = (s: Nav): Nav => launch({ workspaces: [], last: null, columns: s.columns })

// Workspaces and Chat.

/// A workspace in Workspaces: as it was left.
export const tapWorkspace = (s: Nav, workspace: string): Nav => s.spaces[workspace] ? enter(s, workspace, {}) : s
/// The chat's button, or the swipe, that gives it the whole display, and gives it back.
export const fullScreen = (s: Nav): Nav => s.columns === 2 && s.at !== null && levelOf(s) !== 'work' ? { ...s, listing: false, full: levelOf(s) !== 'chat' || !s.full } : s
/// The arrow in the chat's head: Workspaces, which two columns have beside the same chat. From the chat over the lists too, which
/// stay as they were behind it (ov-2366): it is the chat's own way up, and its swipe down is the one back to them.
export function toWorkspaces(s: Nav): Nav {
  const screen = screenOf(s)
  if (screen !== 'chat' && screen !== 'full' && screen !== 'over') return s
  const next = left(s, withSpace(s, s.at!, { level: 'chat', over: false }))
  return s.columns === 1 ? { ...next, listing: true } : { ...next, full: false }
}
/// The chat's button. While something needs the person (`needing`) it says how many, and leads to the Needs you list
/// itself, closing what one column had over it. Else it says the list last open, and opens that as it was left.
export function toWork(s: Nav, needing = false): Nav {
  const space = here(s)
  if (!space) return s
  if (!needing) return space.level === 'work' && !space.over ? s : enter(s, s.at!, { level: 'work', over: false })
  return enter(s, s.at!, { level: 'work', over: false, place: 'needs', ...(s.columns === 1 && withList(space, 'needs', { open: null })) })
}

// Work.

/// A row of the list showing: open beside it, or over it with one column.
export const tapRow = (s: Nav, item: Item, look?: Look): Nav => s.at !== null && levelOf(s) === 'work' ? opens(s, s.at, item, look) : s

/// Another list, with what it has open. The one showing goes to its top, which with one column closes what is over it.
/// Beside the chat it may be a key that asks, with no touch on the work: it is what was used last all the same.
export function tapTab(s: Nav, place: Place): Nav {
  const space = here(s)
  if (!space || levelOf(s) !== 'work') return s
  if (space.place !== place) return enter(s, s.at!, { level: 'work', over: false, place })
  return enter(s, s.at!, { level: 'work', over: false, ...withList(space, place, { spot: null, ...(s.columns === 1 && { open: null }) }) })
}

/// Another part of the ticket showing.
export const showPart = (s: Nav, part: Part | null, agent?: string | null): Nav => {
  const open = openOn(s)
  return open && pageOf(open).kind === 'ticket' ? withOpen(used(s, false), { part, spot: null, chosen: true, ...(agent !== undefined && { agent }) }) : s
}

/// A link, in a chat or on a page, or a notification: its workspace's Work, at the thing in its own list, or the chat. A
/// workspace that isn't there leaves Workspaces, so while a runner hasn't yet named its own, the caller waits to ask. With
/// no workspace at all there is no Home for the account's page or the runner's, and Workspaces stays.
export function follow(s: Nav, { workspace, thing, look }: Link): Nav {
  if (thing.kind === 'workspaces') return leave(s)
  const to = workspace ?? s.at ?? s.order[0] ?? null
  if (to === null) return s
  const space = s.spaces[to]
  if (!space) return leave(s)
  if (thing.kind === 'chat' || (thing.kind === 'need' && space.waiting?.some(({ id, orchestrator }) => id === thing.id && orchestrator))) return enter(s, to, { level: 'chat', over: false })
  if (thing.kind !== 'list') return opens(s, to, thing, look)
  return enter(s, to, { level: 'work', over: false, place: thing.place, ...withList(space, thing.place, EMPTY_LIST) })
}

// The strip.

/// A list is on show with nothing over it, which is where the strip is.
const onStrip = (s: Nav): boolean => levelOf(s) === 'work' && !isOver(s)
/// Its tap: the chat, over the work. Beside the work the chat is there already, and is now what the person is on.
export const tapStrip = (s: Nav): Nav => onStrip(s) ? enter(s, s.at!, { level: 'work', over: true }) : s
/// The chat that is over the work, swiped down.
export const swipeDown = (s: Nav): Nav => isOver(s) ? toWork(s) : s
/// Its swipe sideways: the next workspace's work, or the one before's, in Workspaces' order and round from its end.
export function swipeStrip(s: Nav, step: 1 | -1): Nav {
  if (!onStrip(s) || s.beside || s.order.length < 2) return s
  return pickWorkspace(s, s.order[(s.order.indexOf(s.at!) + step + s.order.length) % s.order.length])
}
/// Its long press: the workspaces, listed over the work. Beside the chat there is no strip, and a button in the chat's head does it (`switch`).
export const holdStrip = (s: Nav): Nav => onStrip(s) && !s.menu ? { ...s, menu: true } : s
/// One of those: its work, as a swipe has it.
export const pickWorkspace = (s: Nav, workspace: string): Nav => s.spaces[workspace] ? enter(s, workspace, { level: 'work', over: false }) : s

/// The ticket that Ask is about: the one whose page is on show with the strip under it.
export function askable(s: Nav): string | null {
  const open = openOn(s), page = open && pageOf(open)
  return page?.kind === 'ticket' && onStrip(s) ? page.id : null
}
/// Ask: the strip's tap, with the message starting with the ticket on show. What was typed stays after it. With no ticket
/// on show it is the tap alone, and the message stays as it was, whatever ticket it starts with.
export function ask(s: Nav): Nav {
  const about = askable(s)
  return about === null ? tapStrip(s) : enter(s, s.at!, { level: 'work', over: true, about })
}
/// The ticket taken off the message.
export const unask = (s: Nav): Nav => here(s)?.about ? withSpace(inChat(s), s.at!, { about: null }) : s

// Back.

/// Back goes up, one thing at a time. Null: there is nowhere to go, so Android's own leaves the app. Where there is a button
/// is `shown`'s to say: a list has none.
export function back(s: Nav): Nav | null {
  if (s.menu) return { ...s, menu: false }
  const level = levelOf(s), space = here(s)
  if (level === 'workspaces') return null
  if (level === 'chat') { const next = toWorkspaces(s); return next === s ? null : next }
  if (isOver(s)) return swipeDown(s)
  // With two columns the list and what is open are one step.
  if (s.columns === 1 && openOn(s)) return withSpace(s, s.at!, withList(space!, space!.place, { open: null }))
  // The chat is up from the list, and beside it is on show already.
  return s.beside ? null : left(s, withSpace(s, s.at!, { level: 'chat' }))
}

/// What is open in the list on show, closed, and the list left as it is, with one column or two (ov-2328): Escape on a keyboard.
/// Null with nothing to close. So it is for Needs you's first question beside its list, which would only open again by itself.
export function closeOpen(s: Nav): Nav | null {
  const open = openOn(s)
  if (!open || !onStrip(s) || s.menu) return null
  const space = here(s)!, next = settled(withSpace(s, s.at!, { level: 'work', over: false, ...withList(space, space.place, { open: null }) })), now = openOn(next)
  return now && sameItem(now.item, open.item) ? null : next
}

/// Back by a key or a trackpad. Beside its list, what is open is a step of its own, as the list is still there to go back to. So from
/// there it never goes to the chat, and where nothing would close it stays (`s` itself). Android's own Back is `back`.
export const backByKey = (s: Nav): Nav | null => closeOpen(s) ?? (openOn(s) && onStrip(s) && !s.menu ? s : back(s))

// Answers, and what goes.

/// A question answered here. It is gone from every list it was in, and where it was open the next one opens, or after the
/// last the list. Anywhere else, as on its ticket's page from the Board, nothing moves. The reply stays typed until `sent`.
/// One just opened from its notification may not be in the list yet: after it comes the list's first.
export function answer(s: Nav, need: string): Nav {
  let next = s
  for (const id of s.order) {
    const space = s.spaces[id], { open } = space.lists.needs
    const listed = space.waiting?.some(each => each.id === need) ?? false, isOpen = open?.item.kind === 'need' && open.item.id === need && !open.gone
    if (!listed && !isOpen) continue
    const rows = needRows(space), waiting = space.waiting?.filter(each => each.id !== need) ?? null
    if (!isOpen) { next = withSpace(next, id, { waiting }); continue }
    const after = id === s.at && space.place === 'needs' ? rows.some(row => row.id === need) ? nextOpen(rows.map(row => row.id), need) : rows[0]?.id : null
    const row = rows.find(each => each.id === after)
    next = withSpace(next, id, { waiting, ...withList(space, 'needs', { open: row ? opened(needItem(row), {}, open.chosen) : null }) })
  }
  return settled(next)
}

/// What is open in a list has left it. If the person is at that list, its page stays and says so, and nothing moves under a
/// finger that was about to press. Anywhere else, or never opened by the person and not on show, it is closed.
const lost = (s: Nav, workspace: string, place: Place): Pick<Space, 'lists'> => {
  const space = s.spaces[workspace], { open } = space.lists[place]
  return withList(space, place, { open: open && isAt(s, workspace, place) && (open.chosen || s.columns === 2) ? { ...open, gone: true } : null })
}

/// What waits in a workspace, each time its list is read. A question that was answered elsewhere has gone (`lost`). One whose
/// answer was refused is back. One opened by a notification before anything was read may be the orchestrator's own, which
/// is asked in the chat: if it is what shows, the chat does instead, and if the person has moved on, or never opened it
/// themself, it only closes.
/// `begun` is what `opens` was when that read began. A question opened since then and not in it is not known yet, so it stays.
export function needsNow(s: Nav, workspace: string, waiting: readonly Need[], begun: number): Nav {
  const space = s.spaces[workspace]
  if (!space) return s
  const open = space.lists.needs.open, item = open?.item
  const there = item?.kind === 'need' && waiting.some(({ id, orchestrator }) => id === item.id && !orchestrator)
  if (item?.kind === 'need' && waiting.some(({ id, orchestrator }) => id === item.id && orchestrator)) {
    const closed = { waiting, ...withList(space, 'needs', { open: null }) }
    return open!.chosen && s.at === workspace && space.place === 'needs' && onStrip(s) ? enter(s, workspace, { ...closed, level: 'chat' }) : settled(withSpace(s, workspace, closed))
  }
  const lists = !open ? {} : there ? withList(space, 'needs', { open: { ...open, gone: false } }) : open.gone || begun >= open.nth ? lost(s, workspace, 'needs') : {}
  return settled(withSpace(s, workspace, { waiting, ...lists }))
}

/// Any other row that has gone from its list: a ticket that moved to another workspace, a landing that was withdrawn. One
/// that isn't in a list read before it was opened hasn't gone, so the caller reads again before it says so.
export function gone(s: Nav, workspace: string, item: Item): Nav {
  const space = s.spaces[workspace], place = placeOf(item), open = space?.lists[place].open
  return open && !open.gone && sameItem(open.item, item) ? settled(withSpace(s, workspace, lost(s, workspace, place))) : s
}

/// The workspaces there are, in their order. All that was one's goes with it, and if it was on show, Workspaces shows.
export function workspacesNow(s: Nav, workspaces: readonly string[]): Nav {
  const next = { ...s, order: workspaces, spaces: Object.fromEntries(workspaces.map(id => [id, s.spaces[id] ?? EMPTY])) }
  return s.at !== null && !workspaces.includes(s.at) ? leave(next) : next
}

// The display.

const sized = (s: Nav, columns: 1 | 2): Nav => s.columns === columns ? s : settled({ ...(columns === 1 ? besides(s, false) : s), columns })
/// Folded, or a window made too narrow for two columns.
export const fold = (s: Nav): Nav => sized(s, 1)
/// Opened, or a window made wide enough.
export const unfold = (s: Nav): Nav => sized(s, 2)
/// Turned: a display may have room for two columns one way up and not the other. Folded `across`, two are one over the other.
export const turn = (s: Nav, columns: 1 | 2, across = false): Nav => {
  const next = sized(s, columns)
  return next.across === across ? next : { ...next, across }
}
/// What the system says of a tab's list: the person has hidden it, by a swipe, an edge dragged shut or its key, or it shows again.
export function listHides(s: Nav, place: Place, hides: boolean): Nav {
  if (!!s.hidden[place] === hides) return s
  const { [place]: _, ...rest } = s.hidden
  return { ...s, hidden: hides ? { ...rest, [place]: true } : rest }
}

/// The chat has a column of its own, or no longer: the window has grown or shrunk, or the person has hidden it or shown it.
/// It is the same conversation, and nothing opened, typed or read moves (ov-2273).
export const besides = (s: Nav, beside: boolean): Nav => s.beside === beside ? s : settled(left(s, { ...s, beside, menu: false }))
/// Asked for now, the chat's own column would be seen. Gone back to Workspaces, the person has them both on show until they go on.
export const takesBeside = (s: Nav): boolean => !s.listing
/// The person used the chat beside the work, or the work: what is left on show where there is no longer room for both.
export const used = (s: Nav, chat: boolean): Nav => {
  const space = here(s)
  if (!s.beside || !space || s.listing || (chat ? space.level === 'chat' || space.over : space.level === 'work' && !space.over)) return s
  return withSpace(s, s.at!, { level: 'work', over: chat })
}

// Words and places.

/// Words in a field of the workspace on show. Whoever types in a thing has opened it, and whoever types in the chat is in it.
export function type(s: Nav, box: Box, text: string): Nav {
  const space = here(s)
  if (!space) return s
  const next = withSpace(s, s.at!, { typed: { ...space.typed, [box]: text } })
  if (box === 'chat') return inChat(next)
  return box !== 'search' && openOn(s) ? withOpen(next, { chosen: true }) : next
}
/// What is searched on `workspace`'s Board, as its field says so itself.
export const searches = (s: Nav, workspace: string, query: string): Nav => s.spaces[workspace] ? withSpace(s, workspace, { typed: { ...s.spaces[workspace].typed, search: query } }) : s
/// The runner has what was typed there, whichever workspace is on show by now.
export function sent(s: Nav, workspace: string, box: Box): Nav {
  const space = s.spaces[workspace]
  if (!space || (space.typed[box] === undefined && !(box === 'chat' && space.about))) return s
  const { [box]: _, ...typed } = space.typed
  return withSpace(s, workspace, { typed, ...(box === 'chat' && { about: null }) })
}

/// Where a list, a page or the chat of `workspace` is scrolled to, as it says so itself: it may by then be on its way out, as
/// another workspace is on show. It moves nothing the person sees, unless they use the chat beside Workspaces.
export function scrolledIn(s: Nav, workspace: string, what: 'chat' | Place | Item, spot: Spot | null): Nav {
  const space = s.spaces[workspace]
  if (!space) return s
  const same = (was: Spot | null): boolean => was === spot || (!!was && !!spot && was.line === spot.line && was.into === spot.into)
  if (what === 'chat') return s.at === workspace && s.listing && spot ? scrolled(s, 'chat', spot) : same(space.chat) ? s : withSpace(s, workspace, { chat: spot })
  if (typeof what === 'string') return same(space.lists[what].spot) ? s : withSpace(s, workspace, withList(space, what, { spot }))
  const place = placeOf(what), { open } = space.lists[place]
  return open && sameItem(open.item, what) && !same(open.spot) ? withSpace(s, workspace, withList(space, place, { open: { ...open, spot } })) : s
}

/// Where the person has scrolled Workspaces, the chat, the list or the page on show.
export function scrolled(s: Nav, what: 'workspaces' | 'chat' | 'list' | 'page', spot: Spot | null): Nav {
  if (what === 'workspaces') return { ...s, spot }
  const space = here(s)
  if (!space) return s
  if (what === 'chat') return withSpace(inChat(s), s.at!, { chat: spot })
  if (what === 'list') return withSpace(s, s.at!, withList(space, space.place, { spot }))
  return openOn(s) ? withOpen(s, { spot }) : s
}
