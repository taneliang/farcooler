import type { ReactElement, ReactNode } from 'react'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { landingRowOf, ticketOf } from '@farcooler/glacier-core/select/landings'
import { age } from '../../age'
import { Connected } from '../../screens/Connection'
import { ItemPage } from '../../screens/item-page'
import { landingsKit } from '../../screens/landings-kit'
import { LandingItem, Landings } from '../../shared/Landings'
import { SpotAt } from '../spot-at'
import { Stack, type Wired } from '../stack'
import { spaceOf } from '../whose'

/// The reasons typed for a repair and not sent: folding an iPhone Duo makes a landing's page again (ov-2216).
const typed = new Map<string, string>()

const shared = ({ loaded: { landingsWords }, workspace, place: { link } }: Wired) => ({
  workspace, words: landingsWords, kit: landingsKit, age, typed,
  onChanges: (commit: { task: string }) => link({ kind: 'ticket', id: commit.task }, { part: 'changes' }),
})

export const landingsScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Landings" options={{ title: app.loaded.words.screens.landings }}>
    {() => <Connected topic={`landings:${app.workspace}`}><SpotAt app={app} list="landings"><List key={app.workspace} {...app} /></SpotAt></Connected>}
  </Stack.Screen>
)

/// One ticket's landing opens on that ticket's page, and any other on a page of its own.
function List(app: Wired): ReactNode {
  const { frame: { columns }, place: { open, place, row } } = app
  const { store } = useGlacier()
  const chosen = columns && place === 'landings' && open?.item.kind === 'landing' ? open.item.id : null
  return <Landings {...shared(app)} narrow title={app.loaded.words.screens.landings}
    beside={{ above: spaceOf(app, 'landings'), chosen, onChoose: id => row({ kind: 'landing', id, ticket: ticketOf(id)(store.read()) }) }} />
}

export const Landing = ({ app, id }: { app: Wired; id: string }): ReactNode => <LandingItem key={id} id={id} {...shared(app)} narrow={app.frame.narrow} />

export const landingScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Landing" options={{ title: app.loaded.words.screens.landings }}>
    {({ route: { params } }) => <ItemPage key={params.id} topic={`landings:${app.workspace}`} titled={state => landingRowOf(params.id)(state)?.key} title={app.loaded.words.screens.landings}><Landing app={app} id={params.id} /></ItemPage>}
  </Stack.Screen>
)
