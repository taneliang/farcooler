/// The chat's button to its lists, the system's own (ov-2282): SwiftUI's button, in its glass from iOS 26, which grows
/// and shimmers under a finger as the message box does. It is as tall as a top bar's button, and a circle with a symbol
/// alone. Before iOS 26 it is the system's plain button on a plate, as what else the head says is, and its label fills the
/// plate: a plain button takes a tap only inside its label.

import { Button, Host, HStack, Image, Text } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, accessibilityLabel, buttonBorderShape, buttonStyle, contentShape, font, foregroundStyle, frame, monospacedDigit, padding, shapes } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { grown } from '../icons/look'
import { ICONS } from '../shared/icons'
import { useTheme } from '../shared/theme'
import { Plate } from './behind'
import { GLASS } from './glass'
import { DrawnHeadButton, GROWS, saysOf, type HeadButtonProps } from './head-button-drawn'
import { SystemPart } from './system-part'

/// What the system's glass button adds round its label, at its regular size: 7 over and under, and 12 at each side. The
/// plain one adds nothing, so its label has the whole button's size and sides.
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
  // The glass button draws its own size round the label, and takes a tap over all of it. The plain one is only as big as its
  // label, and takes a tap only on what the label draws unless the label says its shape.
  const room = GLASS
    ? [frame({ minWidth: t.touch - PAD.x, minHeight: t.touch - PAD.y, maxHeight: t.touch - PAD.y })]
    : [padding({ horizontal: PAD.x / 2 }), frame({ minWidth: t.touch, minHeight: t.touch, maxHeight: t.touch }), contentShape(shapes.rectangle())]
  const button = (
    <Host matchContents ignoreSafeArea="all">
      <Button onPress={props.onPress} modifiers={[buttonStyle(GLASS ? 'glass' : 'plain'), buttonBorderShape('capsule'), accessibilityLabel(label), accessibilityIdentifier('to-work')]}>
        <HStack spacing={4} modifiers={room}>
          <Image systemName={ICONS[icon].ios} modifiers={[letters, foregroundStyle(count ? t.warn : t.text)]} />
          {count && <Text modifiers={[letters, monospacedDigit(), foregroundStyle(t.text)]}>{count}</Text>}
        </HStack>
      </Button>
    </Host>
  )
  // The glass is the button's own, so it has no plate from iOS 26. Before that it needs a fill that the words don't show through.
  return GLASS ? <View testID="chat-button">{button}</View> : <Plate testID="chat-button" style={styles.round}>{button}</Plate>
}

const styles = StyleSheet.create({ round: { borderRadius: 999 } })
