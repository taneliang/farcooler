/// The slide's check (ov-2271): once `farcooler-spike-test://slide` has asked, it says what each move of the chat was like
/// (slides.ts), in the log for scripts/parts-walk.mjs and on the screen for scripts/ios-frame. Asked by `slide-writing`, the
/// orchestrator writes meanwhile: the newest reply grows twenty times a second, as a quick one's does.

import { useEffect, useState, type ReactNode } from 'react'
import { Linking, StyleSheet, Text } from 'react-native'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { ORCHESTRATOR, orchestratorThread } from '../fixture'
import { useTheme } from '../shared/theme'
import { note } from './note'
import { slideAsked } from './slide-asked'
import { onSlid, type Slid } from './slides'

const EVERY = 50
const WORDS = 'The landing check is green and the next ticket has started, with its tests first. '.split(/(?<= )/)

export function SlideCheck({ opened }: { opened: string | null }): ReactNode {
  const t = useTheme()
  const [asked, setAsked] = useState<'rest' | 'writing' | null>(null)
  const [said, setSaid] = useState<Slid | null>(null)
  useEffect(() => {
    void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(url => {
      setAsked(slideAsked(url))
    }, () => {})
  }, [opened])
  useEffect(() => !asked ? undefined : onSlid(slid => { setSaid(slid); void note('parts: slide', { ...slid, writing: asked === 'writing' }) }), [asked])
  useWriting(asked === 'writing')
  return asked ? <Text testID="slide-said" pointerEvents="none" numberOfLines={1} maxFontSizeMultiplier={1} style={[styles.said, { color: t.textFaint }]}>{JSON.stringify(said ?? { n: 0 })}</Text> : null
}

/// The orchestrator writes, while `on`.
export function useWriting(on: boolean): void {
  const { store } = useGlacier()
  useEffect(() => {
    if (!on) return
    void note('parts: writing', {})
    const last = orchestratorThread().at(-1) as { id: string; v: number; text: string }
    let { v, text } = last, i = 0
    const timer = setInterval(() => {
      text += WORDS[i++ % WORDS.length]
      store.apply({ row: { put: [{ ...last, v: ++v, text }] } } as unknown as Parameters<typeof store.apply>[0], `thread:${ORCHESTRATOR}`)
    }, EVERY)
    return () => clearInterval(timer)
  }, [on, store])
}

const styles = StyleSheet.create({ said: { position: 'absolute', top: 0, left: 0, fontSize: 6 } })
