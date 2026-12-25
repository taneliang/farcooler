/// Landings' kit in the app (ov-2073): what Android and iOS draw their own way
/// for the shared screen (shared/Landings.tsx). The list is kept-list.tsx's, of rows
/// as tall as what they hold; a row's ⋯ is a menu, and a repair's question a
/// sheet or an alert, all the system's (ov-2109). A touch drives it, so the list has no keyboard row: the row
/// named by `activeKey` is only brought into view.

import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { LandingLine } from '@farcooler/glacier-core/select/landings'
import { Icon } from '../icons/Icon'
import type { LandingsKit, LandingsListProps } from '../shared/Landings'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Ask } from './ask'
import { useNearEnd } from './board-kit'
import { Form } from './form'
import { useCovered } from './header'
import { KeptList, type KeptListHandle } from './kept-list'
import { inView, offsetFor, type Place } from './list-window'
import { Menu as SystemMenu } from './menu'
import { Glyph, Loading } from './needs-kit'
import { Sheet } from './sheet'

/// How many times a jump is tried: each try draws the rows around where it landed, and one not drawn before is found there.
const TRIES = 5

function List(props: LandingsListProps): ReactNode {
  const { lines, row, activeKey } = props
  const list = useRef<KeptListHandle>(null)
  const total = useRef(0)
  const near = useNearEnd(useCallback(() => total.current, []), lines, props.onNearEnd, props.nextPage)
  // Under iOS's header the list's own `scrollToIndex` and its viewable rows are wrong: neither knows the header is
  // there. So each row says where it is as it is laid out, and the sums are list-window.ts's.
  const places = useRef(new Map<string, Place>()).current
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
    list.current?.goTo(offsetFor(at ?? { y: index * usual, height: usual }, view))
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
  return (
    <KeptList ref={list} testID="landings-list" style={fixed.list} lines={lines} row={useCallback((index: number) => row(index, false), [row])}
      onRow={(line, place) => {
        places.set(line, place)
        if (places.size === 1) known()
      }}
      contentInsetAdjustmentBehavior="automatic"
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

/// A landing's repairs are asked of the runner as its ⋯ opens.
function Menu({ label, cancel, entries, onOpenChange, onSelect }: ComponentProps<LandingsKit['Menu']>): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  return (
    <SystemMenu name={label} cancel={cancel} entries={entries} onOpenChange={onOpenChange} onSelect={onSelect} style={styles.more}>
      <Icon of="ellipsis" like={styles.dots} color={t.textMuted} maxFontSizeMultiplier={1.3} />
    </SystemMenu>
  )
}

/// A reason is typed in a sheet. What only needs a yes is an alert.
function Question({ title, landing, field, value, onChange, keep, text, ...ask }: ComponentProps<LandingsKit['Question']>): ReactNode {
  const question = { ...ask, id: 'landing-ask', title, primary: title, dismiss: keep, about: `${landing.key} ${landing.title}`, text }
  return field === null ? <Ask {...question} /> : <Sheet open onClose={ask.onClose}><Form {...question} field={{ label: field, value, onChange, long: true }} /></Sheet>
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
})
