/// A row under a Mac's pointer (ov-2263): shaded on hover, with a right-click menu. A row draws `Hand` inside what is pressed, and the Mac app says what it is (mac/hands.tsx). Elsewhere,
/// the web included, nothing is drawn.

import { createContext, useContext, type ComponentType, type ReactNode } from 'react'

export interface Handled {
  /// Its title, to copy. A row whose words are no title has none.
  title?: string
  /// What the menu calls pressing it, where that isn't "Open". Empty: it isn't offered.
  opens?: string
  /// A ticket's id, when the row has one: its pages can be opened from the menu.
  ticket?: string
  /// Its key, as `ov-12`.
  key?: string
  /// The terminal of the agent the row is about.
  agent?: string
}
export interface HandProps { what: Handled; open?(): void }

export const Hands = createContext<ComponentType<HandProps> | null>(null)

export function Hand(props: HandProps): ReactNode {
  const Of = useContext(Hands)
  return Of && <Of {...props} />
}
