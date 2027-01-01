/// Landings' kit in the app (ov-2073): what Android and iOS draw their own way
/// for the shared screen (shared/Landings.tsx). The list is kept-list.tsx's, of rows
/// as tall as what they hold, each its part of its group's card (shared/group.ts); a row's ⋯ is a menu, and a repair's question a
/// sheet or an alert, all the system's (ov-2109). A touch drives it, so the list has no keyboard row: the row
/// named by `activeKey` is only brought into view.

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { LandingLine } from '@farcooler/glacier-core/select/landings'
import { Icon } from '../icons/Icon'
import { SCREEN_ICONS } from '../shared/icons'
import type { LandingsKit, LandingsListProps } from '../shared/Landings'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Ask } from './ask'
import { useNearEnd } from './board-kit'
import { Form } from './form'
import { useCovered } from './header'
import { KeptList, type KeptListHandle } from './kept-list'
import { useListKeys } from './keys-here'
import { KitButton } from './kit-button'
import { inView, offsetFor, type Place } from './list-window'
import { Menu as SystemMenu } from './menu'
import { EmptyMark, Glyph, LineGlyph, Loading } from './needs-kit'
import { Over } from './over'
import { Sheet } from './sheet'

/// The line of what is over the rows: the workspace's name, which scrolls with them.
const ABOVE_ROWS: LandingLine = 'head:above'
/// How many times a jump is tried: each try draws the rows around where it landed, and one not drawn before is found there.
const TRIES = 5

function List(props: LandingsListProps): ReactNode {
  const { above, row, activeKey } = props
  const lines = useMemo(() => above ? [ABOVE_ROWS, ...props.lines] : props.lines, [above, props.lines])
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
  const first = above ? 1 : 0
  const cursor = useListKeys({ keys: lines, selectable: line => !line.startsWith('head:'), open: index => props.onOpen(index - first), reveal: line => list.current?.reveal(line as LandingLine) })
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
    <KeptList ref={list} testID="landings-list" style={fixed.list} contentContainerStyle={[fixed.rows, !above && fixed.clear]} before={above ? 0 : ABOVE} lines={lines} row={useCallback((index: number) => above && !index ? <Over head={!!lines[1]?.startsWith('head:')}>{above}</Over> : row(index - first, lines[index] === cursor), [row, above, lines, cursor])}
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

const Button = ({ label, retry, hint, busy, onPress }: ComponentProps<LandingsKit['Button']>): ReactNode => (
  <KitButton label={label} hint={hint} variant={retry ? 'ghost' : 'secondary'} busy={busy} onPress={onPress} />
)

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
  List, Glyph, RowGlyph: LineGlyph, Button, Menu, Question,
  EmptyMark: () => <EmptyMark of={SCREEN_ICONS.landings} />,
  // Over the list, as the empty note is.
  Loading: ({ label }) => <View style={[fixed.over, fixed.front]}><Loading label={label} /></View>,
}

/// The gate's card has no head over it, and with no name there either is clear of the header by this.
const ABOVE = space['2']
const fixed = StyleSheet.create({
  rows: { paddingBottom: space['6'] },
  clear: { paddingTop: ABOVE },
  list: { flex: 1 },
  over: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  front: { zIndex: 1 },
})

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  more: { width: t.touch, minHeight: t.touch, borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  dots: { fontSize: 17 },
})
