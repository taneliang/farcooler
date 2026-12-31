/// An agent's Markdown in native views (ov-2268): the blocks of src/prose.ts, a
/// table among them, for a thread's replies and a ticket's own words.

import { Fragment, useState, type ReactNode } from 'react'
import { Linking, ScrollView, useWindowDimensions, View } from 'react-native'

import { Icon } from '../icons/Icon'
import { linkOf, quoteEnd, type Block, type Cell, type Placed, type Span, type Table } from '../prose'
import { Selectable } from '../shared/selectable'
import { Text } from '../shared/text'
import type { Theme } from '../shared/theme'
import { CELL_GAP, columnWidths, drawn } from '../table'
import type { Styles } from './thread-parts'

export function Inline({ spans, styles }: { spans: Span[]; styles: Styles }): ReactNode {
  return spans.map((span, i) => {
    const link = linkOf(span)
    return (
      <Text key={i} style={[span.code && styles.code, span.strong && styles.strong, span.em && styles.em, link && styles.link, span.strike && styles.strike]}
        onPress={link ? () => void Linking.openURL(link.url) : undefined}>
        {span.text}
        {/* The host it opens, after the words (ov-2154). */}
        {!!link?.host && <Text style={styles.linkHost}>{` (${link.host})`}</Text>}
      </Text>
    )
  })
}

type Picture = Extract<Placed, { kind: 'picture' }>

/// The blocks, one under another. Those of a quote are in one box with its bar, and a quote in a quote in its own.
export function Blocks({ parts, styles, theme, quiet, picture, level = 0 }: {
  parts: readonly Placed[]; styles: Styles; theme: Theme; quiet?: boolean; picture?(part: Picture, at: number): ReactNode; level?: number
}): ReactNode {
  const out: ReactNode[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if ((part.quote ?? 0) > level) {
      const end = quoteEnd(parts, i, level)
      out.push(<View key={i} style={styles.quoted}><Blocks parts={parts.slice(i, end)} styles={styles} theme={theme} quiet picture={picture && ((each, at) => picture(each, i + at))} level={level + 1} /></View>)
      i = end - 1
      continue
    }
    if (part.kind === 'picture') { out.push(picture?.(part, i)); continue }
    const drawn = <One block={part} styles={styles} theme={theme} quiet={quiet} />
    out.push(part.depth ? <View key={i} style={{ paddingLeft: part.depth * theme.edge }}>{drawn}</View> : <Fragment key={i}>{drawn}</Fragment>)
  }
  return out
}

function One({ block, styles, theme, quiet }: { block: Block; styles: Styles; theme: Theme; quiet?: boolean }): ReactNode {
  if (block.kind === 'rule') return <View style={styles.rule} />
  if (block.kind === 'table') return <Grid table={block} styles={styles} theme={theme} />
  if (block.kind === 'code') return <Selectable style={styles.pre}>{block.text}</Selectable>
  const text = [styles.text, quiet && styles.quieter]
  const inline = <Inline spans={block.spans} styles={styles} />
  const linked = block.spans.some(span => !!linkOf(span))
  if (block.kind === 'head') return <Selectable linked={linked} style={[text, block.level <= 2 ? styles.title : styles.strong]} accessibilityRole="header">{inline}</Selectable>
  if (block.kind !== 'item') return <Selectable linked={linked} style={text}>{inline}</Selectable>
  // A task list's box is the app's own icon, and said in words.
  const done = block.mark === '\u2611' ? true : block.mark === '\u2610' ? false : undefined
  return (
    <View style={styles.item}>
      {done === undefined ? <Text style={[text, styles.mark]}>{block.mark}</Text>
        : <View style={styles.box} accessible accessibilityLabel={done ? 'Done' : 'Not done'}><Icon of={done ? 'check' : 'circle'} like={styles.text} color={quiet ? theme.textMuted : undefined} /></View>}
      <Selectable linked={linked} style={[text, styles.flex]}>{inline}</Selectable>
    </View>
  )
}

/// The width a table had last, which the next one starts with: the pane's, nearly always.
let lastRoom: number | undefined

/// Rows and columns, with the header over them. One wider than the pane scrolls sideways by itself, and the page doesn't.
function Grid({ table, styles, theme }: { table: Table; styles: Styles; theme: Theme }): ReactNode {
  const window = useWindowDimensions()
  const [measured, setRoom] = useState<number>()
  const room = measured ?? lastRoom ?? window.width - 2 * theme.edge
  const { widths, fits } = columnWidths(table, room, { size: theme.type.body.fontSize, mono: theme.type.mono.fontSize, scale: window.fontScale })
  // A cell is said as it is drawn: a link with the host it opens (ov-2154).
  const said = (spans: Span[]): string => spans.map(drawn).join('')
  const names = table.head.map(cell => said(cell.spans))
  const line = (cells: Cell[], head: boolean, key: number): ReactNode => (
    <View key={key} style={styles.tableRow}>
      {widths.map((width, i) => {
        const { spans, side } = cells[i] ?? { spans: [] }
        const value = said(spans)
        return (
          <View key={i} style={{ width, paddingRight: i < widths.length - 1 ? CELL_GAP : 0 }}>
            {/* A cell is read with its column's name. Its links are still found by VoiceOver and TalkBack, from the text. */}
            <Selectable linked={spans.some(span => !!linkOf(span))} style={[styles.text, head && styles.tableHead, side && { textAlign: side }]} accessibilityRole={head ? 'header' : undefined}
              accessible={!head || !!value} accessibilityLabel={head || !names[i] ? undefined : `${names[i]}: ${value || 'blank'}`}>
              <Inline spans={spans} styles={styles} />
            </Selectable>
          </View>
        )
      })}
    </View>
  )
  const grid = <View>{line(table.head, true, 0)}{table.rows.map((cells, i) => line(cells, false, i + 1))}</View>
  return (
    <View style={styles.table} testID="table" onLayout={({ nativeEvent: { layout: { width } } }) => { if (width > 0) setRoom(lastRoom = width) }}>
      {fits ? grid : <ScrollView horizontal testID="table-scroll" contentContainerStyle={styles.tableScroll}>{grid}</ScrollView>}
    </View>
  )
}
