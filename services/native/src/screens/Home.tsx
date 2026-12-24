/// More: the way to every other screen.

import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet } from 'react-native'

import { saysStatus } from '../account/words'
import { originOf } from '../runner/choice'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import { SCHEME } from '../wiring/linking'
import type { Loaded } from '../wiring/loaded'
import type { Screens } from '../wiring/stack'
import { useStatus } from './Connection'

export function Home({ navigation, screens, source }: NativeStackScreenProps<Screens, 'Home'> & {
  screens: Loaded['words']['screens']; source: RunnerSource | null
}): ReactNode {
  const t = useTheme()
  const status = useStatus(source)
  const link = (to: Exclude<keyof Screens, 'Ticket' | 'Home'>, title: string, about: string) => (
    <Pressable key={to} onPress={() => navigation.navigate(to as never)} accessibilityRole="button"
      style={({ pressed }) => [styles.link, { borderRadius: t.radius.group, backgroundColor: pressed ? t.bgPressed : t.bgCard }]}>
      <Text style={[t.type.heading, { color: t.text }]}>{title}</Text>
      <Text style={[t.type.detail, { color: t.textMuted }]}>{about}</Text>
    </Pressable>
  )
  return (
    <ScrollView style={{ backgroundColor: t.bgPanel }} contentContainerStyle={[styles.home, { paddingHorizontal: t.edge }]} contentInsetAdjustmentBehavior="automatic">
      {link('Needs', screens.needs, 'The one screen: React Native here, react-native-web on the web')}
      {link('Board', screens.board, 'The one screen, as Needs you is')}
      {link('Landings', screens.landings, 'The one screen, as Needs you is')}
      {testSetup ? testSetup.screens.map(s => link(s.name, s.title, s.about)) : link('Device', 'This device', 'Which update is running, and when the app last checked')}
      {link('Account', 'Account', 'Sign in, and your runners')}
      {link('Runner', source ? originOf(source.address) ?? source.address : 'The runner', saysStatus(status, SCHEME))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  home: { paddingVertical: space['4'], gap: space['3'] },
  link: { padding: space['4'], gap: space['1'] },
})
