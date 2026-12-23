// Direction 1, Floe: soft grouped surfaces, and bars that float in each platform's own material.
import { asks, chrome, DEVICES, icon, landed, q1, q2, SHORT, STATE, stopped, talk, ticket, upNext, working } from './kit.mjs'

const set = p => (p === 'android' || p === 'atab' ? 'material' : 'lucide')
const ic = (p, n, s = 22, w = 2) => icon(n, set(p), s, w)
const dot = s => `<i class="dot ${s}"></i>`
const badge = (p, s) => `<span class="mark ${s}">${ic(p, s === 'ask' ? 'ask' : s === 'done' ? 'check' : s === 'stop' ? 'stop' : s === 'build' ? 'hammer' : s === 'review' ? 'eye' : 'board', 18)}</span>`

const TABS = [['home', 'Home'], ['inbox', 'Needs you', 2], ['board', 'Board']]
const bar = (p, on, thread) => `<div class="bars ${p}">
  ${thread ? '' : `<div class="mat say"><span class="orb">${ic(p, 'chat', 18)}</span><div class="grow"><b>Orchestrator</b><p class="cut">Two things need you.</p></div><span class="go">${ic(p, 'up', 20, 2.4)}</span></div>`}
  <div class="mat tabs">${TABS.map(([i, l, c]) => `<div class="tab ${on === i ? 'on' : ''}"><span class="ti">${ic(p, i, 24)}${c ? `<em>${c}</em>` : ''}</span><span>${l}</span></div>`).join('')}</div></div>`
const side = (p, on, full) => `<nav class="side mat ${full ? 'full' : 'rail'}">${full ? '<div class="ws"><b>Far Cooler</b></div>' : ''}
  ${[['home', 'Home'], ['inbox', 'Needs you', 2], ['board', 'Board'], ['plan', 'Plan'], ['landing', 'Landings']].map(([i, l, c]) => `<div class="it ${on === i ? 'on' : ''}"><span class="ti">${ic(p, i, full ? 18 : 22)}${c && !full ? `<em>${c}</em>` : ''}</span><span class="grow">${l}</span>${c && full ? `<em>${c}</em>` : ''}</div>`).join('')}
  ${full ? `<h6>Agents</h6>${working.map(w => `<div class="it">${dot(w.state)}<span class="grow cut">${SHORT[w.n]}</span></div>`).join('')}` : ''}<span class="grow"></span><div class="it"><span class="ti">${ic(p, 'user', full ? 18 : 22)}</span><span class="grow">Account</span></div></nav>`

const line = (p, r) => `<li class="li">${badge(p, r.state)}<div class="grow"><p class="t two">${r.title}</p><p class="m num">${r.key} · ${STATE[r.state]}</p></div><span class="age num">${r.age}</span></li>`
const group = (p, name, rows, n = rows.length) => `<h3>${name}<span class="num">${n}</span></h3><ul class="card">${rows.map(r => line(p, r)).join('')}</ul>`
const answers = (a, small) => `<div class="ans ${small ? 'sm' : ''}">${a.map((x, i) => `<span class="btn ${i ? '' : 'pri'}">${x}</span>`).join('')}</div>`
const ask = p => `<div class="card que"><div class="row g10">${badge(p, 'ask')}<div class="grow"><p class="t">${q1.title}</p><p class="m num">${q1.key} · ${q1.age}</p></div></div>
  <p class="b">${q1.body}</p><ul class="pts">${q1.items.map(i => `<li>${i}</li>`).join('')}</ul>${answers(q1.answers)}</div>`

const title = (t, sub = '') => `<header class="big"><h1>${t}</h1>${sub ? `<p>${sub}</p>` : ''}</header>`
const pages = {
  home: p => `${title('Home', 'Six landed today. Two things need you.')}
    <h3>Needs you<span>2</span></h3><ul class="card">${[q1, q2].map(q => `<li class="li">${badge(p, 'ask')}<div class="grow"><p class="t">${q.title}</p><p class="m cut">${q.key} · ${q.about}</p></div><span class="age">${ic(p, 'next', 18)}</span></li>`).join('')}</ul>
    ${group(p, 'At work', working.slice(0, 3), 6)}
    <h3>Go to</h3><ul class="card">${[['plan', 'Plan', 'What is next, and why'], ['landing', 'Landings', '6 today'], ['server', 'This runner', 'Connected']].map(([i, l, s]) => `<li class="li sl"><span class="mark">${ic(p, i, 18)}</span><p class="t grow">${l}</p><span class="age">${s}</span></li>`).join('')}</ul>`,
  needs: p => `${title('Needs you')}<h3>Questions<span>2</span></h3>${ask(p)}
    <ul class="card gap"><li class="li">${badge(p, 'ask')}<div class="grow"><p class="t">${q2.title}</p><p class="m cut">${q2.key} · ${q2.about}</p></div><span class="age">${q2.age}</span></li></ul>
    <h3>Stopped by the engine<span>18</span></h3><ul class="card">${stopped.map(s => `<li class="li">${badge(p, 'stop')}<div class="grow"><p class="t two">${s.about}</p><p class="m cut">${s.key} · Stopped, leftover processes</p></div><span class="age num">${s.age}</span></li>`).join('')}</ul>`,
  board: p => `${title('Board')}<div class="seg"><span class="on">Active</span><span>Backlog</span><span>Done</span></div>
    ${group(p, 'Needs you', asks)}${group(p, 'In progress', working)}${group(p, 'Up next', upNext)}${group(p, 'Landed today', landed)}`,
  ticket: p => `<header class="big tk"><p class="m num">${ticket.key}</p><h1>${ticket.title}</h1></header>
    <div class="card stages">${ticket.stages.map(([n, s]) => `<div class="st ${s}"><i>${s === 'done' ? ic(p, 'check', 14, 3) : ''}</i><span>${n}</span></div>`).join('')}</div>
    <div class="seg"><span class="on">Activity</span><span>Brief</span><span>Changes</span><span>Terminal</span></div>
    <div class="card pad"><div class="row g10">${badge(p, 'review')}<div class="grow"><p class="t">Design review</p><p class="m">Asked for changes</p></div></div><p class="b">${ticket.finding}</p><ul class="pts">${ticket.points.map(x => `<li>${x}</li>`).join('')}</ul></div>
    <div class="card pad gap"><div class="row g10">${badge(p, 'build')}<div class="grow"><p class="t">Sent back to the builder</p><p class="m num">${ticket.diff.join(' · ')}</p></div><span class="age">6m</span></div></div>`,
}
const thread = (p, wide, lone) => `<div class="thread ${wide ? 'wide' : ''}">${wide || lone !== undefined ? `<div class="me">${talk.ask0}</div><p class="say1">${talk.say0}</p>` : ''}<div class="me">${talk.ask1}</div><p class="say1">${talk.say1}</p>
  <ul class="card mini">${landed.slice(0, 3).map(l => `<li class="li sl">${badge(p, 'done')}<p class="t grow cut">${l.title}</p><span class="age num">${l.age}</span></li>`).join('')}</ul>
  <div class="me">${talk.ask2}</div><p class="say1">${talk.say2}</p>
  ${lone ? `<ul class="card"><li class="li sl">${badge(p, 'ask')}<p class="t grow cut">${q1.key} asks</p><span class="age">${p === 'atab' ? 'On' : 'Open on'} Needs you</span></li></ul>` : `<div class="card que"><div class="row g10">${badge(p, 'ask')}<div class="grow"><p class="t">${q1.title}</p><p class="m cut">${q1.key} · ${q1.about}</p></div></div>${answers(q1.answers, 1)}</div>`}
  <p class="doing">${dot('build')}${talk.doing}</p></div>`
const field = (p, w) => `<div class="mat field"><span class="clip">${ic(p, 'clip', 20)}</span><span class="grow">${w ?? talk.placeholder}</span><span class="go">${ic(p, 'up', 20, 2.4)}</span></div>`
const top = (p, on) => {
  if (on === 'ticket') return `<div class="top"><span class="mat rb">${ic(p, 'back', 24)}</span><span class="grow"></span><span class="mat rb">${ic(p, 'more', 22)}</span></div>`
  if (on === 'orch') return `<div class="top"><span class="mat rb">${ic(p, 'back', 24)}</span><div class="mat who"><b>Orchestrator</b></div><span class="mat rb">${ic(p, 'more', 22)}</span></div>`
  return `<div class="top"><span class="grow"></span><span class="mat rb">${ic(p, on === 'home' ? 'user' : 'search', 22)}</span></div>`
}
export function screen(p, s) {
  const phone = p === 'iphone' || p === 'android'
  const on = { home: 'home', needs: 'inbox', board: 'board', ticket: 'board', orch: '' }[s]
  if (phone) {
    if (s === 'orch') return `${chrome(p)}${top(p, 'orch')}<div class="page foot2">${thread(p)}</div><div class="bars ${p} one">${field(p)}</div>`
    return `${chrome(p)}${top(p, s)}<div class="page">${pages[s](p)}</div>${s === 'ticket' ? `<div class="bars ${p} one">${field(p, 'Message the builder')}</div>` : bar(p, on)}`
  }
  const full = DEVICES[p].w >= 1280
  const dock = `<aside class="dock card"><div class="dh"><b>Orchestrator</b><span class="grow"></span>${ic(p, 'wide', 16)}</div>${thread(p, 0, s === 'needs')}${field(p)}</aside>`
  if (s === 'orch') return `${chrome(p)}<div class="frame">${side(p, '', full)}<main class="page solo"><b class="nm">Orchestrator</b>${thread(p, 1)}<div class="fw">${field(p)}</div></main></div>`
  return `${chrome(p)}<div class="frame">${side(p, on, full)}<main class="page">${pages[s](p)}</main>${dock}</div>`
}

export const name = 'Floe'
export const css = `
.floe{--ground:#E9EEF2;--card:#fff;--text:#101820;--muted:#56636F;--fill:rgba(16,40,60,.07);--acc:#0B7285;--accs:#D5EDF1;--on:#fff;--ask:#9A5B00;--asks:#FFEBC6;--ok:#14744A;--oks:#D3F1E0;--bad:#B3372B;--bads:#FBDFDB;--sep:rgba(16,40,60,.09);
  --glass:rgba(250,252,253,.64);--edge:inset 0 0 0 .5px rgba(255,255,255,.9),inset 0 1px 0 rgba(255,255,255,.9),0 8px 28px rgba(20,45,65,.16),0 1px 3px rgba(20,45,65,.10);--tone:#D9E5EB}
.floe.dark{--ground:#080B0E;--card:#161B20;--text:#EDF2F5;--muted:#9BA8B3;--fill:rgba(220,235,245,.10);--acc:#5CCBD8;--accs:#12363C;--on:#04262B;--ask:#FFC46B;--asks:#3D2A09;--ok:#6AD9A0;--oks:#12352A;--bad:#FF9A8C;--bads:#43201C;--sep:rgba(220,235,245,.09);
  --glass:rgba(38,46,53,.64);--edge:inset 0 0 0 .5px rgba(255,255,255,.16),inset 0 1px 0 rgba(255,255,255,.20),0 8px 28px rgba(0,0,0,.5);--tone:#1E272D}
.floe{font:400 17px/1.35 Inter,sans-serif;letter-spacing:-.012em}.floe.android,.floe.atab{font-family:Roboto,sans-serif;letter-spacing:0;font-size:16px}
.floe.web{font-size:14px;letter-spacing:-.006em}.floe.ipad,.floe.atab{font-size:16px}
.floe .page{position:absolute;inset:0;padding:112px 16px 0}.floe.android .page{padding-top:92px}
.floe .top{position:absolute;z-index:10;left:16px;right:16px;top:62px;display:flex;align-items:center;gap:10px}.floe.android .top{top:44px;left:8px;right:8px}
.floe .mat{background:var(--glass);backdrop-filter:blur(16px) saturate(1.6);box-shadow:var(--edge)}
.floe.android .mat,.floe.atab .mat{background:var(--tone);backdrop-filter:none;box-shadow:none}
.floe .rb{width:44px;height:44px;border-radius:50%;display:grid;place-items:center}.floe.android .rb{background:none;width:48px;height:48px}
.floe .who{flex:1;text-align:center;border-radius:22px;height:44px;line-height:44px;max-width:180px;margin:0 auto}.floe.android .who{background:none;text-align:left;font-size:20px;max-width:none}.floe.android .who b{font-weight:500}
.floe .big{padding:4px 4px 0}.floe .big h1{font-size:34px;line-height:1.12;font-weight:700;letter-spacing:-.022em}.floe.android .big h1,.floe.atab .big h1{font-weight:500;font-size:34px;letter-spacing:-.01em}.floe .big p{color:var(--muted);margin-top:6px}
.floe .big.tk h1{font-size:26px;line-height:1.18;margin-top:4px}.floe .big.tk p{margin:0}.floe.web .big h1{font-size:26px}.floe.web .big.tk h1{font-size:22px}
.floe h3{font-size:15px;font-weight:600;color:var(--text);padding:22px 6px 9px;display:flex;gap:7px}.floe h3 span{color:var(--muted);font-weight:400}.floe.web h3{font-size:13px;padding:18px 6px 8px}
.floe .card{background:var(--card);border-radius:24px;overflow:hidden}.floe.android .card,.floe.atab .card{border-radius:20px}.floe.web .card{border-radius:14px}.floe .gap{margin-top:12px}.floe .pad,.floe .que{padding:16px}
.floe .li{display:flex;align-items:center;gap:12px;padding:12px 16px;min-height:66px;position:relative}.floe .li+.li::before{content:'';position:absolute;top:0;left:60px;right:0;height:1px;background:var(--sep)}
.floe.android .li+.li::before,.floe.atab .li+.li::before{left:0;height:2px;background:var(--ground)}.floe .sl{min-height:56px}
.floe.web .li{min-height:48px;padding:7px 14px;gap:11px}.floe.web .li+.li::before{left:52px}.floe.web .sl{min-height:42px}
.floe .t{font-weight:500;line-height:1.28}.floe .m{color:var(--muted);font-size:14px;margin-top:2px}.floe.web .m{font-size:12.5px;margin-top:1px}.floe .age{color:var(--muted);font-size:14px}.floe.web .age{font-size:12.5px}
.floe .mark{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:var(--fill);color:var(--muted);flex:none}.floe.web .mark{width:26px;height:26px}.floe.web .mark .i{width:15px;height:15px}
.floe .mark.ask{background:var(--asks);color:var(--ask)}.floe .mark.done{background:var(--oks);color:var(--ok)}.floe .mark.stop{background:var(--bads);color:var(--bad)}.floe .mark.build,.floe .mark.review{background:var(--accs);color:var(--acc)}
.floe .g10{gap:12px}.floe .b{margin-top:11px;line-height:1.4}.floe .pts{margin-top:9px}.floe .pts li{color:var(--muted);padding-left:14px;position:relative;font-size:.94em;margin-top:5px;line-height:1.38}.floe .pts li::before{content:'';position:absolute;left:2px;top:.6em;width:4px;height:4px;border-radius:2px;background:currentColor}
.floe .ans{display:flex;gap:8px;margin-top:15px}.floe .btn{flex:1;height:50px;border-radius:25px;display:grid;place-items:center;font-weight:600;background:var(--fill)}.floe .pri{background:var(--acc);color:var(--on)}
.floe .ans.sm .btn,.floe.ipad .btn,.floe.atab .btn{height:44px;font-size:15px}.floe.web .btn{height:34px;border-radius:17px;font-size:13px!important;flex:none;padding:0 18px}.floe.android .btn,.floe.atab .btn{font-weight:500}
.floe .seg{display:flex;background:var(--fill);border-radius:22px;padding:3px;margin-top:14px}.floe .seg span{flex:1;height:36px;display:grid;place-items:center;border-radius:18px;font-size:15px;font-weight:500;color:var(--muted)}.floe .seg .on{background:var(--card);color:var(--text);box-shadow:0 1px 4px rgba(10,30,50,.14)}
.floe.android .seg,.floe.atab .seg{background:none;padding:0;gap:4px}.floe.android .seg span,.floe.atab .seg span{background:var(--fill);border-radius:8px;height:40px;font-size:14px}.floe.android .seg span:first-child{border-radius:20px 8px 8px 20px}.floe.android .seg span:last-child{border-radius:8px 20px 20px 8px}.floe.android .seg .on,.floe.atab .seg .on{background:var(--acc)!important;color:var(--on);border-radius:20px!important;box-shadow:none}
.floe.web .seg{display:inline-flex}.floe.web .seg span{height:28px;padding:0 16px;font-size:13px}
.floe .stages{display:flex;padding:14px 8px;margin-top:14px}.floe .st{flex:1;text-align:center;font-size:13px;font-weight:500;color:var(--muted);position:relative}.floe .st i{display:grid;place-items:center;width:22px;height:22px;border-radius:50%;margin:0 auto 6px;background:var(--fill)}
.floe .st+.st::before{content:'';position:absolute;height:2px;top:10px;left:calc(-50% + 17px);right:calc(50% + 17px);background:var(--fill)}.floe .st.done i{background:var(--oks);color:var(--ok)}.floe .st.now{color:var(--text)}.floe .st.now i{background:var(--acc);box-shadow:0 0 0 4px var(--accs)}
.floe .seg+.card{margin-top:14px}
.floe .bars{position:absolute;z-index:10;left:21px;right:21px;bottom:25px;display:flex;flex-direction:column;gap:9px}
.floe .bars.iphone::before{content:'';position:absolute;z-index:-1;left:-21px;right:-21px;bottom:-25px;height:120px;background:linear-gradient(transparent,var(--ground) 82%)}
.floe .bars.android:not(.one)::before{content:'';position:absolute;z-index:-1;left:0;right:0;bottom:88px;height:60px;background:linear-gradient(transparent,var(--ground) 80%)}
.floe .say{border-radius:28px;height:56px;padding:0 8px;display:flex;align-items:center;gap:10px;font-size:14px;line-height:1.25}.floe .say p{color:var(--muted)}.floe .orb{width:36px;height:36px;border-radius:50%;background:var(--acc);color:var(--on);display:grid;place-items:center}.floe .go{width:40px;height:40px;border-radius:50%;background:var(--acc);color:var(--on);display:grid;place-items:center}.floe .say .go{background:var(--fill);color:var(--text)}
.floe .tabs{display:flex;border-radius:32px;padding:4px;height:62px}.floe .tab{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:11px;font-weight:600;border-radius:28px;color:var(--text)}.floe .tab.on{background:var(--fill);color:var(--acc)}
.floe .ti{position:relative;display:block}.floe .ti em{position:absolute;left:58%;top:-5px}.floe em{font-style:normal;font-size:11px;font-weight:700;background:var(--bad);color:#fff;border-radius:9px;min-width:17px;height:17px;line-height:17px;text-align:center;padding:0 4px}.floe.dark em{color:#2a0905}
.floe .bars.android{left:0;right:0;bottom:0;gap:10px}.floe .bars.android .tabs{border-radius:0;height:88px;padding:6px 8px 24px}.floe .bars.android .say{margin:0 14px;background:var(--accs)}.floe .bars.android .tab{font-weight:500;font-size:12px}.floe .bars.android .tab.on{background:none;color:var(--text)}.floe .bars.android .tab .ti{padding:4px 20px;border-radius:16px}.floe .bars.android .on .ti{background:var(--acc);color:var(--on)}.floe .bars.android .ti em{left:50%;top:0}
.floe .field{border-radius:28px;min-height:52px;display:flex;align-items:center;gap:9px;padding:6px 6px 6px 14px;color:var(--muted)}.floe .bars.android.one{left:12px;right:12px;bottom:34px}.floe.web .field{min-height:44px;border-radius:22px;box-shadow:inset 0 0 0 1px var(--sep);background:var(--fill)}.floe.web .field .go{width:32px;height:32px}.floe.ipad .field,.floe.atab .field{box-shadow:none;background:var(--fill)}
.floe .thread{display:flex;flex-direction:column;gap:14px}.floe .me{align-self:flex-end;background:var(--acc);color:var(--on);border-radius:22px 22px 6px 22px;padding:10px 16px;max-width:82%}.floe .say1{line-height:1.42;padding:0 4px}.floe .doing{color:var(--muted);font-size:14px;display:flex;align-items:center;gap:8px;padding:0 4px}.floe .dot{display:block;width:9px;height:9px;border-radius:50%;background:var(--acc);flex:none}
.floe .thread .que .ans{margin-top:13px}.floe .mini .t{font-size:.94em}
.floe .frame{position:absolute;inset:0;display:flex;gap:10px;padding:10px}.floe.ipad .frame{padding-top:36px;padding-bottom:18px}.floe.atab .frame{padding-top:40px;padding-bottom:22px;gap:12px}
.floe .frame .page{position:relative;inset:auto;flex:1;min-width:0;padding:10px 12px 0;overflow:hidden}.floe.web .frame .page{padding:14px 18px 0}
.floe .side{display:flex;flex-direction:column;gap:3px;border-radius:24px;padding:12px 8px}.floe.web .side{border-radius:14px}.floe .side.full{width:222px}.floe .side.rail{width:72px;padding:10px 4px;gap:8px}.floe.atab .side{background:none;padding:6px 0}
.floe .it{display:flex;align-items:center;gap:10px;height:34px;padding:0 10px;border-radius:10px;font-weight:500;font-size:13.5px}.floe .it.on{background:var(--fill)}.floe .it.on .ti{color:var(--acc)}.floe .ws{padding:4px 10px 12px;font-size:15px}.floe h6{font-size:12px;color:var(--muted);font-weight:600;padding:16px 10px 5px}
.floe .rail .it{flex-direction:column;height:56px;gap:4px;padding:7px 0;font-size:11px;font-weight:600;border-radius:18px;text-align:center}.floe .rail .it .grow{flex:none}.floe .rail .it.on{color:var(--acc)}
.floe.atab .rail .it.on{background:none;color:var(--text)}.floe.atab .rail .it .ti{padding:3px 15px;border-radius:15px}.floe.atab .rail .it.on .ti{background:var(--acc);color:var(--on)}.floe.atab .rail .it{font-weight:500}
.floe .dock{width:400px;display:flex;flex-direction:column;padding:0 14px 14px}.floe.atab .dock{width:330px}.floe.web .dock{width:440px}.floe .dh{display:flex;align-items:center;height:52px;padding:0 4px;color:var(--text)}.floe .dh .i{color:var(--muted)}.floe .dock .thread{flex:1;overflow:hidden;justify-content:flex-end;padding-bottom:12px;gap:12px}
.floe .dock .card{background:var(--ground)}.floe.dark .dock .card{background:#20272D}.floe.android .thread .card{}.floe .dock .btn{flex:1;padding:0 6px}
.floe.s-orch .page.foot2{padding-top:122px}.floe.android.s-orch .page.foot2{padding-top:104px}
.floe .solo{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding-bottom:8px!important}.floe .thread.wide{width:680px;font-size:15px;justify-content:flex-end;flex:1;padding-bottom:16px}.floe .nm{position:absolute;top:18px;left:20px;font-size:16px}.floe .fw{width:700px}
`
