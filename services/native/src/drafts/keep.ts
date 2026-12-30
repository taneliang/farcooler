/// An unfinished message, kept past the app's end (ov-2209): the words in a
/// message box and in a Needs you reply, per runner, and in it per workspace,
/// ticket and item. drafts/native.ts puts this over the Keychain.
///
/// - **Words and names only.** Files waiting beside them are not kept: their
///   names are, so the box can say which to attach again.
/// - **Never sent twice by the app.** Nothing is sent on a restore. A message,
///   words, files or reply, that was on its way when the app ended may have
///   arrived, so it comes back marked `unsure`, with no Retry, and the box says
///   so. That mark is written before the runner is asked.
/// - **Nor is a message that left its box** (ov-2236). One on its way when the app ended is in the thread again, as one that
///   may have arrived; one that failed, as it was. One the runner took isn't kept: the thread has it.
/// - **A reply is its question's.** An item's id is its ticket's, so the next
///   question there has it too. A reply is kept with its question's `since`, and
///   goes once another question has the id. An id missing from Needs you says
///   nothing: the runner lists one item a ticket, so an ask or a block hides its
///   question until it is answered. Nor does a list that isn't live, as the
///   one the app opens with (kept/lists.ts), which can be older than the reply.
/// - **A write reads first**, and changes only what changed here: a phone that
///   couldn't be read, being locked, keeps what it has.
///
/// Only type imports and the store's empty draft: the Node tests load this file
/// as it is.

import { NO_DRAFT, type Draft, type Outgoing, type Store } from '@farcooler/glacier-core/store/store'

/// Where it is kept. Either call may throw while the phone is locked.
export interface Kept {
  get(): string | null
  set(value: string): void
}

interface Words {
  text: string
  pasted?: Draft['pasted']
  /// The names of the files that waited.
  files?: readonly string[]
  /// The words or files were on their way, or once were and nothing said whether they arrived.
  unsure?: true
  out?: readonly Sent[]
}

/// A message in the thread that the runner didn't say it took.
interface Sent extends Pick<Outgoing, 'id' | 'text' | 'to' | 'after' | 'known' | 'waits' | 'why'> {
  files?: readonly string[]
  unsure?: true
}

interface Reply {
  text: string
  /// The `since` of the question it was written to.
  since?: number
  unsure?: true
}

interface Runner { drafts: Record<string, Words>; replies: Record<string, Reply> }

interface All { account: string | null; runners: Record<string, Runner> }

/// The most replies held for a runner: one to a question answered elsewhere stays until its ticket asks again, if it does.
export const MOST_REPLIES = 30

/// Typing is written this long after its first unwritten change.
export const WAIT = 500

const namesOf = (draft: Draft): string[] => [...(draft.dropped ?? []), ...(draft.files ?? []).map(file => file.name)]

function wordsOf(draft: Draft): Words | null {
  const files = namesOf(draft)
  const out = (draft.out ?? []).filter(each => each.state !== 'sent').map(({ id, text, to, after, known, waits, why, state, unsure, files = [], dropped = [] }): Sent => {
    const names = [...dropped, ...files.map(file => file.name)]
    return { id, text, to, after, ...(known?.length ? { known } : {}), ...(waits?.length ? { waits } : {}), ...(why ? { why } : {}), ...(names.length ? { files: names } : {}), ...(state === 'sending' || unsure ? { unsure: true } : {}) }
  })
  if (!draft.text && !files.length && !out.length) return null
  return {
    ...(out.length ? { out } : {}),
    text: draft.text,
    ...(draft.pasted.length ? { pasted: draft.pasted } : {}),
    ...(files.length ? { files } : {}),
    // Files can go with no words (compose.ts), so a name is as much a message as they are.
    ...((draft.sending && !draft.aside) || draft.unsure ? { unsure: true as const } : {}),
  }
}

const outFrom = (out: readonly Sent[] = []): Outgoing[] =>
  out.map(({ files, ...each }) => ({ ...each, state: 'failed', ...(files?.length ? { dropped: files } : {}) }))

function draftFrom({ text, pasted, files, unsure, out }: Words): Draft {
  return {
    ...NO_DRAFT,
    text,
    pasted: (pasted ?? []).filter(r => r.start >= 0 && r.start < r.end && r.end <= text.length),
    ...(files?.length ? { dropped: files } : {}),
    ...(unsure ? { unsure: true } : {}),
    ...(out?.length ? { out: outFrom(out) } : {}),
  }
}

export class Drafts {
  /// Sign Out moves this on, and a keeper from before writes nothing more.
  private generation = 0

  constructor(private readonly kept: Kept) {}

  private read(): All {
    const raw = this.kept.get()
    try {
      const all = JSON.parse(raw || 'null') as All | null
      if (all && typeof all.runners === 'object') return all
    } catch {
      // Not ours: nothing was kept.
    }
    return { account: null, runners: {} }
  }

  /// `account` is signed in: what another left, its sign-in ended without a sign-out, goes.
  claim(account: string): void {
    try {
      const all = this.read()
      if (all.account === account) return
      if (all.account !== null) this.generation++
      this.kept.set(JSON.stringify({ account, runners: all.account === null ? all.runners : {} } satisfies All))
    } catch {
      // Locked: the next launch claims.
    }
  }

  /// Signing out.
  forget(): void {
    this.generation++
    this.kept.set('')
  }

  /// Put what was kept for `runner` into `store`, and keep what changes there.
  /// `flush` writes what is waiting now (the app is leaving the front), and
  /// tries the restore again if the phone couldn't be read.
  keep(runner: string, store: Store, after: (run: () => void, ms: number) => () => void): { flush(): void; stop(): void } {
    const born = this.generation
    const drafts = new Set<string>(), replies = new Set<string>()
    let restored = false
    /// The question each reply was written to, by its `since`.
    const about = new Map<string, number | undefined>()
    let cancel: (() => void) | null = null
    let held = store.read().ui

    const restore = (): void => {
      if (restored || born !== this.generation) return
      try {
        const was = this.read().runners[runner]
        restored = true
        if (!was) return
        const now = store.read().ui
        // What is in a box already was typed since, and stays.
        const words = Object.fromEntries(Object.entries(was.drafts ?? {}).filter(([id]) => !now.drafts[id]).map(([id, each]) => [id, draftFrom(each)]))
        // Its messages in the thread are, too, before the ones sent since.
        const both = Object.fromEntries(Object.entries(now.drafts).map(([id, each]) => {
          const out = outFrom(was.drafts?.[id]?.out).filter(({ id }) => !each.out?.some(other => other.id === id))
          return [id, out.length ? { ...each, out: [...out, ...(each.out ?? [])] } : each]
        }))
        const back = Object.entries(was.replies ?? {}).filter(([id]) => now.replies[id] === undefined)
        for (const [id, each] of back) about.set(id, each.since)
        store.ui({
          drafts: { ...words, ...both },
          replies: { ...Object.fromEntries(back.map(([id, each]) => [id, each.text])), ...now.replies },
          replyMarks: { ...Object.fromEntries(back.filter(([, each]) => each.unsure).map(([id]) => [id, 'unsure' as const])), ...now.replyMarks },
        })
        held = store.read().ui
      } catch {
        // Locked: `flush` tries again.
      }
    }

    /// Drop each reply whose ticket asks another question now.
    const place = (): void => {
      const { ui, server, topics } = store.read()
      const live = topics.needs?.status === 'live'
      for (const id of about.keys()) if (ui.replies[id] === undefined) about.delete(id)
      const gone: string[] = []
      for (const id of Object.keys(ui.replies)) {
        const need = server.need.byId.get(id)
        const since = about.get(id)
        if (since === undefined) about.set(id, need?.since)
        else if (live && need && since !== need.since) gone.push(id)
      }
      if (!gone.length) return
      for (const id of gone) about.delete(id)
      const without = <T,>(all: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(all).filter(([id]) => !gone.includes(id)))
      store.ui({ replies: without(ui.replies), replyMarks: without(ui.replyMarks) })
    }

    const write = (): void => {
      cancel?.()
      cancel = null
      // A phone that was locked as this began has what would be written over.
      restore()
      if (born !== this.generation || (!drafts.size && !replies.size)) return
      const { ui } = store.read()
      try {
        const all = this.read()
        const mine = all.runners[runner] ?? { drafts: {}, replies: {} }
        for (const id of drafts) {
          const words = ui.drafts[id] && wordsOf(ui.drafts[id])
          if (words) mine.drafts[id] = words
          else delete mine.drafts[id]
        }
        for (const id of replies) {
          // Deleted first, so the latest written is last, and the oldest is what a full list loses.
          delete mine.replies[id]
          const text = ui.replies[id], since = about.get(id)
          if (text) mine.replies[id] = { text, ...(since === undefined ? {} : { since }), ...(ui.replyMarks[id] ? { unsure: true as const } : {}) }
        }
        for (const id of Object.keys(mine.replies).slice(0, -MOST_REPLIES)) delete mine.replies[id]
        all.runners[runner] = mine
        this.kept.set(JSON.stringify(all))
        drafts.clear()
        replies.clear()
      } catch {
        // Locked: what changed waits for the next write.
      }
    }

    const changed = (): void => {
      place()
      const { ui } = store.read()
      if (ui.drafts === held.drafts && ui.replies === held.replies && ui.replyMarks === held.replyMarks) return
      const was = held
      held = ui
      // A send starting or ending, and words taken away, can't wait.
      let now = false
      for (const id of Object.keys(ui.drafts)) {
        const a = was.drafts[id] ?? NO_DRAFT, b = ui.drafts[id]
        if (a.text === b.text && a.pasted === b.pasted && a.sending === b.sending && a.unsure === b.unsure && a.files === b.files && a.dropped === b.dropped && a.aside === b.aside && a.out === b.out) continue
        drafts.add(id)
        now ||= a.sending !== b.sending || a.out !== b.out || (!b.text && !!a.text)
      }
      for (const id of new Set([...Object.keys(was.replies), ...Object.keys(ui.replies)])) {
        const marked = was.replyMarks[id] !== ui.replyMarks[id]
        if (was.replies[id] === ui.replies[id] && !marked) continue
        replies.add(id)
        // As a send: the mark can't wait, nor can words taken away.
        now ||= marked || (!ui.replies[id] && !!was.replies[id])
      }
      if (now) write()
      else if ((drafts.size || replies.size) && !cancel) cancel = after(write, WAIT)
    }

    restore()
    const unsubscribe = store.subscribe(changed)
    // Needs you may be read already.
    changed()
    return {
      flush() { restore(); write() },
      stop() { write(); unsubscribe() },
    }
  }
}
