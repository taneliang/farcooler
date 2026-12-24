/// Material's segmented buttons, by Compose (ov-2088), in the palette the rest
/// of the app has: the wallpaper's. TalkBack reads each as a choice.

import { Host, SegmentedButton, SingleChoiceSegmentedButtonRow, Text } from '@expo/ui/jetpack-compose'
import { fillMaxWidth, testID } from '@expo/ui/jetpack-compose/modifiers'
import type { ReactNode } from 'react'

import type { SegmentsProps } from './segments'

export function Segments({ items, value, onChange }: SegmentsProps): ReactNode {
  return (
    <Host matchContents={{ vertical: true }} style={{ width: '100%' }}>
      <SingleChoiceSegmentedButtonRow modifiers={[fillMaxWidth()]}>
        {items.map(item => (
          <SegmentedButton key={item.id} selected={item.id === value} onClick={() => onChange(item.id)} modifiers={[testID(`tab-${item.id}`)]}>
            <SegmentedButton.Label><Text maxLines={1} overflow="ellipsis">{item.label}</Text></SegmentedButton.Label>
          </SegmentedButton>
        ))}
      </SingleChoiceSegmentedButtonRow>
    </Host>
  )
}
