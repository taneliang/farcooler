/// A message box's state (ov-1743, ov-1757), for the web's boxes and the
/// app's. What is typed is the store's, under `draftKey`, not the component's,
/// so folding the pane or leaving the ticket loses none of it, and a refused
/// send keeps it.

import { useMemo, useRef, type RefObject } from 'react'

import type { Attachment, Over } from '../protocol/transport'
import type { Draft, Outgoing } from '../store/store'
import { useGlacier, useSelector, type Glacier } from './hooks'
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
  /// What to do with the draft that kept the message out of the agent's box (ov-2235); null when it isn't that, or the
  /// runner can't.
  over: GoesOver | null
}

/// The two ways past a draft someone left in the agent's box. `pick` reads it and asks once, showing its words
/// (`draft.over`); `go` does it.
export interface GoesOver {
  /// What can be done with it: one that can't be shown is never sent, only put aside.
  ways: readonly Way[]
  pick(how: Way): void
  go(): void
  cancel(): void
}
export type Way = 'first' | 'aside'
/// The one question before it.
export type Asked = NonNullable<Draft['over']>

/// The refusals the draft in the box is behind, and of them, the drafts that can't be shown.
const HIDDEN = Object.freeze(['pasted', 'cursor', 'too_tall:box', 'leftover'])
const OVER_WHYS = Object.freeze(['draft', 'changed', ...HIDDEN])
const BOTH_WAYS = Object.freeze(['first', 'aside'] as const)
const ASIDE_ONLY = Object.freeze(['aside'] as const)
const NO_WAYS = Object.freeze([] as const)

/// The ways past the draft that a message refused with `why` is behind; none when it is behind nothing.
export const waysPast = (why?: string): readonly Way[] => !OVER_WHYS.includes(why ?? '') ? NO_WAYS : HIDDEN.includes(why!) ? ASIDE_ONLY : BOTH_WAYS

/// Read that draft, to ask about it once: null when it is sent or cleared since, or why it can't be read.
async function readDraft(actions: Glacier['actions'], terminal: string, how: Way): Promise<Asked | { why: string } | null> {
  const read = await actions.boxDraft(terminal)
  if ('words' in read) return read.words ? { how, words: read.words } : null
  // One that can't be shown can be put aside, never sent.
  return how === 'aside' && HIDDEN.includes(read.why) ? { how, words: null } : read
}

/// The composer's state under `draftKey`. `deliver` sends, and answers null
/// once the runner took it, else the word it was refused with, calling
/// `unheard` first when it may have arrived anyway; it is null while there is
/// nobody to send to. `terminal` is whose box a draft would be in.
export function useCompose<Box = HTMLTextAreaElement>(draftKey: string, deliver: ((text: string, pasted: readonly string[], files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void, over?: Over) => Promise<string | null>) | null, terminal?: string | null): Compose<Box> {
  const { actions, store } = useGlacier()
  const box = useRef<Box>(null)
  const select = useMemo(() => draftOf(draftKey), [draftKey])
  const draft = useSelector(select)
  const held = () => select(store.read())
  const send = async (text: string, pasted: readonly string[], files: readonly Attachment[] = [], over?: Over): Promise<void> => {
    if (!deliver || held().sending || (!text.trim() && !files.length)) return
    // Only a send of the box's own words says anything of their mark and dropped names (ov-2209).
    const own = held().text === text
    actions.draft(draftKey, { sending: true, aside: !own, notSent: false, notAttached: null, over: null, looking: null })
    let lost = false
    let waited = false
    // The words go as typed (ov-1739): nothing trimmed or rewrapped, and what was pasted said so.
    const why = await deliver(text, pasted, files, () => { lost = true }, waiting => {
      waited ||= waiting
      actions.draft(draftKey, { waiting: waiting ? { text, files } : undefined })
    }, over)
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
  const pick = async (how: Way): Promise<void> => {
    if (!terminal || held().looking) return
    actions.draft(draftKey, { looking: how, over: null })
    const found = await readDraft(actions, terminal, how)
    if (held().looking !== how) return
    actions.draft(draftKey, { looking: null })
    // Nothing is in the way.
    if (!found) return submit()
    actions.draft(draftKey, 'why' in found ? { notSent: true, why: found.why } : { over: found })
  }
  const go = async (): Promise<void> => {
    const { over, sending } = held()
    if (!over || !deliver || sending) return
    const expected = over.words
    if (over.how === 'first' && expected !== null) {
      actions.draft(draftKey, { sending: true, aside: true, over: null })
      const why = await deliver(expected, [], [], () => {}, waiting => actions.draft(draftKey, { waiting: waiting ? { text: expected, files: [] } : undefined }), { expected })
      actions.draft(draftKey, { sending: false })
      if (why !== null) return actions.draft(draftKey, { notSent: true, why })
      return submit()
    }
    const now = held()
    await send(now.text, new Pasted(now.text, now.pasted).standing(), now.files, { expected })
  }
  const ways = terminal && draft.notSent && actions.canGoOver() ? waysPast(draft.why) : NO_WAYS
  const over: GoesOver | null = ways.length
    ? { ways, pick: how => void pick(how), go: () => void go(), cancel: () => actions.draft(draftKey, { over: null, looking: null }) } : null
  return { draftKey, draft, box, send, submit, over }
}

/// The app's box (ov-2236): a message leaves it for the thread as it is sent, and what becomes of it is said there.
export interface Posting<Box> extends Compose<Box> {
  /// Send one that failed again; null while there is nobody to send to.
  again: ((id: string) => void) | null
  /// Take one that failed back into the box.
  takeBack(id: string): void
  /// Let go of one that may have arrived.
  remove(id: string): void
  /// Past the draft that kept one that failed out of the agent's box (ov-2235); null when the runner can't.
  past: PastDraft | null
}

export interface PastDraft {
  /// Read the draft for the one question to ask: 'clear' when nothing is in the way any more, null when it can't be read,
  /// which the message then says.
  look(id: string, how: Way): Promise<Asked | 'clear' | null>
  /// The answer to it is yes.
  go(id: string, over: Asked): void
}

const EMPTY: Partial<Draft> = Object.freeze({ text: '', pasted: [], files: [], dropped: undefined, unsure: false, notAttached: null, notSent: false })

/// `to` is where the messages go (select/outgoing.ts). `deliver` and `terminal` are as `useCompose`'s.
export function usePosting<Box>(draftKey: string, to: string, deliver: ((text: string, files: readonly Attachment[], unheard: () => void, waiting: (on: boolean) => void, over?: Over) => Promise<string | null>) | null, terminal?: string | null): Posting<Box> {
  const { actions, store } = useGlacier()
  const box = useRef<Box>(null)
  const select = useMemo(() => draftOf(draftKey), [draftKey])
  const draft = useSelector(select)
  const go = deliver && ((message: Outgoing, unheard: () => void, waiting: (on: boolean) => void) => deliver(message.text, message.files ?? [], unheard, waiting))
  const post = (text: string, files: readonly Attachment[], after?: Partial<Draft>): void => {
    if (go && (text.trim() || files.length)) actions.post(draftKey, { text, ...(files.length ? { files } : {}) }, to, go, after)
  }
  const past: PastDraft | null = deliver && terminal && actions.canGoOver() ? {
    look: async (id, how) => {
      const found = await readDraft(actions, terminal, how)
      if (!found) return 'clear'
      if (!('why' in found)) return found
      actions.refusedAgain(draftKey, id, found.why)
      return null
    },
    // The message is on its way through both, so it is one thing on show; only its own sending can leave it unsure.
    go: (id, { how, words }) => actions.postAgain(draftKey, id, to, async ({ text, files = [] }, unheard, waiting) => {
      if (how === 'aside' || words === null) return deliver(text, files, unheard, waiting, { expected: words })
      return await deliver(words, [], () => {}, waiting, { expected: words }) ?? deliver(text, files, unheard, waiting)
    }),
  } : null
  return {
    // What a draft in the agent's box keeps out is said, and got past, at the message itself.
    draftKey, draft, box, past, over: null,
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
