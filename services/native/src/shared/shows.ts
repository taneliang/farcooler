/// Whether what this is drawn in shows: the work under the chat, and the chat out of sight under the window, are both kept
/// (wiring/shell.tsx), and iOS and Android don't tell a list in either that it is hidden, by its size or otherwise
/// (screens/kept-list.tsx, ov-2168).

import { createContext } from 'react'

export const PaneShows = createContext(true)
