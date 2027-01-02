/// Files beside a message (ov-2112): the button that opens the system's
/// pickers, and what waits to go, a photo as a small picture (ov-2205) and any
/// other file by name, each with a button to take it out.
/// What waits is the store's draft, and which files may is glacier-core's
/// (sync/attach.ts), so the limits and their words are the web's.

import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'

import type { Attachment } from '@farcooler/glacier-core/protocol/transport'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { MOST } from '@farcooler/glacier-core/sync/attach'
import { Icon } from '../icons/Icon'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { Menu } from './menu'
import { Beside } from './message-field'
import { HAS_CAMERA, NoCamera, pickFiles, pickPhotos, takePhoto, type Picked } from './pick'
import { WaitingPicture } from './pictures'

export function AttachButton({ draftKey, words, disabled, testID }: { draftKey: string; words: ThreadWords; disabled?: boolean; testID: string }): ReactNode {
  const { actions } = useGlacier()
  const s = stylesFor(useTheme())
  const attach = async (from: string): Promise<void> => {
    let picked: Picked[] = []
    try {
      picked = await (from === 'photos' ? pickPhotos(MOST) : from === 'camera' ? takePhoto() : pickFiles())
      await actions.attach(draftKey, picked)
    } catch (error) {
      if (error instanceof NoCamera) return actions.draft(draftKey, { notAttached: 'camera' })
      // The picker couldn't hand over what was chosen: a photo still in iCloud, with no network.
      actions.draft(draftKey, { notAttached: 'unreadable' })
    } finally {
      for (const file of picked) file.drop()
    }
  }
  return (
    <Beside><Menu name={words.attach} id={testID} disabled={disabled} onSelect={from => void attach(from)} style={s.button} round
      entries={[
        { id: 'photos', label: words.attachFrom.photos, icon: 'image' },
        ...(HAS_CAMERA ? [{ id: 'camera', label: words.attachFrom.camera, icon: 'camera' } as const] : []),
        { id: 'files', label: words.attachFrom.files, icon: 'folder' },
      ]}>
      <Icon of="plus" like={s.plus} maxFontSizeMultiplier={1.3} />
    </Menu></Beside>
  )
}

export function Waiting({ draftKey, files, words }: { draftKey: string; files: readonly Attachment[]; words: ThreadWords }): ReactNode {
  const { actions } = useGlacier()
  const s = stylesFor(useTheme())
  if (!files.length) return null
  return (
    <ScrollView style={s.list} contentContainerStyle={s.files} keyboardShouldPersistTaps="handled" accessibilityLabel={words.attached} testID="files-waiting">
      {files.map(file => {
        const name = <Text style={[s.name, s.alone]} numberOfLines={1} ellipsizeMode="middle">{file.name}</Text>
        return <View key={file.id} style={s.file}>
          {file.image ? <WaitingPicture file={file}>{name}</WaitingPicture> : name}
          <Pressable onPress={() => actions.detach(draftKey, file.id)} accessibilityRole="button" accessibilityLabel={words.remove.replace('{name}', () => file.name)}
            style={({ pressed }) => [s.button, pressed && s.pressed]}>
            <Icon of="x" like={s.mark} maxFontSizeMultiplier={1.3} />
          </Pressable>
        </View>
      })}
    </ScrollView>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  // Three rows of names, or two of pictures, and a part of the next, so more is seen to be there.
  list: { flexGrow: 0, flexShrink: 0, maxHeight: 3.25 * t.touch + 4 * space['2'] },
  files: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingHorizontal: t.edge, paddingTop: space['2'] },
  file: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', minHeight: t.touch, borderRadius: t.radius.code, backgroundColor: t.bgCard },
  name: { ...t.type.detail, flexShrink: 1, color: t.text },
  alone: { paddingLeft: space['3'] },
  button: { width: t.touch, height: t.touch, borderRadius: t.touch / 2, alignItems: 'center', justifyContent: 'center' },
  plus: { color: t.text, fontSize: 20 },
  pressed: { backgroundColor: t.bgPressed },
  mark: { color: t.textMuted, fontSize: 14 },
})
