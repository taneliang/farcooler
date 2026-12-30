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
/// - **A reply is its question's.** An item's id is its ticket's, so the next
///   question there has it too. A reply is kept with its question's `since`, and
///   goes once another question has the id, or, restored, once Needs you is read
///   and has none.
/// - **A write reads first**, and changes only what changed here: a phone that
///   couldn't be read, being locked, keeps what it has.
///
/// Only type imports and the store's empty draft: the Node tests load this file
/// as it is.

import { NO_DRAFT, type Draft, type Store } from '@farcooler/glacier-core/store/store'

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
}

interface Reply {
  text: string
  /// The `since` of the question it was written to.
  since?: number
  unsure?: true
}

interface Runner { drafts: Record<string, Words>; replies: Record<string, Reply> }

interface All { account: string | null; runners: Record<string, Runner> }

/// The most replies held for a runner: one to an item answered elsewhere has no box left to empty it.
export const MOST_REPLIES = 30

/// Typing is written this long after its first unwritten change.
export const WAIT = 500

const namesOf = (draft: Draft): string[] => [...(draft.dropped ?? []), ...(draft.files ?? []).map(file => file.name)]

function wordsOf(draft: Draft): Words | null {
  const files = namesOf(draft)
  if (!draft.text && !files.length) return null
  return {
    text: draft.text,
    ...(draft.pasted.length ? { pasted: draft.pasted } : {}),
    ...(files.length ? { files } : {}),
    // Files can go with no words (compose.ts), so a name is as much a message as they are.
    ...((draft.sending && !draft.aside) || draft.unsure ? { unsure: true as const } : {}),
  }
}

function draftFrom({ text, pasted, files, unsure }: Words): Draft {
  return {
    ...NO_DRAFT,
    text,
    pasted: (pasted ?? []).filter(r => r.start >= 0 && r.start < r.end && r.end <= text.length),
    ...(files?.length ? { dropped: files } : {}),
    ...(unsure ? { unsure: true } : {}),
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
    /// The question each reply was written to, by its `since`; and those restored that no read has placed yet.
    const about = new Map<string, number | undefined>()
    const unplaced = new Set<string>()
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
        const back = Object.entries(was.replies ?? {}).filter(([id]) => now.replies[id] === undefined)
        for (const [id, each] of back) {
          about.set(id, each.since)
          unplaced.add(id)
        }
        store.ui({
          drafts: { ...words, ...now.drafts },
          replies: { ...Object.fromEntries(back.map(([id, each]) => [id, each.text])), ...now.replies },
          replyMarks: { ...Object.fromEntries(back.filter(([, each]) => each.unsure).map(([id]) => [id, 'unsure' as const])), ...now.replyMarks },
        })
        held = store.read().ui
      } catch {
        // Locked: `flush` tries again.
      }
    }

    /// Drop each reply whose question is another now, or is gone.
    const place = (): void => {
      const { ui, server, topics } = store.read()
      for (const id of about.keys()) if (ui.replies[id] === undefined) { about.delete(id); unplaced.delete(id) }
      const gone: string[] = []
      for (const id of Object.keys(ui.replies)) {
        const need = server.need.byId.get(id)
        if (!need) {
          if (!about.has(id)) about.set(id, undefined)
          if (unplaced.has(id) && topics.needs?.status === 'live') gone.push(id)
          continue
        }
        unplaced.delete(id)
        const since = about.get(id)
        if (since === undefined) about.set(id, need.since)
        else if (since !== need.since) gone.push(id)
      }
      if (!gone.length) return
      for (const id of gone) { about.delete(id); unplaced.delete(id) }
      const without = <T,>(all: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(all).filter(([id]) => !gone.includes(id)))
      store.ui({ replies: without(ui.replies), replyMarks: without(ui.replyMarks) })
    }

    const write = (): void => {
      cancel?.()
      cancel = null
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
        if (a.text === b.text && a.pasted === b.pasted && a.sending === b.sending && a.unsure === b.unsure && a.files === b.files && a.dropped === b.dropped && a.aside === b.aside) continue
        drafts.add(id)
        now ||= a.sending !== b.sending || (!b.text && !!a.text)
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
