/// Files beside a message (ov-2112): the button that opens the system's
/// pickers, and what waits to go, each by name with a button to take it out.
/// What waits is the store's draft, and which files may is glacier-core's
/// (sync/attach.ts), so the limits and their words are the web's.

import { useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'

import type { Attachment } from '@farcooler/glacier-core/protocol/transport'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { MOST } from '@farcooler/glacier-core/sync/attach'
import { Icon } from '../icons/Icon'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { pickFiles, pickPhotos, type Picked } from './pick'
import { Sheet } from './sheet'

export function AttachButton({ draftKey, words, disabled, testID }: { draftKey: string; words: ThreadWords; disabled?: boolean; testID: string }): ReactNode {
  const { actions } = useGlacier()
  const s = stylesFor(useTheme())
  const [open, setOpen] = useState(false)
  const attach = async (from: string): Promise<void> => {
    let picked: Picked[] = []
    try {
      picked = await (from === 'photos' ? pickPhotos(MOST) : pickFiles())
      await actions.attach(draftKey, picked)
    } catch {
      // The picker couldn't hand over what was chosen: a photo still in iCloud, with no network.
      actions.draft(draftKey, { notAttached: 'unreadable', notSent: false })
    } finally {
      for (const file of picked) file.drop()
    }
  }
  return (
    <>
      <Pressable onPress={() => setOpen(true)} disabled={disabled} accessibilityRole="button" accessibilityLabel={words.attach} testID={testID}
        style={({ pressed }) => [s.button, s.attach, pressed && s.pressed, disabled && s.off]}>
        <Icon of="plus" like={s.plus} maxFontSizeMultiplier={1.3} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} onSelect={from => void attach(from)}
        entries={[{ id: 'photos', label: words.attachFrom.photos }, { id: 'files', label: words.attachFrom.files }]} />
    </>
  )
}

export function Waiting({ draftKey, files, words }: { draftKey: string; files: readonly Attachment[]; words: ThreadWords }): ReactNode {
  const { actions } = useGlacier()
  const s = stylesFor(useTheme())
  if (!files.length) return null
  return (
    <ScrollView style={s.list} contentContainerStyle={s.files} keyboardShouldPersistTaps="handled" accessibilityLabel={words.attached}>
      {files.map(file => (
        <View key={file.id} style={s.file}>
          <Text style={s.name} numberOfLines={1} ellipsizeMode="middle">{file.name}</Text>
          <Pressable onPress={() => actions.detach(draftKey, file.id)} accessibilityRole="button" accessibilityLabel={words.remove.replace('{name}', () => file.name)}
            style={({ pressed }) => [s.button, pressed && s.pressed]}>
            <Icon of="x" like={s.mark} maxFontSizeMultiplier={1.3} />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  // Three rows and a part of a fourth, so more is seen to be there.
  list: { flexGrow: 0, flexShrink: 0, maxHeight: 3.25 * t.touch + 4 * space['2'] },
  files: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingHorizontal: t.edge, paddingTop: space['2'] },
  file: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', minHeight: t.touch, paddingLeft: space['3'], borderRadius: t.radius.code, backgroundColor: t.bgCard },
  name: { ...t.type.detail, flexShrink: 1, color: t.text },
  button: { width: t.touch, height: t.touch, borderRadius: t.touch / 2, alignItems: 'center', justifyContent: 'center' },
  // Its mark, 16 wide, starts at the page's margin and is level with Send's, 44 tall (thread-parts.tsx).
  attach: { marginLeft: -(t.touch / 2 - 8), marginBottom: (44 - t.touch) / 2 },
  plus: { color: t.text, fontSize: 20 },
  off: { opacity: 0.45 },
  pressed: { backgroundColor: t.bgPressed },
  mark: { color: t.textMuted, fontSize: 14 },
})
