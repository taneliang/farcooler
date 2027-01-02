/// The message box (ov-2236): the field that grows with its words, and its Send. The orchestrator's conversation, a ticket
/// and a reply on Needs you all have this one.
///
/// - A touch is answered by the box: iOS's glass grows and shimmers, Material's field ripples (ov-2254).
/// - iOS's is as Messages': a glass field with Send in it. Material's is Google Messages': a filled field with + in it, and
///   Send beside it.
/// - Its padding is round the text view and not in it, where it scrolled away with the words, so a box of one line and one
///   that scrolls have the same.
/// - The text view is as tall as its words at once, in a window that grows to it (`Growing`): the box, and the thread over
///   it, move there together, and the words never scroll on the way.
/// - Send comes with the first character. On iOS its room is there before it, so the words don't wrap anew.
/// - Typing draws the box alone. Its page is told once all the keys that wait are in (`useTyped`, ov-2322).
/// - The field's padding is the words' too (`WordsRoom`, ov-2385): a long press there brings the system's menu. What is pasted
///   that is a picture waits beside the message, or the box says that it takes none.
/// - The keyboard's Return is a new line, as in both. So it isn't drawn as Send, which it was. A Mac's Return sends, and
///   Shift-Return makes the line: there the key command takes Return alone (wiring/keys.tsx, ov-2262).

import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { Animated, Easing, LayoutAnimation, PixelRatio, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View, type StyleProp, type TextStyle } from 'react-native'

import { WordsRoom } from '../../modules/fc-device/words-room'
import { Icon } from '../icons/Icon'
import { boxPad, tallestBox } from '../pane'
import type { IconName } from '../shared/icons'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { NO_PICTURES } from '../shared/words'
import { useFieldTouch } from './field-touch'
import { PageRoom } from './follows'
import { Glass, GLASS, GlassGroup } from './glass'
import { useKeyboard } from './keyboard'
import { keysHere } from './keys-here'
import { useStill } from './motion'
import { Spinner } from './spinner'
import type { Take } from './taken'

const MOVE_MS = 200

/// What is laid out next moves there. Not with Reduce Motion on.
export const moveNext = (still: boolean): void => {
  if (!still) LayoutAnimation.configureNext({ duration: MOVE_MS, update: { type: 'easeInEaseOut' } })
}

/// What is in the box: `value`, or what was typed since and not told yet. `tell` tells it now, and says whether there was any.
///
/// The page draws itself and its conversation again for a change of `value`. Keys that come faster than that wait in a line,
/// each drawn in turn, and the box is as tall as the one being drawn: words that were long deleted. So each key draws the box,
/// and the page is told of the last of those that wait, in a turn of its own after them.
function useTyped(value: string, onChange: (value: string) => void): { text: string; type(next: string): void; tell(): boolean } {
  const waits = useRef<{ text: string; to(value: string): void; timer: ReturnType<typeof setTimeout> } | null>(null)
  const [, draw] = useState(0)
  const [tell] = useState(() => () => {
    const last = waits.current
    if (!last) return false
    clearTimeout(last.timer)
    waits.current = null
    last.to(last.text)
    return true
  })
  const type = (next: string): void => {
    // The timer of the first: one that began again with each key would wait for the last one typed.
    waits.current = { text: next, to: onChange, timer: waits.current?.timer ?? setTimeout(tell, 0) }
    draw(n => n + 1)
  }
  // A page that closes keeps what was typed in it.
  useEffect(() => () => { tell() }, [tell])
  return { text: waits.current?.text ?? value, type, tell }
}

/// How many times an iPhone's text view is to be measured again, for `text`. `typed` is the last that came from its keyboard.
///
/// React Native measures it by the words in its state, and puts the ones it is given there only after
/// (BaseTextInputShadowNode.h's `attributedStringBoxToMeasure` and `layout`, ov-2322). So a box that is emptied as it is sent
/// was measured with the words that went, and nothing measured it again. Any of its props that changes does, and the state has
/// the new words by then. What is typed is in the state first. But with keys waiting, what was drawn before is there again:
/// those are measured once more when the typing rests.
function useMeasured(text: string, typed: RefObject<string>): number {
  const [again, setAgain] = useState(0)
  const drawn = useRef(text)
  useLayoutEffect(() => {
    if (Platform.OS !== 'ios' || drawn.current === text) return
    drawn.current = text
    const measure = (): void => setAgain(n => n + 1)
    if (typed.current !== text) {
      typed.current = text
      return measure()
    }
    const timer = setTimeout(measure, RESTS_MS)
    return () => clearTimeout(timer)
  }, [text, typed])
  return again
}
const RESTS_MS = 100

export function MessageField({ value, onChange, label, sendLabel, onSend, onBlur, ready, disabled, busy, editable, before, instead, inCard, onFiles, box, testID }: {
  value: string
  onChange(value: string): void
  label: string
  sendLabel: string
  onSend(): void
  onBlur?(): void
  /// There is something to send: Send is there.
  ready: boolean
  /// It can't go now.
  disabled?: boolean
  busy?: boolean
  editable?: boolean
  /// The +.
  before?: ReactNode
  /// In Send's place (Stop, while the orchestrator works).
  instead?: ReactNode
  /// On a card, whose fill the field's would be lost in.
  inCard?: boolean
  /// Takes the files pasted here. None: this box has no way to send one, and says so.
  onFiles?: Take
  box: RefObject<ComponentRef<typeof TextInput> | null>
  testID: string
}): ReactNode {
  const theme = useTheme()
  const styles = stylesFor(theme)
  const still = useStill()
  const { height, fontScale } = useWindowDimensions()
  const { sendInside } = theme.message
  const { fontSize, lineHeight } = theme.type.body
  const pad = boxPad(theme.touch, lineHeight)
  const tallest = tallestBox(height - useKeyboard(), useContext(PageRoom), lineHeight * fontScale, pad)
  // Beside the field, Send takes room from it as it comes, which it does once the page has the words that bring it.
  const { text, type, tell } = useTyped(value, next => {
    if (!sendInside && !!next.trim() !== !!value.trim()) moveNext(still)
    onChange(next)
  })
  const [refused, setRefused] = useState(false)
  const typed = useRef(text)
  const measured = useMeasured(text, typed)
  const change = (next: string): void => {
    typed.current = next
    setRefused(false)
    type(next)
  }
  // What is sent is the page's. One that is only now told of the last key sends it once it is drawn with that.
  const sending = useRef(onSend)
  sending.current = onSend
  const go = (): void => { if (tell()) setTimeout(() => sending.current(), 0); else onSend() }
  const send = instead ?? (ready && (
    <Appears still={still}><RoundButton of="send" label={sendLabel} onPress={go} testID={`${testID}-send`} disabled={disabled} busy={busy} /></Appears>
  ))
  const { layer, touch } = useFieldTouch(theme.radius.box)
  // The keyboard's (ov-2262): ⌘J comes here, and on a Mac Return sends while this has the keys.
  const sends = useRef(() => {})
  sends.current = () => { if ((ready || !!text.trim()) && !disabled && !busy) go() }
  const keys = useMemo(() => ({ testID, send: () => sends.current(), focus: () => box.current?.focus(), blur: () => box.current?.blur() }), [testID, box])
  useEffect(() => {
    keysHere.boxes.set(testID, keys)
    return () => {
      if (keysHere.boxes.get(testID) === keys) keysHere.boxes.delete(testID)
      keysHere.blurred(keys)
    }
  }, [keys, testID])
  const inside = (
    <>
        {layer}
        {/* A card's fill is in the glass, so that it grows with it. */}
        {sendInside && GLASS && inCard && <View pointerEvents="none" style={styles.cardFill} />}
        {!sendInside && before}
        <Pressable accessible={false} focusable={false} onPress={() => box.current?.focus()} {...touch} style={[styles.words, { paddingVertical: pad }, !(before && !sendInside) && styles.alone]}>
          {/* Under the words, which have their own touches. */}
          {WordsRoom && editable !== false && <WordsRoom takes={!!onFiles} style={StyleSheet.absoluteFill}
            onFiles={({ nativeEvent: { files, unreadable } }) => { if (onFiles) void onFiles(files, unreadable); else setRefused(true) }} />}
          <Growing line={lineHeight} still={still}>{(onLayout, held) => (
            <TextInput ref={box} testID={`${testID}-box`} nativeID={Platform.OS === 'ios' ? `${testID}-box-${measured}` : undefined} value={text} onChangeText={change} onLayout={onLayout} onFocus={() => keysHere.focused(keys)} onBlur={() => { keysHere.blurred(keys); tell(); onBlur?.() }} {...touch}
              style={[styles.text, WEB, WEB && { lineHeight }, { fontSize, maxHeight: tallest }, held]}
              placeholder={label} placeholderTextColor={theme.placeholder} accessibilityLabel={label} editable={editable} multiline submitBehavior="newline" />
          )}</Growing>
        </Pressable>
        {sendInside && <View style={styles.slot}>{send}</View>}
    </>
  )
  // On iOS the + and the field are two pieces of glass side by side, in one group.
  const row = sendInside ? (
    <GlassGroup spacing={space['1']} style={styles.row}>
      {before}
      <Glass style={[styles.field, inCard && !GLASS && styles.inCard]} testID={`${testID}-field`}>{inside}</Glass>
    </GlassGroup>
  ) : (
    <View style={styles.row}>
      <View style={[styles.field, inCard && styles.inCard]} testID={`${testID}-field`}>{inside}</View>
      {send}
    </View>
  )
  return <>{refused && <Text style={styles.refused} accessibilityRole="alert">{NO_PICTURES}</Text>}{row}</>
}

/// A browser's text view grows with its words by this, in the app's web export (the pictures). A phone's does by itself,
/// where nothing round it has a height (`Growing`).
const WEB = (Platform.OS === 'web' ? { fieldSizing: 'content', outlineStyle: 'none', display: 'block' } : null) as object | null

/// A window on the text view, which moves to its height.
///
/// Once the window has a height, the text view is out of its flow (ov-2313). In it, Yoga measures the text view in at most
/// the window's height (`computeFlexBasisForChild`), and React Native cuts a text view to what it is measured in
/// (`measureContent`'s `clamp`): one line, as the window was made, whatever was typed. A browser has no such rule.
///
/// It is at a whole pixel there. At half of one Yoga may round its height up, which moves it, and rounds it down again.
function Growing({ line, still, children }: { line: number; still: boolean; children(onLayout: (event: { nativeEvent: { layout: { height: number } } }) => void, held: StyleProp<TextStyle>): ReactNode }): ReactNode {
  const [tall, setTall] = useState<number | null>(null)
  const was = useRef<number | null>(null)
  return (
    // What of it is round the words is the room's under it.
    <View pointerEvents="box-none" style={[gone.window, { height: tall === null ? undefined : Math.max(tall, line), minHeight: line }]}>
      {children(({ nativeEvent: { layout: { height } } }) => {
        if (!height || height === was.current) return
        if (was.current !== null) moveNext(still)
        was.current = height
        setTall(height)
        // Shorter than a line of the design's, one line is in the middle.
      }, tall !== null && [gone.held, { top: PixelRatio.roundToNearestPixel(Math.max(0, line - tall) / 2) }])}
    </View>
  )
}
const gone = StyleSheet.create({
  window: { overflow: 'hidden', justifyContent: 'center' },
  held: { position: 'absolute', left: 0, width: '100%' },
})

/// Send as it comes: Messages' grows from its middle, and so does Material's.
function Appears({ still, children }: { still: boolean; children: ReactNode }): ReactNode {
  const [at] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (still) at.setValue(1)
    else Animated.timing(at, { toValue: 1, duration: MOVE_MS, easing: Easing.bezier(0.05, 0.7, 0.1, 1), useNativeDriver: Platform.OS !== 'web' }).start()
  }, [at, still])
  return <Animated.View style={{ opacity: at, transform: [{ scale: at.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] }) }] }}>{children}</Animated.View>
}

/// Send, and Stop in its place: a filled circle. Under way it has a spinner. In a field the circle is smaller than the
/// finger's touch it takes: the pressed square is a whole touch itself, since iOS gives no `hitSlop` past a view that clips.
export function RoundButton({ of, label, testID, disabled = false, busy = false, stop = false, onPress }: {
  of: IconName; label: string; testID?: string; disabled?: boolean; busy?: boolean; stop?: boolean; onPress(): void
}): ReactNode {
  const theme = useTheme()
  const styles = stylesFor(theme)
  const quiet = disabled && !busy
  const color = quiet ? theme.textFaint : stop ? theme.bgPanel : theme.onAccent
  return (
    <View style={styles.round}>
      {/* Under the pressed square, so Android's ripple is drawn over it. */}
      <View style={[styles.roundFace, { backgroundColor: quiet ? theme.fill : stop ? theme.text : theme.accent }]} />
      <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={label} aria-busy={busy} testID={testID}
        android_ripple={theme.ripple ? { color: theme.ripple } : undefined}
        style={({ pressed }) => [styles.roundPress, pressed && !theme.ripple && styles.dim]}>
        {busy ? <Spinner small color={color} /> : <Icon of={of} like={styles.roundMark} color={color} maxFontSizeMultiplier={1.3} />}
      </Pressable>
    </View>
  )
}

/// The box a + is in on iOS: a circle of glass beside the field. Material's is a mark in the field.
export function Beside({ children }: { children: ReactNode }): ReactNode {
  const theme = useTheme()
  const { sendInside } = theme.message
  return sendInside ? <Glass style={stylesFor(theme).circle}>{children}</Glass> : <View>{children}</View>
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => {
  // The glass is the fill, and it grows under a finger: nothing round it clips.
  const glass = t.message.sendInside && GLASS
  const fill = !t.message.sendInside ? t.fill : glass ? 'transparent' : t.bgCard
  const clip = glass ? 'visible' : 'hidden'
  return StyleSheet.create({
    refused: { ...t.type.detail, color: t.dangerText, marginBottom: space['2'] },
    row: { flexDirection: 'row', alignItems: 'flex-end', gap: space['2'] },
    field: { flex: 1, minWidth: 0, minHeight: t.touch, flexDirection: 'row', alignItems: 'flex-end', borderRadius: t.radius.box, borderCurve: 'continuous', overflow: clip, backgroundColor: fill },
    inCard: { backgroundColor: t.fill },
    cardFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: t.radius.box, borderCurve: 'continuous', backgroundColor: t.fill },
    words: { flex: 1, minWidth: 0, minHeight: t.touch, justifyContent: 'center' },
    // With nothing in the field before it.
    alone: { paddingLeft: space['4'] },
    text: { flexShrink: 0, padding: 0, paddingVertical: 0, paddingRight: t.message.sendInside ? 0 : space['4'], color: t.text, textAlignVertical: 'center' },
    slot: { width: t.touch, height: t.touch },
    circle: { width: t.touch, height: t.touch, borderRadius: t.touch / 2, overflow: clip, backgroundColor: fill },
    round: { width: t.touch, height: t.touch, borderRadius: t.touch / 2, overflow: 'hidden' },
    roundFace: { position: 'absolute', top: (t.touch - t.message.send) / 2, left: (t.touch - t.message.send) / 2, width: t.message.send, height: t.message.send, borderRadius: t.message.send / 2 },
    roundPress: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    roundMark: { fontSize: 18, fontWeight: '600' },
    dim: { opacity: 0.7 },
  })
}
