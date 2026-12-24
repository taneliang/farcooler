/// The app's tabs in its web export, for its pictures with no phone (scripts/shell-shots.mjs): the pages alone, each
/// made when it is first shown and kept from then on, as the system's bar has them. The bar is ours, in the frame.

import { createNavigatorFactory, TabRouter, useNavigationBuilder } from '@react-navigation/native'
import { useRef, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

function Pages({ children, screenOptions, screenListeners, screenLayout, initialRouteName, backBehavior }: any): ReactNode {
  const { state, descriptors, render } = useNavigationBuilder(TabRouter, { children, screenOptions, screenListeners, screenLayout, initialRouteName, backBehavior } as any) as any
  const made = useRef(new Set<string>()).current
  const shown: string = state.routes[state.index].key
  made.add(shown)
  return render(
    <>
      {state.routes.filter(({ key }: { key: string }) => made.has(key)).map(({ key }: { key: string }) => (
        <View key={key} style={key === shown ? styles.shown : styles.gone}>{descriptors[key].render()}</View>
      ))}
    </>,
  )
}
export const createTabNavigator = createNavigatorFactory(Pages as any) as any
export const SYSTEM_BAR = false

const styles = StyleSheet.create({ shown: { flex: 1 }, gone: { display: 'none' } })
