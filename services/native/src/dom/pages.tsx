/// The app's one DOM component, locked (ov-2046). The only file that imports it.

import GlacierCore from './GlacierCore'
import { lockedPage } from './locked-page'

export const CorePage = lockedPage(GlacierCore)
