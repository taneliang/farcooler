/// The measurements the budget check takes inside the page (ov-1754), the
/// same for today's client (budget-today.ts) and Glacier's
/// (budget-glacier.tsx). Each harness says how to show its Board and
/// thread, which selector is a row, and how to make the runner change
/// tickets; this file times it.
///
/// "Painted" is the frame after the change: a task queued from the next
/// requestAnimationFrame, as measure.mjs has it, so it counts script,
/// style, layout and paint.

export interface Fixture {
  now: number
  groups: unknown[]
  tickets: unknown[]
  rows: unknown[]
  /// Today's inputs: the board's `task.list` JSON and the rows as the
  /// runner pages them.
  board?: { tasks: Record<string, unknown>[] }
  agentRows?: { id: string; ord: number; rev: number; row: string }[]
}

interface Surface {
  show(): void
  hide(): void
  /// A row on screen, as a selector.
  firstRow: string
  /// The element that scrolls.
  scroller: string
  /// How many rows are in the DOM.
  rows(): number
}

export interface Harness {
  client: 'today' | 'glacier'
  variant?: string
  board: Surface & { lineCount(): number }
  /// `mountPane` puts the thread's pane on the page with its composer and no thread yet, where the client has one.
  thread: Surface & { loadAll(): Promise<number>; mountPane?(): void }
  edit(n: number): void
  append(): void
  bytes(): number
}

const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))

async function until(test: () => boolean, ms = 30_000): Promise<void> {
  const start = performance.now()
  while (!test()) {
    if (performance.now() - start > ms) throw new Error('timed out')
    await new Promise(resolve => requestAnimationFrame(resolve))
  }
}

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
  const round = (v: number) => Math.round(v * 10) / 10
  return { n: sorted.length, median: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1) ?? 0) }
}

export function budgetPage(harness: Harness): void {
  const longTasks: { start: number; duration: number }[] = []
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration })
  }).observe({ type: 'longtask', buffered: true })
  const longIn = (from: number, to: number) => longTasks.filter(t => t.start >= from && t.start <= to)

  const surface = (which: 'board' | 'thread'): Surface => harness[which]

  const api = {
    client: harness.client,
    ready: true,
    bytes: () => harness.bytes(),
    rows: (which: 'board' | 'thread') => surface(which).rows(),

    /// Put the orchestrator's pane on the page, to its painted frame: the composer's cost, which is not its thread's.
    async mountPane() {
      harness.thread.mountPane?.()
      await painted()
      return {}
    },

    /// Show a screen and time it to its first row painted.
    async firstRow(which: 'board' | 'thread') {
      const s = surface(which)
      const start = performance.now()
      s.show()
      await until(() => !!document.querySelector(s.firstRow))
      await painted()
      const end = performance.now()
      return { ms: Math.round(end - start), longTasks: longIn(start, end).map(t => Math.round(t.duration)) }
    },

    /// Switch away and back: the screen's data is still held.
    async switchBack(which: 'board' | 'thread') {
      const s = surface(which)
      s.hide()
      await painted()
      return await api.firstRow(which)
    },

    /// All the history paged in while the thread is at its bottom: nothing on screen changes, so no row should be drawn
    /// again (`drawn`, the rows added to the DOM meanwhile).
    async loadThread() {
      let drawn = 0
      const observer = new MutationObserver(records => { for (const record of records) drawn += record.addedNodes.length })
      const space = document.querySelector('#thread .v-space')
      if (space) observer.observe(space, { childList: true })
      const start = performance.now()
      const rows = await harness.thread.loadAll()
      await painted()
      const ms = Math.round(performance.now() - start)
      observer.disconnect()
      return { rows, ms, drawn }
    },

    /// Scroll the whole list, one view per frame, down and back up, as a
    /// person flicking through it: every frame's length and every long task.
    async sweep(which: 'board' | 'thread', maxFrames = 600) {
      const node = document.querySelector<HTMLElement>(surface(which).scroller)!
      const total = node.scrollHeight - node.clientHeight
      const step = Math.max(node.clientHeight, total / (maxFrames / 2))
      const frames: number[] = []
      const positions: number[] = []
      for (let y = 0; y <= total; y += step) positions.push(y)
      positions.push(total)
      for (let i = positions.length - 2; i >= 0; i--) positions.push(positions[i])
      node.scrollTop = positions[0]
      await painted()
      const start = performance.now()
      let last = start
      for (const y of positions) {
        node.scrollTop = y
        await new Promise(resolve => requestAnimationFrame(resolve))
        const now = performance.now()
        frames.push(now - last)
        last = now
      }
      await painted()
      const end = performance.now()
      const long = longIn(start, end)
      return {
        px: Math.round(total), frames: stats(frames.slice(1)), longTasks: long.length,
        // A frame past 25 ms missed a 60 Hz display's vsync at least once.
        droppedPct: Math.round((1000 * frames.slice(1).filter(f => f > 25).length) / Math.max(1, frames.length - 1)) / 10,
        longestTask: Math.round(Math.max(0, ...long.map(t => t.duration))), domRows: surface(which).rows(),
      }
    },

    /// The runner changes `n` tickets: the time to the frame that shows it,
    /// and how many DOM nodes it added, removed or changed.
    async edit(n: number) {
      const root = document.querySelector(surface('board').scroller) ?? document.body
      let mutations = 0
      // Nodes added or removed (with everything inside them), and texts and
      // attributes changed.
      const observer = new MutationObserver(records => {
        const size = (node: Node) => 1 + (node instanceof Element ? node.getElementsByTagName('*').length : 0)
        for (const record of records) {
          if (record.type !== 'childList') mutations++
          else for (const node of [...record.addedNodes, ...record.removedNodes]) mutations += size(node)
        }
      })
      observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
      const before = harness.bytes()
      const start = performance.now()
      harness.edit(n)
      // The work: from the runner's message to the DOM changed, watched
      // between tasks (a MessageChannel, which no timer clamp delays).
      const channel = new MessageChannel()
      const tick = () => new Promise(resolve => { channel.port1.onmessage = resolve; channel.port2.postMessage(0) })
      while (mutations === 0 && performance.now() - start < 10_000) await tick()
      const work = performance.now() - start
      await painted()
      const end = performance.now()
      observer.disconnect()
      const round = (v: number) => Math.round(v * 10) / 10
      return { workMs: round(work), ms: round(end - start), mutations, bytes: harness.bytes() - before, longTasks: longIn(start, end).map(t => Math.round(t.duration)) }
    },

    /// A new row at the bottom of the thread while it is at the bottom: does
    /// it stay there?
    async append() {
      const node = document.querySelector<HTMLElement>(surface('thread').scroller)!
      node.scrollTop = node.scrollHeight
      for (let i = 0; i < 4; i++) await painted()
      harness.append()
      for (let i = 0; i < 4; i++) await painted()
      const from = Math.round(node.scrollHeight - node.clientHeight - node.scrollTop)
      return { atBottom: from < 4, from }
    },

    /// A working minute, compressed: `n` single-ticket changes and `n` new
    /// thread rows, alternating, each to its painted frame. For comparing
    /// state models (--variant), not budgeted.
    async churn(n: number) {
      const start = performance.now()
      for (let i = 0; i < n; i++) {
        harness.edit(1)
        await painted()
        harness.append()
        await painted()
      }
      return { n, ms: Math.round(performance.now() - start) }
    },

    /// Idle for `ms` with everything open: the bytes the runner sent.
    async idle(ms: number) {
      const before = harness.bytes()
      await new Promise(resolve => setTimeout(resolve, ms))
      return { bytes: harness.bytes() - before, ms }
    },
  }
  ;(window as unknown as { __budget: typeof api }).__budget = api
}
