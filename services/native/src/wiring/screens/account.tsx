import type { ReactElement } from 'react'

import { Account } from '../../screens/Account'
import { Stack, type Wired } from '../stack'

export const accountScreen = ({ runner: { pick, drop }, connection: { at } }: Wired): ReactElement => (
  <Stack.Screen name="Account" options={{ title: 'Account' }}>
    {() => <Account current={at} onRunner={id => pick(id)} onSignOut={drop} />}
  </Stack.Screen>
)
