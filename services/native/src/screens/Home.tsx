/// Home (ov-2095): what no tab has (ov-2217). The agents at work, and the way to
/// the Plan, the runner, the account and this device. What needs the owner is Needs
/// you's, which has the count on its tab.
///
/// - An agent opens the ticket it is on. One on no ticket opens nothing. An engine step opens its ticket with no
///   agent chosen: it has no terminal (ov-2237).
/// - An agent's row is its ticket's title, with the agent and what it is doing
///   under it. On no ticket it is the agent's own name (ov-2223).
/// - A list nobody has read yet says so, and with no connection it isn't here:
///   the line over the screen says why (Connection.tsx).

import { useCallback, useMemo, useRef, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentIds, agentOf, glyphOf } from '@farcooler/glacier-core/select/agents'
import { Minutes } from '@farcooler/glacier-core/select/clock'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import type { State } from '@farcooler/glacier-core/store/store'
import { SCREEN_ICONS, type IconName } from '../shared/icons'
import { space, useTheme } from '../shared/theme'
import { useSpins } from './Connection'
import { KeptList, type KeptListHandle } from './kept-list'
import { useListKeys } from './keys-here'
import { Over } from './over'
import { Apart, Head, Quiet, Row } from './rows'

/// The core's words (`glacier_shell::home_words`).
export interface HomeWords { label: string; atWork: string; idle: string; reading: string }

/// A way to another page, and what is said of it now: a few words, since the page itself says the rest.
export interface Way { id: string; icon: IconName; title: string; about?: string; go(): void }

/// Whether an agent is one at work: neither the orchestrator, which has its own place, nor a shell, nor one that has stopped.
const works = (agent: Entity<'agent'> | undefined): boolean => !!agent && !agent.orchestrator && !agent.shell && !agent.stopped
export const atWork = (workspace: string) => (state: State): string[] => agentIds(state, workspace).filter(id => works(agentOf(id)(state)))

/// Whether the list can be shown: it has an agent, or the runner has said it has none. An empty copy the app kept
/// (ov-2207), one being read again, or one still without the engine's steps says nothing yet (ov-2237).
export const agentsListed = (workspace: string) => (state: State): boolean => {
  const topic = state.topics[`agents:${workspace}`]
  // A cursor comes with the first read, and stays through a loss.
  return typeof topic?.cursor === 'string' && ((topic.status === 'live' && !topic.partial) || atWork(workspace)(state).length > 0)
}

/// Home's lines, each `<kind>:<id>`. A list not read yet is null.
export function homeLines(agents: readonly string[] | null, ways: readonly string[], reading: boolean): string[] {
  const work = agents?.length ? agents.map(id => `agent:${id}`) : agents ? ['none:agents'] : reading ? ['reading:agents'] : null
  return [...(work ? ['head:agents', ...work] : []), 'head:ways', ...ways.map(id => `way:${id}`)]
}

const kindOf = (line: string | undefined): string | undefined => line?.slice(0, line.indexOf(':'))
const idOf = (line: string): string => line.slice(line.indexOf(':') + 1)

export interface HomeProps {
  workspace: string
  words: HomeWords
  ways: readonly Way[]
  /// Whose Home it is, over its rows.
  above?: ReactNode
  /// `step`: the agent is an engine step, whose ticket opens with no agent chosen.
  onTicket(ticket: string, agent: string, step: boolean): void
}

export function Home({ workspace, words, ways, above, onTicket }: HomeProps): ReactNode {
  const t = useTheme()
  // An agent's line changes as its question is answered.
  useTopic({ kind: 'needs' })
  useTopic({ kind: 'agents', workspace })
  // Its tickets' titles.
  useTopic({ kind: 'board', workspace })
  const readAgents = useSelector(useMemo(() => agentsListed(workspace), [workspace]))
  const agents = useSelector(useMemo(() => atWork(workspace), [workspace]), sameItems)
  const reading = useSpins()
  const lines = useMemo(() => [...(above ? ['above:'] : []), ...homeLines(readAgents ? agents : null, ways.map(way => way.id), reading)], [!above, readAgents, agents, ways, reading])
  const list = useRef<KeptListHandle>(null)
  const { store } = useGlacier()
  const cursor = useListKeys({
    keys: lines,
    selectable: line => kindOf(line) === 'agent' || kindOf(line) === 'way',
    open: index => {
      const line = lines[index], id = idOf(line)
      if (kindOf(line) === 'way') return ways.find(way => way.id === id)?.go()
      const agent = agentOf(id)(store.read())
      if (agent?.ticket) onTicket(agent.ticket, agent.terminal, !!agent.step)
    },
    reveal: line => list.current?.reveal(line),
  })
  const row = useCallback((index: number): ReactNode => {
    const line = lines[index], id = idOf(line)
    const place = { first: kindOf(lines[index - 1]) === 'head', last: index === lines.length - 1 || kindOf(lines[index + 1]) === 'head' }
    switch (kindOf(line)) {
      case 'above': return <Over head>{above}</Over>
      case 'head': return id === 'agents' ? <Head title={words.atWork} note={agents.length} /> : <Apart />
      case 'reading': return <Quiet>{words.reading}</Quiet>
      case 'none': return <Quiet>{words.idle}</Quiet>
      case 'agent': return <AgentRow id={id} {...place} active={line === cursor} onTicket={onTicket} />
      default: {
        const way = ways.find(each => each.id === id)!
        return <Row id={`home-${id}`} icon={way.icon} title={way.title} sub={way.about} opens {...place} active={line === cursor} onPress={way.go} />
      }
    }
  }, [lines, words, agents.length, ways, above, onTicket, cursor])
  return (
    <Minutes>
      <KeptList ref={list} testID="home-list" lines={lines} row={row} style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.list}
        accessibilityLabel={words.label} contentInsetAdjustmentBehavior="automatic" />
    </Minutes>
  )
}

/// The dot is held to the words before it, so no line starts with it.
const BEFORE_DOT = '\u00a0· '

/// What an agent's row says: its ticket's title, and under it who is on it and what they are doing. With no ticket,
/// or none whose title is read, it is the agent's name.
export function agentWords(name: string, ticket: string | undefined, doing: string | undefined): { title: string; sub?: string } {
  return ticket && ticket !== name ? { title: ticket, sub: [name, doing].filter(Boolean).join(BEFORE_DOT) } : { title: name, sub: doing }
}

function AgentRow({ id, onTicket, ...row }: { id: string; first: boolean; last: boolean; active: boolean; onTicket: HomeProps['onTicket'] }): ReactNode {
  const agent = useSelector(useMemo(() => agentOf(id), [id]))
  const glyph = useSelector(useMemo(() => glyphOf(id), [id]))
  const on = agent?.ticket
  const title = useSelector(useCallback((state: State) => on ? state.server.ticket.byId.get(on)?.title : undefined, [on]))
  if (!agent) return null
  const { ticket, terminal } = agent
  // Once its question is answered, it does what it did before it asked.
  const doing = glyph !== agent.glyph && agent.calmDoing ? agent.calmDoing : agent.doing
  return <Row id={`home-agent-${terminal}`} glyph={{ status: glyph ?? agent.glyph, progress: agent.progress }} {...agentWords(agent.label, title, doing ?? agent.detail)} opens={!!ticket} {...row}
    onPress={ticket ? () => onTicket(ticket, terminal, !!agent.step) : undefined} handled={ticket ? { ticket, agent: terminal } : undefined} />
}

/// The icons of the ways that aren't the test setup's.
export const WAY_ICONS = { Plan: SCREEN_ICONS.plan, Runner: 'server', Account: 'user', Device: 'smartphone' } as const satisfies Record<string, IconName>

const styles = StyleSheet.create({ list: { paddingBottom: space['6'] } })
