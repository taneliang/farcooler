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
  /// Words on a fill of `warn`, the same in light and dark.
  onWarn: ColorValue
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
  /// A group of rows (group.ts): the least a row is tall, the corner between two, the space between them, and whether a
  /// line parts them. iOS's rows are one inset card; Material's are cards of their own, close together.
  list: { row: number; corner: number; gap: number; line: boolean; /** Over and under a row's words, where it isn't the usual. */ pad?: number; /** A row of a table, on one line or on two small ones (ov-2357). */ table: number }
  /// The window's one primary button: iOS's tinted one, Material's filled one.
  primary: { fill: ColorValue; words: ColorValue }
  /// A question's answer: the system's button of the usual size, no smaller than a finger's touch.
  answer: { height: number; radius: number; type: Type }
  /// The message row. iOS's field has Send in it, and + beside it; Material's has + in it, and Send beside it. `tail` is the
  /// corner of a person's words by the screen's side: iOS's is as round as the rest.
  message: { sendInside: boolean; send: number; tail: number }
  /// What Android spreads from a finger; null where a pressed thing changes its fill.
  ripple: ColorValue | null
  /// The least a finger is given, and how far a page's content is from its sides.
  touch: number
  edge: number
}

const none = ''
const plain: Type = { fontSize: 0, lineHeight: 0 }
const web: Theme = {
  bgPanel: none, bgRaised: none, bgCard: none, fill: none, button: none, segment: none, bgSelected: none, bgPressed: none, border: none, borderStrong: none, controlEdge: none,
  text: none, textMuted: none, textFaint: none, placeholder: none, danger: none, dangerText: none,
  accent: none, accentPressed: none, accentText: none, accentSoft: none, onAccent: none, warn: none, onWarn: none, ok: none, okText: none, diffAdd: none, diffDel: none, scrim: none,
  type: { title: plain, bar: plain, heading: plain, body: plain, detail: plain, meta: plain, group: plain, small: plain, button: plain, mono: plain, monoSmall: plain },
  radius: { control: 0, group: 0, sheet: 0, field: 0, box: 0, bubble: 0, code: 0 },
  list: { row: 0, corner: 0, gap: 0, line: false, table: 0 }, primary: { fill: none, words: none }, answer: { height: 0, radius: 0, type: plain }, message: { sendInside: false, send: 0, tail: 0 }, ripple: null,
  touch: 0, edge: space['4'],
}
export const useTheme = (): Theme => web
