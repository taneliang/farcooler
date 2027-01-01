/// Where the app is (ov-2243): glacier-core's select/navigation.ts, held here, and nowhere else. Everything a person
/// presses calls one of its functions, a function for each row of docs/app-navigation.md's table, and the navigator is
/// then made to show it (routes.ts). What the person does with the system's own bar or its Back, the navigator says.
///
/// - The app opens on the chat, whose workspace is the connection's (runner/link.ts), and with no runner on signing in.
/// - Workspaces, the level over the chat, has no screen yet. So the chat is alone on the window, Back in it leaves the
///   app, and its workspace's name opens the menu that shows another.
/// - Where the chat has a column of its own (`beside`, ov-2273) the lists always show, and the chat is never what shows alone.
/// - Android's Back is ours on every page: up, and out of the app from the chat, which Android then shows under the finger
///   (predictive back). A sheet's is the navigator's.

import { CommonActions, useNavigationContainerRef, type NavigatorScreenParams } from '@react-navigation/native'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BackHandler, Keyboard, Linking, Platform } from 'react-native'

import { answer, ask, askable, back, backByKey, besides, closeOpen, isOver, launch, levelOf, openIn, showPart, swipeDown, tapRow, tapStrip, tapTab, toWork, turn, used, type Item, type Link, type Look, type Nav, type Part, type Place } from '@farcooler/glacier-core/select/navigation'
import { pageOf } from '@farcooler/glacier-core/select/ticket'
import type { State } from '@farcooler/glacier-core/store/store'
import { FcDevice } from '../../modules/fc-device'
import { WORKSPACE } from '../fixture'
import type { nativeGlacier } from '../glacier'
import { linkTo } from '../links'
import { addressShowing, arrive, type Kept } from '../mac/address'
import { MAC } from '../mac/is'
import { keepHad, readHad } from '../mac/kept'
import { addressOf, type RunnerSource } from '../runner/source'
import { SPLIT } from '../screens/split'
import { testSetup } from '../test-setup'
import { asking, startsWith } from './asking'
import { known, namedNow, needsRead, unnamedIn } from './known'
import { follow as shownBy, heard, type Routes } from './routes'
import type { Screens } from './stack'
import { PLACE_OF, SHEET, tabOf, type TabId } from './tab-names'

export type Tabs = Record<TabId, NavigatorScreenParams<Screens> | undefined>

const checks = testSetup?.screens ?? []
const opened = testSetup?.opened ?? null
/// The link's thing. A runner's link moves nothing by itself, the screen on show included (ov-2045).
const linked = (url: string | null): Kept | null =>
  addressOf(url) !== null ? null : url && testSetup?.onOrchestrator(url) ? { workspace: null, thing: { kind: 'chat' } } : linkTo(url, checks)

/// Back, which there is none of in the chat while Workspaces has no screen.
export const up = (s: Nav): Nav | null => levelOf(s) === 'chat' ? null : back(s)
/// The same by a key or a trackpad, which what is open beside its list goes before (ov-2328).
export const upByKey = (s: Nav): Nav | null => levelOf(s) === 'chat' ? null : backByKey(s)

/// What was open in the list on show has been closed, and nothing else has moved.
const closed = (was: Nav, now: Nav): boolean => {
  const space = was.at !== null && was.at === now.at ? now.spaces[was.at] : null, before = space && was.spaces[was.at!]
  return !!space && !!before && levelOf(now) === 'work' && !isOver(was) && before.place === space.place && !!openIn(was, before.place) && !openIn(now, space.place)
}

/// `first` is how the app opens: on signing in, on the link it was launched with, or on neither, as when the owner has
/// just picked a runner, whatever link started the app before that.
export function usePlace({ source, glacier, workspace, columns, beside = false, first }: {
  source: RunnerSource | null; glacier: ReturnType<typeof nativeGlacier>; workspace: string; columns: boolean; beside?: boolean; first: 'account' | 'link' | 'chat'
}) {
  const container = useNavigationContainerRef<Tabs>()
  /// Where the Mac's window was when it was last closed, or the app quit.
  const [had] = useState(() => MAC ? readHad().at ?? null : null)
  const [held] = useState(() => {
    // The whole window is the chat's until there is a Workspaces to be beside it.
    let nav = launch({ workspaces: [workspace], last: workspace, columns: columns ? 2 : 1, kept: { full: true, spaces: {} } })
    const listeners = new Set<() => void>()
    return {
      read: () => nav,
      set(next: Nav) { if (next !== nav) { nav = next; listeners.forEach(listener => listener()) } },
      subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
  })
  const now = useSyncExternalStore(held.subscribe, held.read, held.read)
  /// As this window has it, from the first draw at its size: the chat that gains or loses its column doesn't slide.
  const nav = useMemo(() => besides(now, beside), [now, beside])

  /// The model, and the navigator after it. Between two of these the navigator only ever moves by itself, which it says a
  /// while after (`moved`): so what it did is heard first, or whatever came between, as a row the runner sent, undid it.
  /// `was` is the model before that.
  const move = useCallback((change: (s: Nav, was: Nav) => Nav): void => {
    const was = held.read(), now = (): Routes => container.getRootState() as unknown as Routes
    if (container.isReady()) held.set(heard(held.read(), now()))
    held.set(change(held.read(), was))
    if (!container.isReady()) return
    const next = shownBy(held.read(), now())
    if (next) container.dispatch(CommonActions.reset(next as never))
  }, [held, container])
  const moved = useCallback((): void => move(s => s), [move])

  /// A link to a workspace that the runner hasn't named yet waits until it has, or until the person goes anywhere.
  const later = useRef<Kept | null>(null)
  /// Whether anything has gone anywhere since the app started: a press, a link or a tapped notification.
  const gone = useRef(false)
  const act = useCallback((change: (s: Nav, was: Nav) => Nav): void => { gone.current = true; later.current = null; move(change) }, [move])
  const go = useCallback((link: Kept): void => {
    const to = link.workspace
    if (to === null || held.read().spaces[to]) {
      act(s => arrive(s, link))
      if (to !== null) source?.show(to)
      return
    }
    if (!source) return
    gone.current = true
    later.current = link
    if (source.status.state !== 'live') return source.show(to)
    // Made since the runner was dialed, or gone: it is asked. With no Workspaces to say that it is gone, the app then
    // stays where it is. A runner lost meanwhile names its workspaces as it is dialed again, and the link waits for that.
    void source.name(to).then(there => { if (!there && later.current === link) later.current = null }, () => {})
  }, [held, act, source])

  // How many columns there are, before it is drawn.
  useLayoutEffect(() => move(s => besides(turn(s, columns ? 2 : 1), beside)), [columns, beside, move])

  // The workspaces the runner names, and the one on show, which the menu of them or the runner itself changed.
  const named = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.workspaces.map(({ id }) => id).join(' ') ?? '')
  useLayoutEffect(() => {
    const ids = named ? named.split(' ') : []
    move(s => namedNow(s, ids, workspace, WORKSPACE))
    const link = later.current
    if (link?.workspace && ids.includes(link.workspace)) go(link)
  }, [named, workspace, move, go])

  /// The ticket key that Ask put at the start of each workspace's message, while it is still there.
  const asked = useRef<Record<string, string | undefined>>({})

  // What waits, what has gone and what is typed.
  useEffect(() => {
    let was: State | null = null, begun = 0
    const read = (): void => {
      const now = glacier.store.read()
      move(s => known(s, was, now, begun))
      if (needsRead(was, now)) begun = held.read().opens
      if (was?.ui.drafts !== now.ui.drafts) for (const [id, key] of Object.entries(asked.current)) if (key && !startsWith(now.ui.drafts[id]?.text ?? '', key)) delete asked.current[id]
      was = now
    }
    read()
    return glacier.store.subscribe(read)
  }, [glacier, held, move])
  // A question asked in a workspace made since the runner was dialed: until it is named, no list has it.
  useEffect(() => {
    if (!source) return
    let was: State | null = null
    const look = (): void => {
      was = glacier.store.read()
      if (source.status.state === 'live') for (const id of unnamedIn(was, source.workspaces)) void source.name(id, true).catch(() => {})
    }
    look()
    const unread = glacier.store.subscribe(() => { if (needsRead(was, glacier.store.read())) look() }), unheard = source.onStatus(look)
    return () => { unread(); unheard() }
  }, [glacier, source])
  useEffect(() => glacier.onAnswer(need => move(s => answer(s, need))), [glacier, move])

  // Links: the one the app was launched with, and each that comes.
  const [ready, setReady] = useState(false)
  /// What the app opens on has been shown, or is waiting for its workspace: from here what shows may be written down.
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    if (!ready) return
    const show = (url: string | null): void => { const link = linked(url); if (link) go(link) }
    if (first === 'chat') setRestored(true)
    else void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then((url = null) => {
      if (first === 'account' && !linked(url)) go({ workspace: null, thing: { kind: 'account' } })
      // The Mac's old place gives way to whatever has gone somewhere first, as a tapped notification has by now.
      else show(url ?? (gone.current ? null : had))
      setRestored(true)
    }, () => setRestored(true))
    const sub = Linking.addEventListener('url', ({ url }) => show(url))
    return () => sub.remove()
    // The app starts over (App.tsx's Main) for another way to open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])
  const onReady = useCallback((): void => { move(s => s); setReady(true) }, [move])
  // The Mac's window writes down where it is. Not before what it was has been restored, which the chat it launches
  // on would be written over, and not while that waits for its workspace.
  useEffect(() => {
    if (!MAC || !restored || !source || later.current) return
    const at = addressShowing(nav)
    if (at) keepHad({ at })
  }, [nav, restored, source])

  /// How often each list was asked back to its top: the system does it by itself on iOS (kept-list.tsx).
  const [tops, setTops] = useState<Readonly<Partial<Record<Place, number>>>>({})
  const tab = useCallback((place: Place): void => {
    if (held.read().at !== null && held.read().spaces[held.read().at!].place === place) {
      // For the Mac's walk, which presses none: one it reads there is the system's own (scripts/mac-columns.mjs, ov-2335).
      testSetup?.note('place: the same tab', { place })
      setTops(was => ({ ...was, [place]: (was[place] ?? 0) + 1 }))
    }
    act(s => tapTab(s, place))
  }, [held, act])
  /// A press on the system's bar, before the navigator has moved. iOS closes what is over the list by itself, and says so,
  /// but its bar looks for the tab's own stack, and finds none in a split view.
  const pressed = useCallback((name: string | undefined): void => {
    const place = PLACE_OF[name as TabId], s = held.read()
    gone.current = true
    later.current = null
    if ((Platform.OS !== 'ios' || SPLIT) && s.at !== null && s.spaces[s.at].place === place) tab(place)
  }, [held, tab])

  /// The strip's Ask: the chat, with its message starting with the ticket on show. With none on show the message is let be.
  const askOf = useCallback((): void => {
    let ticket: string | null = null
    act(s => { ticket = askable(s); return ask(s) })
    const { at } = held.read(), key = ticket && pageOf(ticket)(glacier.store.read())?.key
    if (!at || !key) return
    const { text = '' } = glacier.store.read().ui.drafts[at] ?? {}, next = asking(text, key, asked.current[at])
    asked.current[at] = key
    if (next !== text) glacier.actions.draft(at, { text: next })
  }, [act, held, glacier])

  const does = useMemo(() => ({
    /// A row of the list showing, and anything a page or a chat links to.
    row: (item: Item, look?: Look) => act(s => tapRow(s, item, look)),
    link: (thing: Link['thing'], look?: Look) => go({ workspace: null, thing, look }),
    /// A question of the store's, on its ticket's page where it has one.
    need: ({ id, task }: { id: string; task?: string }) => go({ workspace: null, thing: { kind: 'need', id, ticket: task ?? null } }),
    part: (part: string | null, agent?: string) => act(s => showPart(s, part as Part | null, agent)),
    /// One step for one press: where the system had closed the page by itself, that was the step, and not the list after it (ov-2323).
    back: () => act((s, was) => closed(was, s) ? s : up(s) ?? s),
    backByKey: () => act((s, was) => closed(was, s) ? s : upByKey(s) ?? s),
    /// Only what is open goes. A second Escape, pressed before the first had closed it, goes nowhere.
    close: () => act(s => closeOpen(s) ?? s),
    /// The chat's button, while something needs the person or not.
    work: (needing = false) => act(s => toWork(s, needing)),
    toChat: () => act(tapStrip),
    down: () => act(swipeDown),
    ask: askOf,
    /// A touch on the chat beside the work, or on the work. It goes nowhere.
    used: (chat: boolean) => move(s => used(s, chat)),
  }), [act, go, move, askOf])

  const level = levelOf(nav), space = nav.at === null ? null : nav.spaces[nav.at]
  const over = isOver(nav), chat = level !== 'work' || over, place = space?.place ?? 'needs'
  // A page or a chat left with the keyboard up would keep it over the next one.
  // One whose column came or went is the same page or chat, and keeps it.
  const was = useRef<boolean | null>(null)
  useEffect(() => { const first = was.current === null, same = was.current === beside; was.current = beside; if (!first && same) Keyboard.dismiss() }, [chat, place, nav.at])
  useEffect(() => { was.current = beside }, [beside])

  const leaves = up(nav) === null
  useEffect(() => { FcDevice.backLeaves?.(leaves) }, [leaves])
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const s = held.read(), next = up(s), stack = container.isReady() ? container.getRootState()?.routes.find(({ name }) => name === tabOf(place))?.state : undefined
      if (levelOf(s) === 'work' && !chat && stack?.routes.at(stack.index ?? -1)?.name === SHEET) return false
      if (next) act(() => next)
      else BackHandler.exitApp()
      return true
    })
    return () => sub.remove()
  }, [held, container, act, place, chat])

  return {
    nav, container, moved, onReady, ready, go, tab, pressed, tops, ...does,
    /// The list showing or under the chat, the thing open there, and whether the chat is what shows, alone or over the work.
    place, open: space && openIn(nav, place), chat, over,
  }
}

const noStatus = (): (() => void) => () => {}
