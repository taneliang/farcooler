import { useMemo, type ReactElement, type ReactNode } from 'react'

import { needOf } from '@farcooler/glacier-core/select/needs'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { nativeGlacier } from '../../glacier'
import { ScrollsAboveKeyboard } from '../../screens/above-keyboard'
import { Connected, useHeld } from '../../screens/Connection'
import { ItemPage } from '../../screens/item-page'
import { needsKit } from '../../screens/needs-kit'
import { NeedItem, Needs, type NeedsProps } from '../../shared/Needs'
import { SpotAt } from '../spot-at'
import { Stack, type Wired } from '../stack'
import { spaceOf } from '../whose'

/// Needs you's ages, looked at again each minute.
export const useNeedsClock = (glacier: ReturnType<typeof nativeGlacier>) =>
  useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])

/// The ticket an agent is on, by its terminal.
const ticketOn = ({ store }: Wired['connection']['glacier'], terminal: string): string | null =>
  [...store.read().server.agent.byId.values()].find(agent => agent.terminal === terminal)?.ticket ?? null

/// What a question leads to, whichever way it is open.
const leads = ({ loaded: { words }, connection: { glacier }, clock, place: { link } }: Wired): Omit<NeedsProps, 'beside' | 'held'> => ({
  words: words.needs, kit: needsKit, clock, canOpen: (_need, terminal) => ticketOn(glacier, terminal) !== null,
  onTicket: need => { if (need.task) link({ kind: 'ticket', id: need.task }) },
  onChanges: need => { if (need.task) link({ kind: 'ticket', id: need.task }, { part: 'changes' }) },
  onTerminal: terminal => { const id = ticketOn(glacier, terminal); if (id) link({ kind: 'ticket', id }, { part: 'terminal', agent: terminal }) },
})

export const needsScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Needs" options={{ title: app.loaded.words.needs.title }}>
    {() => <ScrollsAboveKeyboard><Connected topic="needs"><SpotAt app={app} list="needs"><List key={app.workspace} {...app} /></SpotAt></Connected></ScrollsAboveKeyboard>}
  </Stack.Screen>
)

/// This workspace's questions. Each opens on its ticket's page, or on one of its own where it has no ticket.
function List(app: Wired): ReactNode {
  const { workspace, frame: { columns }, place: { open, place, row } } = app
  const { store } = useGlacier()
  const need = place === 'needs' && open?.item.kind === 'need' ? open.item : null
  const beside = {
    workspace, above: spaceOf(app, 'needs'), chosen: columns && need ? need.id : null, alone: !need || need.ticket !== null,
    onChoose: (id: string) => row({ kind: 'need', id, ticket: needOf(id)(store.read())?.task ?? null }),
  }
  return <Needs {...leads(app)} held={useHeld()} beside={beside} />
}

/// A question's card, on a page of its own or at the top of its ticket's.
export function Question({ app, id, replies }: { app: Wired; id: string; replies?: boolean }): ReactNode {
  const { store } = useGlacier()
  return <NeedItem id={id} {...leads(app)} held={useHeld()} replies={replies} onOpen={back => app.place.need(needOf(back)(store.read()) ?? { id: back })} />
}

/// A question that has no ticket.
export const needScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Need" options={{ title: app.loaded.words.needs.title }}>
    {({ route: { params } }) => <ItemPage key={params.id} topic="needs" titled={state => needOf(params.id)(state)?.key} title={app.loaded.words.needs.title}><Question app={app} id={params.id} /></ItemPage>}
  </Stack.Screen>
)
