/// How a message box goes with the keyboard (ov-2314), on the screen for scripts/ios-frame: of each move, how far the box was
/// from the keyboard at most, whether it went back, and whether the conversation stayed with it. The system's own side
/// measures it (modules/fc-device/ios/RiseCheck.swift). `writing`, the newest reply grows meanwhile (SlideCheck.tsx).

import { useState, type ReactNode } from 'react'
import { StyleSheet, Text } from 'react-native'

import { RiseMeter, type Rose } from '../../modules/fc-device/rise-check'
import { useTheme } from '../shared/theme'
import { note } from './note'
import { useWriting } from './SlideCheck'

export function RiseCheck({ of, writing }: { of: string; writing: boolean }): ReactNode {
  const t = useTheme()
  const [said, setSaid] = useState<Partial<Rose> & { n: number }>({ n: 0 })
  useWriting(writing)
  const heard = (rose: Rose): void => {
    setSaid(({ n }) => ({ ...rose, n: n + 1 }))
    void note('parts: rise', { ...rose, of, writing })
  }
  return (
    <>
      {RiseMeter && <RiseMeter of={of} onRose={({ nativeEvent: { up, off, far, back, apart, rest, by, frames, keyboard } }) => heard({ up, off, far, back, apart, rest, by, frames, keyboard })} pointerEvents="none" style={styles.meter} />}
      <Text testID="rise-said" pointerEvents="none" numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.said, { color: t.textFaint }]}>{JSON.stringify(said)}</Text>
    </>
  )
}

const styles = StyleSheet.create({ meter: { position: 'absolute', width: 1, height: 1 }, said: { position: 'absolute', top: 0, left: 0, fontSize: 6 } })
