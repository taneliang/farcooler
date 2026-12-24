import type { ReactElement } from 'react'

import { testSetup } from '../../test-setup'
import { Stack } from '../stack'

/// The test setup's checks (test-setup/), in a test build only.
export const checkScreens = (): ReactElement[] | undefined => testSetup?.screens.map(({ name, title, Screen }) => (
  <Stack.Screen key={name} name={name} options={{ title }}>
    {({ route }) => <Screen run={(route.params as { run?: string } | undefined)?.run === '1'} />}
  </Stack.Screen>
))
