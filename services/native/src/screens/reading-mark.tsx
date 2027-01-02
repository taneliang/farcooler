/// The quiet mark that what is on show is being read again, as the app comes back to the front (ov-2365). It is in the
/// bar of what it is about, a page's header or the chat's head, and never over what is read or pressed.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { SIGN } from '../account/words'
import { useTheme } from '../shared/theme'
import { Spinner } from './spinner'

/// `room`: it has its own, as a header's button has.
export function ReadingMark({ room }: { room?: boolean }): ReactNode {
  const { touch } = useTheme()
  return <View testID="connection-sign" pointerEvents="none" style={room ? [styles.room, { width: touch, height: touch }] : undefined}><Spinner small label={SIGN} /></View>
}

const styles = StyleSheet.create({ room: { alignItems: 'center', justifyContent: 'center' } })
