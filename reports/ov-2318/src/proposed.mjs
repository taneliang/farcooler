/// The proposal (ov-2318), drawn: no component of the app is here. ?on=mac|pad|duo &at=needs|board|landings|ticket|chat &dark &state=hover|several|sorted|closed
import { boardRead, landingsRead, needsList, TICKETS, WORKSPACES } from './sample.mjs'

const ask = new URLSearchParams(location.search), on = ask.get('on') ?? 'mac', at = ask.get('at') ?? 'board', state = ask.get('state')
const now = Date.now(), W = innerWidth, mac = on === 'mac', duo = on === 'duo', large = mac && W >= 1440
const sprite = await (await fetch('/sprite.svg')).text()
const body = document.body
body.className = `${on} ${ask.has('dark') ? 'dark' : ''}`
body.insertAdjacentHTML('beforeend', `<div hidden>${sprite}</div>`)

const esc = text => String(text).replace(/[&<]/g, c => c === '&' ? '&amp;' : '&lt;').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`
const act = (words, { of, cls = '', label } = {}) => `<div role="button" class="btn ${cls}" aria-label="${label ?? words}">${of ? icon(of) : ''}${words ? `<span>${words}</span>` : ''}</div>`
const age = ms => { const m = Math.floor((now - ms) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h` }
const dot = (kind, far) => `<span class="dot ${kind}">${far ? `<i style="height:${far * 100}%"></i>` : ''}</span>`
const cell = (words, cls = '') => `<span class="n ${cls}">${words}</span>`

const facts = new Map(TICKETS.map(([n, title, status, , now = '', agent = '', branch = '']) => [`ov-${n}`, { title, status, now, agent, branch }]))
const needs = needsList(now).items, board = boardRead(now).summaries, landings = landingsRead(now)
const far = words => { const m = /step (\d) of (\d)/.exec(words); return m ? m[1] / m[2] : 0 }

/// The one rule: the wider the list, the more columns. `cols` are added in this order as room comes.
const table = (cols, width) => {
  const least = { key: mac ? 54 : 74, title: mac ? 210 : 250, now: mac ? 240 : 290, agent: mac ? 110 : 130, note: 260, when: mac ? 34 : 44 }
  let room = width - 2 * (mac ? 12 : 16) - 8 - 20
  const shown = new Set()
  for (const col of ['title', 'when', 'key', ...cols.filter(c => !['title', 'when', 'key'].includes(c.id)).map(c => c.id)]) { const want = (least[col] ?? cols.find(c => c.id === col).width) + 12; if (room < want) break; room -= want; shown.add(col) }
  const these = cols.filter(c => shown.has(c.id))
  return { these, css: ['12px', ...these.map(c => c.id === 'title' ? 'minmax(0,1.5fr)' : c.id === 'now' || c.id === 'note' ? 'minmax(0,1fr)' : `${least[c.id] ?? c.width}px`)].join(' ') }
}
/// Opening a row moves no row: the names of the columns stay over the list, and a row is as high beside a ticket as in the table.
/// `plain` is the chat's own list of questions, which never was a table.
const list = ({ cols, groups, width, chosen = () => false, hovered, foot = '', beside, plain, sorted }) => {
  const two = beside && !mac
  const { these, css } = two ? { these: cols.filter(c => c.id === 'title' || c.id === 'when'), css: `12px minmax(0,1fr) 44px` } : table(cols, width)
  const head = plain ? '' : `<div class="head"><span></span>${these.map(c => `<span role="button" class="n ${c.end ? 'end' : ''} ${sorted === c.id ? 'by' : ''}">${c.name}${sorted === c.id ? ' ↓' : ''}</span>`).join('')}</div>`
  const row = item => `<div role="row" data-id="${item.id}" class="row ${chosen(item) ? 'on' : ''} ${hovered === item.key ? 'hover' : ''}">${dot(item.glyph, item.far)}${two
    ? duo ? `<span class="wrap">${esc(item.title)}</span><span class="end muted num" style="font-size:var(--meta)">${item.when}</span>`
      : `<span style="min-width:0"><span class="n" style="display:block">${esc(item.title)}</span><span class="n sub muted">${[item.key, item.now || item.note].filter(Boolean).map(esc).join(' · ')}</span></span><span class="end muted num" style="font-size:var(--meta)">${item.when}</span>`
    : these.map(c => c.id === 'key' ? cell(item.key, 'key s') : c.id === 'title' ? cell(esc(item.title)) : c.id === 'when' && item.acts && hovered === item.key ? `<span class="end" style="white-space:nowrap">${item.acts}</span>` : cell(item.html?.[c.id] ?? esc(item[c.id] ?? ''), `muted s ${c.end ? 'end num' : ''}`)).join('')}</div>`
  return `<div class="list ${two ? 'two' : ''}" style="--cols:${css}">${head}${groups.map(([name, rows]) => `${name ? `<div class="group"><span>${name}</span><span class="num">${rows.length}</span></div>` : ''}${rows.map(row).join('')}`).join('')}</div>${foot}`
}
const COLS = {
  board: [{ id: 'key', name: 'Ticket' }, { id: 'title', name: 'Title' }, { id: 'now', name: 'Now' }, { id: 'agent', name: 'Agent' }, { id: 'when', name: 'Since', end: true }],
  needs: [{ id: 'key', name: 'Ticket' }, { id: 'title', name: 'Question' }, { id: 'about', name: 'About', width: mac ? 250 : 300 }, { id: 'agent', name: 'Asked by' }, { id: 'when', name: 'Since', end: true }],
  landings: [{ id: 'key', name: 'Ticket' }, { id: 'title', name: 'Title' }, { id: 'note', name: 'State' }, { id: 'rounds', name: 'Reviews', width: 64 }, { id: 'sha', name: 'Commit', width: 76 }, { id: 'when', name: 'When', end: true }],
}
const boardRows = () => {
  const rows = board.map(t => { const f = facts.get(t.key) ?? {}; return { ...t, now: f.now, agent: f.agent, when: age(t.since), far: far(f.now ?? ''), glyph: t.status === 'done' ? 'done' : t.status === 'needs_decision' || t.status === 'in_review' ? 'wait' : /^Failed/.test(f.now ?? '') ? 'fail' : '' } })
  const of = (...all) => rows.filter(t => all.includes(t.status))
  return [['Needs you', of('needs_decision', 'in_review')], ['In progress', of('in_progress')], ['Up next', of('todo')], ['Landed today', of('done')]]
}
const needRows = () => {
  const rows = needs.map(n => ({ id: n.id, key: n.task.key, title: n.id.startsWith('n-bulk') ? `Draft: ${n.task.title}` : n.kind === 'review' ? duo ? `Ready for review: ${n.task.title}` : 'Ready for review, +212 −40' : n.question.split('\n')[0], about: n.id.startsWith('n-bulk') ? 'From the plan' : n.task.title, agent: n.kind === 'ask' ? 'Claude · Opus' : n.kind === 'review' ? 'Codex · GPT-5' : 'Orchestrator', when: age(n.since), glyph: 'wait', yours: n.concern.yours, now: n.id.startsWith('n-bulk') ? 'From the plan' : n.task.title,
    acts: n.id.startsWith('n-bulk') ? act('Approve', { cls: 'small' }) : '' }))
  return [['Yours', rows.filter(r => r.yours)], ['Everyone else', rows.filter(r => !r.yours)]]
}
const landingRows = () => {
  const mark = { done: 'done', active: '', unstarted: '' }, names = { base: 'Base', fold: 'Rebase', gate: 'Tests', push: 'Merge', ci: 'CI' }
  const rows = landings.landings.map(l => ({ id: l.id, key: l.commits[0].key, title: l.summary ?? l.commits[0].title, when: l.phase === 'landed' ? l.clock : age(l.since ?? l.state_since), day: l.day, phase: l.phase,
    note: l.phase === 'landed' ? l.commits.length > 1 ? `On main, ${l.commits.length} tickets` : 'On main' : l.reason ?? (l.phase === 'ready_to_land' ? 'Waits for your review' : l.phase === 'gating_locally' ? 'In the gate, tests' : 'Waits for ov-1955'),
    html: l.steps && !duo && { note: `<span class="steps">${l.steps.map(s => `<span>${dot(mark[s.progress], s.progress === 'active' ? .5 : 0)}${names[s.id]}</span>`).join('')}</span>` },
    rounds: l.commits[0].review_rounds ? `${l.commits[0].review_rounds}` : '', sha: l.phase === 'landed' ? l.commits[0].sha.slice(0, 8) : '', glyph: l.phase === 'landed' ? 'done' : l.phase === 'stalled' ? 'fail' : l.phase === 'ready_to_land' ? 'wait' : '', far: l.steps ? .5 : 0 }))
  const landed = rows.filter(r => r.phase === 'landed')
  return [['In the gate', rows.filter(r => r.phase === 'gating_locally')], ['Waiting to land', rows.filter(r => /ready|waiting/.test(r.phase))], ['Failed', rows.filter(r => r.phase === 'stalled')], ['Today', landed.filter(r => r.day === landings.today)], ['Earlier', landed.filter(r => r.day !== landings.today)]].filter(([, all]) => all.length)
}

/// The sidebar: the workspace on show with what its orchestrator does, its four lists, then the other workspaces.
const place = at === 'ticket' || (at === 'chat' && large) ? 'board' : at
const side = () => {
  const space = s => `<div role="button" class="space"><div class="grow"><b class="n">${s.name}</b><small class="n">${s.line}</small></div>${s.needs && !s.current ? `<span class="count hot num">${s.needs}</span>` : ''}</div>`
  const nav = (id, of, name, count) => `<div role="tab" class="nav ${place === id ? 'on' : ''}">${icon(of)}<span class="grow">${name}</span>${count ? `<span class="count num">${count}</span>` : ''}</div>`
  return `<div class="side"><div class="lights">${mac ? '<i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i>' : ''}<span class="grow"></span>${act('', { of: 'panel-left', label: 'Hide the sidebar' })}</div>
    ${space(WORKSPACES[0])}${nav('chat', 'message-square', 'Chat')}${nav('needs', 'inbox', 'Needs you', 28)}${nav('board', 'kanban', 'Board', 14)}${nav('landings', 'git-merge', 'Landings', 4)}${nav('home', 'house', 'Home')}
    <div class="sep">Other workspaces</div>${WORKSPACES.slice(1).map(space).join('')}</div>`
}
const bar = (title, sub, more = '') => `<div class="bar"><div class="grow"><h1 class="n">${title}</h1><p class="n">${sub}</p></div>${more}</div>`
const seg = (...names) => `<div class="seg">${names.map((n, i) => `<div role="tab" class="${i ? '' : 'on'}">${n}</div>`).join('')}</div>`
const search = wide => act(wide ? 'Search' : '', { of: 'search', cls: wide ? 'find' : '', label: 'Search' })
const chatButton = large || duo ? '' : act(mac ? 'Chat' : '', { of: 'message-square', label: 'Chat' })
const strip = duo ? `<div class="strip">${act('Nothing new since the last landing. The backlog has twenty tickets.', { of: 'message-square' }).replace('<span>', '<span class="n s">')}${act('Ask')}</div>` : ''

/// A ticket's page, with the stand-in's own thread (fixture-ticket.ts).
const PROSE = 'The tab is kept in **component state**, so a reload starts at the first one. The address already names the workspace; `?tab=` can name this too.'
const thread = () => [...Array.from({ length: 24 }, (_, i) => i % 4 ? ['file-text', 'Read', `src/client/board/part-${i}.ts`, 37 - i] : PROSE), ['pencil', 'Edited', 'board.ts, route.ts', 9], ['fail', 'Ran', 'npm test -- board', 6, '✓ 41 passed  ✗ 1 failed\n  board › a link to a tab wins over the kept one'], "One test fails: a link to a tab loses to the kept one. I'll read the address first."]
  .map(l => typeof l === 'string' ? `<div class="say">${esc(l)}</div>` : `<div role="row" class="line">${l[0] === 'fail' ? dot('fail') : `<span class="muted" style="display:flex">${icon(l[0])}</span>`}<span class="muted">${l[1]}</span><code class="n grow">${l[2]}</code><span class="muted num" style="font-size:var(--meta)">${l[3]}m</span></div>${l[4] ? `<div class="out">${l[4]}</div>` : ''}`).join('')
const key = n => mac ? ` <kbd>${n}</kbd>` : ''
const question = `<div class="ask"><h2>${esc('Allow `cargo test -p farcooler-client`?')}</h2><div>The builder wants to run the client crate's tests. <span class="muted">The command reads and writes only its own target directory.</span></div>
  <div class="acts">${act(`Allow${key(1)}`, { cls: 'first' })}${act(`Deny${key(2)}`)}${act(`Reply${key('R')}`)}<span class="grow"></span><span class="muted num" style="font-size:var(--meta)">7m</span></div></div>`
const ticket = flex => `<div class="col" style="${flex}">${bar('Board: keep the tab across a reload', 'ov-1951 · Claude · Opus · ov-1951-keep-tab · started 38m ago', `${act('Stop', { of: 'square' })}${act('', { of: 'ellipsis', label: 'More' })}${chatButton}`)}
  <div class="page"><div style="display:flex;align-items:center;gap:12px;flex:none">${seg('Activity', 'Terminal', 'Brief', 'Changes 2')}<span class="grow"></span>${duo ? '' : '<span class="muted s n">Step 3 of 4, asks to run a command</span>'}</div>${question}
  <div class="thread">${thread()}<div class="muted s" style="padding:6px 0">Editing route.ts…</div></div><div class="box">${act('', { of: 'plus', label: 'Attach' })}${act("Message ov-1951's agent", { cls: 'grow' })}</div></div></div>`

/// The chat. Its questions fold into one card in a column, and stand beside it where it has the window.
const SAID = [['What landed overnight?', 'Two landings overnight, both green.\n**ov-1930** keeps the message box to one line until you type.\n**ov-1927** wraps long lines in Changes.\nThe push notifications ticket failed: it conflicts with main.'], ['What is waiting on me?', 'The Passkey ticket waits on your review. Its gate is green, and four files change.'], ['Start the next two tickets.', 'Started **ov-1959** and **ov-1960**. Each has a worktree of its own, and I will say when either asks for something.'], ['Anything else?', 'Nothing new since the last landing. The backlog has twenty tickets, and the next four in To Do are small.']]
const asks = needRows().flatMap(([, rows]) => rows)
const fold = `<div class="fold"><div class="line" style="font-weight:600"><span class="grow">28 things need you</span>${act('Open Needs you', { cls: 'small' })}</div>${asks.slice(0, 3).map(r => `<div role="row" class="line">${dot('wait')}<span class="key s">${r.key}</span><span class="n grow">${esc(r.title)}</span><span class="muted num" style="font-size:var(--meta)">${r.when}</span></div>`).join('')}<div role="row" class="line muted"><span style="width:10px"></span>24 drafts to approve, and 1 more</div></div>`
const chat = ({ flex, alone, typed }) => `<div class="col" ${alone ? '' : 'data-chat-column'} style="${flex}">${bar(alone ? 'farcooler' : 'Chat', alone ? 'Chat · Building 7 tickets, one in the gate' : 'farcooler', `${duo && alone ? act('28', { of: 'inbox', label: 'Needs you, 28' }) : ''}${act('', { of: 'ellipsis', label: 'More' })}${alone && !duo ? search(true) : ''}${!alone ? act('', { of: 'panel-right', label: 'Hide the chat' }) : ''}`)}
  <div class="chat" style="max-width:${alone ? 720 : 9999}px"><div class="thread">${SAID.map(([you, said]) => `<div class="you">${you}</div>${said.split('\n').map(l => `<div class="say">${esc(l)}</div>`).join('')}`).join('')}${alone && !duo ? '' : fold}</div>
  <div class="box">${act('', { of: 'plus', label: 'Attach' })}${act(typed ? 'Start the two that are ready.' : 'Message the orchestrator', { cls: `grow ${typed || alone ? 'focus' : ''}` })}</div></div></div>`

const sideW = duo ? 0 : mac ? 220 : 264, chatW = large ? 380 : 0, barsW = duo ? 84 : 0
const room = W - sideW - chatW - barsW, narrow = mac ? large ? 440 : 400 : duo ? 320 : 400
const rest = 'flex:1'
const views = {
  board: () => {
    const sorted = state === 'sorted' ? 'agent' : null
    const all = boardRows(), groups = sorted ? [['', all.flatMap(([, rows]) => rows).sort((a, b) => (b.agent ?? '').localeCompare(a.agent ?? ''))]] : all
    return `<div class="col" style="${rest}">${bar('Board', '4 need you · 10 in progress · 12 up next', `${seg('Active', 'Backlog', 'Done')}${duo ? '' : chatButton}${search(!duo)}`)}${list({ cols: COLS.board, groups, width: room, sorted, hovered: state === 'hover' ? 'ov-1959' : undefined })}${strip}</div>`
  },
  ticket: () => `<div class="col" style="width:${narrow}px;flex:none">${bar('Board', duo ? '4 need you' : '4 need you · 10 in progress', duo ? search() : seg('Active', 'Backlog', 'Done'))}${list({ cols: COLS.board, groups: boardRows(), width: narrow, beside: true, chosen: t => t.key === 'ov-1951' })}${strip}</div>${ticket(rest)}`,
  needs: () => state === 'several' || state === 'closed'
    ? state === 'closed' ? `<div class="col" style="${rest}">${bar('Needs you', '3 yours · 25 for everyone', `${chatButton}${search(true)}`)}${list({ cols: COLS.needs, groups: needRows(), width: room, hovered: 'ov-1897' })}</div>`
      : `<div class="col" style="width:${narrow}px;flex:none">${bar('Needs you', '24 selected')}${list({ cols: COLS.needs, groups: needRows(), width: narrow, beside: true, chosen: r => r.id.startsWith('n-bulk') })}</div><div class="col" style="${rest}">${bar('24 drafts', 'ov-1877 to ov-1900', chatButton)}<div class="page"><div class="many"><h2>24 drafts from the plan</h2><p class="muted">Each is approved by itself, and goes to To Do. One that the runner doesn't take stays in the list and says why.</p><div class="acts">${act('Approve 24', { cls: 'first' })}</div></div></div></div>`
    : `<div class="col" style="width:${narrow}px;flex:none">${bar('Needs you', '3 yours · 25 for everyone', duo ? '' : search())}${list({ cols: COLS.needs, groups: needRows(), width: narrow, beside: true, chosen: r => r.id === 'n-permission' })}${strip}</div>${ticket(rest)}`,
  landings: () => `<div class="col" style="${rest}">${bar('Landings', '1 in the gate · 2 waiting · 1 failed', `${chatButton}${search(!duo)}`)}${list({ cols: COLS.landings, groups: landingRows(), width: room })}${strip}</div>`,
  chat: () => large ? views.ticket() : `${chat({ flex: rest, alone: true })}${duo ? '' : `<div class="col" style="width:${mac ? 340 : 380}px;flex:none">${bar('Waiting on you', '28 in this chat', act('Open Needs you'))}${list({ cols: COLS.needs, groups: needRows(), width: mac ? 340 : 380, beside: true, plain: true })}</div>`}`,
}
const bars = duo ? `<div class="bars">${[['needs', 'inbox', 'Needs you'], ['board', 'kanban', 'Board'], ['landings', 'git-merge', 'Landings'], ['home', 'house', 'Home']].map(([id, of, name]) => `<div role="tab" class="${place === id ? 'on' : ''}">${icon(of)}<span>${name}</span>${id === 'needs' ? '<em>28</em>' : ''}</div>`).join('')}</div>` : ''
body.insertAdjacentHTML('beforeend', `${duo ? '' : side()}${views[at]()}${large ? chat({ flex: `width:${chatW}px;flex:none`, typed: at === 'chat' }) : ''}${at === 'chat' && duo ? '<div style="width:84px"></div>' : bars}`)
if (state === 'hover') {
  const box = document.querySelector('.row.hover').getBoundingClientRect()
  body.insertAdjacentHTML('beforeend', `<div class="tip" style="left:${box.left + 330}px;top:${box.bottom + 4}px"><b>Thread: page older rows by 100</b><br>ov-1959-paging<br>Builder · step 2 of 4, writing tests, for 12m<br>Claude · Opus, started 1h ago</div>`)
}
document.title = 'ready'
