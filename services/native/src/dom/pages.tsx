/// The app's DOM components, locked (ov-2046). The only file that imports one.

import GlacierBoard from './GlacierBoard'
import GlacierCore from './GlacierCore'
import { lockedPage } from './locked-page'

export const BoardPage = lockedPage(GlacierBoard)
export const CorePage = lockedPage(GlacierCore)
