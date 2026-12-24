/// What keeps a list's group heads at its top: React Native's own, which is right where no header is over the list.
import type { ComponentProps } from 'react'
import type { ScrollView } from 'react-native'

export const StickyHead: ComponentProps<typeof ScrollView>['StickyHeaderComponent'] = undefined
