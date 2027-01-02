// The app's two columns in the system's split view on a Mac (ov-2285), after the pictures of `open`: what a person does to
// them, by the mouse and the keys, each step a picture, columns-<n>-<step>.png. Run by mac-shoot.mjs.
//
// It fails where a person would be stuck: no way to the chat or back to a list that is hidden, a sidebar that doesn't come back, a ticket gone as the
// window narrows or widens, or read from another note once the window, the sidebar or the list's edge has changed its width (ov-2335),
// no way back to the list there, or an edge that can't be dragged. And where a ticket opened over the Board's table, or closed
// again, moves a row up or down, also once the table is scrolled, or the names of its columns don't stay over them, or the
// table doesn't have the window (ov-2357).

import { join } from 'node:path'

import { columnFaults, columnToggles } from './mac-chat.mjs'
import { ROW } from './split-mac.mjs'

const S = 1, ESCAPE = 53 // the keys' virtual codes
const FADED = 20 // what of the Activity's top is faded (src/screens/faded.tsx)
const MOST = 80 // of the list's lines printed after a step: half from its start, half from its end
const COLUMN = 'column-list', NAMES = 'board-columns', SHOW = 'Show the list', ASK = 'strip-ask', BACK = ['BackButton', 'Back']
/// Each by one thing that only it has. A list under a page of one column may say it is there, so that is
/// never asked: `back` is, which only one column has.
const PARTS = { list: [ROW, 'the list'], column: [COLUMN, 'the list\'s column'], ticket: ['ticket-box', 'the ticket'], chat: ['pane-box', 'the chat'], strip: [ASK, 'the strip'], show: [SHOW, `'${SHOW}'`], back: [BACK, 'Back'] }
/// Where the mouse takes an edge isn't said. It took it 16 past a row, which is the column's end (run 53034492277). Short of
/// that is the list's scroll bar, so those are last.
const PAST = [0, 1, 2, 3, 4, 6, 8, -1, -2]

/// What is wrong with the Board's rows, each `[top, height]` by its id, after a ticket opened or closed beside them.
export function rowFaults(before, after, height = 24) {
  const both = Object.keys(before).filter(id => after[id])
  if (both.length < 8) return [`only ${both.length} rows are on show both times`]
  const moved = both.filter(id => [0, 1].some(i => Math.abs(before[id][i] - after[id][i]) > 1)), tall = both.filter(id => Math.abs(after[id][1] - height) > 1)
  return [...moved.length ? [`${moved.length} of ${both.length} rows moved: ${moved.slice(0, 3).map(id => `${id} from ${before[id].join(', ')} to ${after[id].join(', ')}`).join('; ')}`] : [],
    ...tall.length ? [`${tall.length} of ${both.length} rows are not ${height} high: ${tall.slice(0, 3).map(id => `${id} is ${after[id][1]}`).join('; ')}`] : []]
}

export async function columns({ launch, ask, call, until, sleep, settle, hand, fail, out }) {
  let pid, shape, notes, count = 0, edge = 0, heard = 0
  const open = async (...more) => {
    const opened = await launch('board', ...more)
    if (!opened.start?.ok) throw new Error(`the core ${opened.start ? `said ${opened.start.text}` : 'never answered'}`)
    ;({ pid, notes } = opened)
    heard = 0
    await until(20, () => where(ROW) !== null)
  }
  const size = (width, height) => { [shape] = ask('size', pid, width, height) }
  /// Where something is in the window, or null when it isn't on show.
  const where = name => ask('where', pid, name)[0].frame
  const step = async (name, act, wants = {}) => {
    try {
      await act()
      await sleep(settle)
      call('screencapture', ['-x', '-o', `-l${shape.id}`, join(out, `columns-${++count}-${name.replaceAll(/[^\w]+/g, '-')}.png`)])
      const { beside, ...parts } = wants
      if (beside) for (const fault of columnFaults(ask('read', pid))) fail(`columns, ${name}: ${fault}`)
      for (const [what, want] of Object.entries(parts)) {
        const [ids, called] = PARTS[what], is = [ids].flat().some(id => where(id) !== null)
        if (is !== want) fail(`columns, ${name}: ${called} is ${is ? '' : 'not '}on show`)
      }
    } catch (error) { fail(`columns, ${name}: ${error.message}`) }
    if (place === null) return
    // What the ticket's list heard and did meanwhile, and the window's columns (src/screens/list-log.ts). reports/ov-2351 says what each order means.
    const all = (await notes()).filter(({ what }) => what === 'list: ticket').flatMap(({ lines }) => lines), now = all.slice(heard)
    heard = all.length
    const said = now.map(({ at, what, ...more }) => `columns:   ${at} ms, ${what}${Object.entries(more).map(([name, is]) => `, ${name} ${is}`).join('')}`)
    if (said.length) console.log([`columns: ${name}, the ticket's list:`, ...said.length <= MOST ? said : [...said.slice(0, MOST / 2), `columns:   and ${said.length - MOST} more`, ...said.slice(-MOST / 2)]].join('\n'))
  }
  let place = null
  const key = () => ask('key', pid, S, 'control', 'command')
  /// Which of a long ticket's numbered notes (src/fixture-ticket.ts) is the first on show in its Activity.
  const first = () => ask('texts', pid, 'ticket-activity').map(({ text, top, height, of }) => ({ n: Number(/^Note (\d+):/.exec(text)?.[1]), top, end: top + height, of }))
    .filter(({ n, top, end, of }) => n && end > FADED && top < of).sort((a, b) => a.top - b.top)[0] ?? null
  const note = () => first()?.n ?? null
  const reads = when => {
    if (place === null) return
    const now = note()
    console.log(`columns: ${when}, the ticket is read from note ${now}, and was from ${place}`)
    if (now !== place) fail(`columns, ${when}: the ticket was read from note ${place}, and is now from ${now ?? 'none'}`)
  }
  const click = name => () => ask('click', pid, name)

  /// The Board's rows that are on show: the top and the height of each.
  const rows = () => Object.fromEntries(ask('read', pid).flatMap(({ words, frame }) => { const id = words.find(word => /^ticket:/.test(word)); return id && frame ? [[id, [frame[1], frame[3]]]] : [] }))
  const level = (before, when) => { for (const fault of rowFaults(before, rows())) fail(`columns, ${when}: ${fault}`) }

  await open()
  await step('1280 wide', () => size(1280, 832), { list: true, strip: true })
  const table = rows(), full = where(COLUMN)?.[2]
  await step('a ticket opened', click(ROW), { list: true, ticket: true, strip: true })
  level(table, 'a ticket opened')
  const given = where(COLUMN)?.[2]
  console.log(`columns: the Board's list is ${full} wide with nothing opened, and ${given} beside a ticket`)
  if (!(full > given + 200)) fail(`columns, a ticket opened: the table was ${full} wide, and beside a ticket the list is ${given}`)
  await step('the ticket closed', () => ask('key', pid, ESCAPE), { list: true, ticket: false, strip: true })
  level(table, 'the ticket closed')
  // Scrolled, by less than the list has, the names stay where they were, and so do the rows as one of them is opened.
  const named = where(NAMES)?.[1]
  const stay = when => { const now = where(NAMES)?.[1]; if (now === undefined || Math.abs(now - named) > 1) fail(`columns, ${when}: the names of the columns were at ${named ?? 'nowhere'}, and are now at ${now ?? 'nowhere'}`) }
  let down = {}
  await step('the table scrolled', async () => {
    ask('scroll', pid, 'board-list', -120)
    await sleep(settle)
    down = rows()
    const up = Object.keys(table).find(id => down[id] && down[id][1] && table[id][0] - down[id][0] > 20)
    if (!up) throw new Error('no row moved up')
    stay('the table scrolled')
  }, { column: true, ticket: false, strip: true })
  // From the middle of those on show, which a press scrolls nothing for.
  const among = Object.keys(down).sort((a, b) => down[a][0] - down[b][0]), middle = among[among.length >> 1]
  if (middle) {
    await step('a ticket opened from there', click(middle), { column: true, ticket: true, strip: true })
    level(down, 'a ticket opened from there')
    stay('a ticket opened from there')
    await step('the ticket closed there', () => ask('key', pid, ESCAPE), { column: true, ticket: false, strip: true })
    level(down, 'the ticket closed there')
    stay('the ticket closed there')
  }
  await step('the table at its top', () => ask('scroll', pid, 'board-list', 400), { list: true, ticket: false, strip: true })
  level(table, 'the table at its top')
  await step('the ticket opened again', click(ROW), { list: true, ticket: true, strip: true })
  // The mouse can take a scroll bar for the edge, and then the row is gone and the list is as wide as it was. So it goes by the column.
  const dragged = async (from, to) => { ask('drag', pid, from, 400, to); await sleep(settle); return where(COLUMN) }
  await step('the edge of the list dragged', async () => {
    const [x, , wide] = where(COLUMN)
    for (const past of PAST) {
      const now = (await dragged(x + wide + past, x + wide + past + 60))?.[2]
      if (now === undefined || now <= wide) continue
      edge = past
      console.log(`columns: the edge, held ${past} points past the list's column, made it ${now - wide} points wider`)
      return
    }
    throw new Error(`held at each of ${PAST.join(', ')} points past the list's column, it did not move`)
  }, { column: true, ticket: true, strip: true })
  // Its key is the navigation's, as in docs/mac-app.md. The list stays, and moves to the window's side. The system lays the list's
  // column under the sidebar, so its start is 0 either way (run 53054066605): the list is measured by where it ends.
  const ends = () => { const at = where(COLUMN); return at && at[0] + at[2] }
  let end = null, bare = null
  await step('the sidebar hidden', async () => {
    end = ends()
    key()
    await sleep(settle)
    bare = ends()
    if (bare === null || bare > end - 100) throw new Error(`the list ended at ${end}, and with the sidebar hidden ends at ${bare ?? 'nowhere: it is not on show'}`)
    // At 1280 with no sidebar there is room for the chat's column (ov-2273), and then no strip.
    if (!columnFaults(ask('read', pid)).length) for (const fault of await columnToggles({ ask, pid, until, seconds: hand })) fail(`columns, the sidebar hidden: ${fault}`)
  }, { column: true, ticket: true, beside: true })
  await step('the sidebar again', async () => {
    key()
    await sleep(settle)
    const now = ends()
    if (now === null || Math.abs(now - end) > 2) throw new Error(`the sidebar did not come back: the list ended at ${end} beside it and at ${bare} without, and now at ${now ?? 'nowhere'}`)
  }, { column: true, ticket: true, strip: true })
  // Whether the system hides a list dragged shut is its own to say. If it does, nobody may be stuck there.
  let gone = false
  await step('the list dragged shut', async () => {
    // To just past where the list starts: with no sidebar that is the window's side, so `bare` is how wide it is.
    const from = ends(), now = await dragged(from + edge, from - (bare ?? from) + 20)
    gone = now === null
    console.log(`columns: dragged shut, the list ${gone ? 'is hidden' : `ends at ${now[0] + now[2]}, from ${from}`}`)
  }, { ticket: true, strip: true })
  if (gone) {
    await step('the list hidden', () => {}, { column: false, show: true, strip: true })
    await step('the list by its button', click(SHOW), { column: true, ticket: true, show: false, strip: true })
  }
  await step('Ask', click(ASK), { chat: true })

  // Under 760 there is one column (docs/mac-app.md), the ticket over its list with the system's Back. Opened again, so that
  // nothing above spoils it, with a long ticket, read half-way: it is read on from there however wide the window is.
  await open('-fcQuiet', 'long')
  await step('1280 wide again', () => size(1280, 832), { list: true })
  await step('a ticket opened again', click(ROW), { ticket: true })
  await step('the ticket read half-way', async () => {
    const newest = note()
    ask('scroll', pid, 'ticket-activity', 900)
    await sleep(settle)
    // One with only its last points in view may give way to the next as its words wrap anew. So it has a line or more there.
    for (let i = 0; i < 3 && first()?.end < 2 * FADED; i++) {
      ask('scroll', pid, 'ticket-activity', 20)
      await sleep(settle)
    }
    place = note()
    if (place === null || place === newest) { place = null; throw new Error(`its notes did not move from ${newest ?? 'none'}`) }
  }, { ticket: true })
  await step('the sidebar hidden, over a ticket', key, { column: true, ticket: true, beside: true })
  reads('the sidebar hidden')
  await step('the sidebar back, over a ticket', key, { column: true, ticket: true })
  reads('the sidebar back')
  for (const [way, by] of [['wider', 60], ['narrower', -60]]) {
    await step(`the list ${way}, beside a ticket`, async () => {
      const from = ends()
      await dragged(from + edge, from + edge + by)
      const to = ends()
      if (to === null || Math.sign(Math.round(to - from)) !== Math.sign(by)) throw new Error(`the list ended at ${from}, and dragged by ${by} ends at ${to ?? 'nowhere'}`)
    }, { ticket: true })
    reads(`the list ${way}`)
  }
  await step('760 wide', () => size(760, 760), { list: true, ticket: true, strip: true, back: false })
  reads('760 wide')
  await step('700 wide', () => size(700, 760), { ticket: true, show: false, back: true })
  reads('700 wide')
  await step('1280 wide once more', () => size(1280, 832), { list: true, ticket: true, strip: true })
  reads('1280 wide')
  await step('600 wide', () => size(600, 760), { ticket: true, show: false, back: true })
  reads('600 wide')
  await step('Back, at 600', () => {
    // The system's own, whose name on a Mac isn't known here.
    const back = BACK.find(name => where(name) !== null)
    if (!back) throw new Error(`there is no way back: nothing on show is ${BACK.join(' or ')}, and the buttons at the top are ${
      ask('read', pid).filter(({ role, frame }) => role === 'AXButton' && frame?.[1] < 160).map(({ words }) => words.join(', ')).join('; ') || 'none'}`)
    ask('click', pid, back)
  }, { list: true, ticket: false, strip: true })
  await step('the ticket, at 600', click(ROW), { ticket: true })
  await step('1280 wide at last', () => size(1280, 832), { list: true, ticket: true, strip: true })
  // In run 53054066605 the ticket's page was still faint over the list there. By now the system has to be done with it.
  await step('1280 wide, and left alone', () => sleep(2 * settle), { list: true, ticket: true, strip: true })
}
