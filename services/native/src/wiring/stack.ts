/// The navigator's screens, and what each is handed (ov-2136). A screen's own file in screens/ beside this registers it,
/// and takes what it needs from the parts in `Wired`; each part is what its own file's hook gives. So a part that gives
/// something more, and a screen that draws it, meet nobody in App.tsx.

import type { NewKey } from '../notices/shown'
import { createColumnsNavigator } from './columns'
import type { Loaded } from './loaded'
import type { useBoardTab } from './screens/board'
import type { useNeedsClock } from './screens/needs'
import type { useConnection } from './connection'
import type { useFrame } from './frame'
import type { useOpening } from './opening'
import type { usePages } from './pages'
import type { usePlace } from './place'
import type { useQuestion } from './question'
import type { useRunnerInUse } from './runner-in-use'
import type { useTapped } from './notices'

export type Screens = {
  Home: undefined
  Needs: undefined
  Board: undefined
  Landings: undefined
  Plan: undefined
  /// The ticket by its id, the tab showing, and the agent it is about, by its terminal.
  Ticket: { id: string; tab?: string; agent?: string }
  /// A question, and a landing, by its id: beside its list, or over it once an iPhone Duo is folded (ov-2216). A phone
  /// opens each in its list.
  Need: { id: string }
  Landing: { id: string }
  /// This device's update (screens/Updates.tsx). A test build's has its checks too, and a link that opens it.
  Device: { run?: string }
  /// A test build's own (test-setup/): a normal build has none of them.
  Core: { run?: string }
  Lock: { run?: string }
  RowsList: { run?: string }
  RowsNative: { run?: string }
  Runner: undefined
  Account: undefined
  /// A page's sheet, over it (screens/sheet.tsx): the page's own route, by its key.
  Sheet: { page: string }
}
export const Stack = createColumnsNavigator<Screens>()

/// What the app has once the core has answered.
export interface Started {
  loaded: Loaded
  runner: ReturnType<typeof useRunnerInUse>
  tap: ReturnType<typeof useTapped>
}

export interface Wired extends Started {
  /// The launch address in use (runner/choice.ts), now that the app knows how it was opened.
  address: string | null
  connection: ReturnType<typeof useConnection>
  /// The new key a tapped notification is about (screens/Devices.tsx).
  newKey: NewKey | null
  onKeySeen: () => void
  pages: ReturnType<typeof usePages>
  clock: ReturnType<typeof useNeedsClock>
  workspace: string
  frame: ReturnType<typeof useFrame>
  place: ReturnType<typeof usePlace>
  boardTab: ReturnType<typeof useBoardTab>
  question: ReturnType<typeof useQuestion>
  opening: ReturnType<typeof useOpening>
}
