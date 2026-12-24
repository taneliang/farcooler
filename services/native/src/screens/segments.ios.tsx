/// iOS's segmented control: SwiftUI's Picker (ov-2088). It names and reads its
/// segments to VoiceOver itself.

import { Host, Picker, Text } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, pickerStyle, tag } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'

import type { SegmentsProps } from './segments'

export function Segments({ label, items, value, onChange }: SegmentsProps): ReactNode {
  return (
    // As wide as the page and as tall as itself. The page has left the header's height already.
    <Host matchContents={{ vertical: true }} ignoreSafeArea="all" style={{ width: '100%' }}>
      <Picker label={label} selection={value} onSelectionChange={onChange} modifiers={[pickerStyle('segmented'), accessibilityIdentifier('segments')]}>
        {items.map(item => <Text key={item.id} modifiers={[tag(item.id), accessibilityIdentifier(`tab-${item.id}`)]}>{item.label}</Text>)}
      </Picker>
    </Host>
  )
}
