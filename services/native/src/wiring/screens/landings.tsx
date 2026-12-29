import { useMemo, type ReactElement, type ReactNode } from 'react'

import { landingRowOf } from '@farcooler/glacier-core/select/landings'
import { narrowPage } from '@farcooler/glacier-core/select/layout'
import { age } from '../../age'
import type { Opened } from '../../screens/column'
import { Connected } from '../../screens/Connection'
import { ItemPage } from '../../screens/item-page'
import { landingsKit } from '../../screens/landings-kit'
import { LandingItem, Landings } from '../../shared/Landings'
import { FromList, type Open } from '../columns'
import { Stack, type Wired } from '../stack'

/// The reasons typed for a repair and not sent: folding an iPhone Duo makes a landing's page again (ov-2216).
const typed = new Map<string, string>()

const shared = ({ loaded: { landingsWords }, workspace, frame: { layout, dock } }: Wired) =>
  ({ workspace, words: landingsWords, kit: landingsKit, age, typed, narrow: narrowPage(layout, dock !== null ? 'docked' : 'takeover') })

export const landingsScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Landings" options={{ title: app.loaded.words.screens.landings }}>
    {() => <Connected topic={`landings:${app.workspace}`}><FromList>{(open, opened) => <List app={app} open={open} opened={opened} />}</FromList></Connected>}
  </Stack.Screen>
)

function List({ app, open, opened }: { app: Wired; open: Open; opened: Opened | null | undefined }): ReactNode {
  const columns = opened !== undefined, chosen = opened?.name === 'Landing' ? opened.params?.id ?? null : null
  const beside = useMemo(() => columns ? { chosen, onChoose: (id: string) => open('Landing', { id }) } : undefined, [columns, chosen, open])
  return <Landings {...shared(app)} title={app.loaded.words.screens.landings} beside={beside} onChanges={commit => open('Ticket', { id: commit.task, tab: 'changes' })} />
}

/// A landing beside the list, or over it once the display is folded.
export const landingScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Landing" options={{ title: app.loaded.words.screens.landings }}>
    {({ navigation, route: { params } }) => <ItemPage key={params.id} topic={`landings:${app.workspace}`} titled={state => landingRowOf(params.id)(state)?.key} title={app.loaded.words.screens.landings}>
      <LandingItem id={params.id} {...shared(app)} onChanges={commit => navigation.navigate('Ticket', { id: commit.task, tab: 'changes' })} />
    </ItemPage>}
  </Stack.Screen>
)
