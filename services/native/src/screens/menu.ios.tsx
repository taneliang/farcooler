/// A menu is SwiftUI's own, opened from a button this app draws.
///
/// SwiftUI doesn't say when a menu opens, so one that is looked up then (`onOpenChange`: a landing's repairs) is a
/// system sheet of choices instead, which can also show that it is still looking.

import { Button, Divider, Host, Menu as SwiftMenu, RNHostView, Toggle } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, accessibilityLabel, disabled as off, menuOrder } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { ICONS } from '../shared/icons'
import { ChoiceMenu, type Choice, type MenuProps } from './choices'
import { SystemPart } from './system-part'

export type { Choice, MenuProps } from './choices'

export function Menu(props: MenuProps): ReactNode {
  const choices = <ChoiceMenu {...props} />
  return props.onOpenChange ? choices : <SystemPart of="Menu" instead={choices}><Own {...props} /></SystemPart>
}

function Own({ name, id, entries, onSelect, disabled, style, children }: MenuProps): ReactNode {
  // SwiftUI's button says the name; what is drawn in it says nothing of its own.
  const drawn = <RNHostView matchContents boundedByHost><View style={[style, disabled && styles.off]} accessible={false} accessibilityElementsHidden>{children}</View></RNHostView>
  return (
    <Host style={styles.host} ignoreSafeArea="all">
      <SwiftMenu label={drawn} modifiers={[menuOrder('fixed'), accessibilityLabel(name), ...(id ? [accessibilityIdentifier(id)] : []), ...(disabled ? [off(true)] : [])]}>
        {entries.map(entry => <Item key={entry.id} entry={entry} onSelect={onSelect} />)}
      </SwiftMenu>
    </Host>
  )
}

function Item({ entry, onSelect }: { entry: Choice; onSelect(id: string): void }): ReactNode {
  if (entry.separator) return <Divider />
  const press = (): void => onSelect(entry.id)
  const modifiers = entry.disabled || entry.loading ? [off(true)] : undefined
  const systemImage = entry.icon && ICONS[entry.icon].ios
  if (entry.on !== undefined) return <Toggle label={entry.label} systemImage={systemImage} isOn={entry.on} onIsOnChange={press} modifiers={modifiers} />
  return <Button label={entry.label} systemImage={systemImage} role={entry.danger ? 'destructive' : undefined} onPress={press} modifiers={modifiers} />
}

const styles = StyleSheet.create({
  // As wide as its words, and no wider than its place.
  host: { flexShrink: 1, alignSelf: 'flex-start', maxWidth: '100%' },
  off: { opacity: 0.45 },
})
