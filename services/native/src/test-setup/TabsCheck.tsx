/// The tab bar check (ov-2088), on the app's own tabs (ov-2091): once
/// `farcooler-spike-test://tabs` has asked, it says which tab shows, the room
/// the system's bars leave the orchestrator, and how often that was made. Once,
/// or a tab or a turn lost its place. scripts/parts-walk.mjs reads the log, and
/// scripts/ios-frame, which can't, the line on the screen.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Linking, StyleSheet, Text } from 'react-native'

import { useTheme } from '../shared/theme'
import { ROOTS, tabTitles } from '../wiring/tab-names'
import type { TabsCheckProps } from './index'
import { note } from './note'

let made = 0
const heard = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => { heard.add(listener); return () => { heard.delete(listener) } }

export function Made({ children }: { children: ReactNode }): ReactNode {
  useEffect(() => { made++; heard.forEach(listener => listener()) }, [])
  return children
}

export function TabsCheck({ opened, tab, docked, room, words }: TabsCheckProps & { opened: string | null }): ReactNode {
  const t = useTheme()
  const times = useSyncExternalStore(subscribe, () => made)
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    const ask = (url?: string | null): void => { if (/:\/\/tabs(?:[?#]|$)/.test(url ?? '')) setAsked(n => n + 1) }
    void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(ask, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => ask(url))
    return () => sub.remove()
  }, [opened])
  const { Orchestrator: home, BoardTab: board } = tabTitles(words)
  // The bar's words go with it: the walk taps a tab by its name.
  useEffect(() => {
    if (asked && tab) void note('parts: tabs', { selected: tab === 'Orchestrator' ? tab : ROOTS[tab], docked, made: times, room, home, board })
  }, [asked, tab, docked, times, room, home, board])
  return asked ? <Text testID="tabs-made" pointerEvents="none" maxFontSizeMultiplier={1} style={[styles.made, { color: t.textFaint }]}>{`made ${times}`}</Text> : null
}

const styles = StyleSheet.create({ made: { position: 'absolute', top: 0, left: 0, fontSize: 9 } })
