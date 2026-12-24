/// The orchestrator's pane: the conversation, and the box it is in beside the page or over it.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { age } from '../age'
import { Held } from '../faults/Held'
import { originOf } from '../runner/choice'
import { NativeOrchestrator } from '../screens/NativeOrchestrator'
import { SpaceSwitch } from '../screens/Spaces'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import type { Wired } from './stack'
import { note } from './test-log'

export const conversationOf = ({ loaded: { words }, address, connection: { source }, workspace, question, opening }: Wired): ReactNode => (
  // Another workspace's is another conversation: made anew, at its newest line.
  <NativeOrchestrator key={workspace} words={words.thread} workspace={workspace} openOnNeeds={question.openOnNeeds} openWhere={question.openWhere} pagePrimary={question.pagePrimary} onOpenNeeds={question.onOpenNeeds}
    onOpenTicket={opening.onOpenTicket} onOpenLanding={opening.onOpenLanding} age={age} notTaken={words.needs.refused} local={address && (originOf(address) ?? address)} log={source && note ? note : undefined} />
)

export const paneOf = (app: Wired): ReactNode => {
  const { loaded: { words }, connection: { source }, frame: { layout, dock, edges, headHeight }, place: { go } } = app
  return (
    <Pane title={words.orchestrator} headHeight={headHeight} foot={layout.nav === 'tabs'} left={edges.pane.left} right={edges.pane.right}
      space={<SpaceSwitch source={source} label={words.switchWorkspace} id="pane" style={styles.paneSpace} />}>
      <Held screen="Orchestrator" back={dock === null ? { title: `Go to ${words.screens.needs}`, press: () => go('Needs') } : undefined} docked={dock !== null}>{conversationOf(app)}</Held>
    </Pane>
  )
}

/// What the pane's box holds: its own head, level with the page's, with the workspace's name (`space`), and the thread within the safe area's edges. With
/// tabs at the foot, those have the bottom edge. `left` and `right` are its own sides' (edgesOf).
function Pane({ title, space, headHeight, foot, left, right, children }: { title: string; space: ReactNode; headHeight: number; foot: boolean; left: number; right: number; children: ReactNode }): ReactNode {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.pane, { backgroundColor: t.bgPanel, paddingLeft: left, paddingRight: right, paddingBottom: foot ? 0 : insets.bottom }]}>
      <View style={[styles.paneHead, { height: headHeight || insets.top + 56, paddingTop: insets.top, paddingHorizontal: t.edge }]}>
        <Text style={[t.type.bar, { color: t.text }]} accessibilityRole="header">{title}</Text>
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
  paneHead: { flexDirection: 'row', alignItems: 'center', gap: space['3'] },
})
