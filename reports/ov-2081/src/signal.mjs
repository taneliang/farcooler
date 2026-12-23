// Direction 2, Signal: colour is the state. Big flat shapes, one friendly typeface, one ink bar, the same on every platform.
import { asks, bear, chrome, DEVICES, icon, landed, q1, q2, SHORT, STATE, stopped, talk, ticket, upNext, working } from './kit.mjs'

const ic = (n, s = 24) => icon(n, 'material', s)
const HUE = { ask: 'sun', build: 'sky', review: 'sky', done: 'mint', stop: 'coral', todo: 'fog' }
const TABS = [['home', 'Home'], ['inbox', 'Needs you', 2], ['board', 'Board'], ['chat', 'Orchestrator']]
const nav = on => `<div class="ink bar">${TABS.map(([i, l, c]) => `<div class="tab ${on === i ? 'on' : ''} ${i}">${i === 'chat' ? `<img src="${bear}" alt="">` : ic(i, 26)}${on === i ? `<span>${l}</span>` : ''}${c && on !== i ? '<em></em>' : ''}</div>`).join('')}</div>`
const side = (on, full) => `<nav class="ink side ${full ? 'full' : ''}">${full ? '<b class="ws">Far Cooler</b>' : ''}${[['home', 'Home'], ['inbox', 'Needs you', 2], ['board', 'Board'], ['plan', 'Plan'], ['landing', 'Landings']].map(([i, l, c]) => `<div class="it ${on === i ? 'on' : ''}">${ic(i, full ? 20 : 26)}<span>${l}</span>${c ? `<em>${full ? c : ''}</em>` : ''}</div>`).join('')}<span class="grow"></span><div class="it">${ic('user', full ? 20 : 26)}<span>Account</span></div></nav>`
const field = (w = talk.placeholder) => `<div class="field"><span class="grow">${w}</span><span class="go">${ic('up', 22)}</span></div>`
const answers = a => `<div class="ans">${a.map((x, i) => `<span class="btn ${i ? '' : 'pri'}">${x}</span>`).join('')}</div>`
const tile = r => `<li class="tile ${HUE[r.state]}"><p class="t two">${r.title}</p><p class="m num"><b>${STATE[r.state]}</b><span>${r.key}</span><span>${r.age}</span></p></li>`
const hero = (hue, top, words, sub = '') => `<header class="hero ${hue}">${top}<h1>${words}</h1>${sub}</header>`

const parts = {
  home: () => [hero('ice', `<div class="voice"><img src="${bear}" alt=""><span>Orchestrator</span></div>`, 'Six landed today. Two things need you.'),
    `<div class="nums"><div class="tile sun"><b class="n">2</b><span>Need you</span></div><div class="tile sky"><b class="n">6</b><span>At work</span></div><div class="tile mint"><b class="n">6</b><span>Landed today</span></div></div>
     <h2>At work</h2><ul class="tiles">${working.slice(0, 4).map(tile).join('')}</ul>`],
  needs: () => [hero('sun', `<p class="k num">${q1.key} · ${q1.age}<span>1 of 2</span></p>`, `${q1.title}.`, `<p class="b">${q1.body}</p><ul class="pts">${q1.items.map(i => `<li>${i}</li>`).join('')}</ul>${answers(q1.answers)}`),
    `<ul class="tiles"><li class="tile sun next"><p class="t">${q2.title}</p><p class="m"><b>Next</b><span>${q2.key}</span><span>${q2.age}</span></p></li></ul>
     <h2>Stopped by the engine <span>18</span></h2><ul class="tiles">${stopped.slice(0, 6).map(s => `<li class="tile coral"><p class="t cut">${s.about}</p><p class="m num"><b>Stopped</b><span>${s.key}</span><span>${s.age}</span></p></li>`).join('')}</ul>`],
  board: () => [`<header class="hero plain"><h1>Board</h1><div class="seg"><span class="on">Active</span><span>Backlog</span><span>Done</span></div></header>`,
    `<ul class="tiles">${asks.map(tile).join('')}</ul><h2>In progress <span>6</span></h2><ul class="tiles">${working.map(tile).join('')}</ul><h2>Up next <span>1</span></h2><ul class="tiles">${upNext.map(tile).join('')}</ul><h2>Landed today <span>6</span></h2><ul class="tiles">${landed.map(tile).join('')}</ul>`],
  ticket: () => [hero('sky', `<p class="k num">${ticket.key}<span>${ticket.diff.join('  ')}</span></p>`, ticket.title, `<div class="steps">${ticket.stages.map(([n, s]) => `<span class="${s}">${s === 'done' ? ic('check', 16) : ''}${n}</span>`).join('')}</div>`),
    `<div class="seg"><span class="on">Activity</span><span>Brief</span><span>Changes</span><span>Terminal</span></div>
     <div class="tile fog note"><p class="m"><b>Design review asked for changes</b><span>6m</span></p><p class="b">${ticket.finding}</p><ul class="pts">${ticket.points.map(i => `<li>${i}</li>`).join('')}</ul></div>`],
}
const thread = (lone, long) => `<div class="thread">${long ? `<div class="me">${talk.ask0}</div><p class="say">${talk.say0}</p>` : ''}<div class="me">${talk.ask1}</div><p class="say">${talk.say1}</p>
  <ul class="tiles">${landed.slice(0, 2).map(l => `<li class="tile mint sm"><p class="t cut">${l.title}</p></li>`).join('')}</ul>
  <div class="me">${talk.ask2}</div><p class="say">${talk.say2}</p>
  ${lone ? `<div class="tile sun sm row"><p class="t grow">${q1.key} asks</p><p class="m">Open on Needs you</p></div>` : `<div class="tile sun"><p class="t">${q1.title}</p><p class="m num"><span>${q1.key}</span><span>${q1.age}</span></p>${answers(q1.answers)}</div>`}</div>`

export function screen(p, s) {
  const phone = p === 'iphone' || p === 'android'
  const on = { home: 'home', needs: 'inbox', board: 'board', ticket: 'board', orch: 'chat' }[s]
  if (phone && s === 'orch') return `${chrome(p)}<div class="page"><header class="hero ice slim"><div class="voice"><img src="${bear}" alt=""><span>Orchestrator</span><small>${talk.doing}</small></div></header>${thread()}</div><div class="low">${field()}${nav(on)}</div>`
  if (phone) {
    const [top, rest] = parts[s]()
    return `${chrome(p)}<div class="page">${top}<div class="rest">${rest}</div></div>${s === 'ticket' ? `<div class="low">${field('Message the builder')}${nav(on)}</div>` : `<div class="low">${nav(on)}</div>`}`
  }
  const full = DEVICES[p].w >= 1280
  const voice = `<header class="voice"><img src="${bear}" alt=""><span>Orchestrator</span><small>${talk.doing}</small></header>`
  if (s === 'orch') return `${chrome(p)}<div class="frame">${side('', full)}<main class="ice solo">${voice}${thread(0, 1)}${field()}</main></div>`
  const [top, rest] = parts[s]()
  return `${chrome(p)}<div class="frame">${side(on, full)}<main class="page">${top}<div class="rest">${rest}</div></main><aside class="dock ice">${voice}${thread(s === 'needs', 1)}${field()}</aside></div>`
}
export const name = 'Signal'
export const css = `
.signal{--ground:#fff;--text:#16171D;--dim:#5C606B;--ink:#16171D;--onink:#fff;--sun:#FFCB45;--sky:#A9DBFF;--mint:#A5EBC0;--coral:#FFAE9C;--fog:#EEF0F4;--ice:#E3F0FA;--hi:#fff;font:500 17px/1.32 Figtree,sans-serif}
.signal.dark{--ground:#0C0D11;--text:#F4F5F8;--dim:#A6ABB7;--ink:#262932;--onink:#fff;--sun:#F2BC33;--sky:#8CC6F0;--mint:#86D6A6;--coral:#F29A86;--fog:#1D2028;--ice:#17212C;--hi:#0C0D11;--bar:#F4F5F8}
.signal .sun,.signal .sky,.signal .mint,.signal .coral{--text:#16171D;--dim:#3A3420;--pf:#16171D;--pt:#fff;color:var(--text)}.signal .sun{background:var(--sun)}.signal .sky{background:var(--sky);--dim:#23404F}.signal .mint{background:var(--mint);--dim:#1F4A32}.signal .coral{background:var(--coral);--dim:#5A231A}.signal .fog{background:var(--fog)}.signal .ice{background:var(--ice)}
.signal.iphone.s-needs,.signal.android.s-needs{--os:#16171D}.signal.iphone.s-ticket,.signal.android.s-ticket{--os:#16171D}
.signal .page{position:absolute;inset:0;overflow:hidden}.signal .hero{padding:74px 22px 24px;border-radius:0 0 36px 36px}.signal.android .hero{padding-top:56px}.signal .hero.plain{padding-bottom:4px}
.signal h1{font-size:40px;line-height:1.02;font-weight:800;letter-spacing:-.03em;text-wrap:balance}.signal.s-ticket h1{font-size:31px;line-height:1.06}.signal h2{font-size:21px;font-weight:800;letter-spacing:-.015em;padding:22px 6px 10px}.signal h2 span{color:var(--dim)}
.signal .voice{display:flex;align-items:center;gap:10px;font-weight:700;margin-bottom:14px}.signal .voice img{width:44px;height:44px;border-radius:50%}.signal .voice small{margin-left:auto;font-size:14px;font-weight:600;color:var(--dim)}.signal .slim .voice{margin:0}.signal .slim{padding-bottom:14px}
.signal .k{display:flex;justify-content:space-between;font-weight:700;margin-bottom:12px;font-size:16px;white-space:pre}
.signal .b{font-size:18px;line-height:1.34;margin-top:12px}.signal .pts{margin-top:10px}.signal .pts li{font-size:15.5px;line-height:1.34;padding-left:15px;position:relative;margin-top:6px;color:var(--dim)}.signal .pts li::before{content:'';position:absolute;left:0;top:.45em;width:7px;height:7px;border-radius:50%;background:currentColor}
.signal .ans{display:flex;gap:8px;margin-top:20px}.signal .btn{flex:1;height:60px;border-radius:22px;display:grid;place-items:center;font-weight:700;background:rgba(255,255,255,.55);color:#16171D}.signal .pri{background:#16171D;color:#fff;border-radius:30px;flex:1.3}
.signal .rest{padding:10px 14px 0}.signal .tiles{display:grid;grid-template-columns:minmax(0,1fr);gap:6px}.signal .tile{border-radius:22px;padding:14px 18px}.signal .tile .t{font-weight:700;line-height:1.22}.signal .m{display:flex;gap:10px;color:var(--dim);font-size:14.5px;font-weight:600;margin-top:5px}.signal .m b{font-weight:800}.signal .m span:last-child{margin-left:auto}.signal .sm{padding:11px 16px}.signal .sm .m{margin:0}
.signal .next{margin-top:0}.signal .nums{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}.signal .nums .tile{padding:12px 16px 14px;font-size:14px;font-weight:700;line-height:1.1}.signal .n{display:block;font-size:52px;font-weight:800;letter-spacing:-.04em;line-height:1}
.signal .seg{display:flex;gap:6px;margin:12px 0}.signal .seg span{height:44px;padding:0 17px;border-radius:22px;display:grid;place-items:center;font-weight:700;font-size:15.5px;background:var(--fog)}.signal .seg .on{background:var(--text);color:var(--ground);border-radius:14px}.signal .plain .seg{margin-bottom:0}
.signal .steps{display:flex;gap:5px;margin-top:18px}.signal .steps span{flex:1;height:38px;border-radius:12px;display:flex;gap:4px;align-items:center;justify-content:center;font-size:14.5px;font-weight:700;background:rgba(255,255,255,.45)}.signal .steps .done{background:var(--mint)}.signal .steps .now{background:#16171D;color:#fff;border-radius:19px}.signal .steps .next{margin:0;color:var(--dim)}
.signal .note .m{margin:0;color:var(--text)}.signal .note .b{font-size:16px}
.signal .low{position:absolute;z-index:10;left:14px;right:14px;bottom:26px;display:grid;gap:8px}.signal .low::before{content:'';position:absolute;z-index:-1;left:-14px;right:-14px;bottom:-26px;height:130px;background:linear-gradient(transparent,var(--ground) 70%)}.signal .ink{background:var(--ink);color:var(--onink)}.signal .bar{height:68px;border-radius:34px;display:flex;justify-content:space-between;padding:7px}.signal .tab{position:relative;min-width:62px;height:54px;border-radius:27px;display:flex;align-items:center;justify-content:center;gap:8px;font-weight:700;font-size:16px}.signal .tab img{width:32px;height:32px;border-radius:50%}
.signal .tab.on{background:#fff;color:#16171D;padding:0 20px}.signal .tab.inbox.on{background:var(--sun)}.signal .tab.board.on{background:var(--sky)}.signal .tab.chat.on{padding:0 18px 0 11px}.signal .tab em{position:absolute;right:14px;top:10px;width:11px;height:11px;border-radius:50%;background:var(--sun)}
.signal .field{height:60px;border-radius:30px;display:flex;align-items:center;padding:0 7px 0 22px;background:var(--hi);box-shadow:inset 0 0 0 2px var(--ink);color:var(--dim)}.signal.dark .field{box-shadow:inset 0 0 0 2px #4A4F5C}.signal .go{width:46px;height:46px;border-radius:50%;background:var(--ink);color:#fff;display:grid;place-items:center}
.signal .thread{display:flex;flex-direction:column;gap:12px;padding:16px 16px}.signal .me{align-self:flex-end;background:var(--ink);color:#fff;border-radius:24px;padding:11px 18px;font-weight:600;max-width:84%}.signal .say{font-size:18px;line-height:1.36;padding:0 4px}.signal .thread .btn{height:48px;border-radius:17px;font-size:15.5px}.signal .thread .pri{border-radius:24px}.signal .thread .ans{margin-top:13px}
.signal .frame{position:absolute;inset:0;display:flex;gap:10px;padding:10px}.signal.ipad .frame,.signal.atab .frame{padding:38px 12px 24px}
.signal .side{border-radius:28px;width:88px;padding:14px 8px;display:flex;flex-direction:column;gap:6px}.signal .side .it{position:relative;height:64px;border-radius:20px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:12.5px;font-weight:700}.signal .side .it.on{background:var(--sun);color:#16171D}.signal .side em{position:absolute;top:9px;right:20px;width:11px;height:11px;border-radius:50%;background:var(--sun);font-style:normal}.signal .it.on em{display:none}
.signal .side.full{width:206px;padding:16px 10px}.signal .full .it{flex-direction:row;justify-content:flex-start;gap:11px;height:42px;padding:0 13px;font-size:15px;border-radius:14px}.signal .full .it em{position:static;margin-left:auto;width:auto;min-width:22px;height:22px;border-radius:11px;color:#16171D;text-align:center;line-height:22px;font-size:13px;display:block!important}.signal .full .it.on em{background:#16171D;color:#fff}.signal .ws{padding:4px 13px 14px;font-size:19px;font-weight:800;letter-spacing:-.02em}
.signal.s-board .side .it.on,.signal.s-ticket .side .it.on{background:var(--sky)}.signal.s-home .side .it.on{background:#fff}
.signal .frame .page{position:relative;inset:auto;flex:1;min-width:0}.signal .frame .hero{border-radius:28px;padding:24px 26px}.signal .frame .hero.plain{padding:12px 8px 4px}.signal .frame .rest{padding:8px 0 0}.signal .frame h2{padding-top:18px}
.signal .dock,.signal .solo{border-radius:28px;display:flex;flex-direction:column;padding:16px}.signal .dock{width:384px}.signal.atab .dock{width:320px}.signal.web .dock{width:420px}.signal .frame .voice{margin:0 0 6px}.signal .dock .thread,.signal .solo .thread{flex:1;padding:0 0 14px;justify-content:flex-end;overflow:hidden}.signal .solo{flex:1}.signal .solo .thread,.signal .solo .field,.signal .solo .voice{width:660px;margin-left:auto;margin-right:auto}
.signal.web{font-size:15px}.signal.web h1{font-size:34px}.signal.web.s-ticket h1{font-size:27px}.signal.web .b,.signal.web .say{font-size:15.5px}.signal.web .pts li{font-size:14px}.signal.web .btn{height:44px;border-radius:15px;font-size:15px}.signal.web .pri{border-radius:22px}.signal.web .tile{border-radius:16px;padding:10px 16px}.signal.web .m{font-size:13px;margin-top:3px}.signal.web .sm .m{margin:0}.signal.web h2{font-size:18px;padding:16px 6px 8px}.signal.web .field{height:50px}.signal.web .go{width:38px;height:38px}.signal.web .seg span{height:36px;font-size:14px}.signal.web .n{font-size:44px}.signal.web .voice img{width:36px;height:36px}.signal.web .k{font-size:14px}
.signal .dock.ice,.signal .solo.ice{--fog:#fff}
`
