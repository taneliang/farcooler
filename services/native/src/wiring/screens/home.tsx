import { useMemo, type ReactElement, type ReactNode } from 'react'

import { saysBriefly } from '../../account/words'
import { Connected, useStatus } from '../../screens/Connection'
import { Home, WAY_ICONS, type Way } from '../../screens/Home'
import { runnerCalled } from '../../screens/Runner'
import { testSetup } from '../../test-setup'
import { FromList, type Open } from '../columns'
import { Stack, type Wired } from '../stack'

export const homeScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: app.loaded.words.screens.home }}>
    {() => <Connected topic={`agents:${app.workspace}`}><FromList>{open => <HomePage open={open} {...app} />}</FromList></Connected>}
  </Stack.Screen>
)

/// Home, with where each of its rows leads.
function HomePage({ open, loaded: { words }, connection: { source }, workspace }: Wired & { open: Open }): ReactNode {
  const status = useStatus(source)
  const ways = useMemo((): Way[] => {
    const way = (to: keyof typeof WAY_ICONS, title: string, about?: string): Way => ({ id: to, icon: WAY_ICONS[to], title, about, go: () => open(to as 'Plan', undefined) })
    return [
      way('Plan', words.screens.plan),
      way('Runner', runnerCalled(source, status?.state === 'live')?.value ?? 'Runner', saysBriefly(status)),
      way('Account', 'Account', 'Sign in and runners'),
      // A test build's checks have this device among them.
      ...testSetup?.screens.map(({ name, title, about }): Way => ({ id: name, icon: 'smartphone', title, about, go: () => open(name as 'Core', {}) }))
        ?? [way('Device', 'This device', 'App version and updates')],
    ]
  }, [open, words, source, status])
  return <Home workspace={workspace} words={words.homePage} ways={ways}
    onTicket={(id, agent) => open('Ticket', { id, agent })} />
}
