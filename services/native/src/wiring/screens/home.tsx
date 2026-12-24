import type { ReactElement } from 'react'

import { Home } from '../../screens/Home'
import { Stack, type Wired } from '../stack'

export const homeScreen = ({ loaded: { words }, connection: { source } }: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: words.more }}>
    {props => <Home {...props} source={source} />}
  </Stack.Screen>
)
