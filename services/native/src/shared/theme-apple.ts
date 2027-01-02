/// Apple's type, corners and edge: the app's on a phone and a Mac (theme.ios.ts), and the
/// web export's stand-in for the phone's (theme.web.ts). No React Native here.

import type { Theme } from './theme'
import { space } from './tokens'

type Look = Pick<Theme, 'type' | 'radius' | 'list' | 'answer' | 'message' | 'ripple' | 'touch' | 'edge'>

/// San Francisco's text styles at the default setting. text.ios.tsx grows each by its own curve, found by its size.
/// `glass` is iOS 26 and later: Liquid Glass came with rounder groups and round-ended buttons.
export const apple = (glass: boolean, mono: string): Look => ({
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
  list: { row: glass ? 52 : 44, corner: 0, gap: 0, line: true, table: 44 },
  // A capsule from iOS 26.
  answer: { height: 44, radius: glass ? 22 : 12, type: { fontSize: 17, lineHeight: 22, fontWeight: '600' } },
  message: { sendInside: true, send: 36, tail: 18 },
  ripple: null,
  touch: 44,
  edge: space['4'],
})

/// The Mac's, in its own idiom (ov-2280), where a point is the Mac's: macOS's text styles (body 13), and what a pointer
/// presses in place of a finger. The iPad's idiom drew its 17 at 77%, which is the same 13. A Mac has no Dynamic Type.
export const mac = (mono: string): Look => ({
  type: {
    title: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
    bar: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
    heading: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
    body: { fontSize: 13, lineHeight: 16 },
    detail: { fontSize: 12, lineHeight: 15 },
    meta: { fontSize: 11, lineHeight: 14 },
    group: { fontSize: 11, lineHeight: 14, fontWeight: '600' },
    small: { fontSize: 10, lineHeight: 13 },
    button: { fontSize: 13, lineHeight: 16, fontWeight: '500' },
    mono: { fontSize: 12, lineHeight: 15, fontFamily: mono },
    monoSmall: { fontSize: 11, lineHeight: 14, fontFamily: mono },
  },
  radius: { control: 16, group: 12, sheet: 24, field: 8, box: 16, bubble: 14, code: 8 },
  list: { row: 28, corner: 0, gap: 0, line: true, pad: space['1'], table: 24 },
  answer: { height: 32, radius: 16, type: { fontSize: 13, lineHeight: 16, fontWeight: '600' } },
  message: { sendInside: true, send: 28, tail: 14 },
  ripple: null,
  touch: 32,
  edge: space['4'],
})
