/// The navigator's screens, and what each is handed (ov-2136). A screen's own file in screens/ beside this registers it,
/// and takes what it needs from the parts in `Wired`; each part is what its own file's hook gives. So a part that gives
/// something more, and a screen that draws it, meet nobody in App.tsx.

import type { NewKey } from '../notices/shown'
import { createColumnsNavigator } from './columns'
import type { Loaded } from './loaded'
import type { useBoardTabs } from './screens/board'
import type { useNeedsClock } from './screens/needs'
import type { useConnection } from './connection'
import type { useFrame } from './frame'
import type { usePages } from './pages'
import type { usePlace } from './place'
import type { useRunnerInUse } from './runner-in-use'
import type { useTapped } from './notices'
import type { Spaces } from './spaces'

export type Screens = {
  Home: undefined
  Needs: undefined
  Board: undefined
  Landings: undefined
  Plan: undefined
  /// The ticket by its id, the tab showing, and the agent it is about, by its terminal; the question or the landing it was
  /// opened from, by its id. What each page is given is the model's to say (routes.ts).
  Ticket: { id: string; tab?: string; agent?: string; ask?: string; landing?: string }
  /// A question with no ticket, and a landing of several, by its id.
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
  /// The one on show, or under Workspaces the last that was.
  workspace: string
  /// Every workspace, as Workspaces lists them (ov-2246).
  spaces: Spaces
  frame: ReturnType<typeof useFrame>
  place: ReturnType<typeof usePlace>
  boardTabs: ReturnType<typeof useBoardTabs>
}
