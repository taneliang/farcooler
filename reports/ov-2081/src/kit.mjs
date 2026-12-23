// What the three directions share: the board's words (read Dec 23, 2026), the icons and the devices.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const NPM = process.env.MOCK_NPM // a folder with the unpacked npm packages README.md lists
export const files = {
  inter: join(NPM, '_fontsource-variable_inter/package/files/inter-latin-opsz-normal.woff2'),
  roboto: join(NPM, '_fontsource-variable_roboto/package/files/roboto-latin-wght-normal.woff2'),
  figtree: join(NPM, 'figtree/package/files/figtree-latin-wght-normal.woff2'),
  plex: join(NPM, 'plex/package/files/ibm-plex-sans-latin-wght-normal.woff2'),
  plexmono: join(NPM, 'plexmono/package/files/ibm-plex-mono-latin-400-normal.woff2'),
}
export const bear = `data:image/png;base64,${readFileSync(new URL('../../../services/web/src/client/icons/app-icon-192.png', import.meta.url)).toString('base64')}`

// name: [Lucide, Material Symbols Rounded]
const NAMES = {
  home: ['house', 'home-fill'], inbox: ['inbox', 'inbox-fill'], board: ['square-kanban', 'view_kanban-fill'], chat: ['message-circle', 'chat_bubble-fill'],
  up: ['arrow-up', 'arrow_upward'], check: ['check', 'check'], plan: ['route', 'route'], landing: ['git-merge', 'merge'], server: ['server', 'dns'],
  user: ['circle-user-round', 'account_circle'], next: ['chevron-right', 'chevron_right'], back: ['chevron-left', 'arrow_back'], more: ['ellipsis', 'more_horiz'],
  search: ['search', 'search'], hammer: ['hammer', 'construction'], eye: ['eye', 'visibility'], clip: ['paperclip', 'attach_file'], stop: ['octagon-alert', 'error-fill'],
  ask: ['circle-help', 'help-fill'], side: ['panel-right', 'right_panel_open'], term: ['square-terminal', 'terminal'], wide: ['maximize-2', 'open_in_full'],
}
const cache = new Map()
export function icon(name, set = 'lucide', size = 24, stroke = 2) {
  const key = `${name} ${set}`
  if (!cache.has(key)) {
    const file = set === 'lucide' ? join(NPM, `lucide/package/icons/${NAMES[name][0]}.svg`) : join(NPM, `_material-symbols_svg-400/package/rounded/${NAMES[name][1]}.svg`)
    cache.set(key, readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<svg[^>]*>/, tag => tag.replace(/\s(width|height|class|stroke-width)="[^"]*"/g, '')).trim())
  }
  return cache.get(key).replace('<svg', `<svg class="i" aria-hidden="true" width="${size}" height="${size}" ${set === 'lucide' ? `stroke-width="${stroke}"` : 'fill="currentColor"'}`)
}

export const T = {
  2081: 'Design: a modern look on every platform, three directions to choose from', 2039: "Glacier: the Board's Needs you group matches the count",
  2072: 'Native: the ticket page is one React Native screen, on the web too', 2073: 'Native: Landings is one React Native screen, on the web too',
  2054: "Engine: a ticket's reviewers all report before it goes back", 2058: 'Less code: archive reports older than 30 days to a tag',
  2075: 'Native: the iPhone app gets push notifications for what needs you', 2080: 'Workflow: approve batched-push', 2055: 'Review (product): next',
  2050: 'Native security: Update staleness and the stand-in server', 2036: 'Sign-in: one passkey prompt fewer after They Match', 2037: "Devices: approving a new browser from one that's in",
  2048: "Native security: The session key's rules", 2070: 'Engine: the red-main fix gets the next slot, ahead of reviews and rebases', 2071: 'Native: the Board is one React Native screen, on the web too',
  2034: 'Glacier: talk to the orchestrator from any device', 2046: 'Native security: DOM pages are locked down', 2043: 'Native CI: the Android app runs its device checks on an emulator',
  2032: "Glacier: review a ticket's change from the ticket", 2035: 'Glacier: land on the Board after adding or switching a runner', 2052: 'Engine: runs stopped by a usage limit carry on by themselves when it lifts',
  2049: 'Native security: A release profile for real builds', 2056: 'Less code: delete the Workflow Runs tool',
}
// An agent's name in a narrow list.
export const SHORT = { 2081: 'Modern look', 2072: 'Ticket page', 2073: 'Landings', 2039: 'Needs you count', 2054: 'Reviewers report', 2058: 'Archive reports' }
export const row = (n, state, age) => ({ n, key: `ov-${n}`, title: T[n], state, age })
export const asks = [row(2075, 'ask', '6m'), row(2080, 'ask', '1h')]
export const working = [row(2081, 'build', '8m'), row(2072, 'review', '6m'), row(2073, 'review', '8m'), row(2039, 'build', '32m'), row(2054, 'review', '12m'), row(2058, 'review', '6m')]
export const upNext = [row(2055, 'todo', '16h')]
export const landed = [row(2050, 'done', '36m'), row(2036, 'done', '42m'), row(2037, 'done', '2h'), row(2048, 'done', '3h'), row(2070, 'done', '4h'), row(2071, 'done', '5h')]
export const STATE = { ask: 'Needs you', build: 'Building', review: 'In review', todo: 'Up next', done: 'Landed', stop: 'Stopped' }

export const q1 = {
  title: 'Waiting for a re-scope', key: 'ov-2075', about: T[2075], age: '6m',
  body: 'Reviews requested changes 3 times, so it is not sent back or retried again.',
  items: ['Wording: a dropped connection reads “lost Trying again in 1 s.”', 'Spacing: the new Connect button is 52 px high with a 14 px radius, which is no token.'],
  answers: ['Re-scope', 'Split', 'Decline'],
}
export const q2 = { title: 'Publish this workflow?', key: 'ov-2080', about: T[2080], age: '1h', body: '1 check must pass, tickets push to the branch, you approve tickets routed to ask.', answers: ['Approve', 'Decline'] }
export const stopped = [[2034, '22h'], [2046, '19h'], [2043, '19h'], [2032, '18h'], [2035, '17h'], [2052, '16h'], [2049, '15h'], [2056, '11h']].map(([n, age]) => ({ key: `ov-${n}`, about: T[n], age }))

export const ticket = {
  key: 'ov-2072', title: T[2072], stages: [['Build', 'done'], ['Checks', 'done'], ['Review', 'now'], ['Land', 'next']], diff: ['72 files', '+3,171', '−1,043'],
  intent: 'On a phone, a ticket is where the owner reads what happened, answers and approves.',
  finding: "The web's page matches its before at 390, 768, 1024 and 1280, light and dark: nothing to fix there. Four things in the app's page:",
  points: ['Changes starts 24 px in; the title starts at 16.', "The Terminal bar's words start 8 px right of the title.", 'Rename and Close Terminal have no Cancel.', "The state line's words are not on one baseline."],
}
export const talk = {
  ask0: 'What are the agents on?', say0: 'Two are building: these mockups, and the Board’s Needs you count. Four tickets are in review.',
  ask1: 'What landed today?', say1: 'Six tickets. The newest two are the update’s age on This device and one passkey prompt fewer at sign-in.',
  ask2: 'Anything waiting on me?', say2: 'Two things. The push notifications ticket has been through review three times and needs a re-scope. The light design review is ready to publish.',
  doing: 'Watching 6 agents', placeholder: 'Message the orchestrator',
}

export const DEVICES = {
  iphone: { w: 402, h: 874, top: 62, foot: 34, name: 'iPhone' }, android: { w: 412, h: 915, top: 40, foot: 24, name: 'Android phone' },
  ipad: { w: 1180, h: 820, top: 28, foot: 20, name: 'iPad' }, atab: { w: 800, h: 1280, top: 32, foot: 20, name: 'Android tablet' }, web: { w: 1280, h: 800, top: 0, foot: 0, name: 'Web, 1280 px' },
}
const bat = `<svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="currentColor"/><path d="M25 4.5v4c.8-.3 1.300-1.100 1.300-2s-.5-1.700-1.300-2" fill="currentColor" opacity=".5"/></svg>`
const wifi = `<svg width="17" height="12" viewBox="0 0 17 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1.500 4.200a10 10 0 0 1 14 0M4.200 7a6 6 0 0 1 8.600 0"/><circle cx="8.500" cy="10" r=".7" fill="currentColor"/></svg>`
const bars = `<svg width="18" height="12" viewBox="0 0 18 12" fill="currentColor"><rect y="8" width="3" height="4" rx="1"/><rect x="5" y="5.500" width="3" height="6.500" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" width="3" height="12" rx="1"/></svg>`
export function chrome(p) {
  if (p === 'iphone') return `<div class="os" style="height:62px;padding:22px 32px 0 52px;font-size:17px;font-weight:600"><b>9:41</b><i class="island"></i><span>${bars}${wifi}${bat}</span></div><i class="homebar"></i>`
  if (p === 'android') return `<div class="os" style="height:40px;padding:12px 22px 0;font-size:14px;font-weight:500"><b>9:41</b><i class="hole"></i><span>${wifi}${bars}${bat}</span></div><i class="homebar thin"></i>`
  if (p === 'ipad') return `<div class="os" style="height:28px;padding:7px 18px 0;font-size:13px;font-weight:600"><b>9:41&ensp;Wed Dec 23</b><span>${wifi}${bat}</span></div><i class="homebar"></i>`
  if (p === 'atab') return `<div class="os" style="height:32px;padding:9px 20px 0;font-size:13px;font-weight:500"><b>9:41&ensp;Wed, Dec 23</b><span>${wifi}${bat}</span></div><i class="homebar thin"></i>`
  return ''
}
export const base = `
*{box-sizing:border-box;margin:0;padding:0}html,body{background:transparent}
body{-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.screen{position:relative;overflow:hidden;background:var(--ground);color:var(--text)}
.os{position:absolute;inset:0 0 auto;z-index:20;display:flex;justify-content:space-between;align-items:flex-start;color:var(--os,var(--text))}
.os b{font-weight:inherit}.os span{display:flex;gap:6px;align-items:center;padding-top:3px}
.island{position:absolute;left:50%;top:14px;width:124px;height:36px;margin-left:-62px;border-radius:20px;background:#000}
.hole{position:absolute;left:50%;top:11px;width:19px;height:19px;margin-left:-9px;border-radius:50%;background:#000}
.homebar{position:absolute;z-index:30;left:50%;bottom:8px;width:140px;height:5px;margin-left:-70px;border-radius:3px;background:var(--bar,var(--text))}
.homebar.thin{width:108px;height:4px;margin-left:-54px;opacity:.75}
.i{display:block;flex:none}.row{display:flex;align-items:center}.grow{flex:1;min-width:0}
.cut{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.two{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.num{font-variant-numeric:tabular-nums}ul{list-style:none}`
