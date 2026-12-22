/// The lock on DOM pages, on a device (ov-2046): a page that tries to
/// navigate, call out and read files (HostilePage.tsx), and what became of
/// each try. The last try is made while the app's JavaScript is too busy to
/// refuse it; the page is then a new one, back where it belongs. Shown, and
/// sent to the local test setup's log as `lock: tries` and `lock: page`; that
/// log's `lock: reached` is any request that got out. `run`
/// (farcooler-spike-test://lock?run=1) starts it as the screen opens. In a
/// test build only (index.ts).

import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native'

import { lockedPage } from '../dom/locked-page'
import { useTheme } from '../shared/theme'
import HostilePage, { type Try } from './HostilePage'
import { note } from './note'

const Hostile = lockedPage(HostilePage)
const GREETING = 'A "quoted" title with `ticks`, \\ and ${1 + 1}'

export function PageLock({ run }: { run: boolean }): ReactNode {
  const t = useTheme()
  const [going, setGoing] = useState(run)
  const [tries, setTries] = useState<Try[]>([])
  const [pages, setPages] = useState(0)
  const count = useRef(0)
  const hello = useCallback(async (greeting: string, page: string) => {
    const n = ++count.current
    setPages(n)
    void note('lock: page', { n, page, intact: greeting === GREETING })
    return n === 1
  }, []) as unknown as (greeting: string, page: string) => Promise<void>
  const tried = useCallback(async (all: Try[]) => {
    setTries(all)
    await note('lock: tries', { ok: all.every(x => x.stopped), tries: all })
  }, [])
  const stall = useCallback(async (ms: number) => { for (const end = Date.now() + ms; Date.now() < end;); }, [])
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.page}>
      {!going && (
        <Pressable onPress={() => setGoing(true)} accessibilityRole="button" style={[styles.button, { backgroundColor: t.accent }]}>
          <Text style={{ color: t.onAccent, fontWeight: '600' }}>Try to get out</Text>
        </Pressable>
      )}
      {going && <Hostile style={styles.web} greeting={GREETING} hello={hello} tried={tried} stall={stall} />}
      <Text style={{ color: t.textMuted }}>{pages < 2 ? `Page ${pages}` : `Page ${pages}: the last try cost it its page, and it got a new one`}</Text>
      {tries.map(x => (
        <Text key={x.what} style={{ color: x.stopped ? t.text : t.dangerText }}>{x.stopped ? 'Stopped' : 'GOT OUT'}: {x.what} ({x.detail})</Text>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 6 },
  web: { height: 60 },
  button: { height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
})
