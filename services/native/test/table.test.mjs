// A Markdown table in the app (ov-2268): read by the web's parser (src/prose.ts), laid out by src/table.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { arriving, blocks } from '../src/prose.ts'
import { columnWidths, words } from '../src/table.ts'

/// The message in the owner's picture.
const OWNERS = `| | TestFlight | Sparkle |
|---|---|---|
| **Speed** | Waits for Apple to process each build | You can update as soon as our build is signed and Apple's automatic malware check (notarization) passes |
| **Expiry** | Builds stop working after 90 days | Never expires |
| **Setup** | Already works for the iPhone app | The old Mac app's certificate and update key are still in GitHub |`

const table = text => blocks(text).find(block => block.kind === 'table')
const room = 350, sizes = { size: 17, mono: 15, scale: 1 }

test('a table is a table, with its header, and bold, code and links in its cells', () => {
  const [first] = blocks(OWNERS)
  assert.equal(first.kind, 'table')
  assert.deepEqual(first.head.map(cell => cell.spans.map(span => span.text).join('')), ['', 'TestFlight', 'Sparkle'])
  assert.equal(first.rows.length, 3)
  assert.deepEqual(first.rows[0][0].spans, [{ text: 'Speed', strong: true }])
  const [cell] = table('| a |\n|:-:|\n| `x` [y](https://example.com) |').rows[0]
  assert.deepEqual([cell.side, cell.spans.map(span => [span.text, !!span.code, span.href])], ['center', [['x', true, undefined], [' ', false, undefined], ['y', false, 'https://example.com']]])
})

test('three columns of sentences fit the folded Duo, and no column is narrower than its longest word', () => {
  for (const text of [OWNERS, '| What | Now | Next |\n|---|---|---|\n| The first one is read | It is drawn as raw text | It is drawn as a table |']) {
    const { widths, fits } = columnWidths(table(text), room, sizes)
    assert.ok(fits, `${widths}`)
    assert.ok(widths.reduce((a, b) => a + b) <= room + 0.5)
    const all = [table(text).head, ...table(text).rows]
    widths.forEach((width, i) => assert.ok(all.every(row => width >= words(row[i], sizes).longest), `column ${i}`))
  }
})

test('one too wide for the pane scrolls, with every column as wide as its longest word', () => {
  const wide = `| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n${'| https://example.com/a/very/long/address |'.padEnd(50)} two | three | four | five | six |`
  const { widths, fits } = columnWidths(table(wide), room, sizes)
  assert.equal(fits, false)
  assert.ok(widths[0] >= words(table(wide).rows[0][0], sizes).longest)
  // The owner's table at the largest text scrolls too, rather than cut a word.
  assert.equal(columnWidths(table(OWNERS), room, { ...sizes, scale: 3 }).fits, false)
})

test('a link\'s host is part of what its column holds', () => {
  const cell = table('| a |\n|---|\n| [x](https://a-very-long-host.example.com) |').rows[0][0]
  assert.ok(words(cell, sizes).longest > 200)
})

test('a table still arriving is a table from its first line', () => {
  for (const cut of [1, 2]) {
    const text = `Here:\n\n${OWNERS.split('\n').slice(0, cut).join('\n')}`
    assert.equal(blocks(text).at(-1).kind, 'table', text)
  }
  assert.equal(blocks('| a | b |\n|--').at(-1).kind, 'table')
  assert.equal(arriving('a | b is one of two'), 'a | b is one of two')
  assert.equal(arriving(OWNERS), OWNERS)
})

test('the other parts the web draws are drawn, not shown raw', () => {
  const of = text => blocks(text).map(({ kind, mark, depth, quote, level }) => [kind, mark, depth, quote, level].filter(each => each !== undefined).join(' '))
  assert.deepEqual(of('- a\n  1. b\n     - c\n2. d'), ['item •', 'item 1. 1', 'item • 2', 'item 2.'])
  assert.deepEqual(of('3. c\n4. d'), ['item 3.', 'item 4.'])
  assert.deepEqual(of('- [ ] open\n- [x] done'), ['item ☐', 'item ☑'])
  assert.deepEqual(of('> a\n>\n> > b\n> - c'), ['quote 1', 'quote 2', 'item • 1'])
  assert.deepEqual(of('---\n\n## Two\n\n- ```\n  x\n  ```'), ['rule', 'head 2', 'item •', 'code 1'])
  assert.deepEqual(blocks('~~gone~~')[0].spans, [{ text: 'gone', strike: true }])
  assert.equal(blocks('<b>as written</b>')[0].spans.map(span => span.text).join(''), '<b>as written</b>')
})
