import type { ReactElement } from 'react'

import { Account } from '../../screens/Account'
import { Stack, type Wired } from '../stack'

export const accountScreen = ({ runner: { pick, renewOther, drop }, connection: { at, source }, newKey, onKeySeen }: Wired): ReactElement => (
  <Stack.Screen name="Account" options={{ title: 'Account' }}>
    {() => <Account current={at} source={source} newKey={newKey} onKeySeen={onKeySeen} onRenew={renewOther} onRunner={id => pick(id)} onSignOut={drop} />}
  </Stack.Screen>
)
