/// What is wrong with a runner this browser is enrolled on (ov-861): one that
/// can't be reached, or waits to be connected, is a line of its own on Needs
/// you. Glacier reads the lists themselves (glacier-link.ts, ov-1755).

export interface RunnerNote {
  runner: string
  text: string
  /// What the button says, or none for a note nothing can be done about here.
  retry?: string
}

interface Member {
  id: string
  label: string
  /// Never reachable from here (an address-only runner): its tickets can't be read.
  never: boolean
  /// Why the runner can't be read right now, and what to offer.
  down: { text: string; retry?: string } | null
  connecting: boolean
}

export class Fleet {
  private readonly members = new Map<string, Member>()
  private dead = false

  constructor(private readonly show: (notes: RunnerNote[]) => void) {}

  /// A runner the page will connect to.
  add(id: string, label: string): void {
    this.members.set(id, { id, label, never: false, down: null, connecting: false })
  }

  /// Whether a ticket on this runner can be opened here.
  opens(id: string): boolean {
    return this.members.get(id)?.never === false
  }

  /// A runner this browser can't reach at all (an address-only one), listed
  /// as such. Nothing can be done about it here, so no button.
  addUnreachable(id: string, label: string, text: string): void {
    this.members.set(id, { id, label, never: true, down: { text }, connecting: false })
  }

  /// The runner is being connected to.
  connecting(id: string): void {
    this.change(id, true, null)
  }

  /// The runner is connected.
  up(id: string): void {
    this.change(id, false, null)
  }

  /// The runner can't be reached.
  unreachable(id: string, text: string, retry?: string): void {
    this.change(id, false, { text, retry })
  }

  stop(): void {
    this.dead = true
  }

  private change(id: string, connecting: boolean, down: Member['down']): void {
    const m = this.members.get(id)
    if (!m) return
    m.connecting = connecting
    m.down = down
    if (this.dead) return
    const notes: RunnerNote[] = []
    for (const m of this.members.values()) {
      if (m.down) notes.push({ runner: m.id, text: m.down.text, retry: m.down.retry })
      else if (m.connecting) notes.push({ runner: m.id, text: `Connecting to ${m.label}…` })
    }
    this.show(notes)
  }
}
