// The mock screens of ov-1910: Glacier's own tokens (services/web/src/client/tokens.css) and
// lucide's icons, drawn as static HTML so each option can be shown at any width and posture.
// A layout is data (see layouts.mjs); this file turns it into a page.
import { readFileSync } from 'node:fs'

const web = '../../../services/web/'
const tokens = readFileSync(new URL(`${web}src/client/tokens.css`, import.meta.url), 'utf8')
const icon = (name, size = 18) => readFileSync(new URL(`${web}node_modules/lucide-static/icons/${name}.svg`, import.meta.url), 'utf8')
  .replace(/<!--.*?-->/gs, '').replace(/width="24"/, `width="${size}"`).replace(/height="24"/, `height="${size}"`).replace(/class="[^"]*"/, 'class="ic"')

const css = `
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{background:var(--bg-app);color:var(--text);font:13px/20px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden}
.ic{stroke:currentColor;flex:none}
.win{position:relative;display:flex;height:100%;width:100%}
.win.col{flex-direction:column}
.row{display:flex;min-height:0;min-width:0;flex:1}
.rail{flex:none;width:72px;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 0;color:var(--text-muted)}
.rail .it{width:44px;height:44px;display:grid;place-items:center;border-radius:8px;position:relative}
.rail .it.on{background:var(--bg-selected);color:var(--text)}
.rail .n{position:absolute;right:1px;top:5px;font-size:11px;color:var(--text-faint)}
.rail .sp{flex:1}
.panel{flex:1;min-width:0;min-height:0;display:flex;margin:8px 8px 8px 0;border-radius:16px;background:var(--bg-panel);box-shadow:var(--panel-edge);overflow:hidden;position:relative}
.panel.bare{margin:0;border-radius:0}
.c{min-width:0;min-height:0;display:flex;flex-direction:column;position:relative;overflow:hidden}
.c+.c{border-left:1px solid var(--border)}
.stack{display:flex;flex-direction:column;min-width:0;min-height:0;flex:1}
.stack>.c+.c,.stack>.c{border-left:0}.stack>.c+.c{border-top:1px solid var(--border)}
.head{flex:none;height:48px;display:flex;align-items:center;gap:8px;padding:0 16px;font-weight:600;font-size:15px;border-bottom:1px solid var(--border)}
.head .sub{font-weight:400;font-size:12px;color:var(--text-faint);margin-left:auto}
.head .ic{color:var(--text-muted)}
.body{flex:1;min-height:0;overflow:hidden;padding:8px}
.grp{padding:10px 8px 2px;font-size:12px;color:var(--text-faint)}
.li{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 10px;border-radius:8px;white-space:nowrap}
.li.sel{background:var(--bg-selected)}
.li .id{color:var(--text-muted);font-variant-numeric:tabular-nums;width:56px;flex:none}
.li .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.li .age{color:var(--text-faint);font-size:12px;flex:none}
.g{width:12px;height:12px;border-radius:50%;flex:none;border:2px solid var(--text-faint)}
.g.ask{border-color:var(--warn);background:var(--warn-soft)}.g.run{border-color:var(--accent)}.g.done{border:0;background:var(--ok)}
.narrow .li .id{display:none}
.card{margin:8px;padding:14px 16px;border-radius:12px;background:var(--bg-card)}
.card h3{margin:0 0 4px;font-size:15px;line-height:22px}.card .faint{color:var(--text-muted);font-size:12px;margin-bottom:8px}
.card p{margin:0 0 12px;color:var(--text)}
.btns{display:flex;flex-wrap:wrap;gap:8px}
.b{height:40px;padding:0 16px;display:inline-flex;align-items:center;border-radius:8px;background:var(--bg-raised);box-shadow:inset 0 0 0 1px var(--border-strong);font-weight:500}
.b.p{background:var(--accent);color:var(--on-accent);box-shadow:none}
.b.ghost{background:none;box-shadow:none;color:var(--text-muted)}
.tabs{flex:none;display:flex;gap:4px;padding:0 12px;border-bottom:1px solid var(--border)}
.tabs span{padding:12px 10px 10px;color:var(--text-muted);border-bottom:2px solid transparent}.tabs span.on{color:var(--text);border-color:var(--accent);font-weight:600}
.ev{display:flex;gap:10px;padding:6px 16px;color:var(--text-muted)}.ev b{color:var(--text);font-weight:500}
.msg{margin:8px 16px;max-width:92%}.msg.me{align-self:flex-end;background:var(--bg-card);padding:8px 12px;border-radius:12px;max-width:80%}
.q{margin:8px 16px;padding:12px 14px;border-radius:12px;background:var(--bg-card);box-shadow:inset 0 0 0 1px var(--border)}
.q .k{color:var(--text-muted);font-size:12px;margin-bottom:4px}
.comp{flex:none;margin:8px 12px 12px;min-height:44px;display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;border-radius:12px;background:var(--bg-card);box-shadow:inset 0 0 0 1px var(--border-strong);color:var(--text-faint)}
.comp .send{margin-left:auto;width:32px;height:32px;border-radius:50%;background:var(--accent);color:var(--on-accent);display:grid;place-items:center}
.term{background:#0F1215;color:#C9D1D9;font:12px/17px ui-monospace,SFMono-Regular,Menlo,monospace}
.term .th{flex:none;height:36px;display:flex;align-items:center;gap:8px;padding:0 12px;color:#9AA4AF;border-bottom:1px solid #252B31;font:13px system-ui,sans-serif}
.term pre{margin:0;padding:10px 12px;white-space:pre;overflow:hidden;flex:1}
.term .gr{color:#56C596}.term .am{color:#E0A23F}.term .dm{color:#7D8793}
.tabbar{flex:none;display:grid;grid-template-columns:repeat(4,1fr);padding:6px 8px 22px;border-top:1px solid var(--border);background:var(--bg-app);color:var(--text-muted)}
.tabbar span{display:flex;flex-direction:column;align-items:center;gap:2px;font-size:11px;position:relative}.tabbar .on{color:var(--text)}
.tabbar .n{position:absolute;right:calc(50% - 26px);top:0;font-size:11px}
.sheet{position:absolute;z-index:3;top:0;bottom:0;right:0;background:var(--bg-raised);box-shadow:var(--shadow-3);border-radius:16px 0 0 16px;border:0!important}
.scrim{position:absolute;inset:0;z-index:2;background:var(--scrim)}
.peek{position:absolute;right:0;top:0;bottom:0;z-index:2;display:flex;align-items:center;justify-content:center;background:linear-gradient(90deg,transparent,var(--bg-card) 40%);border-left:1px solid var(--border);color:var(--text-muted)}
.peek span{writing-mode:vertical-rl;font-size:12px;letter-spacing:.04em}
.dots{display:flex;gap:6px;justify-content:center;padding:6px}.dots i{width:6px;height:6px;border-radius:50%;background:var(--border-strong)}.dots i.on{background:var(--accent)}
.fold{position:absolute;z-index:9;pointer-events:none}
.fold.v{top:0;bottom:0;width:0;border-left:2px dashed var(--danger)}
.fold.h{left:0;right:0;height:0;border-top:2px dashed var(--danger)}
.fold em{position:absolute;font:600 11px system-ui;color:var(--danger-text);background:var(--bg-panel);padding:1px 5px;border-radius:4px;white-space:nowrap;font-style:normal;box-shadow:0 0 0 1px var(--danger)}
.fold.v em{top:6px;left:6px}.fold.h em{top:6px;right:6px}
.dim{opacity:.55}
.badge{font-size:11px;padding:0 6px;border-radius:999px;background:var(--warn-soft);color:var(--warn-text)}
`

const needsRows = [
  ['ask', 'ov-1747', 'Run the dead-hold test 50 times on studio?', '6m'],
  ['ask', 'ov-1742', 'Asks to run npm … install lucide-static', '14m'],
  ['ask', 'ov-1741', 'Ready for review: Glacier tokens and components', '52m'],
  ['ask', 'ov-1760', 'Approve a workflow change: add the budget check to the gate', '1h'],
  ['ask', 'studio', 'Claude sign-in expires in 2 days', '3h'],
]
const boardRows = [
  ['Needs you', [['ask', 'ov-1747', 'Tests: the dead-hold test stops flaking', '6m'], ['ask', 'ov-1742', 'Web: the Glacier shell, sidebar and keyboard map', '14m'], ['ask', 'ov-1741', 'Web: Glacier tokens and components', '52m']]],
  ['In progress', [['run', 'ov-1743', 'Web: the orchestrator pane, its questions', '38m'], ['run', 'ov-1751', 'Design: the layout of the key screens', '1h'], ['run', 'ov-1744', 'Gate: one compile serves the binaries', '1h']]],
  ['Up next', [['', 'ov-1738', 'Engine: give the long-board test ten minutes', '1d'], ['', 'ov-1739', 'Web: a long typed message arrives as typed', '1d']]],
]
const li = (r, sel, n) => `<div class="li${sel ? ' sel' : ''}"><i class="g ${r[0]}"></i><span class="id">${r[1]}</span><span class="t">${r[2]}</span><span class="age">${r[3]}</span></div>`
const openCard = (btns = true) => `<div class="card"><h3>Run the dead-hold test 50 times on studio?</h3><div class="faint">Decision on ov-1747 · Tests: the dead-hold test stops flaking</div>
<p>The fix makes the hold wait for tmux to reap its child before the test checks it. 50 clean runs would show the fix holds. It takes about 25 minutes on studio and holds the gate runner, so ov-1744's landing waits.</p>
${btns ? '<div class="btns"><span class="b p">Run 50 times</span><span class="b">Run 10</span><span class="b">Skip</span><span class="b ghost">Reply…</span></div>' : ''}</div>`
const comp = t => `<div class="comp">${t}<span class="send">${icon('arrow-up', 16)}</span></div>`

export const kinds = {
  needs: ({ narrow, open }) => `<div class="head">${icon('inbox')}Needs you<span class="sub">5</span></div><div class="body ${narrow ? 'narrow' : ''}">${needsRows.map((r, i) => li(r, i === 0 && !open)).join('')}</div>`,
  needsOne: ({ narrow }) => `<div class="head">${icon('inbox')}Needs you<span class="sub">5</span></div><div class="body ${narrow ? 'narrow' : ''}">${li(needsRows[0], true)}${openCard()}${needsRows.slice(1, 4).map(r => li(r)).join('')}</div>`,
  nd: () => `<div class="head">Run the dead-hold test…<span class="sub">ov-1747 · 6m</span></div><div class="body">${openCard()}<div class="card"><h3>Where it stands</h3><div class="faint">ov-1747 · builder · Claude Opus</div><p>The fix is committed on its branch and its checks pass. It waits only for this answer.</p></div></div>`,
  board: ({ narrow }) => `<div class="head">${icon('kanban')}Board<span class="sub">Active · Backlog · Done</span></div><div class="body ${narrow ? 'narrow' : ''}">${boardRows.map(([t, rs]) => `<div class="grp">${t}</div>${rs.map((r, i) => li(r, t === 'Needs you' && i === 0)).join('')}`).join('')}</div>`,
  ticket: ({ back }) => `<div class="head">${back ? icon('chevron-left') : ''}ov-1747 <span style="font-weight:400;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Tests: the dead-hold test stops flaking</span><span class="sub badge">Needs you</span></div>
<div class="tabs"><span class="on">Activity</span><span>Brief</span><span>Changes 4</span><span>Terminal</span></div>
<div class="body" style="padding:8px 0"><div class="ev"><b>Builder</b> read the hold's reaper <span style="margin-left:auto">9m</span></div><div class="ev"><b>Builder</b> changed 2 files, +38 −6 <span style="margin-left:auto">8m</span></div><div class="ev"><b>Checks</b> passed on studio <span style="margin-left:auto">7m</span></div>
<div class="q"><div class="k">Builder asks</div><b>Run the dead-hold test 50 times?</b><div class="btns" style="margin-top:10px"><span class="b p">Run 50 times</span><span class="b">Run 10</span><span class="b">Skip</span></div></div></div>${comp('Message the builder')}`,
  orch: ({ title = true }) => `${title ? `<div class="head">${icon('message-square')}Orchestrator</div>` : ''}<div class="body" style="padding:8px 0;display:flex;flex-direction:column;justify-content:flex-end">
<div class="msg me">Morning. What happened overnight?</div><div class="msg">Four tickets landed: ov-1745, ov-1731, ov-1737 and ov-1748. Main went red at 03:20 on a flaky test; it is green again.</div>
<div class="q"><div class="k">ov-1747's agent asks</div><b>Run the dead-hold test 50 times on studio?</b> It takes about 25 minutes.<div class="btns" style="margin-top:10px"><span class="b p">Run 50 times</span><span class="b">Run 10</span><span class="b">Skip</span></div></div></div>${comp('Message the orchestrator')}`,
  term: ({ i = 0 }) => {
    const sets = [
      ['ov-1743 · builder', '<span class="gr">$</span> cargo nextest run -p farcooler-web\n<span class="dm">   Compiling farcooler-web v0.1.0</span>\n<span class="dm">    Finished test profile in 41.2s</span>\n<span class="gr">PASS</span> [0.18s] shell::viewport_of\n<span class="gr">PASS</span> [0.21s] shell::pane_mode\n<span class="gr">PASS</span> [0.34s] needs::order\n<span class="am">RUN </span> [ 12/48] ticket::tabs\n<span class="dm">        Summary 48 tests, 47 passed</span>\n<span class="gr">$</span> <span class="dm">▌</span>'],
      ['ov-1751 · designer', '<span class="gr">$</span> node capture.mjs --out today\n<span class="dm">board 382 … ok</span>\n<span class="dm">board 594 … ok</span>\n<span class="dm">board 669 … ok</span>\n<span class="dm">needs 834 … ok</span>\n<span class="am">needs 951 … sideways scroll?</span>\n<span class="dm">plan  1210 … ok</span>\n<span class="gr">$</span> <span class="dm">▌</span>'],
      ['Shell · main', '<span class="gr">$</span> git log --oneline -3\n51f3083 ov-1903: report: the walk rerun\n0e9ffb7 ov-1903: web: a passkey’s refusals\n5bd897b ov-1903: web: the passkey prompt\n<span class="gr">$</span> <span class="dm">▌</span>'],
    ][i % 3]
    return `<div class="term c" style="flex:1"><div class="th">${icon('square-terminal', 16)}${sets[0]}</div><pre>${sets[1]}</pre></div>`
  },
}
// term already has its own .c; wrap-free kinds return a bare string.

function colHtml(col) {
  const style = col.fw ? `flex:${col.fw} 1 0` : col.w === undefined || col.w === 'f' ? 'flex:1 1 0' : `flex:0 0 ${col.w}px`
  const k = col.k
  const inner = k === 'term' ? kinds.term(col) : kinds[k](col)
  const cls = `c${k === 'term' ? ' termwrap' : ''}${col.sheet ? ' sheet' : ''}${col.dim ? ' dim' : ''}`
  if (k === 'term') return `<div class="c" style="${style};${col.sheet ? '' : ''}">${inner}</div>`
  return `<div class="${cls}" style="${style}${col.sheet ? `;width:${col.w}px` : ''}">${inner}</div>`
}

function groupHtml(items) {
  return items.map(item => {
    if (item.stack) return `<div class="stack" style="flex:${item.w ? `0 0 ${item.w}px` : '1 1 0'}">${item.stack.map(colHtml).join('')}</div>`
    return colHtml(item)
  }).join('')
}

const rail = (active, count = 5) => `<div class="rail">
<div class="it">${icon('search')}</div><div class="it ${active === 'needs' ? 'on' : ''}">${icon('inbox')}<span class="n">${count}</span></div><div class="it ${active === 'board' ? 'on' : ''}">${icon('kanban')}</div><div class="it">${icon('route')}</div><div class="it">${icon('git-merge')}</div>
<div class="it ${active === 'orch' ? 'on' : ''}" style="margin-top:8px">${icon('message-square')}</div><div class="it ${active === 'term' ? 'on' : ''}">${icon('square-terminal')}</div><div class="sp"></div><div class="it">${icon('settings')}</div></div>`
const tabbar = active => `<div class="tabbar"><span class="${active === 'needs' ? 'on' : ''}">${icon('inbox')}Needs you<i class="n">5</i></span><span class="${active === 'board' ? 'on' : ''}">${icon('kanban')}Board</span><span class="${active === 'orch' ? 'on' : ''}">${icon('message-square')}Home</span><span>${icon('git-merge')}Landings</span></div>`

/// spec: { w, h, active, rail, tabbar, items: [col | {stack:[cols]}], sheet: col, scrim, peek: 'label', dots: [n,on], fold: {dir:'v'|'h', at, label} }
export function page(spec, theme) {
  const body = `<div class="win ${spec.tabbar ? 'col' : ''}">
${spec.tabbar ? `<div class="row" style="flex:1;min-height:0">` : ''}
${spec.rail ? rail(spec.active) : ''}
<div class="panel ${spec.rail ? '' : 'bare'}" style="${spec.rail ? '' : 'margin:0'}">${groupHtml(spec.items)}
${spec.scrim ? '<div class="scrim"></div>' : ''}
${spec.sheet ? `<div class="c sheet" style="width:${spec.sheet.w}px">${kinds[spec.sheet.k](spec.sheet)}</div>` : ''}
${spec.peek ? `<div class="peek" style="width:${spec.peek.w ?? 44}px"><span>${spec.peek.label}</span></div>` : ''}
${spec.peekL ? `<div class="peek" style="left:0;right:auto;width:${spec.peekL.w ?? 44}px;transform:scaleX(-1)"><span style="transform:scaleX(-1)">${spec.peekL.label}</span></div>` : ''}
</div>
${spec.tabbar ? '</div>' : ''}
${spec.dots ? `<div class="dots" style="position:absolute;left:0;right:0;bottom:${spec.tabbar ? 70 : 6}px">${spec.dots.map((_, i) => `<i class="${i === spec.dotOn ? 'on' : ''}"></i>`).join('')}</div>` : ''}
${spec.tabbar ? tabbar(spec.active) : ''}
${spec.fold ? `<div class="fold ${spec.fold.dir}" style="${spec.fold.dir === 'v' ? 'left' : 'top'}:${spec.fold.at}px"><em>${spec.fold.label}</em></div>` : ''}
</div>`
  return `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><style>${tokens}\n${css}</style></head><body>${body}</body></html>`
}
