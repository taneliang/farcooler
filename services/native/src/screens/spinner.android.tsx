/// Material's spinner, by Compose: React Native's on Android is the older one (ov-2088).

import { CircularProgressIndicator, Host } from '@expo/ui/jetpack-compose'
import type { ReactNode } from 'react'

import { useTheme } from '../shared/theme'

export function Spinner(): ReactNode {
  return <Host matchContents><CircularProgressIndicator color={useTheme().accent} /></Host>
}
