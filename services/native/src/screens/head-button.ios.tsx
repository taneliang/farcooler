/// The chat's button to its lists, the system's own (ov-2282): SwiftUI's button, in its glass from iOS 26, which grows
/// and shimmers under a finger as the message box does. It is as tall as a top bar's button, and a circle with a symbol
/// alone. Before iOS 26 it is the system's plain button on a plate, as what else the head says is.

import { Button, Host, HStack, Image, Text } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, accessibilityLabel, buttonBorderShape, buttonStyle, font, foregroundStyle, frame, monospacedDigit } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { grown } from '../icons/look'
import { ICONS } from '../shared/icons'
import { useTheme } from '../shared/theme'
import { Plate } from './behind'
import { GLASS } from './glass'
import { DrawnHeadButton, GROWS, saysOf, type HeadButtonProps } from './head-button-drawn'
import { SystemPart } from './system-part'

/// What the system's button adds round its label, at its regular size: 7 over and under, and 12 at each side.
const PAD = { x: 24, y: 14 }

export function HeadButton(props: HeadButtonProps): ReactNode {
  return <SystemPart of="Button" instead={<DrawnHeadButton {...props} />}><Own {...props} /></SystemPart>
}

function Own(props: HeadButtonProps): ReactNode {
  const t = useTheme()
  const by = grown(useWindowDimensions().fontScale, GROWS)
  const { icon, count, label } = saysOf(props)
  const size = t.type.button.fontSize * by
  const letters = font({ size, weight: 'medium' })
  const button = (
    <Host matchContents ignoreSafeArea="all">
      <Button onPress={props.onPress} modifiers={[buttonStyle(GLASS ? 'glass' : 'plain'), buttonBorderShape('capsule'), accessibilityLabel(label), accessibilityIdentifier('to-work')]}>
        <HStack spacing={4} modifiers={[frame({ minWidth: t.touch - PAD.x, minHeight: t.touch - PAD.y, maxHeight: t.touch - PAD.y })]}>
          <Image systemName={ICONS[icon].ios} modifiers={[letters, foregroundStyle(count ? t.warn : t.text)]} />
          {count && <Text modifiers={[letters, monospacedDigit(), foregroundStyle(t.text)]}>{count}</Text>}
        </HStack>
      </Button>
    </Host>
  )
  // The glass is the button's own, so it has no plate from iOS 26. Before that it needs a fill that the words don't show through.
  return GLASS ? <View testID="chat-button">{button}</View> : <Plate testID="chat-button" style={styles.round}><View style={{ paddingHorizontal: PAD.x / 2, paddingVertical: PAD.y / 2 }}>{button}</View></Plate>
}

const styles = StyleSheet.create({ round: { borderRadius: 999 } })
