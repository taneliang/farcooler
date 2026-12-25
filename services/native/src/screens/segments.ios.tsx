/// SwiftUI's segmented Picker, which is UISegmentedControl. Its words don't grow with the text size, as the system's own
/// don't: iOS shows a large one on a long press.

import { Host, Picker, Text } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, accessibilityLabel, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import { DrawnSegments, useFit, wordsOf, type SegmentsProps } from './drawn-segments'
import { SystemPart } from './system-part'

export type { SegmentsProps } from './drawn-segments'

/// San Francisco at 13 pt, and the control's own margins.
const LETTER = { each: 7.2, round: 12 }

export function Segments(props: SegmentsProps): ReactNode {
  const { label, id, items, value, onChange } = props
  const [fit, onLayout] = useFit(items, LETTER, false)
  const drawn = <DrawnSegments {...props} />
  return (
    <View onLayout={onLayout}>
      {!fit ? drawn : (
        <SystemPart of="Picker" instead={drawn}>
          <Host matchContents={{ vertical: true }} style={styles.wide} ignoreSafeArea="all">
            <Picker label={label} selection={value} onSelectionChange={(to: string) => onChange(to)} modifiers={[pickerStyle('segmented'), accessibilityLabel(label), accessibilityIdentifier(id)]}>
              {items.map(item => <Text key={item.id} modifiers={[tag(item.id), accessibilityIdentifier(`${id}-${item.id}`)]}>{wordsOf(item)}</Text>)}
            </Picker>
          </Host>
        </SystemPart>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ wide: { width: '100%' } })
