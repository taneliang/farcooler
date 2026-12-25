import type { ReactElement } from 'react'

import type { Refusal } from '@farcooler/glacier-core/store/store'
import { planRefusal } from '@farcooler/web-client/copy'
import { age } from '../../age'
import { Connected } from '../../screens/Connection'
import { planKit } from '../../screens/plan-kit'
import { Plan } from '../../shared/Plan'
import { Stack, type Wired } from '../stack'

/// Why the runner didn't take a change to `what`: the web's words, which call this device a browser only where it
/// may just look.
const refused = (r: Refusal, what: string): string => r.code === 'scope-denied'
  ? 'This device can only look at your runner. Changing the plan needs control, which is granted from a device that already has it.'
  : planRefusal({ word: r.error, code: r.code, what: r.what }, 'Your runner', what)

export const planScreen = ({ loaded: { words, planWords }, workspace }: Wired): ReactElement => (
  <Stack.Screen name="Plan" options={{ title: words.screens.plan }}>
    {({ navigation }) => <Connected topic={`plan:${workspace}`}><Plan workspace={workspace} title={words.screens.plan} words={planWords} kit={planKit} age={age}
      notTaken={refused} onTicket={ticket => navigation.navigate('Ticket', { id: ticket.task })} /></Connected>}
  </Stack.Screen>
)
