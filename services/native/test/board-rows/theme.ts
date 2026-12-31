/// The app's theme, for this page alone (metro.config.js): a Mac's look, or an iPhone's, by the page's title, over the
/// web's colors.

import { useTheme as web } from '../../src/shared/theme.web'
import type { Theme } from '../../src/shared/theme'
import { apple, mac } from '../../src/shared/theme-apple'

export { space } from '../../src/shared/tokens'

const made = new WeakMap<Theme, Theme>()
export const useTheme = (): Theme => {
  const under = web()
  if (!made.has(under)) made.set(under, { ...under, ...(document.title === 'mac' ? mac('monospace') : apple(true, 'monospace')) })
  return made.get(under)!
}
