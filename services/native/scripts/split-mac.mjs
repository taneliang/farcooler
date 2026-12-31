// The trial of the system's split view (ov-2274, src/test-setup/Split.tsx) on a Mac: scripts/mac.sh's `split`, run by
// mac-shoot.mjs, which opens the app and has the window's tool.
//
// It judges nothing that UIKit does: each step is a picture, split-<bars>-<n>-<step>.png, and a row of split.md with what
// the columns and UIKit said after it. The run fails when it couldn't see: an app that never drew or that ended, or a
// step that couldn't be done. split.json has all that was said.

import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NAMES = { sidebar: 'sidebar', list: 'list', open: 'item', chat: 'chat' }
/// The Mac draws the app's points at 77% (ov-2260).
const SCALE = 0.77
const [TAB, DOWN, RIGHT, S] = [48, 125, 124, 1]

/// A row for each step. Widths are the app's points, and a column that says it isn't on show is in brackets.
export function splitTable(steps) {
  const cell = text => String(text ?? '').replaceAll('|', '\\|')
  const rows = steps.map(({ step, said }) => {
    const { columns = {}, native, fold } = said
    const widths = Object.entries(NAMES).map(([id, name]) => {
      const column = columns[id]
      return !column ? `${name} ?` : column.shows ? `${name} ${column.width}` : `(${name} ${column.width})`
    }).join(', ') + (fold ? `; fold ${Math.round(fold.x)},${Math.round(fold.y)} ${Math.round(fold.width)} × ${Math.round(fold.height)}` : '')
    const again = Object.entries(NAMES).filter(([id]) => columns[id]?.made > 1).map(([id, name]) => `${name} ${columns[id].made} times`).join(', ')
    const model = [said.place, said.open && 'item open', said.chat && 'chat'].filter(Boolean).join(', ')
    const uikit = native?.window ? [native.collapsed ? 'collapsed' : 'columns', `display ${native.display}`, `behavior ${native.behavior}`].join(', ') : 'not asked'
    return [step, `${said.width} × ${said.height}`, widths, uikit, native?.bars?.length, model, native?.focus ?? 'none', again || 'no']
  })
  return [['Step', 'Window', 'Columns', 'UIKit', 'Bars', 'The model', 'Focus', 'Made again'], Array(8).fill('---'), ...rows].map(row => `| ${row.map(cell).join(' | ')} |`).join('\n')
}

export async function splitView({ launch, ask, call, until, sleep, fail, out }) {
  const all = {}
  for (const bars of ['both', 'one']) {
    const steps = all[bars] = []
    try {
      const { pid, notes, start } = await launch('board', '-fcSplit', bars)
      const last = async () => (await notes()).filter(note => note.what === 'split').at(-1)?.said
      if (!start?.ok) fail(`split ${bars}: the core ${start ? `said ${start.text}` : 'never answered'}`)
      if (!await until(20, async () => (await last())?.native?.window)) throw new Error('the columns never drew, or the trial\'s native module isn\'t in this build')
      let shape
      const step = async (name, act) => {
        try {
          await act()
          await sleep(2.5) // an animation, then the second at which UIKit is asked
          const said = await last()
          steps.push({ step: name, said })
          call('screencapture', ['-x', '-o', `-l${shape.id}`, join(out, `split-${bars}-${steps.length}-${name.replaceAll(/[^\w]+/g, '-')}.png`)])
        } catch (error) { fail(`split ${bars}, ${name}: ${error.message}`) }
      }
      const size = (width, height) => () => { [shape] = ask('size', pid, width, height) }
      const click = id => () => ask('click', pid, id)
      const key = (code, ...modifiers) => () => ask('key', pid, code, ...modifiers)
      /// The edge after a column, moved by some of the Mac's points.
      const drag = (id, by) => async () => {
        const { x, width } = (await last()).columns[id], edge = Math.round((x + width) * SCALE)
        ask('drag', pid, edge, 400, edge + by)
      }
      await step('1920 wide', size(1920, 1000))
      await step('a list from the sidebar', click('split-go-needs'))
      await step('the Board again', click('split-go-board'))
      await step('its first ticket, by the keyboard', async () => { ask('key', pid, TAB); await sleep(0.3); ask('key', pid, DOWN) })
      await step('Tab', key(TAB))
      await step('Tab again', key(TAB))
      await step('Right arrow', key(RIGHT))
      await step('the sidebar\'s edge, 60 right', drag('sidebar', 60))
      await step('the list\'s edge, 80 right', drag('list', 80))
      await step('the item\'s edge, 80 left', drag('open', -80))
      await step('Control-Command-S', key(S, 'control', 'command'))
      await step('Control-Command-S again', key(S, 'control', 'command'))
      await step('the chat closed', click('split-go-chat'))
      await step('the chat opened', click('split-go-chat'))
      await step('1280 wide', size(1280, 832))
      await step('900 wide', size(900, 760))
      await step('520 wide', size(520, 760))
      await step('1920 again', size(1920, 1000))
    } catch (error) { fail(`split ${bars}: ${error.message}`) }
    if (steps.some(({ said }) => !said)) fail(`split ${bars}: a step had no answer`)
    const seen = steps.filter(({ said }) => said)
    const text = `## Mac, ${bars === 'both' ? 'both bars' : 'one bar'}\n\n${splitTable(seen)}\n\n`
    console.log(text)
    appendFileSync(join(out, 'split.md'), text)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
  }
  writeFileSync(join(out, 'split.json'), JSON.stringify(all, null, 2))
}
