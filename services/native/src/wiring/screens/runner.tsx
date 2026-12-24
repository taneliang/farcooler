import type { ReactElement } from 'react'

import { Runner } from '../../screens/Runner'
import { Stack, type Wired } from '../stack'

export const runnerScreen = ({ connection: { source } }: Wired): ReactElement => (
  <Stack.Screen name="Runner" options={{ title: 'The runner' }}>
    {() => <Runner source={source} />}
  </Stack.Screen>
)
