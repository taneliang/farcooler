/// Material's segmented buttons, by Compose. The chosen one has a check beside its name, which they all keep room for,
/// so four names fit a tablet and not a phone. Their colors are its own, from the wallpaper's palette as the rest of
/// the app's are (ov-2092).

import { Host, SegmentedButton, SingleChoiceSegmentedButtonRow, Text } from '@expo/ui/jetpack-compose'
import { fillMaxWidth, testID } from '@expo/ui/jetpack-compose/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { DrawnSegments, useFit, wordsOf, type SegmentsProps } from './drawn-segments'
import { SystemPart } from './system-part'

export type { SegmentsProps } from './drawn-segments'

/// Roboto Medium at 14 sp; 12 dp at each side, and the check with the gap after it.
const LETTER = { each: 7.8, round: 50 }

export function Segments(props: SegmentsProps): ReactNode {
  const { label, id, items, value, onChange } = props
  const [fit, onLayout] = useFit(items, LETTER, true)
  const drawn = <DrawnSegments {...props} />
  return (
    // Compose's buttons say their own names, and which is chosen; the group's is this view's.
    <View onLayout={onLayout} {...(fit && { accessibilityRole: 'radiogroup', accessibilityLabel: label })}>
      {!fit ? drawn : (
        <SystemPart of="SegmentedButton" instead={drawn}>
          <Host matchContents={{ vertical: true }} style={styles.wide}>
            <SingleChoiceSegmentedButtonRow modifiers={[fillMaxWidth()]}>
              {items.map(item => (
                <SegmentedButton key={item.id} selected={item.id === value} onClick={() => onChange(item.id)} modifiers={[testID(`${id}-${item.id}`)]}>
                  <SegmentedButton.Label><Text maxLines={1}>{wordsOf(item)}</Text></SegmentedButton.Label>
                </SegmentedButton>
              ))}
            </SingleChoiceSegmentedButtonRow>
          </Host>
        </SystemPart>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ wide: { width: '100%' } })
