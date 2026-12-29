import { useMemo, type ReactElement, type ReactNode } from 'react'

import { saysStatus } from '../../account/words'
import { originOf } from '../../runner/choice'
import { Connected, useStatus } from '../../screens/Connection'
import { Home, WAY_ICONS, type Way } from '../../screens/Home'
import { testSetup } from '../../test-setup'
import { FromList, type Open } from '../columns'
import { SCHEME } from '../linking'
import { Stack, type Wired } from '../stack'

export const homeScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: app.loaded.words.screens.home }}>
    {() => <Connected topic="needs"><FromList>{open => <HomePage open={open} {...app} />}</FromList></Connected>}
  </Stack.Screen>
)

/// Home, with where each of its rows leads.
function HomePage({ open, loaded: { words }, connection: { source }, workspace, place: { go }, opening: { openNeed } }: Wired & { open: Open }): ReactNode {
  const status = useStatus(source)
  const ways = useMemo((): Way[] => {
    const way = (to: keyof typeof WAY_ICONS, title: string, about?: string): Way => ({ id: to, icon: WAY_ICONS[to], title, about, go: () => open(to as 'Plan', undefined) })
    return [
      way('Plan', words.screens.plan),
      { ...way('Landings', words.screens.landings), go: () => go('Landings') },
      way('Runner', source ? originOf(source.address) ?? source.address : 'The runner', saysStatus(status, SCHEME)),
      way('Account', 'Account', 'Sign in, and your runners'),
      // A test build's checks have this device among them.
      ...testSetup?.screens.map(({ name, title, about }): Way => ({ id: name, icon: 'smartphone', title, about, go: () => open(name as 'Core', {}) }))
        ?? [way('Device', 'This device', 'Which update is running, and when the app last checked')],
    ]
  }, [open, words, source, status, go])
  return <Home workspace={workspace} words={words.homePage} needs={words.needs} ways={ways}
    onNeeds={need => need ? openNeed(need) : go('Needs')}
    onTicket={(id, agent) => open('Ticket', { id, agent })} />
}
