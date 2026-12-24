import type { ReactElement } from 'react'

import { narrowPage } from '@farcooler/glacier-core/select/layout'
import { age } from '../../age'
import { Connected } from '../../screens/Connection'
import { landingsKit } from '../../screens/landings-kit'
import { Landings } from '../../shared/Landings'
import { Stack, type Wired } from '../stack'

export const landingsScreen = ({ loaded: { words, landingsWords }, workspace, frame: { layout, dock } }: Wired): ReactElement => (
  <Stack.Screen name="Landings" options={{ title: words.screens.landings }}>
    {({ navigation }) => <Connected topic={`landings:${workspace}`}><Landings workspace={workspace} title={words.screens.landings} words={landingsWords} kit={landingsKit} age={age}
      narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} onChanges={commit => navigation.navigate('Ticket', { id: commit.task, tab: 'changes' })} /></Connected>}
  </Stack.Screen>
)
