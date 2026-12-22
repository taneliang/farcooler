/// What the page has to tell a person that isn't on screen (ov-1751 §5: "One
/// toast at a time"): a newer version, the notifications offer, a sealed copy
/// the relay turned down, a runner's connection or health. Each has its own id,
/// so saying it again replaces it and `clear` takes it away. The page's one set
/// is the shell's (`shell.notices`), drawn as toasts (shell/shell.tsx
/// `NoticeToasts`).

import type { Notice } from './ui'

export class Notices {
  private held: ReadonlyMap<string, Notice> = new Map()
  private readonly listeners = new Set<() => void>()

  readonly read = (): ReadonlyMap<string, Notice> => this.held

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /// Say `notice` as `id`. The same words and choices say nothing again.
  say(id: string, notice: Notice): void {
    const before = this.held.get(id)
    if (before && sameWords(before, notice)) return
    this.held = new Map(this.held).set(id, notice)
    this.tell()
  }

  clear(id: string): void {
    if (!this.held.has(id)) return
    const next = new Map(this.held)
    next.delete(id)
    this.held = next
    this.tell()
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

/// Says a notice about something read again and again (a poll) once: dismissed,
/// it stays away until the words change. Null, once all is well, takes it away,
/// and the same words are then news again.
export function saidOnce(notices: Notices, id: string): (notice: Notice | null) => void {
  let said: Notice | null = null
  return notice => {
    if (notice && said && sameWords(said, notice)) return
    said = notice
    if (notice) notices.say(id, notice)
    else notices.clear(id)
  }
}

const sameWords = (a: Notice, b: Notice): boolean =>
  a.title === b.title && a.kind === b.kind && a.action?.label === b.action?.label && a.second?.label === b.second?.label
