/// A stand-in for react-native-screens' tabs and SafeAreaView, under React
/// Navigation's own tab router (ov-2120, ov-2121). On Android it keeps the two
/// rules of TabsContainer.kt (4.31.0) that a tab bar whose tabs change runs into:
///
/// - Any change of the tabs looks up the selected one, and throws when it is
///   not there. In the app that is a crash.
/// - Only the tabs there at the start are given to Android's FragmentManager, so
///   one added later shows nothing when it is chosen.
///
/// It draws a bar as tall as `BAR`, or none where the options hide it. iOS's bar
/// is over the page, and counted in its safe area.
///
/// SafeAreaView leaves the edges it is asked for as a margin of its own, on both
/// systems (RNSSafeAreaViewShadowNode.cpp): what is inside it is at 0, 0 of it.
/// iOS's header is over the page and in its safe area; Android's is above the page.

import { HeaderHeightContext } from '@react-navigation/elements'
import { createNavigatorFactory, TabRouter, useNavigationBuilder } from '@react-navigation/native'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View, type ViewProps } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { os } from './platform'

const IOS = os === 'ios'
const BAR = IOS ? 83 : 128
const Edges = createContext({ top: 0, right: 0, bottom: 0, left: 0 })

export function SafeAreaView({ edges, style, ...props }: ViewProps & { edges: Partial<Record<'top' | 'right' | 'bottom' | 'left', boolean>> }): ReactNode {
  const { top, right, bottom, left } = useContext(Edges)
  const header = useContext(HeaderHeightContext)
  return <View {...props} style={[{ flex: 1 }, style, {
    marginTop: edges.top ? (IOS && header) || top : 0, marginRight: edges.right ? right : 0, marginBottom: edges.bottom ? bottom : 0, marginLeft: edges.left ? left : 0,
  }]} />
}

/// The tab a walk was launched on, as by a link, in place of the app's own.
let launched: string | undefined
export const launchOn = (tab: string | undefined): void => { launched = tab }

function Tabs({ children, screenOptions, screenListeners, initialRouteName, backBehavior }: any): ReactNode {
  const { state, descriptors, navigation, render } = useNavigationBuilder(TabRouter, { children, screenOptions, screenListeners, initialRouteName: launched ?? initialRouteName, backBehavior } as any) as any
  const chosen: string = state.routes[state.index].key
  const keys: string[] = state.routes.map((route: { key: string }) => route.key)
  const first = useRef(keys).current
  const selected = useRef(chosen)
  useLayoutEffect(() => {
    if (!IOS && !keys.includes(selected.current)) throw new Error('[RNScreens] No selected tab present')
    selected.current = chosen
  }, [keys.join(), chosen])
  const { options } = descriptors[chosen]
  // React Navigation makes a `lazy` tab's page as it is first shown, and keeps it: what a page asks the runner for isn't asked before (ov-2170).
  const [loaded, setLoaded] = useState([chosen])
  if (!loaded.includes(chosen)) setLoaded([...loaded, chosen])
  const insets = useSafeAreaInsets()
  const edges = { ...insets, bottom: IOS ? BAR : 0 }
  return render(
    <Edges.Provider value={edges}><View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>
        {state.routes.map(({ key, name }: { key: string; name: string }) => (
          <View key={key} testID={`tab-${name}`} style={key === chosen && (IOS || first.includes(key)) ? { flex: 1 } : { display: 'none' }}>{(key === chosen || loaded.includes(key) || descriptors[key].options.lazy === false) && descriptors[key].render()}</View>
        ))}
      </View>
      {options.tabBarStyle?.display !== 'none' && (
        <View testID="system-bar" style={[{ height: BAR, flexDirection: 'row' }, IOS && { position: 'absolute', left: 0, right: 0, bottom: 0 }]}>
          {state.routes.map(({ key, name }: { key: string; name: string }) => (
            <Pressable key={key} testID={`bar-${name}`} accessibilityRole="tab" accessibilityLabel={[descriptors[key].options.title, descriptors[key].options.tabBarBadge].filter(Boolean).join(', ')} onPress={() => { navigation.emit({ type: 'tabPress', target: key }); navigation.navigate(name) }}><Text>{descriptors[key].options.title}</Text></Pressable>
          ))}
        </View>
      )}
    </View></Edges.Provider>,
  )
}
export const createNativeBottomTabNavigator = createNavigatorFactory(Tabs as any) as any
