/// The Board's rows in Compose's own LazyColumn (ov-2088), as Material list
/// items. It has no heads that stick, so a group's head is a row like the
/// others. A row is Compose's views, not the shared screen's.

import { Host, LazyColumn, ListItem, Text } from '@expo/ui/jetpack-compose'
import { clickable, fillMaxSize, testID } from '@expo/ui/jetpack-compose/modifiers'
import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import { StyleSheet } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { groupOf, ticketOf, type BoardLine } from '@farcooler/glacier-core/select/board'
import { useSelector } from '@farcooler/glacier-core/select/hooks'
import type { NativeRowsProps } from './native-rows'

const key = (line: string): string => line

export function NativeRows({ lines, onOpen, age, made }: NativeRowsProps): ReactNode {
  const row = useCallback(({ item, index }: { item: BoardLine; index: number }) => <Row line={item} open={() => onOpen(index)} age={age} made={made} />, [onOpen, age, made])
  return (
    <Host style={styles.fill}>
      <LazyColumn modifiers={[fillMaxSize(), testID('rows-list')]}>
        <LazyColumn.Items data={lines} keyExtractor={key} estimatedItemSize={56}>{row}</LazyColumn.Items>
      </LazyColumn>
    </Host>
  )
}

function Row({ line, open, age, made }: Pick<NativeRowsProps, 'age' | 'made'> & { line: BoardLine; open(): void }): ReactNode {
  const head = line.startsWith('head:')
  const id = line.slice(line.indexOf(':') + 1)
  const entity = useSelector<Entity<'group'> | Entity<'ticket'> | undefined>(useMemo(() => head ? groupOf(id) : ticketOf(id), [head, id]))
  useEffect(() => made(line), [made, line])
  const ticket = head ? undefined : entity as Entity<'ticket'> | undefined
  return (
    <ListItem modifiers={head ? [] : [clickable(open)]}>
      <ListItem.HeadlineContent>
        <Text maxLines={1} overflow="ellipsis" style={{ typography: head ? 'titleSmall' : 'bodyLarge' }}>{entity?.title ?? ''}</Text>
      </ListItem.HeadlineContent>
      {ticket && <ListItem.TrailingContent><Text>{age(ticket.since)}</Text></ListItem.TrailingContent>}
    </ListItem>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
