/// What a call to the core costs over the DOM bridge (ov-1963): each of the
/// four calls the screens make, `ROUNDS` times one after another, timed from
/// the native call to its answer, with the wasm's own part apart. Shown, and
/// sent to the local test setup's log as `core: cost` for the report. `run`
/// (farcooler-spike-test://core?run=1) measures as the screen opens, for a headless
/// emulator. In a test build only (index.ts).

import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

import { summarize, type Bridge, type Summary } from '../core/bridge'
import { useCore } from '../core/CoreProvider'
import { boardRead, needsList } from '../fixture'
import { useTheme } from '../shared/theme'
import { note } from './note'

export const ROUNDS = 50

/// `ROUNDS` of each call, in turn, and their costs.
export async function measure(core: Bridge, rounds = ROUNDS): Promise<Summary[]> {
  const from = core.costs.length
  const now = Date.now()
  const needs = JSON.stringify(needsList(now))
  const board = JSON.stringify(boardRead(now))
  for (let i = 0; i < rounds; i++) await core.words()
  for (let i = 0; i < rounds; i++) await core.needs(needs)
  for (let i = 0; i < rounds; i++) await core.board(board)
  for (let i = 0; i < rounds; i++) await core.boardWords()
  return summarize(core.costs.slice(from))
}

export function CoreCost({ run }: { run: boolean }): ReactNode {
  const t = useTheme()
  const core = useCore()
  const [result, setResult] = useState<Summary[] | string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async (): Promise<void> => {
    setBusy(true)
    try {
      const summary = await measure(core)
      setResult(summary)
      void note('core: cost', { ok: true, rounds: ROUNDS, loadMs: core.loadMs, summary })
    } catch (e) {
      setResult(String(e))
      void note('core: cost', { ok: false, text: String(e) })
    }
    setBusy(false)
  }
  useEffect(() => { if (run) void go() }, [run])
  const ms = (n: number) => `${n.toFixed(1)} ms`
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page}>
      <Text style={{ color: t.textMuted }}>The core loaded in {core.loadMs === null ? '…' : ms(core.loadMs)}. Each call {ROUNDS} times, median and 95th percentile.</Text>
      {typeof result === 'string' && <Text style={{ color: t.dangerText }}>{result}</Text>}
      {Array.isArray(result) && result.map(s => (
        <View key={s.call} style={[styles.card, { backgroundColor: t.bgCard }]} testID={`cost-${s.call}`}>
          <Text style={{ color: t.text, fontWeight: '600' }}>{s.call} ({s.inBytes} B in, {s.outBytes} B out)</Text>
          <Text style={{ color: t.text }}>round trip {ms(s.roundMs.p50)} · p95 {ms(s.roundMs.p95)}</Text>
          <Text style={{ color: t.textMuted }}>wasm {ms(s.computeMs.p50)} · bridge {ms(s.bridgeMs.p50)} (p95 {ms(s.bridgeMs.p95)})</Text>
        </View>
      ))}
      <Pressable disabled={busy} onPress={() => void go()} accessibilityRole="button" style={[styles.button, { backgroundColor: t.accent, opacity: busy ? 0.5 : 1 }]}>
        <Text style={{ color: t.onAccent, fontWeight: '600' }}>{busy ? 'Measuring…' : 'Measure'}</Text>
      </Pressable>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  card: { borderRadius: 12, padding: 14, gap: 4 },
  button: { height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
})
