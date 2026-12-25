/// iOS's type, corners and edge: the app's on a phone (theme.ios.ts), and the
/// web export's stand-in for it (theme.web.ts). No React Native here.

import type { Theme } from './theme'
import { space } from './tokens'

/// San Francisco's text styles at the default setting. text.ios.tsx grows each by its own curve, found by its size.
/// `glass` is iOS 26 and later: Liquid Glass came with rounder groups and round-ended buttons.
export const apple = (glass: boolean, mono: string): Pick<Theme, 'type' | 'radius' | 'list' | 'answer' | 'message' | 'ripple' | 'touch' | 'edge'> => ({
  type: {
    title: { fontSize: 20, lineHeight: 25, fontWeight: '600' },
    bar: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
    heading: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
    body: { fontSize: 17, lineHeight: 22 },
    detail: { fontSize: 15, lineHeight: 20 },
    meta: { fontSize: 13, lineHeight: 18 },
    group: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
    small: { fontSize: 12, lineHeight: 16 },
    button: { fontSize: 17, lineHeight: 22, fontWeight: '500' },
    mono: { fontSize: 13, lineHeight: 18, fontFamily: mono },
    monoSmall: { fontSize: 12, lineHeight: 16, fontFamily: mono },
  },
  radius: { control: glass ? 22 : 12, group: glass ? 26 : 10, sheet: glass ? 34 : 14, field: 12, box: 22, bubble: 18, code: 10 },
  list: { row: glass ? 52 : 44, corner: 0, gap: 0, line: true },
  // UIKit's large button: a capsule from iOS 26.
  answer: { height: 50, radius: glass ? 25 : 12, type: { fontSize: 17, lineHeight: 22, fontWeight: '600' } },
  message: { sendInside: true, send: 36, tail: 18 },
  ripple: null,
  touch: 44,
  edge: space['4'],
})
