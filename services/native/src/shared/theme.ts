/// The look of the shared screens in the app (ov-1962, ov-2089): each system's
/// own neutrals, type, corners and edge, with our accent, amber, green, diffs
/// and spacing (tokens.ts, written from the web's tokens.css).
///
///   theme.ios.ts       UIKit's colors and text styles
///   theme.android.ts   Material 3's: the wallpaper's palette, and its type scale
///   theme.web.ts       the app's web export, for screenshots with no phone
///   theme.ts           this one, the web client's
///
/// The web client draws these screens by its own stylesheets (look.ts), so
/// here every value is the token itself or nothing: tokens.css keeps the web.

import type { ColorValue } from 'react-native'

import type { Neutral } from './system-colors'
import { space } from './tokens'

export { space } from './tokens'

/// A text style: a part of a `StyleSheet` entry, with the size, the line and the weight.
export interface Type { fontSize: number; lineHeight: number; fontWeight?: '400' | '500' | '600' | '700'; fontFamily?: string }

export interface Theme extends Record<Neutral, ColorValue> {
  accent: ColorValue
  accentPressed: ColorValue
  /// The accent as words, and as a chosen thing's soft fill.
  accentText: ColorValue
  accentSoft: ColorValue
  onAccent: ColorValue
  /// Asks, and is done; `okText` is the second as a mark among words.
  warn: ColorValue
  ok: ColorValue
  okText: ColorValue
  diffAdd: ColorValue
  diffDel: ColorValue
  scrim: ColorValue
  type: {
    /// A page's own title; the words in a header bar; a section's or card's.
    title: Type
    bar: Type
    heading: Type
    /// What is read and a row's title; the words beside or under it; a time, an id, a count.
    body: Type
    detail: Type
    meta: Type
    /// The head over a group of rows, a tab's name, and a button's.
    group: Type
    small: Type
    button: Type
    mono: Type
    monoSmall: Type
  }
  radius: {
    /// A button, whose ends are round; a card or group; a sheet or dialog.
    control: number
    group: number
    sheet: number
    /// A text field, the message box, a person's words, and code.
    field: number
    box: number
    bubble: number
    code: number
  }
  /// The least a finger is given, and how far a page's content is from its sides.
  touch: number
  edge: number
}

const none = ''
const plain: Type = { fontSize: 0, lineHeight: 0 }
const web: Theme = {
  bgPanel: none, bgRaised: none, bgCard: none, fill: none, segment: none, bgSelected: none, bgPressed: none, border: none, borderStrong: none, controlEdge: none,
  text: none, textMuted: none, textFaint: none, placeholder: none, danger: none, dangerText: none,
  accent: none, accentPressed: none, accentText: none, accentSoft: none, onAccent: none, warn: none, ok: none, okText: none, diffAdd: none, diffDel: none, scrim: none,
  type: { title: plain, bar: plain, heading: plain, body: plain, detail: plain, meta: plain, group: plain, small: plain, button: plain, mono: plain, monoSmall: plain },
  radius: { control: 0, group: 0, sheet: 0, field: 0, box: 0, bubble: 0, code: 0 },
  touch: 0, edge: space['4'],
}
export const useTheme = (): Theme => web
