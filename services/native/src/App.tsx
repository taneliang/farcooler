/// The spike's app (ov-1945): a native stack over four screens. Needs you
/// twice, in React Native and as Glacier's own screen in a DOM component,
/// the Board as a DOM component, and the device checks.

import { DefaultTheme, DarkTheme, NavigationContainer, type LinkingOptions } from '@react-navigation/native'
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, useColorScheme } from 'react-native'

import { GlacierContext } from '../../web/src/client/glacier/select/hooks'
import GlacierBoard from './dom/GlacierBoard'
import GlacierNeeds from './dom/GlacierNeeds'
import { NEEDS_WORDS } from './fixture'
import { nativeGlacier } from './glacier'
import { fixtureRunner } from './runner'
import { Device } from './screens/Device'
import { NativeNeeds } from './screens/NativeNeeds'
import { ReplySheet } from './screens/ReplySheet'
import { useTheme } from './theme'

type Screens = {
  Home: undefined
  Needs: undefined
  Reply: { need: string }
  WebNeeds: undefined
  WebBoard: undefined
  Ticket: { key: string }
  Device: { run?: string }
}
const Stack = createNativeStackNavigator<Screens>()

const linking: LinkingOptions<Screens> = {
  prefixes: ['farcooler-spike://'],
  config: { screens: { Home: '', Needs: 'needs', WebNeeds: 'web-needs', WebBoard: 'web-board', Device: 'device', Ticket: 'ticket/:key' } },
}

function Home({ navigation }: NativeStackScreenProps<Screens, 'Home'>): ReactNode {
  const t = useTheme()
  const link = (to: Exclude<keyof Screens, 'Reply' | 'Ticket' | 'Home'>, title: string, about: string) => (
    <Pressable key={to} onPress={() => navigation.navigate(to as never)} accessibilityRole="button"
      style={({ pressed }) => [styles.link, { backgroundColor: pressed ? t.bgSelected : t.bgCard }]}>
      <Text style={{ color: t.text, fontSize: 17, fontWeight: '600' }}>{title}</Text>
      <Text style={{ color: t.textMuted }}>{about}</Text>
    </Pressable>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home} contentInsetAdjustmentBehavior="automatic">
      {link('Needs', 'Needs you', 'React Native primitives, Glacier\'s store and selectors')}
      {link('WebNeeds', 'Needs you (Glacier)', 'The web screen, unchanged, in a DOM component')}
      {link('WebBoard', 'Board (Glacier)', 'The web screen, unchanged, in a DOM component')}
      {link('Device', 'This device', 'Session key, passkey, push, updates')}
    </ScrollView>
  )
}

function Ticket({ route }: NativeStackScreenProps<Screens, 'Ticket'>): ReactNode {
  const t = useTheme()
  return <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={styles.home}><Text style={{ color: t.text, fontSize: 17 }}>{route.params.key}: a ticket's page is not in the spike.</Text></ScrollView>
}

export default function App(): ReactNode {
  const glacier = useMemo(() => nativeGlacier(fixtureRunner()), [])
  useEffect(() => () => glacier.dispose(), [glacier])
  const dark = useColorScheme() === 'dark'
  return (
    <GlacierContext.Provider value={glacier}>
      <NavigationContainer linking={linking} theme={dark ? DarkTheme : DefaultTheme}>
        <Stack.Navigator>
          <Stack.Screen name="Home" component={Home} options={{ title: 'Far Cooler' }} />
          <Stack.Screen name="Needs" options={{ title: NEEDS_WORDS.title }}>
            {({ navigation }) => <NativeNeeds words={NEEDS_WORDS}
              onTicket={need => navigation.navigate('Ticket', { key: need.ticket ?? need.key })}
              onReply={need => navigation.navigate('Reply', { need })} />}
          </Stack.Screen>
          <Stack.Screen name="Reply" options={{ presentation: 'formSheet', title: NEEDS_WORDS.reply, sheetAllowedDetents: [0.5, 1], headerShown: false }}>
            {({ navigation, route }) => <ReplySheet need={route.params.need} words={NEEDS_WORDS} onDone={() => navigation.goBack()} />}
          </Stack.Screen>
          <Stack.Screen name="WebNeeds" options={{ title: 'Needs you (Glacier)' }}>
            {({ navigation }) => <GlacierNeeds dom={{ style: { flex: 1 } }} onTicket={async key => navigation.navigate('Ticket', { key })} />}
          </Stack.Screen>
          <Stack.Screen name="WebBoard" options={{ title: 'Board (Glacier)' }}>
            {({ navigation }) => <GlacierBoard dom={{ style: { flex: 1 } }} onTicket={async key => navigation.navigate('Ticket', { key })} />}
          </Stack.Screen>
          <Stack.Screen name="Ticket" component={Ticket} options={({ route }) => ({ title: route.params.key })} />
          <Stack.Screen name="Device" options={{ title: 'This device' }}>
            {({ route }) => <Device run={route.params?.run === '1'} />}
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>
      <StatusBar style="auto" />
    </GlacierContext.Provider>
  )
}

const styles = StyleSheet.create({
  home: { padding: 16, gap: 12 },
  link: { borderRadius: 14, padding: 16, gap: 4 },
})
