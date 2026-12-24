/// Landings' kit in the app (ov-2073): what Android and iOS draw their own way
/// for the shared screen (shared/Landings.tsx). The list is a FlatList of rows
/// as tall as what they hold; a row's ⋯ menu and a repair's question are sheets
/// over the page. A touch drives it, so the list has no keyboard row: the row
/// named by `activeKey` is only brought into view.

import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewProps } from 'react-native'

import type { LandingLine } from '@farcooler/glacier-core/select/landings'
import { Icon } from '../icons/Icon'
import type { LandingsKit, LandingsListProps } from '../shared/Landings'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { useNearEnd } from './board-kit'
import { useCovered } from './header'
import { inView, offsetFor, type Place } from './list-window'
import { Glyph, Loading } from './needs-kit'
import { useOnShow } from './on-show'
import { useClear } from './room'

/// How many times a jump is tried: each try draws the rows around where it landed, and one not drawn before is found there.
const TRIES = 5

function List(props: LandingsListProps): ReactNode {
  const { lines, row, activeKey } = props
  const list = useRef<FlatList<LandingLine>>(null)
  const total = useRef(0)
  const near = useNearEnd(useCallback(() => total.current, []), lines, props.onNearEnd, props.nextPage)
  // Under iOS's header the list's own `scrollToIndex` and its viewable rows are wrong: neither knows the header is
  // there. So each row says where it is as it is laid out, and the sums are list-window.ts's.
  const [places] = useState(() => new Map<string, Place>())
  const covered = useRef(0)
  covered.current = useCovered()
  // Null until it scrolls: at rest, which is `-covered`.
  const top = useRef<number | null>(null)
  const height = useRef(0)
  // The row opened from the orchestrator's thread, or before leaving the page, is brought into view; one in view already stays put.
  const wanted = useRef<LandingLine | null>(null)
  const tries = useRef(0)
  const later = useRef<ReturnType<typeof setTimeout>>(undefined)
  const all = useRef(lines)
  all.current = lines
  const bring = useCallback((): void => {
    clearTimeout(later.current)
    later.current = undefined
    // Called again as the first of these is known.
    if (wanted.current === null || !height.current || !total.current || !places.size) return
    const index = all.current.indexOf(wanted.current)
    const view = { top: top.current ?? -covered.current, height: height.current, covered: covered.current, total: total.current }
    const at = places.get(wanted.current)
    if (index < 0 || (at && inView(at, view)) || tries.current++ >= TRIES) { wanted.current = null; return }
    // One not drawn yet is about where rows of the usual height put it, and the next try finds it there.
    const usual = [...places.values()].reduce((sum, place) => sum + place.height, 0) / places.size
    list.current?.scrollToOffset({ offset: offsetFor(at ?? { y: index * usual, height: usual }, view), animated: false })
    later.current = setTimeout(bring, 50)
  }, [places])
  const known = useCallback((): void => { if (wanted.current !== null) later.current ??= setTimeout(bring, 0) }, [bring])
  const shown = lines.length > 0
  useEffect(() => {
    wanted.current = lines.find(line => line === activeKey) ?? null
    tries.current = 0
    bring()
    return () => { clearTimeout(later.current); later.current = undefined }
    // Not when the rows move: that would take the page from where it is being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, shown])
  // The list's own box round each row, whose place is within all the rows.
  const [Cell] = useState(() => function Cell({ item, cellKey: _key, index: _index, onLayout, ...rest }: ViewProps & { item: LandingLine; cellKey: string; index: number }): ReactNode {
    return <View {...rest} onLayout={event => {
      const { y, height } = event.nativeEvent.layout
      places.set(item, { y, height })
      if (places.size === 1) known()
      onLayout?.(event)
    }} />
  })
  const renderItem = useCallback(({ index }: { index: number }) => <>{row(index, false)}</>, [row])
  // iOS takes a place above the first row, where the list rests under the header, only with scrollToOverflowEnabled;
  // it then takes one past the last too, which offsetFor never gives.
  return (
    <FlatList ref={list} testID="landings-list" style={fixed.list} data={lines} keyExtractor={line => line} renderItem={renderItem} CellRendererComponent={Cell}
      contentInsetAdjustmentBehavior="automatic" scrollToOverflowEnabled
      initialNumToRender={20} windowSize={7} scrollEventThrottle={100} accessibilityLabel={props.label}
      onContentSizeChange={(_, tall) => { total.current = tall; known(); near.look() }}
      onLayout={(event: LayoutChangeEvent) => { height.current = event.nativeEvent.layout.height; known(); near.onLayout(event) }}
      onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => { top.current = event.nativeEvent.contentOffset.y; near.onScroll(event) }} />
  )
}

function Button({ label, retry, hint, busy, onPress }: ComponentProps<LandingsKit['Button']>): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  return (
    <Pressable onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityHint={hint} aria-busy={busy}
      style={({ pressed }) => [styles.button, !retry && { backgroundColor: t.fill }, pressed && { backgroundColor: t.bgPressed }]}>
      {/* The words keep their room while the spinner stands for them. */}
      <Text style={[styles.buttonText, { color: t.text }, busy && styles.unseen]}>{label}</Text>
      {busy && <ActivityIndicator size="small" style={styles.over} />}
    </Pressable>
  )
}

/// A box over the page: pressing outside it, or Android's Back, closes it. It stands clear of the keyboard.
export function Sheet({ open, onClose, onGone, children }: { open: boolean; onClose(): void; onGone?(): void; children: ReactNode }): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  const clear = useClear(24)
  const shows = useOnShow()
  return (
    <Modal visible={open && shows} transparent animationType="fade" onRequestClose={onClose} onDismiss={onGone} statusBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[styles.around, clear]}>
        <Pressable onPress={onClose} accessible={false} style={[styles.over, { backgroundColor: t.scrim }]} />
        <ScrollView style={[styles.sheet, { backgroundColor: t.bgRaised }]} contentContainerStyle={styles.inside} keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  )
}

function Menu({ label, entries, onOpenChange, onSelect }: ComponentProps<LandingsKit['Menu']>): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  const [open, setOpen] = useState(false)
  // iOS shows no second sheet while the first is leaving, so there the choice waits until it has.
  const chosen = useRef<string | null>(null)
  const change = (to: boolean): void => { setOpen(to); onOpenChange(to) }
  const gone = (): void => {
    const id = chosen.current
    chosen.current = null
    if (id !== null) { onSelect(id); onOpenChange(false) }
  }
  const choose = (id: string): void => {
    chosen.current = id
    setOpen(false)
    if (Platform.OS !== 'ios') gone()
  }
  return (
    <>
      <Pressable onPress={() => change(true)} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.more, pressed && { backgroundColor: t.bgPressed }]}>
        <Icon of="ellipsis" like={styles.dots} color={t.textMuted} maxFontSizeMultiplier={1.3} />
      </Pressable>
      <Sheet open={open} onClose={() => change(false)} onGone={gone}>
        {entries.map(entry => entry.separator ? <View key={entry.id} style={[styles.rule, { backgroundColor: t.border }]} /> : (
          <Pressable key={entry.id} onPress={() => choose(entry.id)} disabled={entry.disabled || entry.loading} accessibilityRole="menuitem" aria-busy={entry.loading}
            style={({ pressed }) => [styles.entry, pressed && { backgroundColor: t.bgPressed }]}>
            {entry.loading && <ActivityIndicator size="small" />}
            <Text style={[styles.entryText, { color: entry.danger ? t.dangerText : entry.disabled || entry.loading ? t.textMuted : t.text }]}>{entry.label}</Text>
          </Pressable>
        ))}
      </Sheet>
    </>
  )
}

function Question(props: ComponentProps<LandingsKit['Question']>): ReactNode {
  const { title, landing, field, disabled, destructive } = props
  const t = useTheme()
  const styles = stylesFor(t)
  return (
    <Sheet open onClose={props.onClose}>
      <Text style={[styles.title, { color: t.text }]} accessibilityRole="header">{title}</Text>
      <Text style={[styles.text, { color: t.text }]}><Text style={{ color: t.textMuted }}>{landing.key}</Text> {landing.title}</Text>
      <Text style={[styles.text, { color: t.textMuted }]}>{props.text}</Text>
      {field !== null && (
        <>
          <Text style={[styles.text, { color: t.textMuted }]}>{field}</Text>
          <TextInput multiline value={props.value} onChangeText={props.onChange} accessibilityLabel={field}
            style={[styles.field, { color: t.text, borderColor: t.controlEdge, backgroundColor: t.fill }]} />
        </>
      )}
      <View style={styles.answers}>
        <Pressable onPress={props.onClose} accessibilityRole="button" style={({ pressed }) => [styles.button, { backgroundColor: pressed ? t.bgPressed : t.fill }]}>
          <Text style={[styles.buttonText, { color: t.text }]}>{props.keep}</Text>
        </Pressable>
        {/* One that ends something isn't the filled button a hand goes to. */}
        <Pressable onPress={props.onSubmit} disabled={disabled} accessibilityRole="button"
          style={({ pressed }) => [styles.button, { backgroundColor: destructive ? t.fill : t.accent, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
          <Text style={[styles.buttonText, { color: destructive ? t.dangerText : t.onAccent }]}>{title}</Text>
        </Pressable>
      </View>
    </Sheet>
  )
}

export const landingsKit: LandingsKit = {
  List, Glyph, Button, Menu, Question,
  // Over the list, as the empty note is.
  Loading: ({ label }) => <View style={[fixed.over, fixed.front]}><Loading label={label} /></View>,
}

const fixed = StyleSheet.create({
  list: { flex: 1 },
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  front: { zIndex: 1 },
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  over: fixed.over,
  button: { minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: space['2'], borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  buttonText: t.type.button,
  unseen: { opacity: 0 },
  more: { width: t.touch, minHeight: t.touch, borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  dots: { fontSize: 17 },
  around: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  sheet: { width: '100%', maxWidth: 420, flexGrow: 0, borderRadius: t.radius.sheet },
  inside: { padding: space['5'], gap: space['3'] },
  entry: { minHeight: 48, paddingHorizontal: space['3'], borderRadius: t.radius.control, flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  entryText: { ...t.type.body, flexShrink: 1 },
  rule: { height: StyleSheet.hairlineWidth },
  title: t.type.title,
  text: t.type.detail,
  field: { minHeight: 88, borderWidth: StyleSheet.hairlineWidth, borderRadius: t.radius.field, padding: space['3'], fontSize: t.type.body.fontSize, textAlignVertical: 'top' },
  answers: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space['2'], paddingTop: space['1'] },
})
