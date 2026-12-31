// Written by scripts/native-theme.mjs (services/web) from
// services/web/src/client/tokens.css. Don't edit: change tokens.css and run
// node scripts/native-theme.mjs in services/web. token-lint and the native workflow fail on a stale one.

/// What the app takes of the web's colors. The rest are the system's (theme.ios.ts, theme.android.ts).
export const light = {
  accent: '#0E7480',
  accentPressed: '#084E56',
  accentText: '#0B6A75',
  accentSoft: 'rgba(14, 116, 128, 0.16)',
  onAccent: '#FFFFFF',
  amber: '#C47D12',
  onWarn: '#000000',
  green: '#23895A',
  greenText: '#18703F',
  diffAdd: '#18703F',
  diffDel: '#B02F25',
}
export const dark: typeof light = {
  accent: '#3DB0B9',
  accentPressed: '#78D0D7',
  accentText: '#5AC2CA',
  accentSoft: 'rgba(61, 176, 185, 0.24)',
  onAccent: '#04282B',
  amber: '#E0A23F',
  onWarn: '#000000',
  green: '#3DBE7C',
  greenText: '#62D497',
  diffAdd: '#62D497',
  diffDel: '#F49286',
}

/// Spacing, on a 4 px grid, in density-independent pixels.
export const space = {
  '0': 2,
  '1': 4,
  '2': 8,
  '3': 12,
  '4': 16,
  '5': 20,
  '6': 24,
  '8': 32,
  '10': 40,
  '12': 48,
} as const
