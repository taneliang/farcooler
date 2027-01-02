/// Needs you's kit in the app (ov-2005): what Android and iOS draw their own
/// way for the shared screen (shared/Needs.tsx). The list is kept-list.tsx's, which
/// a touch drives: a tap opens an item, so the list has no keyboard row; the
/// glyph is a dot, filled in its status's colour once an agent asks, is done or
/// failed, and filling from its foot where it is given how far it is (Landings);
/// loading is the spinner. The Board's and Landings' kits draw with both too.

import { useCallback, useImperativeHandle, useMemo, useRef, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { DOT_IN, MARK } from '../shared/group'
import { SCREEN_ICONS, type IconName } from '../shared/icons'
import type { NeedsKit, NeedsListProps } from '../shared/Needs'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useSpins } from './Connection'
import { BelowHeader } from './header'
import { KeptList, type KeptListHandle } from './kept-list'
import { useListKeys } from './keys-here'
import { Answers, Long } from './long'
import { MessageField } from './message-field'
import { Over } from './over'
import { Revealed, useReveals } from './reveal'
import { Spinner } from './spinner'

const none = (): void => {}

function List(props: NeedsListProps): ReactNode {
  useImperativeHandle(props.handle, () => ({ claim: none, give: none, idle: () => false }), [])
  const { count, keyOf, row, above, headed } = props
  // The workspace's name is over the rows, and scrolls with them.
  const lines = useMemo(() => [...(above ? ['above:'] : []), ...Array.from({ length: count }, (_, i) => keyOf(i))], [count, keyOf, !above])
  const list = useRef<KeptListHandle>(null)
  const { onScroll, reveals } = useReveals(offset => list.current?.goTo(offset))
  const first = above ? 1 : 0
  // The item being read: its card open here, or its page beside. Return there goes on into it, as the web's Enter does.
  const reading = props.activeKey ?? props.chosen
  const show = (index: number): void => props.onActive(keyOf(index - first))
  const open = (index: number): void => keyOf(index - first) === reading ? props.onOpen(index - first) : show(index)
  const cursor = useListKeys({ keys: lines, selectable: key => key !== 'above:', open, pass: show, reveal: key => list.current?.reveal(key) })
  return (
    <KeptList ref={list} onScroll={onScroll} automaticallyAdjustKeyboardInsets lines={lines} row={useCallback((index: number) => above && !index ? <Over head={headed}>{above}</Over> : reveals(row(index - first, lines[index] === cursor)), [row, reveals, above, headed, lines, cursor])}
      accessibilityLabel={props.label} before={above ? 0 : ABOVE} contentContainerStyle={[styles.list, !above && styles.clear]} contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" />
  )
}

export function Glyph({ status, progress }: { status: string; progress?: number }): ReactNode {
  const t = useTheme()
  const filled = status === 'ask' ? t.warn : status === 'done' ? t.ok : status === 'fail' ? t.danger : null
  const far = filled === null && progress !== undefined
  return (
    <View style={[styles.glyph, { borderColor: filled ?? (far ? t.textMuted : t.textFaint), backgroundColor: filled ?? 'transparent' }]}>
      {far && <View style={{ height: `${Math.round(progress * 100)}%`, backgroundColor: t.textMuted }} />}
    </View>
  )
}

/// How wide it is beside words that can wrap, where it is centred on their first line: every list's mark.
export const LINE_MARK = MARK
export function LineGlyph(props: ComponentProps<typeof Glyph>): ReactNode {
  return <View style={[styles.line, { height: useTheme().type.body.lineHeight * Math.max(1, useWindowDimensions().fontScale) }]}><Glyph {...props} /></View>
}

/// Nothing while the connection has failed: the line over the screen says why, and Connect or the next try brings this back.
export function Loading({ label }: { label: string }): ReactNode {
  const t = useTheme()
  if (!useSpins()) return null
  return <View style={styles.center}><Spinner /><Text style={[t.type.detail, { color: t.textMuted }]}>{label}</Text></View>
}

/// The symbol over an empty page's words.
export function EmptyMark({ of }: { of: IconName }): ReactNode {
  return <Icon of={of} like={{ fontSize: 48, color: useTheme().textFaint }} maxFontSizeMultiplier={1.3} />
}

/// In a card, so the field has a fill of its own under its glass.
const Reply = (props: ComponentProps<NonNullable<NeedsKit['Reply']>>): ReactNode => (
  <Revealed><MessageField {...props} ready={!!props.value.trim()} inCard testID="reply" /></Revealed>
)

export const needsKit: NeedsKit = { List, Reply, Long, Answers, Glyph: LineGlyph, Loading, Notes: BelowHeader, EmptyMark: () => <EmptyMark of={SCREEN_ICONS.needs} /> }

const ABOVE = space['2']
const styles = StyleSheet.create({
  list: { paddingBottom: space['6'] },
  clear: { paddingTop: ABOVE },
  glyph: { width: MARK - 2 * DOT_IN, height: 10, marginHorizontal: DOT_IN, borderRadius: 5, borderWidth: 1.5, overflow: 'hidden', justifyContent: 'flex-end' },
  // At the top of its row, even where the row's words go on one baseline.
  line: { width: LINE_MARK, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space['3'] },
})
