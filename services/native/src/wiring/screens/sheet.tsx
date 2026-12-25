import type { ReactElement } from 'react'

import { Held } from '../../faults/Held'
import { SHEET_OPTIONS, SheetScreen } from '../../screens/sheet'
import { SheetRoom } from '../../screens/sheet-page'
import { Stack, type Wired } from '../stack'
import { SHEET } from '../tab-names'

/// The system's sheet over a page of the same tab. It has no header, and nothing of a page's is round it: its size is its content's.
export const sheetScreen = ({ frame: { dock } }: Wired): ReactElement => (
  <Stack.Screen name={SHEET} options={SHEET_OPTIONS} layout={({ children, navigation }) => (
    <SheetRoom><Held screen={SHEET} back={{ title: 'Close', press: () => navigation.goBack() }} docked={dock !== null}>{children}</Held></SheetRoom>
  )}>
    {({ navigation, route }) => <SheetScreen page={route.params.page} sheet={route.key} onEmpty={() => navigation.goBack()} />}
  </Stack.Screen>
)
