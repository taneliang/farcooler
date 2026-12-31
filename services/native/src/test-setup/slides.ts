/// What each move of the chat over the work was like (ov-2271, src/wiring/slide.tsx), for the walks: its frames, and how
/// many rows of the conversation were drawn again meanwhile. Native code counts the frames (modules/fc-device's Frames), and in a
/// browser this does. In a test build only (index.ts).

import type { FramesCounted } from '../../modules/fc-device'
import { ChatSlide } from '../../modules/fc-device/chat-slide'

export interface Slid extends FramesCounted {
  /// How many moves there were, this one with them.
  n: number
  by: 'tap' | 'drag'
  up: boolean
  /// Rows of the conversation drawn while it moved.
  drawn: number
}

let n = 0, drawn = 0, now: { by: Slid['by']; before: number } | null = null
const heard = new Set<(slid: Slid) => void>()
export const onSlid = (listener: (slid: Slid) => void): (() => void) => { heard.add(listener); return () => { heard.delete(listener) } }

export const slides = {
  /// A row of the conversation is drawn.
  drew(): void { drawn++ },
  /// It begins to move, or a finger's move goes on as its own.
  began(by: Slid['by']): void {
    if (now) return
    now = { by, before: drawn }
    if (!ChatSlide) browser.start()
  },
  /// It is where it was going, with its frames where native code moved it.
  ended(up: boolean, counted: Partial<FramesCounted>): void {
    if (!now) return
    const { by, before } = now, rows = drawn - before
    now = null
    const { frames = 0, missed = 0, longestMs = 0, hz = 0, busy } = ChatSlide ? counted : browser.stop()
    const slid = { n: ++n, by, up, drawn: rows, frames, missed, longestMs, hz, busy }
    heard.forEach(listener => listener(slid))
  },
}

/// A browser's, at 60 a second.
const PERIOD = 1000 / 60
const browser = {
  frame: 0, last: 0, frames: 0, missed: 0, longest: 0,
  start(): void {
    Object.assign(this, { last: performance.now(), frames: 0, missed: 0, longest: 0 })
    const tick = (at: number): void => {
      this.frame = requestAnimationFrame(tick)
      if (at <= this.last) return
      this.waited(at - this.last)
      this.frames++
      this.last = at
    }
    this.frame = requestAnimationFrame(tick)
  },
  stop(): FramesCounted {
    cancelAnimationFrame(this.frame)
    this.waited(performance.now() - this.last)
    return { frames: this.frames, missed: this.missed, longestMs: this.longest, hz: 60 }
  },
  waited(ms: number): void {
    this.longest = Math.max(this.longest, ms)
    this.missed += Math.max(0, Math.round(ms / PERIOD) - 1)
  },
}
