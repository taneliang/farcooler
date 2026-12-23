/// The Board's rows in SwiftUI's own List (ov-2088), a section to a group. A
/// row is SwiftUI's views, not the shared screen's: a React Native view in one
/// needs a host of its own.

import { Host, HStack, List, Section, Spacer, Text } from '@expo/ui/swift-ui'
import { accessibilityIdentifier, contentShape, font, foregroundStyle, lineLimit, listStyle, monospacedDigit, onTapGesture, shapes } from '@expo/ui/swift-ui/modifiers'
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import { groupOf, ticketOf, type BoardLine } from '@farcooler/glacier-core/select/board'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import type { NativeRowsProps } from './native-rows'

const key = (line: string): string => line

export function NativeRows({ lines, onOpen, age, made }: NativeRowsProps): ReactNode {
  const groups = useMemo(() => {
    const out: { head: BoardLine; tickets: BoardLine[]; from: number }[] = []
    lines.forEach((line, i) => line.startsWith('head:') ? out.push({ head: line, tickets: [], from: i + 1 }) : out.at(-1)?.tickets.push(line))
    return out
  }, [lines])
  return (
    <Host style={styles.fill}>
      <List modifiers={[listStyle('plain'), accessibilityIdentifier('rows-list')]}>
        {groups.map(group => <Group key={group.head} {...group} onOpen={onOpen} age={age} made={made} />)}
      </List>
    </Host>
  )
}

function Group({ head, tickets, from, onOpen, age, made }: Omit<NativeRowsProps, 'lines' | 'label'> & { head: BoardLine; tickets: readonly BoardLine[]; from: number }): ReactNode {
  const group = useSelector(useMemo(() => groupOf(head.slice('head:'.length)), [head]))
  useEffect(() => made(head), [made, head])
  const row = useCallback(({ item, index }: { item: BoardLine; index: number }) => <Row line={item} open={() => onOpen(from + index)} age={age} made={made} />, [onOpen, from, age, made])
  return <Section title={group?.title}><List.ForEach data={tickets} keyExtractor={key} estimatedItemSize={44}>{row}</List.ForEach></Section>
}

function Row({ line, open, age, made }: Pick<NativeRowsProps, 'age' | 'made'> & { line: BoardLine; open(): void }): ReactNode {
  const id = line.slice('ticket:'.length)
  const ticket = useSelector(useMemo(() => ticketOf(id), [id]))
  useEffect(() => made(line), [made, line])
  return (
    <HStack spacing={12} modifiers={[contentShape(shapes.rectangle()), onTapGesture(open)]}>
      <Text modifiers={[font({ textStyle: 'body' }), lineLimit(1)]}>{ticket?.title ?? ''}</Text>
      <Spacer />
      <Text modifiers={[font({ textStyle: 'footnote' }), monospacedDigit(), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>{ticket ? age(ticket.since) : ''}</Text>
    </HStack>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
