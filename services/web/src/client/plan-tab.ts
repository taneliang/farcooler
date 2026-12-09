/// The plan tab's glue (ov-775, ov-875): a board over the connected runner,
/// drawn into the page and read again when the runner says it moved (ov-1764). app.ts calls
/// this and nothing else of the plan.

import { type CardRef, type Plan, PLAN_FALLBACK_MS, PlanBoard, type PlanBoardView } from './plan'
import type { CountKind, NeedsItem } from './plan-column'
import { type PlanPresenter, type PlanViewModel, presentPlan } from './plan-present'
import { renderPlan } from './plan-view'
import type { WebRunner } from 'fc-web'
import { eventFeed } from './runner-events'

export interface PlanTab {
  /// The tab came to the front (true) or went behind (false).
  show(front: boolean): void
  /// Another workspace's plan.
  choose(workspace: string | null): void
  /// Needs You in this workspace, for the column's own list.
  setNeeds(items: NeedsItem[]): void
  /// The plan as last read with its view, and a footer count's size, for
  /// that count's list.
  listing(kind: CountKind): { plan: Plan; view: PlanViewModel; count: number } | null
  stop(): void
}

/// What the column's rows do in this page.
export interface PlanActions {
  /// A card's detail.
  openCard(card: CardRef): void
  /// Leave `text` in the orchestrator's input, unsent, and report whether it was delivered.
  quote(text: string): boolean | Promise<boolean>
  /// Open an agent's chat; false when it has none.
  openAgent(agent: { id: string; name: string; terminal?: string | null }): boolean | Promise<boolean>
  openList(kind: CountKind): void
  openOrder(workspace: string, label: string): void
}

/// Events in a burst, folded into one read.
const EVENT_FOLD_MS = 250

/// `current` is the connection as it is now, or null when there is none.
export function startPlanTab(
  root: HTMLElement,
  runner: string,
  current: () => WebRunner | null,
  workspace: string | null,
  actions: PlanActions,
  /// The view model's presenter (wasm's `planView`).
  present: PlanPresenter,
  afterDraw?: (raw: unknown) => void,
): PlanTab {
  const live = (): WebRunner => {
    const r = current()
    if (!r) throw new Error('closed')
    return r
  }
  let drawn = ''
  let items: NeedsItem[] = []
  let last: PlanBoardView | null = null
  const board: PlanBoard = new PlanBoard({
    runner,
    workspace,
    workspaces: () => live().workspaces(),
    plan: (workspace, since) => live().plan(workspace, since),
    setNext: (theme, next) => live().setThemeNext(theme, next),
    keep: ruling => live().keepRuling(ruling),
    keepAll: workspace => live().keepAllRulings(workspace),
    show: view => {
      last = view
      const label = current()?.boardOrderLabel()
      const workspace = view.workspace
      drawn = renderPlan(
        root,
        view,
        Date.now(),
        {
          detail: actions.openCard,
          quote: actions.quote,
          openAgent: actions.openAgent,
          openList: actions.openList,
          order: workspace && label ? { label, open: () => actions.openOrder(workspace, label) } : undefined,
          edit: id => board.edit(id),
          type: draft => board.type(draft),
          save: () => void board.save(),
          cancel: () => board.cancel(),
          keep: id => void board.keep(id),
          keepAll: () => void board.keepAll(),
          retry: () => void board.refresh(),
        },
        drawn,
        items,
        present,
      )
      afterDraw?.(view.raw)
    },
  })
  let timer = 0
  let hush = 0
  let heard: WebRunner | null = null
  let unlisten: (() => void) | null = null
  /// The board is read again on the runner's word that it moved: its plan
  /// (`plan_changed`), or a task on it (`task_changed`: a move bumps the
  /// revision without a plan write). Events in a burst are one read.
  const hear = (json: string) => {
    let event: { kind?: string; workspace?: string | null; fromWorkspace?: string | null }
    try {
      event = JSON.parse(json)
    } catch {
      return
    }
    const mine = board.workspaceId()
    const ofMine = !event.workspace || !mine || event.workspace === mine || event.fromWorkspace === mine
    const news =
      event.kind === 'lost' || event.kind === 'events_missed' ||
      ((event.kind === 'plan_changed' || event.kind === 'task_changed') && ofMine)
    if (!news || hush) return
    hush = window.setTimeout(() => {
      hush = 0
      board.changed()
    }, EVENT_FOLD_MS)
  }
  /// Listen on the connection as it is now: a reconnect makes a new one.
  const listen = () => {
    const runner = current()
    if (!runner || runner === heard) return
    heard = runner
    unlisten = eventFeed(runner).listen(hear)
  }
  const stopListening = () => {
    clearTimeout(hush)
    hush = 0
    unlisten?.()
    unlisten = null
    heard = null
  }
  return {
    show(front) {
      clearInterval(timer)
      if (!front) {
        stopListening()
        return
      }
      listen()
      void board.refresh()
      // Only a fallback, and it asks what changed, not for the plan.
      timer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') return
        listen()
        void board.refresh()
      }, PLAN_FALLBACK_MS)
    },
    choose(id) {
      board.choose(id)
    },
    setNeeds(next) {
      if (JSON.stringify(next) === JSON.stringify(items)) return
      items = next
      if (last && !last.editing) board.redraw()
    },
    listing(kind) {
      if (!last?.plan) return null
      const view = presentPlan(present, last.raw, { needsYou: items.length })
      return view ? { plan: last.plan, view, count: view.column.footer.find(c => c.kind === kind)?.count ?? 0 } : null
    },
    stop() {
      clearInterval(timer)
      stopListening()
      board.stop()
    },
  }
}
