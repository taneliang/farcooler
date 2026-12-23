/// The lock on DOM pages, on a device (ov-2046): a page that tries to
/// navigate, call out and read files (HostilePage.tsx), and what became of
/// each try. The last try is made while the app's JavaScript is too busy to
/// refuse it; the page is then a new one, back where it belongs. Shown, and
/// sent to the local test setup's log as `lock: tries` and `lock: page`; that
/// log's `lock: reached` is any request that got out. Before the tries, a page
/// without the lock frames the same file (Unlocked.tsx): `lock: control` says
/// whether it loaded, and only if it did does its silence under the lock mean
/// anything (ov-2065). `run`
/// (farcooler-spike-test://lock?run=1) starts it as the screen opens. In a
/// test build only (index.ts).

import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native'

import { lockedPage } from '../dom/locked-page'
import { useTheme } from '../shared/theme'
import type { Control } from './control-page'
import Framed from './Framed'
import HostilePage, { type Try } from './HostilePage'
import { note } from './note'
import { Unlocked } from './Unlocked'

const Hostile = lockedPage(HostilePage)
const Beside = lockedPage(Framed)
/// Longer than the control's own wait, and a web view's start on a slow emulator.
const CONTROL_WAIT = 60_000
const GREETING = 'A "quoted" title with `ticks`, \\ and ${1 + 1}'

export function PageLock({ run }: { run: boolean }): ReactNode {
  const t = useTheme()
  const [going, setGoing] = useState(run)
  const [tries, setTries] = useState<Try[]>([])
  const [pages, setPages] = useState(0)
  const [beside, setBeside] = useState<string | null>(null)
  const [trial, setTrial] = useState<{ page: string; framed: string; said(control: Control): void } | null>(null)
  const [control, setControl] = useState<Control | null>(null)
  const count = useRef(0)
  const at = useRef<string | null>(null)
  const here = useCallback(async (url: string) => { at.current = url; setBeside(url) }, [])
  const hello = useCallback(async (greeting: string, page: string, framed: string) => {
    const n = ++count.current
    setPages(n)
    void note('lock: page', { n, page, intact: greeting === GREETING })
    if (n > 1) return false
    const came = await new Promise<Control>(said => {
      setTimeout(() => said({ stopped: true, detail: 'the page without the lock never said anything' }), CONTROL_WAIT)
      setTrial({ page, framed, said })
    })
    setTrial(null)
    setControl(came)
    await note('lock: control', { beside: at.current, ...came })
    return true
  }, []) as unknown as (greeting: string, page: string, framed: string) => Promise<void>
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
      {going && beside === null && <Beside style={styles.web} here={here} />}
      {going && beside !== null && <Hostile style={styles.web} greeting={GREETING} beside={beside} hello={hello} tried={tried} stall={stall} />}
      {trial && beside !== null && <Unlocked beside={beside} {...trial} />}
      <Text style={{ color: t.textMuted }}>{pages < 2 ? `Page ${pages}` : `Page ${pages}: the last try cost it its page, and it got a new one`}</Text>
      {control && <Text style={{ color: control.stopped ? t.dangerText : t.text }}>Without the lock, frame the file beside it: {control.detail}</Text>}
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
