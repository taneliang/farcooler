/// The one button in a page (ov-2092, ov-2093): on the web the design system's (`ui-button`, components.css), natively the
/// platform's own, as wide as its words or, as an `answer`, half or all of its card. The box round a native one clips Android's ripple
/// to its shape.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'

import { inPairs } from './group'
import { look, type Web } from './look'
import { Text } from './text'
import { space, useTheme, type Theme } from './theme'
import { WEB } from './web'

/// Two answers to a line, or each on its own.
export type AnswerSize = 'half' | 'whole'

export interface ActionProps {
  label: string
  /// Its name to a screen reader where the words alone don't say enough, and what pressing it does.
  name?: string
  hint?: string
  variant: 'primary' | 'secondary' | 'ghost'
  destructive?: boolean
  disabled?: boolean
  answer?: AnswerSize
  link?: boolean
  onPress(): void
  /// Its name to a test.
  id?: string
  /// The app's: a mark before its words.
  mark?: ReactNode
  /// The app's: a spinner drawn over the words, which keep their room, while it is being done.
  busy?: ReactNode
  /// The app's: how far the person's text size grows its words, where its place is fixed.
  grows?: number
  /// The web's: the key that presses it, and its `data-` attributes.
  shortcut?: string
  data?: Web['data']
}

/// A tooltip, which react-native-web has no prop for: set on the element itself.
export const tip = (text: string | undefined) => (node: unknown): void => {
  if (WEB && node) (node as HTMLElement).title = text ?? ''
}

const useNativeScale = (): number => useWindowDimensions().fontScale
/// The person's text size; the web's page is the browser's to size.
const useScale = WEB ? (): number => 1 : useNativeScale
/// How a question's answers are laid out, by what they say.
export const useAnswerSize = (labels: readonly string[]): AnswerSize => inPairs(labels, useScale()) ? 'half' : 'whole'

/// Whether the last of `count` answers has a line to itself. One with no fill then ends its card with only its own room under it.
export const lastAlone = (count: number, size: AnswerSize): boolean => size === 'whole' || count % 2 === 1

export function Action(props: ActionProps): ReactNode {
  const s = stylesFor(useTheme())
  const { variant, answer, busy } = props
  if (WEB) {
    // role="button" makes react-native-web draw a <button>, and on one it turns
    // aria-disabled into the native disabled attribute too: dimmed by
    // components.css's :disabled, and no Tab stop, as ui/Button's was (needs-part checks it).
    return (
      <View ref={tip(props.shortcut)} {...look(undefined, {
        c: 'ui-button', role: 'button', onClick: props.onPress, 'aria-keyshortcuts': props.shortcut, 'aria-disabled': props.disabled || undefined,
        data: { ui: 'button', variant, destructive: props.destructive || undefined, ...props.data },
      })}>
        <Text {...look(undefined, { c: 'ui-button-label' })}>{props.label}</Text>
      </View>
    )
  }
  const off = !!props.disabled || !!busy
  return (
    <View style={[answer ? s.answer : s.button, answer && s[answer], s[variant], props.disabled && !busy && s.disabled]}>
      <Pressable testID={props.id} onPress={props.onPress} disabled={off} android_ripple={variant === 'primary' ? s.primaryRipple : s.ripple}
        accessibilityRole={props.link ? 'link' : 'button'} accessibilityLabel={props.name ?? (busy ? props.label : undefined)} accessibilityHint={props.hint} aria-disabled={off} aria-busy={!!busy}
        style={({ pressed }: { pressed: boolean }) => [s.press, answer && s.answerPress, pressed && s.pressed]}>
        {props.mark}
        <Text maxFontSizeMultiplier={props.grows} style={[answer ? s.answerText : s.text, variant === 'primary' && s.primaryText, variant === 'ghost' && s.ghostText, props.destructive && s.destructiveText, !!busy && s.unseen]}>{props.label}</Text>
        {busy && <View style={s.over}>{busy}</View>}
      </Pressable>
    </View>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => ({
  ripple: t.ripple ? { color: t.ripple } : undefined,
  primaryRipple: t.ripple ? { color: t.accentPressed } : undefined,
  ...StyleSheet.create({
    // Its words take another line before it is wider than its place.
    button: { maxWidth: '100%', borderRadius: t.radius.control, overflow: 'hidden' },
    press: { flexGrow: 1, flexDirection: 'row', gap: space['2'], minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: space['2'], alignItems: 'center', justifyContent: 'center' },
    answer: { flexGrow: 1, borderRadius: t.answer.radius, overflow: 'hidden' },
    answerPress: { minHeight: t.answer.height },
    // Two to a line, and one left over has the line. So has each, where half of it is too narrow for a short answer's words.
    // A width, not a flexBasis: React Native's layout works out a percentage basis once and keeps it, so the answers
    // of a Mac's window made narrower, or of a folded iPhone Duo, stayed as wide as they were first (ov-2288).
    half: { width: '45%', minWidth: 132 },
    whole: { width: '100%' },
    pressed: t.ripple ? {} : { opacity: 0.7 },
    disabled: { opacity: 0.4 },
    primary: { backgroundColor: t.primary.fill },
    secondary: { backgroundColor: t.button },
    ghost: { backgroundColor: 'transparent' },
    text: { ...t.type.button, flexShrink: 1, color: t.text },
    answerText: { ...t.answer.type, flexShrink: 1, color: t.text, textAlign: 'center' },
    ghostText: { color: t.accentText },
    primaryText: { color: t.primary.words },
    destructiveText: { color: t.dangerText },
    unseen: { opacity: 0 },
    over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  }),
})
