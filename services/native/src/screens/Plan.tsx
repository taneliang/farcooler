/// The Plan in the app (ov-2095): what runs, what is next and why it waits,
/// the initiatives, and what was decided for you, as the web's Plan has them. It
/// is only read here; a ticket opens. Changing the order, an initiative's Next
/// line and keeping a decision are the web's until the Plan is a shared screen
/// (ov-2074), which takes this one's place.

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { idOfLine, planLines, planNote, planRowOf, sectionOf, type PlanLine } from '@farcooler/glacier-core/select/plan'
import { fill } from '@farcooler/glacier-core/select/ticket'
import { age } from '../age'
import type { IconName } from '../shared/icons'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { KeptList } from './kept-list'
import { KitButton } from './kit-button'
import { EmptyMark, Loading } from './needs-kit'
import { Head, Quiet, Row } from './rows'

/// The page's words, from the core (`glacierPlanWords`): those that are said here.
export interface PlanWords { label: string; loading: string; more: string; inStep: string }

export function Plan({ workspace, words, onTicket }: { workspace: string; words: PlanWords; onTicket(ticket: string): void }): ReactNode {
  const t = useTheme()
  useTopic({ kind: 'plan', workspace })
  const lines = useSelector(useMemo(() => planLines(workspace), [workspace]), sameItems)
  const note = useSelector(useMemo(() => planNote(workspace), [workspace]))
  const row = useCallback((index: number): ReactNode => {
    const line = lines[index], id = idOfLine(line)
    if (line.startsWith('head:')) return <SectionHead id={id} />
    if (line.startsWith('empty:')) return <SectionEmpty id={id} />
    if (line.startsWith('more:')) return <More workspace={workspace} words={words} />
    return <PlanRow id={id} words={words} first={!lines[index - 1]?.startsWith('row:')} last={!lines[index + 1]?.startsWith('row:')} onTicket={onTicket} />
  }, [lines, workspace, words, onTicket])
  if (!lines.length) {
    return (
      <View style={[styles.center, { backgroundColor: t.bgPanel, paddingHorizontal: t.edge }]}>
        {note ? <><EmptyMark of="route" /><Text style={[t.type.body, styles.note, { color: t.textMuted }]}>{note}</Text></> : <Loading label={words.loading} />}
      </View>
    )
  }
  return (
    <Minutes>
      <KeptList testID="plan-list" lines={lines} row={row} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.list}
        accessibilityLabel={words.label} contentInsetAdjustmentBehavior="automatic" />
    </Minutes>
  )
}

function SectionHead({ id }: { id: string }): ReactNode {
  const section = useSelector(useMemo(() => sectionOf(id), [id]))
  return section ? <Head title={section.title} note={section.note} /> : null
}

function SectionEmpty({ id }: { id: string }): ReactNode {
  const empty = useSelector(useMemo(() => (state => sectionOf(id)(state)?.empty), [id]))
  return empty ? <Quiet>{empty}</Quiet> : null
}

function More({ workspace, words }: { workspace: string; words: PlanWords }): ReactNode {
  const { sync } = useGlacier()
  const [busy, setBusy] = useState(false)
  const more = (): void => {
    setBusy(true)
    void sync.older({ kind: 'plan', workspace }).catch(() => {}).finally(() => setBusy(false))
  }
  return <View style={styles.more}><KitButton variant="ghost" label={words.more} busy={busy} onPress={more} /></View>
}

function PlanRow({ id, words, onTicket, ...place }: { id: string; words: PlanWords; first: boolean; last: boolean; onTicket(ticket: string): void }): ReactNode {
  const row = useSelector(useMemo(() => planRowOf(id), [id]))
  if (!row) return null
  const { task } = row
  return <Row id={`plan-row-${id}`} {...place} title={row.title} glyph={row.glyph ? { status: row.glyph, progress: row.progress } : undefined} icon={row.icon as IconName | undefined}
    sub={<>{row.sub}{!!row.stepSince && <> · <InStep since={row.stepSince} words={words} /></>}</>} warns={row.stale}
    end={row.meta} since={row.since} onPress={task ? () => onTicket(task) : undefined} />
}

function InStep({ since, words }: { since: number; words: PlanWords }): ReactNode {
  return <>{fill(words.inStep, { age: useAge(age, since) })}</>
}

const styles = StyleSheet.create({
  list: { paddingBottom: space['6'] },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space['3'] },
  note: { textAlign: 'center' },
  more: { alignItems: 'center', paddingTop: space['2'] },
})
