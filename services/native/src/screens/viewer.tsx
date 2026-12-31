/// A picture over the whole app (ov-2205): fitted to the screen, then zoomed by two fingers, two taps or the button, which
/// a screen reader has too. Close, Android's Back and VoiceOver's own way out put it away.
///
/// It is React Native's Modal and no route, since the orchestrator's pane is on no page and has no stack to open one in
/// (sheet.tsx). It goes when what opened it stops showing, as when a notification opens another tab: it would stay over that.
///
/// `ViewerHost` is round a list, not in a row, so a row that scrolls away as the agent goes on doesn't take its picture with it.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Image, Modal, PanResponder, PixelRatio, Pressable, StyleSheet, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { Icon } from '../icons/Icon'
import type { LocalPicture } from '../local-picture'
import { PaneShows } from '../shared/shows'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { PaletteSlot } from './palette-slot'
import { useCover } from './keys-here'
import { KitButton } from './kit-button'
import { useOnShow } from './on-show'
import { drawnSize, fingersOf, fitOf, fitted, moved, tapped, within, zoomed, type At, type Fingers, type Point, type Size } from './zoom'

export interface Viewing { name: string; picture: LocalPicture; words: ThreadWords['files'] }

const Open = createContext<(viewing: Viewing) => void>(() => {})
/// Opens a picture over the app.
export const useViewer = (): ((viewing: Viewing) => void) => useContext(Open)

export function ViewerHost({ children }: { children: ReactNode }): ReactNode {
  const [viewing, setViewing] = useState<Viewing | null>(null)
  const onPage = useOnShow(), inPane = useContext(PaneShows)
  const shown = onPage && inPane
  useEffect(() => { if (!shown) setViewing(null) }, [shown])
  const close = useCallback(() => setViewing(null), [])
  return (
    <Open.Provider value={setViewing}>
      {children}
      {viewing && shown && <Viewer {...viewing} onClose={close} />}
    </Open.Provider>
  )
}

const TWICE_MS = 300
/// How far a finger goes in a tap.
const STILL = 10

function Viewer({ name, picture, words, onClose }: Viewing & { onClose(): void }): ReactNode {
  const t = useTheme()
  const edges = useSafeAreaInsets()
  useCover(true, onClose)
  // Its file stays while it is open, whatever the list has let go of.
  useEffect(() => picture.hold() ?? undefined, [picture])
  const [stage, setStage] = useState<Size & Point | null>(null)
  const [at, setAt] = useState<At | null>(null)
  const { look } = picture
  const now = useRef<{ at: At | null; stage: (Size & Point) | null }>({ at, stage })
  now.current = { at, stage }

  const put = useCallback((next: At) => { now.current.at = next; setAt(next) }, [])
  const laidOut = ({ nativeEvent: { layout } }: LayoutChangeEvent): void => {
    const { at, stage: was } = now.current
    if (!layout.width || !layout.height) return
    now.current.stage = layout
    setStage(layout)
    // Turned: one that was whole still is, and one that was zoomed stays so.
    put(at && was && at.scale > fitOf(look, was) * 1.01 ? within(at, look, layout) : fitted(look, layout))
  }

  const gestures = useMemo(() => {
    let from: { at: At; fingers: Fingers; count: number } | null = null
    let far = false, tap: (Point & { ms: number }) | null = null, start: Point = { x: 0, y: 0 }
    const touches = ({ nativeEvent: e }: GestureResponderEvent): Point[] => {
      const { stage } = now.current
      return (e.touches.length ? e.touches : [e]).slice(0, 2).map(({ pageX, pageY }) => ({ x: pageX - stage!.x - stage!.width / 2, y: pageY - stage!.y - stage!.height / 2 }))
    }
    const begin = (event: GestureResponderEvent): void => {
      const { at, stage } = now.current
      if (!at || !stage) return
      const fingers = touches(event)
      from = { at, fingers: fingersOf(fingers), count: fingers.length }
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: event => {
        begin(event)
        far = false
        if (from) start = from.fingers
      },
      onPanResponderMove: event => {
        const { stage } = now.current
        if (!from || !stage) return begin(event)
        const fingers = touches(event)
        // A finger more or less: from where they are now, so it doesn't jump.
        if (fingers.length !== from.count) { far = true; return begin(event) }
        const to = fingersOf(fingers)
        if (fingers.length > 1 || Math.hypot(to.x - start.x, to.y - start.y) > STILL) far = true
        if (far) put(moved(from.at, from.fingers, to, look, stage))
      },
      onPanResponderRelease: () => {
        const { at, stage } = now.current
        from = null
        if (far || !at || !stage) { tap = null; return }
        const ms = Date.now()
        if (tap && ms - tap.ms < TWICE_MS && Math.hypot(start.x - tap.x, start.y - tap.y) < 4 * STILL) {
          tap = null
          put(tapped(at, start, look, stage))
        } else tap = { ...start, ms }
      },
      onPanResponderTerminate: () => { from = null; tap = null },
    })
  }, [look, put])

  const fit = stage ? fitOf(look, stage) : 1
  const isIn = !!at && at.scale > fit * 1.01
  const toggle = (): void => { if (at && stage) put(isIn ? fitted(look, stage) : zoomed(at, 1, { x: 0, y: 0 }, look, stage)) }
  const size = drawnSize(look, PixelRatio.get())
  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <View testID="viewer" accessibilityViewIsModal onAccessibilityEscape={onClose} style={[styles.page, { backgroundColor: t.bgPanel, paddingBottom: edges.bottom }]}>
        <View style={[styles.head, { paddingTop: edges.top, paddingLeft: edges.left + t.edge, paddingRight: edges.right + space['1'] }]}>
          <Text style={[t.type.body, styles.name, { color: t.text }]} numberOfLines={1} ellipsizeMode="middle" accessibilityRole="header">{name}</Text>
          {(fit < 1 || isIn) && <KitButton variant="ghost" label={isIn ? words.fit : words.actual} onPress={toggle} />}
          <Pressable testID="viewer-close" onPress={onClose} accessibilityRole="button" accessibilityLabel={words.close}
            style={({ pressed }) => [styles.close, { width: t.touch, height: t.touch, borderRadius: t.touch / 2 }, pressed && { backgroundColor: t.bgPressed }]}>
            <Icon of="x" like={{ ...t.type.body, color: t.text }} maxFontSizeMultiplier={1.3} />
          </Pressable>
        </View>
        <View testID="viewer-stage" style={styles.stage} onLayout={laidOut} {...gestures.panHandlers}>
          {stage && at && (
            <Image testID="viewer-picture" source={{ uri: picture.uri }} accessibilityLabel={name} resizeMode="stretch" resizeMethod="resize" fadeDuration={0}
              style={{
                position: 'absolute', ...size, left: (stage.width - size.width) / 2, top: (stage.height - size.height) / 2,
                transform: [{ translateX: at.x }, { translateY: at.y }, { scale: at.scale * look.width / size.width }],
              }} />
          )}
        </View>
        <PaletteSlot />
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space['2'] },
  name: { flex: 1 },
  close: { alignItems: 'center', justifyContent: 'center' },
  stage: { flex: 1, overflow: 'hidden' },
})
