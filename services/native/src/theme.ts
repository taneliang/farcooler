/// Glacier's tokens (services/web/src/client/tokens.css) that the native
/// screens draw with, light and dark. Copied by hand for the spike; the
/// migration plan's first ticket generates this from tokens.css.

import { useColorScheme } from 'react-native'

const light = {
  bgApp: '#EDEFF2', bgPanel: '#FFFFFF', bgCard: '#F4F5F7', bgSelected: 'rgba(16,24,36,0.07)',
  border: '#E5E7EB', borderStrong: '#D3D7DC', text: '#15181C', textMuted: '#545B65', textFaint: '#5A616B',
  accent: '#0E7480', accentPressed: '#084E56', accentText: '#0B6A75', onAccent: '#FFFFFF', danger: '#C93A2F', dangerText: '#B02F25',
  ask: '#B26A00',
}
const dark: typeof light = {
  bgApp: '#0E1012', bgPanel: '#16181B', bgCard: '#1D2024', bgSelected: 'rgba(230,236,245,0.08)',
  border: '#24272B', borderStrong: '#30343A', text: '#E5E7EA', textMuted: '#A2A8B0', textFaint: '#8F959E',
  accent: '#3DB0B9', accentPressed: '#78D0D7', accentText: '#5AC2CA', onAccent: '#0E1012', danger: '#EE7A6D', dangerText: '#EE7A6D',
  ask: '#F0B04A',
}

export type Theme = typeof light
export const useTheme = (): Theme => (useColorScheme() === 'dark' ? dark : light)
