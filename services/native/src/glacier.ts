/// A Glacier root without react-dom (ov-1945): the store, sync layer, actions
/// and clock that `mountGlacier` makes, for a React Native tree. Everything
/// under protocol/, store/, sync/ and select/ runs unchanged on Hermes; only
/// screens/ and components/ draw the DOM.

import type { Changes, Sends, Topic } from '@farcooler/glacier-core/protocol/messages'
import { topicKey } from '@farcooler/glacier-core/protocol/messages'
import type { Transport } from '@farcooler/glacier-core/protocol/transport'
import type { Glacier } from '@farcooler/glacier-core/select/hooks'
import { writesHeld } from '@farcooler/glacier-core/select/kept'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import { initialState, Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { Clock } from '@farcooler/glacier-core/sync/clock'
import { Files } from '@farcooler/glacier-core/sync/files'
import { Sync } from '@farcooler/glacier-core/sync/sync'
import { HELD_SEND } from './account/words'
import { NEWEST, newest } from './kept/lists'
import { pictureKeeper, type LocalPicture, type Save } from './local-picture'

/// What the phone's own haptics say (modules/fc-device, ov-2095): an answer was pressed, or the runner didn't take one.
export type Felt = 'answered' | 'refused'

/// Every answer to a question goes through here, wherever it is pressed, so each is felt. It is, as its item leaves the
/// list, which is before the runner has it; one that then comes back is felt too.
class FeltActions extends Actions {
  /// Told of an answer as it is pressed, while its item is still in the list: what is open next is the navigation's (wiring/place.ts).
  readonly answers = new Set<(need: string) => void>()

  constructor(store: Store, transport: Transport, private readonly feel: (what: Felt) => void, private readonly old: () => boolean) { super(store, transport) }

  /// Rename and Close show what they are told as it is: a sentence, not the transport's word.
  override async terminal(write: Parameters<Actions['terminal']>[0]): Promise<string | null> {
    return this.old() ? HELD_SEND : super.terminal(write)
  }

  override async answer(need: string, press: Sends): Promise<boolean> {
    // Nothing is sent from a list the app kept (ov-2207), whatever pressed it: the screens' buttons are off.
    if (this.old()) return false
    this.feel('answered')
    for (const listener of [...this.answers]) listener(need)
    const taken = await super.answer(need, press)
    if (!taken) this.feel('refused')
    return taken
  }
}

/// The threads' pictures as the app keeps them. The one place that says so: every screen's `Glacier` is typed for the web's Blobs.
export const picturesOf = ({ sync }: Glacier): Files<LocalPicture> => sync.files as unknown as Files<LocalPicture>
const noPictures: Save = () => Promise.reject(new Error('unsupported'))

/// What of a workspace stays once another is on show (ov-2246), so that it is there at once as it is opened again: its
/// lists, and the newest of its chat. Another thread, such as an agent's, goes.
export const keepsOf = (store: Pick<Store, 'read' | 'held'>) => (topic: Topic): ((held: Changes) => Changes) | null => {
  switch (topic.kind) {
    case 'chats': case 'agents': case 'landings': return held => held
    case 'board': return topic.tab ? null : held => held
    case 'thread': {
      // Its Agents list may have been put aside just before it.
      const { topics } = store.read(), lists = Object.keys(topics).filter(key => key.startsWith('agents:'))
      return lists.some(key => store.held(key)?.agent?.put?.some(({ orchestrator, terminal }) => orchestrator && terminal === topic.terminal)) ? held => newest(held, NEWEST) : null
    }
    default: return null
  }
}

export function nativeGlacier(transport: Transport, feel: (what: Felt) => void = () => {}, save: Save = noPictures): Glacier & { onAnswer(listener: (need: string) => void): () => void; connected(live: boolean): void; comesBack(workspace: string): void; dispose(): void } {
  const store = new Store(initialState())
  const sync = new Sync(store, transport, { files: new Files(transport, pictureKeeper(save)) as unknown as Files, keeps: keepsOf(store) })
  // While a kept list is on show, nothing is written (ov-2207).
  const old = (): boolean => writesHeld(store.read())
  const write: Transport['write'] = what => what.action !== 'seen' && what.action !== 'chatRead' && old() ? Promise.reject(Object.assign(new Error('closed'), { unsent: true })) : transport.write(what)
  const writes = new Proxy(transport, { get: (of, name) => { if (name === 'write') return write; const value = Reflect.get(of, name); return typeof value === 'function' ? value.bind(of) : value } })
  const actions = new FeltActions(store, writes, feel, old)
  const clock = new Clock()
  // A message's bubble goes as the thread's own row of it comes, wherever the app is by then (ov-2236).
  let was: readonly unknown[] = []
  store.subscribe(() => {
    const { server: { row, note }, topics, ui: { drafts } } = store.read()
    const now = [row, note, topics, drafts]
    if (now.every((each, i) => each === was[i])) return
    was = now
    actions.settleOutgoing()
  })
  /// Whether the runner is connected, each time that moves. While it isn't, what was read stays (`Sync.connected`).
  /// Once it is, again or for the first time: an answer that didn't reach it is back on its list, and the
  /// line that said so has nothing left to say (ov-2111). What the runner itself refused carries its code, and stays.
  const connected = (live: boolean): void => {
    sync.connected(live)
    if (!live) return
    const { refused } = store.read().ui
    if (refused.some(each => !each.code)) store.ui({ refused: refused.filter(each => each.code) })
  }
  /// `workspace` is about to show: what was put aside of it is back, and read again, before anything draws it. The
  /// screens' own reads come a moment after, well within the time that a topic nobody reads stays open.
  const comesBack = (workspace: string): void => {
    const back = (topic: Topic): void => { if (store.read().topics[topicKey(topic)]?.status === 'aside') sync.want(topic)() }
    store.batch(() => {
      for (const kind of ['agents', 'board', 'landings'] as const) back({ kind, workspace })
      const terminal = orchestratorTerminal(store.read(), workspace)
      if (terminal) back({ kind: 'thread', terminal })
    })
  }
  const onAnswer = (listener: (need: string) => void): (() => void) => { actions.answers.add(listener); return () => { actions.answers.delete(listener) } }
  return { store, sync, actions, clock, onAnswer, connected, comesBack, dispose() { sync.dispose(); clock.dispose() } }
}
