/// The workspace on show, by its name, on the Board and the orchestrator
/// (ov-2113). It opens a list of the runner's workspaces, and one tap on
/// another shows that one's Board, landings and orchestrator: which it is, and
/// remembering it, is the connection's (runner/link.ts). A runner with one
/// workspace has its name here and nothing to open. The stand-in runner names
/// none, so there is nothing to draw.

import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { Icon } from '../icons/Icon'
import { labelOf } from '../runner/link'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Sheet } from './landings-kit'

const noSource = (): (() => void) => () => {}

/// `label` is the core's "Switch workspace"; `id` tells the Board's from the orchestrator's.
export function SpaceSwitch({ source, label, id, style }: { source: RunnerSource | null; label: string; id: string; style?: StyleProp<ViewStyle> }): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  const spaces = useSyncExternalStore(source?.onStatus ?? noSource, () => source?.workspaces ?? null)
  const workspace = useSyncExternalStore(source?.onStatus ?? noSource, () => source?.workspace ?? null)
  const [open, setOpen] = useState(false)
  const shown = spaces?.find(one => one.id === workspace)
  if (!source || !spaces || !shown) return null
  // The end of it is what tells two apart, so beside the pane's title it wraps before it is cut.
  const name = <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={[styles.name, { color: t.textMuted }]}>{labelOf(shown)}</Text>
  if (spaces.length < 2) return <View testID={`${id}-workspace`} style={[styles.line, style]}>{name}</View>
  const pick = (to: string): void => {
    setOpen(false)
    source.show(to)
  }
  return (
    <>
      <Pressable testID={`${id}-workspace`} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${labelOf(shown)}, ${label}`}
        style={({ pressed }) => [styles.line, style, pressed && { backgroundColor: t.bgPressed }]}>
        {name}
        <Icon of="chevrons-up-down" like={styles.name} color={t.textMuted} maxFontSizeMultiplier={1.3} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)}>
        <Text style={[styles.title, { color: t.text }]} accessibilityRole="header">{label}</Text>
        <View style={styles.list} accessibilityRole="radiogroup" accessibilityLabel={label}>
          {spaces.map(one => (
            <Pressable key={one.id} testID={`workspace-${one.id}`} onPress={() => pick(one.id)} accessibilityRole="radio" aria-checked={one.id === workspace}
              style={({ pressed }) => [styles.entry, pressed && { backgroundColor: t.bgPressed }]}>
              <Text style={[styles.entryText, { color: t.text }]}>{labelOf(one)}</Text>
              {one.id === workspace && <Icon of="check" like={styles.entryText} color={t.accentText} />}
            </Pressable>
          ))}
        </View>
      </Sheet>
    </>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  line: { minHeight: t.touch, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: space['3'], flexDirection: 'row', alignItems: 'center', gap: space['1'], borderRadius: t.radius.control },
  name: { ...t.type.detail, flexShrink: 1, fontWeight: '500' },
  title: t.type.title,
  // The names start where the title does; the press shows round them.
  list: { marginHorizontal: -space['3'] },
  entry: { minHeight: space['12'], paddingHorizontal: space['3'], borderRadius: t.radius.control, flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  entryText: { ...t.type.body, flex: 1 },
})
