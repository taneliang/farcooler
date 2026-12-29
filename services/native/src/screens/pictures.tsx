/// The pictures of a conversation (ov-2205), the web's (services/web/src/client/glacier/screens/Files.tsx) in the app. The
/// runner says which file is a picture and whether to draw it unasked (`RowFile`). Its bytes are asked for by a row and a
/// place on it, and drawn from a file of ours (local-picture.ts): nothing here makes an address of what an agent wrote.
///
/// - It is read when its row is near the screen (near.ts), and its image is let go of when the row is far again.
/// - A picture's size isn't known before it is here. So its place is as tall before as after, whatever is said or drawn in
///   it, and nothing in the list moves as it comes.

import { useEffect, useState, type ReactNode } from 'react'
import { Image, Pressable, StyleSheet, View } from 'react-native'

import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import type { Attachment } from '@farcooler/glacier-core/protocol/transport'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { picturesOf } from '../glacier'
import { localPicture, type LocalPicture } from '../local-picture'
import { savePicture } from '../picture-file'
import { useLarge } from '../shared/large'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { KitButton } from './kit-button'
import { useNear } from './near'
import { useViewer } from './viewer'

/// Room for a phone's screenshot to be told by, and for what is said in large text.
const TALL = 240, TALL_LARGE = 340
/// A page's screenshot is so narrow at that height that it couldn't be pressed.
const LEAST = 132

/// `alt` is what a reply's Markdown calls it, when it does.
export function Picture({ terminal, file, words, alt }: { terminal: string; file: RowFile; words: ThreadWords['files']; alt?: string }): ReactNode {
  const pictures = picturesOf(useGlacier())
  const s = stylesFor(useTheme())
  const open = useViewer()
  const near = useNear()
  const height = useLarge() ? TALL_LARGE : TALL
  const name = alt || file.name
  const [held, setHeld] = useState<LocalPicture | null>(() => pictures.held(terminal, file)?.blob ?? null)
  /// Asked for: at once, or by the button a large one waits behind.
  const [asked, setAsked] = useState(file.auto)
  const [failed, setFailed] = useState(false)
  const key = `${file.from}|${file.row}|${file.index}`
  useEffect(() => {
    if (!held) return
    const free = held.hold()
    if (!free) setHeld(null)
    return free ?? undefined
  }, [held])
  useEffect(() => {
    if (held || !asked || failed || !near) return
    const gone = new AbortController()
    pictures.picture(terminal, file, gone.signal).then(
      ({ blob }) => { if (!gone.signal.aborted) setHeld(blob) },
      () => { if (!gone.signal.aborted) setFailed(true) },
    )
    return () => gone.abort()
    // `file` is a new object each time its row changes; what it names is `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pictures, terminal, key, held, asked, failed, near])

  if (held) {
    const { look } = held
    return (
      <Pressable testID="picture" onPress={() => open({ name, picture: held, words })} accessibilityRole="imagebutton" accessibilityLabel={words.open.replace('{name}', () => name)}
        style={({ pressed }) => [s.box, { height, width: Math.max(LEAST, Math.round(height * look.width / look.height)) }, pressed && s.pressed]}>
        {near && <Image source={{ uri: held.uri }} style={s.image} resizeMode="contain" resizeMethod="resize" fadeDuration={0} accessible={false}
          onError={() => {
            // Bytes that aren't the picture their first ones say, or a file that the system has cleared away.
            pictures.forget(terminal, file)
            setHeld(null)
            setFailed(true)
          }} />}
      </Pressable>
    )
  }
  return (
    <View testID={failed ? 'picture-failed' : asked ? 'picture-loading' : 'picture-asking'} style={[s.box, s.said, { height }]}>
      <Text style={s.name} numberOfLines={1} ellipsizeMode="middle">{name}</Text>
      {failed ? <>
        <Text style={s.words} numberOfLines={4} accessibilityRole="alert">{words.failed}</Text>
        <KitButton variant="secondary" label={words.retry} onPress={() => { setFailed(false); setAsked(true) }} />
      </> : asked ? <Text style={s.words}>{words.loading}</Text>
        : <KitButton variant="secondary" label={words.load.replace('{size}', () => file.size)} onPress={() => setAsked(true)} />}
    </View>
  )
}

/// A photo waiting to be sent, small. Its bytes are here already. `children` is what stands for one that can't be drawn.
export function WaitingPicture({ file, children }: { file: Attachment; children: ReactNode }): ReactNode {
  const s = stylesFor(useTheme())
  const { data, name } = file
  const [picture, setPicture] = useState<LocalPicture | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let over = false, made: LocalPicture | null = null
    localPicture(data, savePicture).then(
      picture => {
        if (over) return picture.drop()
        made = picture
        setPicture(picture)
      },
      () => { if (!over) setFailed(true) },
    )
    return () => { over = true; made?.drop() }
  }, [data])
  if (failed) return children
  return (
    <View testID="waiting-picture" style={s.waiting} accessible accessibilityRole="image" accessibilityLabel={name}>
      {picture && <Image source={{ uri: picture.uri }} style={s.image} resizeMode="cover" resizeMethod="resize" fadeDuration={0} onError={() => setFailed(true)} />}
    </View>
  )
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  box: { maxWidth: '100%', borderRadius: t.radius.code, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: t.bgCard },
  pressed: { opacity: 0.7 },
  image: { width: '100%', height: '100%' },
  said: { width: 320, alignItems: 'center', justifyContent: 'center', gap: space['3'], padding: space['4'] },
  name: { ...t.type.detail, color: t.text },
  words: { ...t.type.detail, color: t.textMuted, textAlign: 'center' },
  waiting: { width: 1.5 * t.touch, height: 1.5 * t.touch, borderRadius: t.radius.code, overflow: 'hidden', backgroundColor: t.fill },
})
