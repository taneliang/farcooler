/// Where the app is (ov-2243): glacier-core's select/navigation.ts, held here, and nowhere else. Everything a person
/// presses calls one of its functions, a function for each row of docs/app-navigation.md's table, and the navigator is
/// then made to show it (routes.ts). What the person does with the system's own bar or its Back, the navigator says.
///
/// - The app opens on the chat, whose workspace is the connection's (runner/link.ts), and with no runner on signing in.
/// - Workspaces, the level over the chat, has no screen yet. So the chat is alone on the window, Back in it leaves the
///   app, and its workspace's name opens the menu that shows another.
/// - Android's Back is ours on every page: up, and out of the app from the chat, which Android then shows under the finger
///   (predictive back). A sheet's is the navigator's.

import { CommonActions, useNavigationContainerRef, type NavigatorScreenParams } from '@react-navigation/native'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BackHandler, Keyboard, Linking, Platform } from 'react-native'

import { answer, ask, back, follow, launch, levelOf, openIn, pickWorkspace, showPart, swipeDown, tapRow, tapStrip, tapTab, tapWorkspace, toWork, turn, workspacesNow, type Item, type Link, type Look, type Nav, type Part, type Place } from '@farcooler/glacier-core/select/navigation'
import { pageOf } from '@farcooler/glacier-core/select/ticket'
import type { State } from '@farcooler/glacier-core/store/store'
import { FcDevice } from '../../modules/fc-device'
import type { nativeGlacier } from '../glacier'
import { linkTo } from '../links'
import { addressOf, type RunnerSource } from '../runner/source'
import { testSetup } from '../test-setup'
import { known, waitsMoved } from './known'
import { follow as shownBy, heard, type Routes } from './routes'
import type { Screens } from './stack'
import { PLACE_OF, SHEET, tabOf, type TabId } from './tab-names'

export type Tabs = Record<TabId, NavigatorScreenParams<Screens> | undefined>

const checks = testSetup?.screens ?? []
const opened = testSetup?.opened ?? null
/// The link's thing. A runner's link moves nothing by itself, the screen on show included (ov-2045).
const linked = (url: string | null): Link | null =>
  addressOf(url) !== null ? null : url && testSetup?.onOrchestrator(url) ? { workspace: null, thing: { kind: 'chat' } } : linkTo(url, checks)

/// Back, which there is none of in the chat while Workspaces has no screen.
export const up = (s: Nav): Nav | null => levelOf(s) === 'chat' ? null : back(s)

/// `first` is how the app opens: on signing in, on the link it was launched with, or on neither, as when the owner has
/// just picked a runner, whatever link started the app before that.
export function usePlace({ source, glacier, workspace, columns, first }: {
  source: RunnerSource | null; glacier: ReturnType<typeof nativeGlacier>; workspace: string; columns: boolean; first: 'account' | 'link' | 'chat'
}) {
  const container = useNavigationContainerRef<Tabs>()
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
  const nav = useSyncExternalStore(held.subscribe, held.read, held.read)

  /// The model, and the navigator after it. Between two of these the navigator only ever moves by itself, which it says a
  /// while after (`moved`): so what it did is heard first, or whatever came between, as a row the runner sent, undid it.
  const move = useCallback((change: (s: Nav) => Nav): void => {
    const now = (): Routes => container.getRootState() as unknown as Routes
    if (container.isReady()) held.set(heard(held.read(), now()))
    held.set(change(held.read()))
    if (!container.isReady()) return
    const next = shownBy(held.read(), now())
    if (next) container.dispatch(CommonActions.reset(next as never))
  }, [held, container])
  const moved = useCallback((): void => move(s => s), [move])

  /// A link to a workspace that the runner hasn't named yet waits until it has, or until the person goes anywhere.
  const later = useRef<Link | null>(null)
  const act = useCallback((change: (s: Nav) => Nav): void => { later.current = null; move(change) }, [move])
  const go = useCallback((link: Link): void => {
    const to = link.workspace
    if (to === null || held.read().spaces[to]) {
      act(s => follow(s, link))
      if (to !== null) source?.show(to)
      return
    }
    // One that a runner on the line doesn't name is gone, and with no Workspaces to say so the app stays where it is.
    if (!source || source.status.state === 'live') return
    source.show(to)
    later.current = link
  }, [held, act, source])

  // How many columns there are, before it is drawn.
  useLayoutEffect(() => move(s => turn(s, columns ? 2 : 1)), [columns, move])

  // The workspaces the runner names, and the one on show, which the menu of them or the runner itself changed.
  const named = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.workspaces.map(({ id }) => id).join(' ') ?? '')
  useLayoutEffect(() => {
    const ids = named ? named.split(' ') : []
    const all = ids.includes(workspace) ? ids : [workspace]
    move(s => {
      // Until the runner named its own there was one, which had no name: what was done there is this one's.
      const [only] = s.order, unnamed = s.order.length === 1 && !all.includes(only)
      const now = workspacesNow(unnamed ? { ...s, order: [workspace], at: workspace, spaces: { [workspace]: s.spaces[only] } } : s, all)
      return now.at === workspace ? now : levelOf(s) === 'work' ? pickWorkspace(now, workspace) : tapWorkspace(now, workspace)
    })
    const link = later.current
    if (link?.workspace && all.includes(link.workspace)) go(link)
  }, [named, workspace, move, go])

  // What waits, what has gone and what is typed.
  useEffect(() => {
    let was: State | null = null, begun = 0
    const read = (): void => {
      const now = glacier.store.read()
      move(s => known(s, was, now, begun))
      if (waitsMoved(was, now)) begun = held.read().opens
      was = now
    }
    read()
    return glacier.store.subscribe(read)
  }, [glacier, held, move])
  useEffect(() => glacier.onAnswer(need => move(s => answer(s, need))), [glacier, move])

  // Links: the one the app was launched with, and each that comes.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!ready) return
    const show = (url: string | null): void => { const link = linked(url); if (link) go(link) }
    if (first !== 'chat') void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then((url = null) => {
      if (first === 'account' && !linked(url)) go({ workspace: null, thing: { kind: 'account' } })
      else show(url)
    }, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => show(url))
    return () => sub.remove()
    // The app starts over (App.tsx's Main) for another way to open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])
  const onReady = useCallback((): void => { move(s => s); setReady(true) }, [move])

  /// How often each list was asked back to its top: the system does it by itself on iOS (kept-list.tsx).
  const [tops, setTops] = useState<Readonly<Partial<Record<Place, number>>>>({})
  const tab = useCallback((place: Place): void => {
    if (held.read().at !== null && held.read().spaces[held.read().at!].place === place) setTops(was => ({ ...was, [place]: (was[place] ?? 0) + 1 }))
    act(s => tapTab(s, place))
  }, [held, act])
  /// A press on the system's bar, before the navigator has moved. iOS closes what is over the list by itself, and says so.
  const pressed = useCallback((name: string | undefined): void => {
    const place = PLACE_OF[name as TabId], s = held.read()
    later.current = null
    if (Platform.OS !== 'ios' && s.at !== null && s.spaces[s.at].place === place) tab(place)
  }, [held, tab])

  /// The strip's Ask: the chat, with its message starting with the ticket on show, in place of one asked of before.
  const about = useRef('')
  const askOf = useCallback((): void => {
    act(ask)
    const { at, spaces } = held.read(), ticket = at && spaces[at].about, key = ticket && pageOf(ticket)(glacier.store.read())?.key
    if (!at || !key || !spaces[at].over) return
    const { text = '' } = glacier.store.read().ui.drafts[at] ?? {}
    const own = about.current && text.startsWith(about.current) ? text.slice(about.current.length) : text
    about.current = `${key} `
    glacier.actions.draft(at, { text: about.current + own })
  }, [act, held, glacier])

  const does = useMemo(() => ({
    /// A row of the list showing, and anything a page or a chat links to.
    row: (item: Item, look?: Look) => act(s => tapRow(s, item, look)),
    link: (thing: Link['thing'], look?: Look) => go({ workspace: null, thing, look }),
    /// A question of the store's, on its ticket's page where it has one.
    need: ({ id, task }: { id: string; task?: string }) => go({ workspace: null, thing: { kind: 'need', id, ticket: task ?? null } }),
    part: (part: string | null, agent?: string) => act(s => showPart(s, part as Part | null, agent)),
    back: () => act(s => up(s) ?? s),
    work: () => act(toWork),
    toChat: () => act(tapStrip),
    down: () => act(swipeDown),
    ask: askOf,
  }), [act, go, askOf])

  const level = levelOf(nav), space = nav.at === null ? null : nav.spaces[nav.at]
  const over = level === 'work' && !!space?.over, chat = level !== 'work' || over, place = space?.place ?? 'needs'
  // A page or a chat left with the keyboard up would keep it over the next one.
  const was = useRef(true)
  useEffect(() => { if (was.current) was.current = false; else Keyboard.dismiss() }, [chat, place, nav.at])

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
