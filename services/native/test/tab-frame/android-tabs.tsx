/// A stand-in for react-native-screens' tabs on Android, under React
/// Navigation's own tab router (ov-2120). It keeps the two rules of
/// TabsContainer.kt (4.31.0) that a tab bar whose tabs change runs into:
///
/// - Any change of the tabs looks up the selected one, and throws when it is
///   not there. In the app that is a crash.
/// - Only the tabs there at the start are given to Android's FragmentManager, so
///   one added later shows nothing when it is chosen.
///
/// It draws a bar as tall as `BAR`, or none where the options hide it.

import { createNavigatorFactory, TabRouter, useNavigationBuilder } from '@react-navigation/native'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'

export const BAR = 128

function Tabs({ children, screenOptions, screenListeners, initialRouteName }: any): ReactNode {
  const { state, descriptors, navigation, render } = useNavigationBuilder(TabRouter, { children, screenOptions, screenListeners, initialRouteName } as any) as any
  const chosen: string = state.routes[state.index].key
  const keys: string[] = state.routes.map((route: { key: string }) => route.key)
  const first = useRef(keys).current
  const selected = useRef(chosen)
  useLayoutEffect(() => {
    if (!keys.includes(selected.current)) throw new Error('[RNScreens] No selected tab present')
    selected.current = chosen
  }, [keys.join(), chosen])
  const { options } = descriptors[chosen]
  return render(
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>
        {state.routes.map(({ key, name }: { key: string; name: string }) => (
          <View key={key} testID={`tab-${name}`} style={key === chosen && first.includes(key) ? { flex: 1 } : { display: 'none' }}>{descriptors[key].render()}</View>
        ))}
      </View>
      {options.tabBarStyle?.display !== 'none' && (
        <View testID="system-bar" style={{ height: BAR, flexDirection: 'row' }}>
          {state.routes.map(({ key, name }: { key: string; name: string }) => (
            <Pressable key={key} testID={`bar-${name}`} onPress={() => { navigation.emit({ type: 'tabPress', target: key }); navigation.navigate(name) }}><Text>{descriptors[key].options.title}</Text></Pressable>
          ))}
        </View>
      )}
    </View>,
  )
}
export const createNativeBottomTabNavigator = createNavigatorFactory(Tabs as any) as any
