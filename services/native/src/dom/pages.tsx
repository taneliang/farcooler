/// The app's one DOM component, locked (ov-2046). The only file that imports it.

import GlacierChanges from './GlacierChanges'
import GlacierCore from './GlacierCore'
import GlacierTerminal from './GlacierTerminal'
import { lockedPage } from './locked-page'

export const CorePage = lockedPage(GlacierCore)
/// It sizes its own text by the phone's (changes-text.css), so Android's web view mustn't grow it a second time.
export const ChangesPage = lockedPage(GlacierChanges, { textZoom: 100 })
export const TerminalPage = lockedPage(GlacierTerminal)
