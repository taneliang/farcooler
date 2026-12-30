/// The orchestrator's pane: the conversation, and the box it is in beside the page or over it.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { notTakenIn } from '@farcooler/glacier-core/select/needs'
import { age } from '../age'
import { Held } from '../faults/Held'
import { originOf } from '../runner/choice'
import { HEAD } from '../screens/header'
import { KeyOffer } from '../screens/KeyOffer'
import { NativeOrchestrator } from '../screens/NativeOrchestrator'
import { SpaceSwitch } from '../screens/Spaces'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import type { Wired } from './stack'
import { SYSTEM_BAR } from './tab-navigator'
import { note } from './test-log'

export const conversationOf = ({ loaded: { words }, address, connection: { source }, workspace, question, opening }: Wired): ReactNode => (
  // Another workspace's is another conversation: made anew, at its newest line.
  <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} openOnNeeds={question.openOnNeeds} openWhere={question.openWhere} pagePrimary={question.pagePrimary} onOpenNeeds={question.onOpenNeeds}
    onOpenTicket={opening.onOpenTicket} onOpenLanding={opening.onOpenLanding} age={age} notTaken={notTakenIn(words.needs)} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
)

/// The conversation, held; on a phone, where the app opens on it, with the offer to renew a key about to end.
export const paneOf = (app: Wired): ReactNode => {
  const { loaded: { words }, runner, connection: { at, source }, frame: { dock }, place: { go } } = app
  return (
    <Held screen="Orchestrator" back={dock === null ? { title: `Go to ${words.screens.needs}`, press: () => go('Needs') } : undefined} docked={dock !== null}>
      <KeyOffer phone={dock === null ? runner.phone : null} older current={at} source={source} onRenew={runner.renewOther}>{testSetup ? <testSetup.Made>{conversationOf(app)}</testSetup.Made> : conversationOf(app)}</KeyOffer>
    </Held>
  )
}

export const spaceOf = ({ loaded: { words }, connection: { source }, frame: { dock, layout } }: Wired): ReactNode => (
  <SpaceSwitch source={source} label={words.switchWorkspace} id="pane" style={layout.list === undefined && (dock !== null || !SYSTEM_BAR) ? styles.paneSpace : styles.lineSpace} />
)

/// What the pane's box holds: its own head, level with the page's, with the workspace's name (`space`), and the thread within the safe area's edges. With
/// tabs at the foot, those have the bottom edge. `left` and `right` are its own sides' (edgesOf). With no `title` the head is the system's own, over the first
/// `top` of the box: the box still starts at the window's top, where the keyboard's height is counted from, and lets a touch there through.
export function Pane({ title, top, headTop, space, headHeight, foot, left, right, children }: {
  title: string | null; top: number; /** What is over its own head: the status bar. */ headTop: number; space: ReactNode; headHeight: number; foot: boolean; left: number; right: number; children: ReactNode
}): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const own = title !== null
  return (
    <View pointerEvents="box-none" style={[styles.pane, { backgroundColor: own ? t.bgPanel : undefined, paddingTop: top, paddingLeft: left, paddingRight: right, paddingBottom: foot ? 0 : insets.bottom }]}>
      <View style={own ? [styles.paneHead, { height: headHeight || headTop + HEAD, paddingTop: headTop, paddingHorizontal: t.edge }] : { paddingHorizontal: t.edge }}>
        {own && <Text style={[t.type.bar, { color: t.text }]} accessibilityRole="header">{title}</Text>}
        {space}
      </View>
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  // SpaceSwitch's press shows round the name by this much, so the name itself ends at the pane's edge.
  paneSpace: { flexShrink: 1, alignSelf: 'center', marginLeft: 'auto', marginRight: -space['3'] },
  lineSpace: { marginHorizontal: -space['3'] },
  paneHead: { flexDirection: 'row', alignItems: 'center', gap: space['3'] },
})
