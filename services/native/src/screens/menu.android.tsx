/// A menu is Material's dropdown, by Compose, under a button this app draws. TalkBack reads that button's name, and
/// Compose says which choice is on.

import { MenuView, type MenuAction, type MenuComponentRef } from '@expo/ui/community/menu'
import { useRef, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import { ChoiceMenu, Opener, type Choice, type MenuProps } from './choices'
import { useOnShow } from './on-show'
import { SystemPart } from './system-part'

export type { Choice, MenuProps } from './choices'

export function Menu(props: MenuProps): ReactNode {
  return <SystemPart of="DropdownMenu" instead={<ChoiceMenu {...props} />}><Own {...props} /></SystemPart>
}

function Own({ entries, onSelect, onOpenChange, ...opener }: MenuProps): ReactNode {
  const menu = useRef<MenuComponentRef>(null)
  // It is a window of its own, so it goes with its page's tab: made again, it is closed.
  const shows = useOnShow()
  return (
    <MenuView key={String(shows)} ref={menu} style={styles.host} actions={actionsOf(entries)} onPressAction={({ nativeEvent }) => onSelect(nativeEvent.event)}
      onOpenMenu={() => onOpenChange?.(true)} onCloseMenu={() => onOpenChange?.(false)}>
      <Opener {...opener} onPress={() => menu.current?.show()} />
    </MenuView>
  )
}

/// Material 3 parts a menu's groups with a gap, not a line: what follows a separator is a group of its own.
export function actionsOf(entries: readonly Choice[]): MenuAction[] {
  const groups: { id: string; actions: MenuAction[] }[] = [{ id: 'first', actions: [] }]
  for (const entry of entries) {
    if (entry.separator) groups.push({ id: entry.id, actions: [] })
    else groups.at(-1)!.actions.push({ id: entry.id, title: entry.label, state: entry.on === undefined ? undefined : entry.on ? 'on' : 'off', attributes: { destructive: entry.danger, disabled: entry.disabled || entry.loading } })
  }
  const full = groups.filter(group => group.actions.length)
  return full.length < 2 ? full.flatMap(group => group.actions) : full.map(({ id, actions }) => ({ id, title: '', displayInline: true, subactions: actions }))
}

const styles = StyleSheet.create({ host: { flexShrink: 1, alignSelf: 'flex-start', maxWidth: '100%' } })
