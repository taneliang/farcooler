/// Holds a screen that fails to draw (ov-2103): a sentence and a way on take
/// its place, the rest of the app stays, and the error is kept for the owner's
/// runner (native.ts). Every screen, the orchestrator's pane and the app itself
/// are drawn in one (App.tsx).

import { Component, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { Button } from '../screens/Button'
import { UnderHeader } from '../screens/header'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { saw } from './native'

/// `under`: the page is under iOS's header and its scroll view keeps clear of it, so what takes its place has to.
/// `docked`: the page and the orchestrator's pane are side by side, and a question in either may have the window's one filled button.
export interface Back { title: string; press(): void }

export class Held extends Component<{ screen: string; back?: Back; under?: boolean; docked?: boolean; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }
  override componentDidCatch(error: unknown): void { saw(error, this.props.screen) }
  override render(): ReactNode {
    return this.state.failed ? <Failed app={this.props.screen === 'App'} back={this.props.back} under={this.props.under} docked={this.props.docked} onAgain={() => this.setState({ failed: false })} /> : this.props.children
  }
}

function Failed({ app, back, under = false, docked = false, onAgain }: { app: boolean; back?: Back; under?: boolean; docked?: boolean; onAgain(): void }): ReactNode {
  const t = useTheme()
  return (
    <UnderHeader scrolls={!under}><View testID="screen-failed" style={[styles.failed, { paddingHorizontal: t.edge, backgroundColor: t.bgPanel }]}>
      <Text accessibilityRole="alert" style={[t.type.body, styles.text, { color: t.text }]}>
        {app ? 'Far Cooler couldn’t be shown. If trying again doesn’t help, close it and open it again.' : 'Something went wrong, so this can’t be shown.'}
      </Text>
      <Button id="screen-again" title="Try Again" onPress={onAgain} filled={!docked} />
      {back && <Button id="screen-back" title={back.title} onPress={back.press} />}
    </View></UnderHeader>
  )
}

const styles = StyleSheet.create({
  failed: { flex: 1, justifyContent: 'center', paddingVertical: space['6'], gap: space['3'] },
  text: { textAlign: 'center' },
})
