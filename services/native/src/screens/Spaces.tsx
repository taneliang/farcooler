/// The workspace on show, by its name, on the Board and the orchestrator
/// (ov-2113). It opens a menu of the runner's workspaces, and one tap on
/// another shows that one's Board, landings and orchestrator: which it is, and
/// remembering it, is the connection's (runner/link.ts). A runner with one
/// workspace has its name here and nothing to open. The stand-in runner names
/// none, so there is nothing to draw.

import { useContext, useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import { Icon } from '../icons/Icon'
import { labelOf } from '../runner/link'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Behind } from './behind'
import { Menu } from './menu'

const noSource = (): (() => void) => () => {}

/// Whether `SpaceSwitch` has a name to show: the chat's head drops its title for it where there is one row (wiring/chat.tsx).
export const useNamed = (source: RunnerSource | null): boolean =>
  useSyncExternalStore(source?.onStatus ?? noSource, () => !!source?.workspaces?.some(one => one.id === source.workspace))

/// `label` is the core's "Switch workspace"; `id` tells the Board's from the orchestrator's.
export function SpaceSwitch({ source, label, id, style }: { source: RunnerSource | null; label: string; id: string; style?: StyleProp<ViewStyle> }): ReactNode {
  const t = useTheme()
  const styles = stylesFor(t)
  const { slim } = useContext(Behind)
  const spaces = useSyncExternalStore(source?.onStatus ?? noSource, () => source?.workspaces ?? null)
  const workspace = useSyncExternalStore(source?.onStatus ?? noSource, () => source?.workspace ?? null)
  const shown = spaces?.find(one => one.id === workspace)
  if (!source || !spaces || !shown) return null
  // The end of it is what tells two apart, so beside the pane's title it wraps before it is cut. With one line, its middle is cut.
  const name = <Text numberOfLines={slim ? 1 : 2} ellipsizeMode={slim ? 'middle' : 'tail'} maxFontSizeMultiplier={1.3} style={[styles.name, { color: t.textMuted }]}>{labelOf(shown)}</Text>
  if (spaces.length < 2) return <View testID={`${id}-workspace`} style={[styles.line, style]}>{name}</View>
  return (
    <Menu name={`${labelOf(shown)}, ${label}`} title={label} id={`${id}-workspace`} style={[styles.line, style]} onSelect={to => source.show(to)}
      entries={spaces.map(one => ({ id: one.id, label: labelOf(one), on: one.id === workspace }))}>
      {name}
      <Icon of="chevrons-up-down" like={styles.name} color={t.textMuted} maxFontSizeMultiplier={1.3} />
    </Menu>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  line: { minHeight: t.touch, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: space['3'], flexDirection: 'row', alignItems: 'center', gap: space['1'], borderRadius: t.radius.control },
  name: { ...t.type.detail, flexShrink: 1, fontWeight: '500' },
})
