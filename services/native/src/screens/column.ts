/// Which of the app's two columns a page is in (ov-2216, wiring/columns.tsx): a phone and a folded iPhone Duo have one.

import { createContext } from 'react'

/// Set round a tab's list while what is opened from it goes beside it.
export const BesideList = createContext(false)
/// The window's sides that a page's column reaches (header.tsx's InSides). Null where the page has the window.
export const ColumnSides = createContext<{ readonly left: boolean; readonly right: boolean } | null>(null)
