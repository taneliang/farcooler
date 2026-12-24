import type { ReactElement } from 'react'

import { Home } from '../../screens/Home'
import { Stack, type Wired } from '../stack'

export const homeScreen = ({ loaded: { words }, connection: { source } }: Wired): ReactElement => (
  <Stack.Screen name="Home" options={{ title: 'Far Cooler' }}>
    {props => <Home {...props} screens={words.screens} source={source} />}
  </Stack.Screen>
)
