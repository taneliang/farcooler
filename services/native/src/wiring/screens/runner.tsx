import type { ReactElement } from 'react'

import { Runner } from '../../screens/Runner'
import { Stack, type Wired } from '../stack'

export const runnerScreen = ({ connection: { source }, place: { link } }: Wired): ReactElement => (
  <Stack.Screen name="Runner" options={{ title: 'Runner' }}>
    {() => <Runner source={source} onConnect={() => link({ kind: 'chat' })} />}
  </Stack.Screen>
)
