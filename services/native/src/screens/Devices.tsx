/// Who can reach the runner in use, on Account (ov-2206): each phone, browser
/// and device with its kind and when it was last used, and the button that ends
/// it. The rules are runner/devices.ts's, and the words account/device-words.ts's.
///
/// - A press asks once. The row stays, at work, until the runner has done it.
/// - A new key's notification opens Account on its row, which is marked.
/// - The list is read again with each connection, and when the app comes back.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, AppState, StyleSheet, View } from 'react-native'

import { asksEnd, DEVICES, saysEnd, saysEnded, saysMine, saysNotEnded, saysRow, saysUnread } from '../account/device-words'
import type { NewKey } from '../notices/shown'
import { isKey, type Devices as Source, type Listed } from '../runner/devices'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Ask } from './ask'
import { Button } from './Button'

export interface DevicesProps {
  /// The runner's name, and this phone's others.
  runner: string
  others: readonly string[]
  source: RunnerSource & { devices: Source }
  /// What a tapped notification is about, or null.
  wanted: NewKey | null
  /// Where the row it names is, from this section's top, once it is drawn.
  onFound(y: number): void
}

export function Devices({ runner, others, source, wanted, onFound }: DevicesProps): ReactNode {
  const t = useTheme()
  const { devices } = source
  const link = useSyncExternalStore(source.onStatus, () => source.link)
  const [rows, setRows] = useState<readonly Listed[] | null>(null)
  const [unread, setUnread] = useState(false)
  const [asked, setAsked] = useState<Listed | null>(null)
  const [ending, setEnding] = useState<string | null>(null)
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null)
  // Only the last read counts: one begun before a key was ended would bring it back.
  const reads = useRef(0)
  const read = useCallback(async (): Promise<void> => {
    const mine = ++reads.current
    try {
      const listed = await devices.list()
      if (mine !== reads.current) return
      setRows(listed)
      setUnread(false)
    } catch {
      if (mine === reads.current) setUnread(true)
    }
  }, [devices])
  // A new connection's source may be another runner's: nothing of the last one's stays to be pressed.
  useEffect(() => () => { setRows(null); setAsked(null) }, [devices])
  useEffect(() => {
    if (link === null) return
    void read()
    const front = AppState.addEventListener('change', state => { if (state === 'active') void read() })
    return () => { reads.current += 1; front.remove() }
  }, [link, read, wanted])

  const end = (row: Listed): void => {
    setAsked(null)
    setSaid(null)
    setEnding(row.id)
    devices.end(row).then(() => {
      setRows(now => now?.filter(each => each.id !== row.id) ?? null)
      setSaid({ words: saysEnded(row, runner, others), bad: false })
    }, e => setSaid({ words: saysNotEnded(e as Error & { what?: string }, runner), bad: true }))
      .finally(() => { setEnding(null); void read() })
  }

  const now = Date.now()
  const found = wanted?.key ? rows?.find(row => isKey(row, wanted.key!)) : undefined
  // Its place may be known before or after which row it is. It is gone to once, however the list moves after.
  const places = useRef(new Map<string, number>())
  const shown = useRef<NewKey | null>(null)
  const show = (): void => {
    const y = found && places.current.get(found.id)
    if (y === undefined || shown.current === wanted) return
    shown.current = wanted
    onFound(y)
  }
  useEffect(show, [found?.id, wanted])
  const quiet = [t.type.detail, { color: t.textMuted }]
  return (
    <View testID="account-devices" style={styles.section}>
      <Text style={[t.type.heading, { color: t.text }]} accessibilityRole="header">{DEVICES.title(runner)}</Text>
      <Text style={quiet}>{DEVICES.about(runner)}</Text>
      {wanted && rows && !found && <Text testID="devices-wanted" style={[t.type.body, { color: t.text }]}>{wanted.key ? DEVICES.gone(runner) : DEVICES.look}</Text>}
      {said && <Text testID="devices-said" style={[t.type.body, { color: said.bad ? t.dangerText : t.text }]} accessibilityLiveRegion="polite">{said.words}</Text>}
      {link === null ? <Text style={quiet}>{DEVICES.away(runner)}</Text>
        : unread ? <><Text style={[t.type.body, { color: t.dangerText }]}>{saysUnread(runner)}</Text><Button id="devices-again" title={DEVICES.again} onPress={() => void read()} /></>
        : rows === null && <View style={styles.reading}><ActivityIndicator /><Text style={quiet}>{DEVICES.reading}</Text></View>}
      {rows?.map(row => (
        <View key={row.id} testID={`device-${row.id}`} onLayout={({ nativeEvent }) => { places.current.set(row.id, nativeEvent.layout.y); if (row === found) show() }}
          style={[styles.row, { borderRadius: t.radius.group, backgroundColor: t.bgCard, borderColor: row === found ? t.accent : t.bgCard }]}>
          {row === found && <Text style={[t.type.detail, { color: t.accentText }]}>{DEVICES.added}</Text>}
          <Text style={[t.type.heading, { color: t.text }]}>{row.name}</Text>
          {row.mine && <Text style={[t.type.detail, { color: t.text }]}>{saysMine(row)}</Text>}
          <Text style={quiet}>{saysRow(row, now)}</Text>
          {!row.mine && <Button id={`device-end-${row.id}`} title={saysEnd(row, ending === row.id)} label={`${saysEnd(row)} ${row.name}`} onPress={() => setAsked(row)} disabled={ending !== null || link === null} />}
        </View>
      ))}
      {asked && <Ask id="device-ask" {...asksEnd(asked, runner)} dismiss="Cancel" destructive onClose={() => setAsked(null)} onSubmit={() => end(asked)} />}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: space['3'] },
  reading: { flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  row: { padding: space['4'], gap: space['1'], borderWidth: 1 },
})
