/// What Needs you shows on an open iPhone Duo while nothing waits (ov-2228): that nothing does, on one line, and under it
/// the agents at work and the latest landings, each of which opens beside it. A phone keeps the plain empty page.

import { useCallback, useMemo, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { sameItems, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { landingRowOf, landingsView } from '@farcooler/glacier-core/select/landings'
import type { State } from '@farcooler/glacier-core/store/store'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { useSpins } from './Connection'
import { AgentRow, atWork, type HomeWords } from './Home'
import { KeptList } from './kept-list'
import { Head, Quiet, Row } from './rows'

/// How many landings it shows. Landings has them all.
const LATEST = 5
/// The latest that landed, newest first: not one in the gate, waiting or failed.
export function latestLandings(workspace: string): (state: State) => string[] {
  const view = landingsView(workspace)
  return state => {
    const latest: string[] = []
    for (const line of view(state).lines) {
      if (latest.length === LATEST) break
      const id = line.slice(line.indexOf(':') + 1), landing = line.startsWith('landing:') ? landingRowOf(id)(state) : undefined
      if (landing?.glyph === 'done' && !landing.steps) latest.push(id)
    }
    return latest
  }
}

export interface MeanwhileProps {
  workspace: string
  /// The core's: `empty` is Needs you's own, and `landings` the screen's name.
  words: HomeWords & { empty: string; landings: string }
  onTicket(ticket: string, agent: string): void
  onLanding(landing: string): void
}

export function Meanwhile({ workspace, words, onTicket, onLanding }: MeanwhileProps): ReactNode {
  const t = useTheme()
  useTopic(useMemo(() => ({ kind: 'agents', workspace }) as const, [workspace]))
  // Its agents' tickets' titles, as Home reads them.
  useTopic(useMemo(() => ({ kind: 'board', workspace }) as const, [workspace]))
  useTopic(useMemo(() => ({ kind: 'landings', workspace }) as const, [workspace]))
  // A cursor comes with the first read, and stays through a loss.
  const read = useSelector(state => typeof state.topics[`agents:${workspace}`]?.cursor === 'string')
  const agents = useSelector(useMemo(() => atWork(workspace), [workspace]), sameItems)
  const landings = useSelector(useMemo(() => latestLandings(workspace), [workspace]), sameItems)
  const reading = useSpins()
  const lines = useMemo(() => [
    'note:', ...(read || reading ? ['head:agents'] : []), ...(read ? agents.length ? agents.map(id => `agent:${id}`) : ['none:'] : reading ? ['reading:'] : []),
    ...(landings.length ? ['head:landings', ...landings.map(id => `landing:${id}`)] : []),
  ], [read, reading, agents, landings])
  const row = useCallback((index: number): ReactNode => {
    const line = lines[index], at = line.indexOf(':'), id = line.slice(at + 1)
    const place = { first: lines[index - 1]?.startsWith('head:') ?? true, last: lines[index + 1]?.startsWith('head:') ?? true }
    switch (line.slice(0, at)) {
      case 'note': return <View style={[styles.note, { paddingHorizontal: t.edge + space['4'] }]}><Text testID="needs-nothing" style={[t.type.body, { color: t.text }]}>{words.empty}</Text></View>
      case 'head': return id === 'agents' ? <Head title={words.atWork} note={agents.length} /> : <Head title={words.landings} />
      case 'agent': return <AgentRow id={id} {...place} onTicket={onTicket} />
      case 'landing': return <LandingRow id={id} {...place} onLanding={onLanding} />
      default: return <Quiet>{line === 'none:' ? words.idle : words.reading}</Quiet>
    }
  }, [lines, words, agents.length, t, onTicket, onLanding])
  return <KeptList testID="needs-meanwhile" lines={lines} row={row} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.list} accessibilityLabel={words.empty} contentInsetAdjustmentBehavior="automatic" />
}

/// The day is said as well as the hour: the latest may be of more than one.
function LandingRow({ id, onLanding, ...place }: { id: string; first: boolean; last: boolean; onLanding(landing: string): void }): ReactNode {
  const landing = useSelector(useMemo(() => landingRowOf(id), [id]))
  if (!landing) return null
  return <Row id={`meanwhile-${id}`} glyph={{ status: landing.glyph }} title={landing.title} sub={[landing.groupTitle, landing.meta].filter(Boolean).join(' · ')} end={landing.time} opens {...place} onPress={() => onLanding(id)} />
}

const styles = StyleSheet.create({ list: { paddingBottom: space['6'] }, note: { paddingTop: space['3'] } })
