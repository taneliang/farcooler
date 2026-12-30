/// An unfinished message, kept past the app's end (ov-2209): the words in a
/// message box and in a Needs you reply, per runner, and in it per workspace,
/// ticket and item. drafts/native.ts puts this over the Keychain.
///
/// - **Words and names only.** Files waiting beside them are not kept: their
///   names are, so the box can say which to attach again.
/// - **Never sent twice by the app.** Nothing is sent on a restore. A message,
///   words or files, that was on its way when the app ended may have arrived, so
///   it comes back marked `unsure`, with no Retry, and the box says so. That mark
///   is written before the runner is asked (`sending` is written at once).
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

interface Runner { drafts: Record<string, Words>; replies: Record<string, string> }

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
    ...(draft.sending || draft.unsure ? { unsure: true as const } : {}),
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
        store.ui({ drafts: { ...words, ...now.drafts }, replies: { ...was.replies, ...now.replies } })
        held = store.read().ui
      } catch {
        // Locked: `flush` tries again.
      }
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
          if (ui.replies[id]) mine.replies[id] = ui.replies[id]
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
      const { ui } = store.read()
      if (ui.drafts === held.drafts && ui.replies === held.replies) return
      const was = held
      held = ui
      // A send starting or ending, and words taken away, can't wait.
      let now = false
      for (const id of Object.keys(ui.drafts)) {
        const a = was.drafts[id] ?? NO_DRAFT, b = ui.drafts[id]
        if (a.text === b.text && a.pasted === b.pasted && a.sending === b.sending && a.unsure === b.unsure && a.files === b.files && a.dropped === b.dropped) continue
        drafts.add(id)
        now ||= a.sending !== b.sending || (!b.text && !!a.text)
      }
      for (const id of new Set([...Object.keys(was.replies), ...Object.keys(ui.replies)])) {
        if (was.replies[id] === ui.replies[id]) continue
        replies.add(id)
        now ||= !ui.replies[id] && !!was.replies[id]
      }
      if (now) write()
      else if ((drafts.size || replies.size) && !cancel) cancel = after(write, WAIT)
    }

    restore()
    const unsubscribe = store.subscribe(changed)
    return {
      flush() { restore(); write() },
      stop() { write(); unsubscribe() },
    }
  }
}
