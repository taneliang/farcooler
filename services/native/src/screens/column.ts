/// Which of the app's two columns a page is in (ov-2216, wiring/columns.tsx). Null where a tab has one column: a phone,
/// a folded iPhone Duo, and a window wide enough to dock the orchestrator beside a whole page.

import { createContext } from 'react'

/// What is open beside a list: the page's name, and what it was opened with.
export interface Opened { readonly name: string; readonly params?: { readonly id?: string } }
/// Set round a tab's list while what is opened from it goes beside it. `opened` is null while that is the orchestrator.
export const BesideList = createContext<{ readonly opened: Opened | null } | null>(null)
/// The window's sides that a page's column reaches (header.tsx's InSides). Null where the page has the window.
export const ColumnSides = createContext<{ readonly left: boolean; readonly right: boolean } | null>(null)
