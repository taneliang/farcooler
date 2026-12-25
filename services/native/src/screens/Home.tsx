/// Home (ov-2095): what needs the owner, the agents at work, and the way to
/// what has no tab: the Plan, the runner, the account and this device. Landings
/// has one, and is here too.
///
/// - A question opens on Needs you, where it is answered. The first few are here,
///   and a row for the rest.
/// - An agent opens the ticket it is on. One on no ticket opens nothing.
/// - A list nobody has read yet says so, and with no connection it isn't here:
///   the line over the screen says why (Connection.tsx).

import { useCallback, useMemo, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentIds, agentOf, glyphOf, needCount } from '@farcooler/glacier-core/select/agents'
import { Minutes } from '@farcooler/glacier-core/select/clock'
import { sameItems, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { lineNeed, needLines, needOf } from '@farcooler/glacier-core/select/needs'
import { fill } from '@farcooler/glacier-core/select/ticket'
import type { State } from '@farcooler/glacier-core/store/store'
import { SCREEN_ICONS, type IconName } from '../shared/icons'
import { space, useTheme } from '../shared/theme'
import { useSpins } from './Connection'
import { KeptList } from './kept-list'
import { Head, Quiet, Row } from './rows'

/// The core's words (`glacier_shell::home_words`).
export interface HomeWords { label: string; atWork: string; idle: string; all: string; reading: string }

/// A way to another page, and what is said of it now.
export interface Way { id: string; icon: IconName; title: string; about?: string; go(): void }

/// How many questions are here before the row that shows them all.
const FIRST = 3

/// Whether an agent is one at work: neither the orchestrator, which has its own place, nor a shell, nor one that has stopped.
const works = (agent: Entity<'agent'> | undefined): boolean => !!agent && !agent.orchestrator && !agent.shell && !agent.stopped
export const atWork = (workspace: string) => (state: State): string[] => agentIds(state, workspace).filter(id => works(agentOf(id)(state)))

/// Home's lines, each `<kind>:<id>`. A list not read yet is null.
export function homeLines(needs: readonly string[] | null, agents: readonly string[] | null, ways: readonly string[], reading: boolean): string[] {
  const group = (of: string, kind: string, ids: readonly string[] | null, shown: number): string[] =>
    ids === null ? reading ? [`head:${of}`, `reading:${of}`] : []
      : [`head:${of}`, ...ids.slice(0, shown).map(id => `${kind}:${id}`), ...(ids.length > shown ? [`all:${of}`] : ids.length ? [] : [`none:${of}`])]
  return [...group('needs', 'need', needs, FIRST), ...group('agents', 'agent', agents, Infinity), 'head:ways', ...ways.map(id => `way:${id}`)]
}

const kindOf = (line: string | undefined): string | undefined => line?.slice(0, line.indexOf(':'))
const idOf = (line: string): string => line.slice(line.indexOf(':') + 1)

export interface HomeProps {
  workspace: string
  words: HomeWords
  /// Needs you's name, and what it says while it is empty.
  needs: { title: string; empty: string }
  ways: readonly Way[]
  /// Opens Needs you, on one of its questions.
  onNeeds(need?: string): void
  onTicket(ticket: string, agent: string): void
}

export function Home({ workspace, words, needs, ways, onNeeds, onTicket }: HomeProps): ReactNode {
  const t = useTheme()
  useTopic({ kind: 'needs' })
  useTopic({ kind: 'agents', workspace })
  // A cursor comes with the first read, and stays through a loss.
  const readNeeds = useSelector(state => typeof state.topics.needs?.cursor === 'string')
  const readAgents = useSelector(state => typeof state.topics[`agents:${workspace}`]?.cursor === 'string')
  const asks = useSelector(needLines, sameItems)
  const agents = useSelector(useMemo(() => atWork(workspace), [workspace]), sameItems)
  const count = useSelector(needCount)
  const reading = useSpins()
  const lines = useMemo(() => homeLines(readNeeds ? asks.map(lineNeed) : null, readAgents ? agents : null, ways.map(way => way.id), reading), [readNeeds, asks, readAgents, agents, ways, reading])
  const row = useCallback((index: number): ReactNode => {
    const line = lines[index], id = idOf(line)
    const place = { first: kindOf(lines[index - 1]) === 'head', last: index === lines.length - 1 || kindOf(lines[index + 1]) === 'head' }
    switch (kindOf(line)) {
      case 'head': return id === 'needs' ? <Head title={needs.title} note={count} /> : id === 'agents' ? <Head title={words.atWork} note={agents.length} /> : <View style={styles.apart} />
      case 'reading': return <Quiet>{words.reading}</Quiet>
      case 'none': return <Quiet>{id === 'needs' ? needs.empty : words.idle}</Quiet>
      case 'need': return <NeedRow id={id} {...place} onPress={() => onNeeds(id)} />
      case 'all': return <Row id="home-all-needs" title={fill(words.all, { n: String(asks.length) })} opens {...place} onPress={() => onNeeds()} />
      case 'agent': return <AgentRow id={id} {...place} onTicket={onTicket} />
      default: {
        const way = ways.find(each => each.id === id)!
        // The runner's says what to do next, at its end.
        return <Row id={`home-${id}`} icon={way.icon} title={way.title} sub={way.about} whole opens {...place} onPress={way.go} />
      }
    }
  }, [lines, needs, words, count, agents.length, asks.length, ways, onNeeds, onTicket])
  return (
    <Minutes>
      <KeptList testID="home-list" lines={lines} row={row} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.list}
        accessibilityLabel={words.label} contentInsetAdjustmentBehavior="automatic" />
    </Minutes>
  )
}

function NeedRow({ id, ...row }: { id: string; first: boolean; last: boolean; onPress(): void }): ReactNode {
  const need = useSelector(useMemo(() => needOf(id), [id]))
  return need ? <Row id={`home-need-${id}`} glyph={{ status: need.glyph }} title={need.title} since={need.since} {...row} /> : null
}

function AgentRow({ id, onTicket, ...row }: { id: string; first: boolean; last: boolean; onTicket(ticket: string, agent: string): void }): ReactNode {
  const agent = useSelector(useMemo(() => agentOf(id), [id]))
  const glyph = useSelector(useMemo(() => glyphOf(id), [id]))
  if (!agent) return null
  const { ticket, terminal } = agent
  // Once its question is answered, it does what it did before it asked.
  const doing = glyph !== agent.glyph && agent.calmDoing ? agent.calmDoing : agent.doing
  return <Row id={`home-agent-${terminal}`} glyph={{ status: glyph ?? agent.glyph, progress: agent.progress }} title={agent.label} sub={doing ?? agent.detail} opens={!!ticket} {...row}
    onPress={ticket ? () => onTicket(ticket, terminal) : undefined} />
}

/// The icons of the ways that aren't the test setup's.
export const WAY_ICONS = { Plan: SCREEN_ICONS.plan, Landings: SCREEN_ICONS.landings, Runner: 'server', Account: 'user', Device: 'smartphone' } as const satisfies Record<string, IconName>

const styles = StyleSheet.create({ list: { paddingBottom: space['6'] }, apart: { height: space['5'] } })
