/// A message box's state (ov-1743, ov-1757), for the web's boxes and the
/// app's. What is typed is the store's, under `draftKey`, not the component's,
/// so folding the pane or leaving the ticket loses none of it, and a refused
/// send keeps it.

import { useMemo, useRef, type RefObject } from 'react'

import type { Attachment } from '../protocol/transport'
import type { Draft, Outgoing } from '../store/store'
import { useGlacier, useSelector } from './hooks'
import { Pasted } from './pasted'
import { draftOf } from './thread'

export interface Compose<Box = HTMLTextAreaElement> {
  draftKey: string
  draft: Draft
  box: RefObject<Box | null>
  /// Send `text` now, with `files`; `pasted` is what of it was pasted.
  send(text: string, pasted: readonly string[], files?: readonly Attachment[]): Promise<void>
  /// Send what the box holds now: its Send, and a refused send's Retry.
  submit(): void
}

/// The composer's state under `draftKey`. `deliver` sends, and answers null
/// once the runner took it, else the word it was refused with, calling
/// `unheard` first when it may have arrived anyway; it is null while there is
/// nobody to send to.
export function useCompose<Box = HTMLTextAreaElement>(draftKey: string, deliver: ((text: string, pasted: readonly string[], files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void) => Promise<string | null>) | null): Compose<Box> {
  const { actions, store } = useGlacier()
  const box = useRef<Box>(null)
  const select = useMemo(() => draftOf(draftKey), [draftKey])
  const draft = useSelector(select)
  const held = () => select(store.read())
  const send = async (text: string, pasted: readonly string[], files: readonly Attachment[] = []): Promise<void> => {
    if (!deliver || held().sending || (!text.trim() && !files.length)) return
    // Only a send of the box's own words says anything of their mark and dropped names (ov-2209).
    const own = held().text === text
    actions.draft(draftKey, { sending: true, aside: !own, notSent: false, notAttached: null })
    let lost = false
    let waited = false
    // The words go as typed (ov-1739): nothing trimmed or rewrapped, and what was pasted said so.
    const why = await deliver(text, pasted, files, () => { lost = true }, waiting => {
      waited ||= waiting
      actions.draft(draftKey, { waiting: waiting ? { text, files } : undefined })
    })
    // The page may have moved on by now: what follows is the store's, not this box's.
    const { text: now, files: waiting } = held()
    // An empty box takes back what went, its own or not (a first-run ask), and the mark goes with the words.
    // A message that waited was on show apart from the box, which may hold the next one by now: it goes back before
    // those words, or it would be nowhere (ov-2239).
    const back = !now || (waited && !!text && !now.includes(text))
    if (why !== null) return actions.draft(draftKey, { sending: false, notSent: true, why, ...(back ? { text: [text, now].filter(Boolean).join('\n') } : {}), ...((own || back) && lost ? { unsure: true } : {}) })
    // Words typed and files attached while it was going wait for the next message.
    actions.draft(draftKey, { sending: false, files: waiting?.filter(file => !files.includes(file)), ...(now === text ? { text: '', pasted: [] } : {}), ...(own ? { unsure: false, dropped: undefined } : {}) })
  }
  const submit = (): void => {
    const now = held()
    void send(now.text, new Pasted(now.text, now.pasted).standing(), now.files)
  }
  return { draftKey, draft, box, send, submit }
}

/// The app's box (ov-2236): a message leaves it for the thread as it is sent, and what becomes of it is said there.
export interface Posting<Box> extends Compose<Box> {
  /// Send one that failed again; null while there is nobody to send to.
  again: ((id: string) => void) | null
  /// Take one that failed back into the box.
  takeBack(id: string): void
  /// Let go of one that may have arrived.
  remove(id: string): void
}

const EMPTY: Partial<Draft> = Object.freeze({ text: '', pasted: [], files: [], dropped: undefined, unsure: false, notAttached: null, notSent: false })

/// `to` is where the messages go (select/outgoing.ts). `deliver` is as `useCompose`'s.
export function usePosting<Box>(draftKey: string, to: string, deliver: ((text: string, files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void) => Promise<string | null>) | null): Posting<Box> {
  const { actions, store } = useGlacier()
  const box = useRef<Box>(null)
  const select = useMemo(() => draftOf(draftKey), [draftKey])
  const draft = useSelector(select)
  const go = deliver && ((message: Outgoing, unheard: () => void, waiting: (on: boolean) => void) => deliver(message.text, message.files ?? [], unheard, waiting))
  const post = (text: string, files: readonly Attachment[], after?: Partial<Draft>): void => {
    if (go && (text.trim() || files.length)) actions.post(draftKey, { text, ...(files.length ? { files } : {}) }, to, go, after)
  }
  return {
    draftKey, draft, box,
    send: async (text, _pasted, files = []) => { post(text, files) },
    submit: () => {
      const { text, files = [] } = select(store.read())
      post(text, files, EMPTY)
    },
    again: go && (id => actions.postAgain(draftKey, id, to, go)),
    takeBack: id => actions.takeBack(draftKey, id),
    remove: id => actions.remove(draftKey, id),
  }
}
