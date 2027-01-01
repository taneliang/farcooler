import { useMemo, type ReactElement, type ReactNode } from 'react'

import type { HomePage as HomePageKind } from '@farcooler/glacier-core/select/navigation'
import { saysBriefly } from '../../account/words'
import { Connected, useStatus } from '../../screens/Connection'
import { Home, WAY_ICONS, type Way } from '../../screens/Home'
import { runnerCalled } from '../../screens/Runner'
import { testSetup } from '../../test-setup'
import { SpotAt } from '../spot-at'
import { Stack, type Wired } from '../stack'
import { spaceOf } from '../whose'

export const homeScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: app.loaded.words.screens.home }}>
    {() => <Connected topic={`agents:${app.workspace}`}><SpotAt app={app} list="home"><HomePage key={app.workspace} {...app} /></SpotAt></Connected>}
  </Stack.Screen>
)

/// Home, with where each of its rows leads.
function HomePage(app: Wired): ReactNode {
  const { loaded: { words }, connection: { source }, workspace, place: { row } } = app
  const status = useStatus(source)
  const ways = useMemo((): Way[] => {
    const way = (to: keyof typeof WAY_ICONS, title: string, about?: string): Way => ({ id: to, icon: WAY_ICONS[to], title, about, go: () => row({ kind: to.toLowerCase() as HomePageKind }) })
    return [
      way('Plan', words.screens.plan),
      way('Runner', runnerCalled(source, status?.state === 'live')?.value ?? 'Runner', saysBriefly(status)),
      way('Account', 'Account', 'Sign in and runners'),
      // A test build's checks have this device among them.
      ...testSetup?.screens.map(({ name, title, about }): Way => ({ id: name, icon: 'smartphone', title, about, go: () => row({ kind: 'check', id: name }) }))
        ?? [way('Device', 'This device', 'App version and updates')],
    ]
  }, [row, words, source, status])
  return <Home workspace={workspace} words={words.homePage} ways={ways}
    above={spaceOf(app, 'home')} onTicket={(ticket, agent, step) => row({ kind: 'agent', id: agent, ticket }, step ? { agent: null } : undefined)} />
}
