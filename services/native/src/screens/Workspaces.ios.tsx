/// Workspaces on iOS (ov-2246): SwiftUI's own List, so its rows press, swipe and scroll as Messages' do. A swipe to the right
/// marks a chat as read, or pins it, and a full one does the first; VoiceOver has both as the row's actions, and a Mac's
/// trackpad has the same swipe.
///
/// SwiftUI draws the words, so they follow Dynamic Type and its own colors. If it can't, this app's own list stands in.

import { Button, Circle, Host, HStack, Image, List, Spacer, SwipeActions, Text, VStack, ZStack } from '@expo/ui/swift-ui'
import { accessibilityElement, accessibilityIdentifier, accessibilityLabel, accessibilityHidden, buttonStyle, contentShape, font, foregroundStyle, frame, lineLimit, listRowBackground, listRowInsets, listRowSeparator, listStyle, scrollContentBackground, shapes, tint } from '@expo/ui/swift-ui/modifiers'
import type { ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { avatarOf, type ChatRow } from '@farcooler/glacier-core/select/chats'
import { ICONS } from '../shared/icons'
import { useTheme, type Theme } from '../shared/theme'
import { AVATARS, LETTER } from './avatar'
import { SystemPart } from './system-part'
import { DrawnWorkspaces, Empty, LARGE, lineOf, rowSays, useTimes, WorkspacesTitle, type WorkspacesProps } from './workspaces-drawn'

export function Workspaces(props: WorkspacesProps): ReactNode {
  return <SystemPart of="List" instead={<DrawnWorkspaces {...props} />}><Own {...props} /></SystemPart>
}

const MARK = 50

function Own(props: WorkspacesProps): ReactNode {
  const { rows, chosen, opening, words, insets, clock, line, reading } = props
  const t = useTheme()
  const times = useTimes(rows, words, clock)
  return (
    <View style={[styles.fill, { backgroundColor: t.bgPanel, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <WorkspacesTitle title={words.title} reading={reading} />
      {line}
      {rows.length ? (
        <Host style={styles.fill}>
          <List modifiers={[listStyle('plain'), scrollContentBackground('hidden'), accessibilityIdentifier('workspaces-list')]}>
            {rows.map((row, i) => <Row key={row.id} {...props} row={row} time={times[i]} on={row.id === chosen} t={t} />)}
          </List>
        </Host>
      ) : <Empty opening={opening} words={words} />}
    </View>
  )
}

function Row({ row, time, on, beside, words, t, onOpen, onPin, onRead }: WorkspacesProps & { row: ChatRow; time: string; on: boolean; t: Theme }): ReactNode {
  const { letter, color } = avatarOf(row, AVATARS.length)
  const small = [font({ textStyle: 'subheadline' }), foregroundStyle(t.textMuted)]
  const large = useWindowDimensions().fontScale >= LARGE, one = large ? [] : [lineLimit(1)]
  const title = <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle(t.text), ...one]}>{row.name}</Text>
  return (
    <SwipeActions modifiers={[listRowInsets({ top: 8, bottom: 8, leading: 6, trailing: t.edge }), listRowBackground(on ? t.bgSelected : t.bgPanel), ...(on ? [listRowSeparator('hidden')] : [])]}>
      <Button onPress={() => onOpen(row.id)} modifiers={[buttonStyle('plain'), accessibilityElement('ignore'), accessibilityLabel(rowSays(row, time, words)), accessibilityIdentifier(`workspace-${row.id}`)]}>
        <HStack spacing={6} modifiers={[contentShape(shapes.rectangle())]}>
          <Circle modifiers={[frame({ width: 10, height: 10 }), foregroundStyle(row.unread ? t.accent : 'clear'), accessibilityHidden(true)]} />
          <ZStack>
            <Circle modifiers={[frame({ width: MARK, height: MARK }), foregroundStyle(AVATARS[color])]} />
            <Text modifiers={[font({ size: 22, weight: 'semibold' }), foregroundStyle(LETTER)]}>{letter}</Text>
          </ZStack>
          <VStack alignment="leading" spacing={1}>
            {large && title}
            <HStack spacing={4}>
              {!large && title}
              {!large && <Spacer />}
              {row.pinned && <Image systemName={ICONS.pin.ios} modifiers={[font({ textStyle: 'caption' }), foregroundStyle(t.textMuted)]} />}
              <Text modifiers={[...small, lineLimit(1)]}>{time}</Text>
              {large && <Spacer />}
              {!beside && <Image systemName={ICONS['chevron-right'].ios} modifiers={[font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle(t.textFaint)]} />}
            </HStack>
            {row.detail && <Text modifiers={[...small, ...one]}>{row.detail}</Text>}
            <Text modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle(row.says === 'problem' ? t.dangerText : t.textMuted), lineLimit(2)]}>{lineOf(row, words)}</Text>
            {row.waiting && (
              <HStack spacing={4}>
                <Circle modifiers={[frame({ width: 8, height: 8 }), foregroundStyle(t.warn)]} />
                <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(t.warn)]}>{row.waiting}</Text>
              </HStack>
            )}
          </VStack>
        </HStack>
      </Button>
      <SwipeActions.Actions edge="leading" allowsFullSwipe>
        {row.unread && <Button label={words.read} systemImage={ICONS['mail-open'].ios} onPress={() => onRead(row.id)} modifiers={[tint(t.accent)]} />}
        <Button label={row.pinned ? words.unpin : words.pin} systemImage={row.pinned ? ICONS['pin-off'].ios : ICONS.pin.ios} onPress={() => onPin(row.id)} modifiers={[tint(t.warn)]} />
      </SwipeActions.Actions>
    </SwipeActions>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 } })
