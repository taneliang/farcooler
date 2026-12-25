import type { ReactElement } from 'react'

import { Connected } from '../../screens/Connection'
import { Plan } from '../../screens/Plan'
import { Stack, type Wired } from '../stack'

export const planScreen = ({ loaded: { words, planWords }, workspace }: Wired): ReactElement => (
  <Stack.Screen name="Plan" options={{ title: words.screens.plan }}>
    {({ navigation }) => <Connected topic={`plan:${workspace}`}><Plan key={workspace} workspace={workspace} words={planWords} onTicket={id => navigation.navigate('Ticket', { id })} /></Connected>}
  </Stack.Screen>
)
