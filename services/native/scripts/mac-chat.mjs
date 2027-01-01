// The chat's own column, as the Mac run looks for it (ov-2342): scripts/mac-shoot.mjs and scripts/mac-columns.mjs. The app
// has it where the room is (ov-2273, besideOf in glacier-core's select/layout.ts), and there no strip. The widths are the
// run's own, so that an app which loses the column fails; test/mac.test.mjs holds them equal to the app's rule.

/// How wide the column is here, and the narrowest window that has it: beside the system's sidebar (220), and with that hidden.
export const COLUMN = { width: 380, from: 1380, bare: 1232 }
export const hasColumn = (width, sidebar = true) => width >= (sidebar ? COLUMN.from : COLUMN.bare)
/// What the lists, what is opened from them, and the strip are known by. None of it belongs in the chat's column.
const WORK = /^((board|needs|landings|home|plan|column)-list|ticket-box|ticket-activity|nothing-opened|strip-ask|ticket:t-\d+)$/
const J = 38 // the key's virtual code

/// What of the window's words is on show: a chat that is put away is laid out below the window.
function onShow(held) {
  const window = held.find(line => line.role === 'AXWindow')
  const [left, top, width, height] = window.frame
  const lines = held.filter(line => {
    if (line === window || !line.frame) return false
    const [x, y, w, h] = line.frame, across = x + w / 2, down = y + h / 2
    return across >= left && across < left + width && down >= top && down < top + height
  })
  return { left, width, lines, named: name => lines.find(line => line.words.includes(name)) }
}

/// What is wrong with a window that should have the chat's column: it is there, and holds the chat alone.
export function columnFaults(held) {
  const { left, width, lines, named } = onShow(held)
  const edge = left + width - COLUMN.width, faults = []
  for (const [name, called] of [['hide-beside', 'button that hides it'], ['pane-box', 'message box']]) {
    const found = named(name)
    if (!found) faults.push(`the chat has no column: its ${called} is not on show`)
    else if (found.frame[0] < edge - 2) faults.push(`the chat’s ${called} starts at ${found.frame[0] - left}, left of its column at ${edge - left}`)
  }
  const others = lines.filter(line => line.words.some(word => WORK.test(word)) && line.frame[0] + line.frame[2] > edge + 2)
  if (others.length) faults.push(`the chat’s column, from ${edge - left}, has more than the chat: ${others.slice(0, 4).map(line => line.words.find(word => WORK.test(word))).join(', ')}`)
  if (named('strip-ask')) faults.push('there is a strip beside the chat’s column')
  return faults
}

/// ⇧⌘J hides the column, which leaves the strip under the list, and ⇧⌘J brings it back. The choice is kept from one launch
/// to the next, so this ends with the column as it was, where the app lets it.
export async function columnToggles({ ask, pid, until, seconds }) {
  const press = () => ask('key', pid, J, 'shift', 'command')
  const now = () => onShow(ask('read', pid)).named
  press()
  const hidden = await until(seconds, () => { const named = now(); return !named('hide-beside') && !named('pane-box') })
  if (!hidden) return ['⇧⌘J did not hide the chat’s column']
  const faults = await until(seconds, () => now()('strip-ask')) ? [] : ['⇧⌘J hid the chat’s column, and there is no strip under the list']
  press()
  if (!await until(seconds, () => !columnFaults(ask('read', pid)).length)) faults.push(`⇧⌘J did not bring the chat’s column back: ${columnFaults(ask('read', pid)).join('; ')}`)
  return faults
}
