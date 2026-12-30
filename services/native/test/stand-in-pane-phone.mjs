// A stand-in for `adb` and the phone behind it, for pane-walk.test.mjs
// (ov-2066): it answers what scripts/pane-device-shots.sh asks of adb, and
// posts to the local test setup what the app would as its chat opens, reads its
// thread, sends and turns. A screenshot is the screen as JSON: what is drawn, and
// which dialog covers it. It shows what the walk does, and nothing about the app.
//
//   PHONE_STATE  a file it keeps between calls; `asked` in it is every call
//   PHONE_IS     JSON, this phone:
//     size     [width, height] in dp, upright
//     hung     processes with an "isn't responding" dialog up from the start
//     later    one whose dialog comes with the chat's first tap, unless the
//              setting is on: Android then stops the process instead
//     stuck    the dialogs' Wait does nothing
//     deaf     the app never shows its chat
//     away     the app never reaches the runner
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const asked = process.argv.slice(2).join(' ')
const file = process.env.PHONE_STATE
const phone = JSON.parse(process.env.PHONE_IS)
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
  : { asked: [], dialogs: phone.hung ?? [], hidden: false, turned: false, connected: false, open: true, read: false, keyboard: false, text: '', dump: '' }
state.asked.push(asked)

const note = (what, detail) => fetch(`http://127.0.0.1:${process.env.LOCAL_PORT}/note`, { method: 'POST', body: JSON.stringify({ what, ...detail }) })
const size = () => state.turned ? [...phone.size].reverse() : phone.size
const drawn = () => state.connected && !phone.deaf && state.open
const columns = () => note('runner: columns', { width: size()[0], height: size()[1], list: size()[0] >= 744 && size()[1] >= 480 ? 320 : null })
const thread = async () => { if (drawn() && !state.read) { state.read = true; await note('runner: thread', { rows: 3 }) } }

/// What is on screen to tap: id to box. A dialog is the active window, so uiautomator sees nothing under it.
const boxes = () => state.dialogs.length ? { 'android:id/aerr_close': [10, 10, 90, 30], 'android:id/aerr_wait': [10, 40, 90, 60] }
  : drawn() ? { 'pane-box': [10, 200, 300, 240], 'pane-send': [310, 200, 350, 240], 'to-work': [300, 10, 390, 50] } : state.connected && !phone.deaf ? { 'strip-chat': [10, 700, 300, 750] } : {}

async function tapped(id) {
  if (id === 'android:id/aerr_wait' && !phone.stuck) state.dialogs.shift()
  if (id === 'pane-box') {
    state.keyboard = true
    if (phone.later && !state.hidden) state.dialogs.push(phone.later)
  }
  if (id === 'to-work') state.open = false
  if (id === 'strip-chat') state.open = true
  if (id === 'pane-send' && state.text) { state.text = ''; await note('runner: sent', { ok: false, why: 'refused' }) }
}

const link = /am start .*-d '([^']+)'/.exec(asked)?.[1]
const tap = /input tap (\d+) (\d+)$/.exec(asked)?.slice(1).map(Number)
const rotation = /user_rotation (\d)$/.exec(asked)?.[1]
if (link?.includes('://runner?at=')) {
  await columns()
  if (!phone.away) { state.connected = true; await note('runner: dial', { ok: true }); await thread() }
} else if (asked.endsWith('hide_error_dialogs 1')) state.hidden = true
else if (rotation !== undefined) {
  const was = state.turned
  state.turned = rotation === '1'
  if (state.connected && was !== state.turned) await columns()
} else if (asked.includes('dumpsys window windows')) {
  console.log(['StatusBar', ...state.dialogs.map(who => `Application Not Responding: ${who}`)].map((name, n) => `  Window #${n} Window{7f3a u0 ${name}}:`).join('\r\n'))
} else if (asked.includes('dumpsys input_method')) console.log(`  mInputShown=${state.keyboard}`)
else if (asked.includes('uiautomator dump')) {
  state.dump = `<hierarchy>${Object.entries(boxes()).map(([id, [a, b, c, d]]) => `<node resource-id="${id}" bounds="[${a},${b}][${c},${d}]" />`).join('')}</hierarchy>`
} else if (asked.includes('cat /sdcard/fc-ui.xml')) process.stdout.write(state.dump)
else if (tap) {
  const hit = Object.entries(boxes()).find(([, [a, b, c, d]]) => tap[0] >= a && tap[0] <= c && tap[1] >= b && tap[1] <= d)
  if (hit) await tapped(hit[0])
} else if (asked.includes('input text ')) { if (!state.dialogs.length && state.keyboard) state.text = asked.split('input text ')[1] }
else if (asked.endsWith('KEYCODE_BACK')) { if (state.keyboard) state.keyboard = false; else state.open = false }
else if (asked.includes('screencap')) process.stdout.write(JSON.stringify({ size: size(), pane: drawn(), covered: state.dialogs[0] ?? null }))
writeFileSync(file, JSON.stringify(state))
