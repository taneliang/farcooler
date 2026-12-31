/// The chat's button to its lists (ov-2269, ov-2282). iOS's is the system's own (head-button.ios.tsx). Android's keeps
/// its system's look: the page's button, in words, on a plate. The web export's iOS look is the drawn one.

import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { chatButtonLabels, chatButtonWords } from '../wiring/tab-names'
import { Plate } from './behind'
import { DrawnHeadButton, GROWS, type HeadButtonProps } from './head-button-drawn'
import { KitButton } from './kit-button'

export function HeadButton(props: HeadButtonProps): ReactNode {
  const t = useTheme()
  const { needing, words, place, onPress } = props
  if (!t.ripple) return <DrawnHeadButton {...props} />
  return (
    <Plate testID="chat-button">
      <KitButton id="to-work" variant="ghost" grows={GROWS} label={chatButtonWords(needing, words, place)} onPress={onPress} />
      {/* The longest it can say, unseen and unread, holds its width: a label that changes moves nothing else. */}
      <View style={styles.sizers} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
        {chatButtonLabels(words).map(each => <Text key={each} style={[t.type.button, styles.sizer]} numberOfLines={1} maxFontSizeMultiplier={GROWS}>{each}</Text>)}
      </View>
    </Plate>
  )
}

const styles = StyleSheet.create({
  // As wide as the button's own words and padding, and no height.
  sizers: { height: 0, overflow: 'hidden', opacity: 0, alignItems: 'center' },
  sizer: { paddingHorizontal: space['4'] },
})
