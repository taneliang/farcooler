/// The Plan's Reorder (ov-1758; the dialog is ov-875's): the board's Backlog
/// and To Do in a native dialog, where a ticket is dragged to its place. A
/// ticket in it opens its page. Every value is the runner's, set through
/// `textContent`.

import { planFailure } from './copy'

interface OrderRow { task: string; key: string; title: string }
interface BoardOrder {
  sections: { title: string; rows: OrderRow[]; draggable: boolean }[]
  dragTitle: string
  failure: string
}

export class PlanList {
  private stopOrder?: () => void

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly $: (id: string) => HTMLElement,
    private readonly openCard: (card: OrderRow) => void,
  ) {
    $('plan-list-close').addEventListener('click', () => dialog.close())
    dialog.addEventListener('close', () => {
      if (!dialog.open) this.stopOrder?.()
    })
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close()
    })
  }

  /// The board's order, to drag: `read` again every 15 s while it is open, and after each `move`.
  openOrder(label: string, runner: string, read: () => Promise<string | undefined>, move: (task: string, anchor: string, after: boolean) => Promise<void>): void {
    this.stopOrder?.()
    this.$('plan-list-title').textContent = label
    this.$('plan-list-body').replaceChildren()
    if (!this.dialog.open) this.dialog.showModal()
    let active = true
    let inFlight = false
    let dragging: OrderRow | undefined
    let drawn: string | undefined
    let timer = 0
    this.stopOrder = () => {
      active = false
      clearInterval(timer)
    }
    const note = this.$('plan-list-note')
    note.hidden = true
    const refresh = async () => {
      if (!active || !this.dialog.open || dragging || inFlight) return
      inFlight = true
      try {
        const raw = await read()
        if (!active || !this.dialog.open || dragging) return
        if (raw === undefined) throw new Error('unsupported')
        if (raw === drawn) return
        const view: BoardOrder = JSON.parse(raw)
        drawn = raw
        note.hidden = true
        this.$('plan-list-body').replaceChildren(...view.sections.map(section => {
          const group = document.createElement('section')
          const title = document.createElement('h3')
          title.textContent = section.title
          group.append(title)
          for (const row of section.rows) {
            const button = this.ticket(row)
            button.draggable = section.draggable
            if (section.draggable) {
              button.title = view.dragTitle
              button.ondragstart = event => {
                if (!event.dataTransfer || inFlight) { event.preventDefault(); return }
                dragging = row
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', row.key)
              }
              button.ondragend = () => { dragging = undefined }
              const acceptsDrop = () => dragging !== undefined && dragging !== row && section.rows.includes(dragging)
              button.ondragover = event => {
                if (!acceptsDrop()) return
                event.preventDefault()
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
              }
              button.ondrop = async event => {
                if (!dragging || !acceptsDrop() || inFlight) return
                event.preventDefault()
                const task = dragging.task
                dragging = undefined
                const bounds = button.getBoundingClientRect()
                inFlight = true
                try {
                  await move(task, row.task, event.clientY > bounds.top + bounds.height / 2)
                  if (active) note.hidden = true
                } catch {
                  if (active) {
                    note.textContent = view.failure
                    note.hidden = false
                  }
                } finally {
                  inFlight = false
                }
                await refresh()
              }
            }
            group.append(button)
          }
          return group
        }))
      } catch {
        if (active && drawn === undefined) {
          note.textContent = planFailure('closed', runner)
          note.hidden = false
        }
      } finally {
        inFlight = false
      }
    }
    timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 15000)
    void refresh()
  }

  private ticket(row: OrderRow): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'plan-ticket'
    const key = document.createElement('span')
    key.className = 'plan-key'
    key.textContent = row.key
    const title = document.createElement('span')
    title.className = 'plan-ticket-title'
    title.textContent = row.title
    button.append(key, title)
    button.onclick = () => {
      this.close()
      this.openCard(row)
    }
    return button
  }

  close(): void {
    this.stopOrder?.()
    if (this.dialog.open) this.dialog.close()
  }
}
