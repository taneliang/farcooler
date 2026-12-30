import { useMemo, type ReactElement, type ReactNode } from 'react'

import { needOf } from '@farcooler/glacier-core/select/needs'
import type { nativeGlacier } from '../../glacier'
import { ScrollsAboveKeyboard } from '../../screens/above-keyboard'
import type { Opened } from '../../screens/column'
import { Connected, useHeld } from '../../screens/Connection'
import { ItemPage } from '../../screens/item-page'
import { Meanwhile } from '../../screens/Meanwhile'
import { needsKit } from '../../screens/needs-kit'
import { NeedItem, Needs, type NeedItemProps, type NeedsProps } from '../../shared/Needs'
import { FromList, type Open } from '../columns'
import { Stack, type Wired } from '../stack'

/// Needs you's ages, looked at again each minute.
export const useNeedsClock = (glacier: ReturnType<typeof nativeGlacier>) =>
  useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])

/// What a question leads to, whichever way it is open.
const leads = ({ loaded: { words }, clock, opening: { ticketOn } }: Wired, open: (ticket: { id: string; tab?: string; agent?: string }) => void): Omit<NeedsProps, 'beside' | 'idle' | 'held'> => ({
  words: words.needs, kit: needsKit, clock, canOpen: (_need, terminal) => ticketOn(terminal) !== null,
  onTicket: need => { if (need.task) open({ id: need.task }) },
  onChanges: need => { if (need.task) open({ id: need.task, tab: 'changes' }) },
  onTerminal: terminal => { const id = ticketOn(terminal); if (id) open({ id, tab: 'terminal', agent: terminal }) },
})

export const needsScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Needs" options={{ title: app.loaded.words.needs.title }}>
    {() => <ScrollsAboveKeyboard><Connected topic="needs"><FromList>{(open, opened) => <List app={app} open={open} opened={opened} />}</FromList></Connected></ScrollsAboveKeyboard>}
  </Stack.Screen>
)

function List({ app, open, opened }: { app: Wired; open: Open; opened: Opened | null | undefined }): ReactNode {
  const columns = opened !== undefined, chosen = opened?.name === 'Need' ? opened.params?.id ?? null : null
  const beside = useMemo(() => columns ? { chosen, onChoose: (id: string) => open('Need', { id }) } : undefined, [columns, chosen, open])
  const { loaded: { words }, workspace } = app
  const said = useMemo(() => ({ ...words.homePage, empty: words.needs.empty, landings: words.screens.landings }), [words])
  const idle = useMemo(() => columns ? <Meanwhile workspace={workspace} words={said} onTicket={(id, agent) => open('Ticket', { id, agent })} onLanding={id => open('Landing', { id })} /> : undefined, [columns, workspace, said, open])
  return <Needs {...leads(app, ticket => open('Ticket', ticket))} held={useHeld()} beside={beside} idle={idle} />
}

const Item = (props: Omit<NeedItemProps, 'held'>): ReactNode => <NeedItem {...props} held={useHeld()} />

/// A question beside the list (ov-2216), or over it once the display is folded. Answered, the next takes its place, and
/// after the last the list has the page to itself again.
export const needScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Need" options={{ title: app.loaded.words.needs.title }}>
    {({ navigation, route: { params } }) => <ItemPage topic="needs" titled={state => needOf(params.id)(state)?.key} title={app.loaded.words.needs.title}>
      <Item id={params.id} {...leads(app, ticket => navigation.navigate('Ticket', ticket))} onNext={id => id === null ? navigation.popToTop() : navigation.setParams({ id })} />
    </ItemPage>}
  </Stack.Screen>
)
