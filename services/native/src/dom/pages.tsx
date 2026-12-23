/// The app's one DOM component, locked (ov-2046). The only file that imports it.

import GlacierChanges from './GlacierChanges'
import GlacierCore from './GlacierCore'
import GlacierTerminal from './GlacierTerminal'
import { lockedPage } from './locked-page'

export const CorePage = lockedPage(GlacierCore)
export const ChangesPage = lockedPage(GlacierChanges)
export const TerminalPage = lockedPage(GlacierTerminal)
