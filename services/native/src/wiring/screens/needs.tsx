import { useMemo, type ReactElement } from 'react'

import type { nativeGlacier } from '../../glacier'
import { Connected } from '../../screens/Connection'
import { needsKit } from '../../screens/needs-kit'
import { Needs } from '../../shared/Needs'
import { Stack, type Wired } from '../stack'

/// Needs you's ages, looked at again each minute.
export const useNeedsClock = (glacier: ReturnType<typeof nativeGlacier>) =>
  useMemo(() => ({ read: () => Date.now(), subscribe: (listener: () => void) => glacier.clock.onMinute(listener) }), [glacier])

export const needsScreen = ({ loaded: { words }, clock, opening: { ticketOn } }: Wired): ReactElement => (
  <Stack.Screen name="Needs" options={{ title: words.needs.title }}>
    {({ navigation }) => <Connected topic="needs"><Needs words={words.needs} kit={needsKit} clock={clock} canOpen={(_need, terminal) => ticketOn(terminal) !== null}
      onTicket={need => { if (need.task) navigation.navigate('Ticket', { id: need.task }) }}
      onChanges={need => { if (need.task) navigation.navigate('Ticket', { id: need.task, tab: 'changes' }) }}
      onTerminal={terminal => { const id = ticketOn(terminal); if (id) navigation.navigate('Ticket', { id, tab: 'terminal', agent: terminal }) }} /></Connected>}
  </Stack.Screen>
)
