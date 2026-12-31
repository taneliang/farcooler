/// The palette (⌘K, ov-2262): every command with its keys, the workspaces, the agents and the open workspace's tickets.
/// The arrows choose and Return goes, as key commands (wiring/keys.tsx): its field has only the words. A touch or a
/// pointer chooses too.

import { useEffect, useRef, type ComponentRef } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'

import { Text } from '../shared/text'
import { ring } from '../shared/group'
import { space, useTheme } from '../shared/theme'

export interface PaletteEntry { id: string; label: string; keys?: string }

const ROW = 44

export function Palette({ entries, query, onQuery, chosen, onRun, onClose }: {
  entries: readonly PaletteEntry[]
  query: string
  onQuery(query: string): void
  /// The entry the arrows are on.
  chosen: number
  onRun(id: string): void
  onClose(): void
}) {
  const t = useTheme()
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  const list = useRef<ComponentRef<typeof ScrollView>>(null)
  // The one the arrows are on stays in view, with two over it.
  useEffect(() => { list.current?.scrollTo({ y: Math.max(0, chosen - 2) * ROW, animated: false }) }, [chosen])
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} onShow={() => field.current?.focus()} supportedOrientations={['portrait', 'landscape']}>
      <Pressable accessible={false} focusable={false} style={[styles.behind, { backgroundColor: t.scrim }]} onPress={onClose}>
        <View accessibilityViewIsModal onAccessibilityEscape={onClose} onStartShouldSetResponder={() => true} testID="palette"
          style={[styles.box, { backgroundColor: t.bgCard, borderColor: t.border, borderRadius: t.radius.box }]}>
          <TextInput ref={field} autoFocus testID="palette-field" value={query} onChangeText={onQuery} accessibilityLabel="Go to anything"
            placeholder="Go to anything" placeholderTextColor={t.placeholder} autoCapitalize="none" autoCorrect={false}
            style={[t.type.body, styles.field, { color: t.text, borderBottomColor: t.border }]} />
          <ScrollView ref={list} keyboardShouldPersistTaps="handled">
            {entries.map((item, index) => (
              <Pressable key={item.id} onPress={() => onRun(item.id)} accessibilityRole="button" accessibilityState={{ selected: index === chosen }}
                style={[styles.row, index === chosen && [{ backgroundColor: t.fill }, ring(t)]]}>
                <Text style={[t.type.body, styles.label, { color: t.text }]} numberOfLines={1}>{item.label}</Text>
                {!!item.keys && <Text style={[t.type.detail, { color: t.textMuted }]}>{item.keys}</Text>}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  behind: { flex: 1, alignItems: 'center', paddingTop: '12%', paddingHorizontal: space['4'] },
  box: { width: '100%', maxWidth: 560, maxHeight: '70%', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  field: { padding: space['4'], borderBottomWidth: StyleSheet.hairlineWidth },
  row: { minHeight: ROW, flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['4'] },
  label: { flex: 1, minWidth: 0 },
})
