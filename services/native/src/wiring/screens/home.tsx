import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { useMemo, type ReactElement, type ReactNode } from 'react'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { saysStatus } from '../../account/words'
import { originOf } from '../../runner/choice'
import { Connected, useStatus } from '../../screens/Connection'
import { Home, WAY_ICONS, type Way } from '../../screens/Home'
import { testSetup } from '../../test-setup'
import { SCHEME } from '../linking'
import { Stack, type Screens, type Wired } from '../stack'

export const homeScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: app.loaded.words.screens.home }}>
    {({ navigation }) => <Connected topic="needs"><HomePage navigation={navigation} {...app} /></Connected>}
  </Stack.Screen>
)

/// Home, with where each of its rows leads.
function HomePage({ navigation, loaded: { words }, connection: { source }, workspace, place: { go } }: Wired & { navigation: NativeStackNavigationProp<Screens, 'Home'> }): ReactNode {
  const status = useStatus(source)
  const { actions } = useGlacier()
  const ways = useMemo((): Way[] => {
    const way = (to: keyof typeof WAY_ICONS, title: string, about?: string): Way => ({ id: to, icon: WAY_ICONS[to], title, about, go: () => navigation.navigate(to as never) })
    return [
      way('Plan', words.screens.plan),
      { ...way('Landings', words.screens.landings), go: () => go('Landings') },
      way('Runner', source ? originOf(source.address) ?? source.address : 'The runner', saysStatus(status, SCHEME)),
      way('Account', 'Account', 'Sign in, and your runners'),
      // A test build's checks have this device among them.
      ...testSetup?.screens.map(({ name, title, about }): Way => ({ id: name, icon: 'smartphone', title, about, go: () => navigation.navigate(name as never) }))
        ?? [way('Device', 'This device', 'Which update is running, and when the app last checked')],
    ]
  }, [navigation, words, source, status, go])
  return <Home workspace={workspace} words={words.homePage} needs={words.needs} ways={ways}
    onNeeds={need => { if (need) actions.activate('needs', need); go('Needs') }}
    onTicket={(id, agent) => navigation.navigate('Ticket', { id, agent })} />
}
