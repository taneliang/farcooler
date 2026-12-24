/// A push is a wake-up signal with nothing in it (services/relay/src/web-push.ts).
/// On each wake the worker asks the relay, through this Worker's API and this
/// browser's session, for the account's own notices (`account/notices`,
/// ov-1612 review): a runner connected to the account, say. Each it hasn't
/// shown before goes up in the relay's words, which a tap takes to the app to
/// remove it. With none new, or when the relay can't be asked (signed out,
/// offline), it shows the generic Needs You line, which names nothing.
///
/// Since ov-1904 a wake for Needs You or for an orchestrator's finished turn is
/// a notice as well, so each has its own tag: a newer one replaces the one
/// still showing, and sounds again. Two wakes can find both notices on the
/// first; the second then shows the newest again, quietly, since a browser
/// must show something on every push. Never one taken down since: it was read.
///
/// **What it is about** (ov-1926). A runner's notice may carry `sealed`: what
/// the wake is about, sealed by the runner (crates/daemon `push::notice_seal`)
/// to the notice key this browser enrolled with its session key
/// (client/session-key.ts). That key is non-extractable and kept in IndexedDB
/// beside the session key, so this worker can open the summary and the relay
/// that carried it can't. Opened, a notification names the thing and the ask
/// ("ov-1899 needs your decision", "7-day session keys") and a tap opens its
/// ticket or pane. Several things are one notification ("3 things need you")
/// whose tap opens Needs You, every runner's together, and it carries their
/// ids so the page can take it down once they are handled
/// (client/notice-withdraw.ts). What landed is one notification too: a new
/// landing joins the one still showing ("3 landed"). "Main is red" is its own
/// and opens Landings. "Work resumed" after a usage limit (ov-2052) opens the
/// app. A new device or 7-day key on a runner (ov-2130) names the runner and
/// opens Devices on it, and stays until it is dismissed; a member's stopped
/// login opens Needs You. A finished turn carries its pane, so the page can take it down once
/// that is read. Without the key, or with one that doesn't
/// open it, the relay's words stand, as before.
///
/// A notice is shown once per browser: its id is kept in the worker's own
/// Cache Storage, which no page script reads.
export const NOTICES_SHOWN = 'fc-notices-shown'

export const pushWorker = `
const shownCache = ${JSON.stringify(NOTICES_SHOWN)};
const NEEDS = '/?view=needs';
// Where the tap on each of these goes. A new key is shown by itself, never in another's place; a member's
// newest login or approval takes the place of that runner's last, so they can't pile up.
const ALONE = Object.freeze({ device_added: '/?view=devices', session_key_added: '/?view=devices', login: NEEDS, approval: '/' });
const RUNNER = /^[A-Za-z0-9-]{1,64}$/;
const UUID = /^[0-9a-fA-F-]{36}$/;
// What openFor writes, and nothing else: a ticket on its workspace's Board (the
// only route that opens one, workspace-history.ts and the frame's parseRoute),
// a pane by its terminal, or a workspace's Landings, as the app's own links to
// each are written; or Devices (client/app.ts), on a runner or whichever opens.
const OPEN = /^\\/\\?(view=devices|runner=[A-Za-z0-9-]{1,64}(&view=devices|(&workspace=[0-9a-fA-F-]{36})?&(view=landings|(view=board&ticket|terminal)=[0-9a-fA-F-]{36})))$/;
// A summary's kind, and the notice it comes with.
const KINDS = Object.freeze({ needs: 'needs_you', finished: 'orchestrator_finished', landed: 'landed', main_red: 'main_red', resumed: 'resumed', device_added: 'device_added', session_key_added: 'session_key_added', login: 'login', approval: 'approval' });
async function accountNotices() {
  try {
    const response = await fetch('/api/relay/account/notices', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fc': '1' },
      body: '{}',
      credentials: 'same-origin',
    });
    if (!response.ok) return [];
    const body = await response.json();
    return Array.isArray(body && body.notices) ? body.notices.filter(notice =>
      notice && typeof notice.id === 'string' && typeof notice.title === 'string' && typeof notice.body === 'string') : [];
  } catch (error) {
    return [];
  }
}
function asked(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
// This browser's notice keys, by their session key's fingerprint: the page's
// own records (client/device.ts), read and never written. A browser with no
// such database is left with none, not given an empty one.
async function noticeKeys() {
  const found = new Map();
  try {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('farcooler');
      open.onupgradeneeded = () => open.transaction.abort();
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      if (!db.objectStoreNames.contains('device')) return found;
      const store = db.transaction('device', 'readonly').objectStore('device');
      const [keys, values] = await Promise.all([asked(store.getAllKeys()), asked(store.getAll())]);
      keys.forEach((key, i) => {
        const kept = values[i];
        if (typeof key === 'string' && key.startsWith('session:') && kept && kept.notify && typeof kept.notifyPoint === 'string' && typeof kept.fingerprint === 'string') {
          found.set(kept.fingerprint, { runner: key.slice(8), key: kept.notify, point: kept.notifyPoint });
        }
      });
    } finally {
      db.close();
    }
  } catch (error) {}
  return found;
}
function bytes(text) {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function text(value, most) {
  return typeof value === 'string' ? value.slice(0, most) : '';
}
// A summary as this worker will show it, or null.
function summaryOf(raw) {
  if (!raw || raw.v !== 1 || !Object.hasOwn(KINDS, raw.kind) || !Number.isInteger(raw.count) || !Array.isArray(raw.lines)) return null;
  const lines = raw.lines.filter(l => l && typeof l.id === 'string' && typeof l.line === 'string' && l.line).slice(0, 5).map(l => ({
    id: text(l.id, 200), line: text(l.line, 120), about: text(l.about, 160),
    ticket: UUID.test(l.ticket || '') ? l.ticket : undefined, terminal: UUID.test(l.terminal || '') ? l.terminal : undefined,
    workspace: UUID.test(l.workspace || '') ? l.workspace : undefined,
  }));
  return lines.length ? { kind: raw.kind, count: Math.max(raw.count, lines.length), lines } : null;
}
// What \`notice\` is about, if it was sealed to a key this browser holds.
async function opened(notice, keys) {
  if (!Array.isArray(notice.sealed)) return null;
  for (const sealed of notice.sealed) {
    const held = sealed && typeof sealed.c === 'string' && keys.get(sealed.k);
    if (!held) continue;
    try {
      const all = bytes(sealed.c);
      const ephemeral = all.slice(0, 65);
      const from = await crypto.subtle.importKey('raw', ephemeral, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const x = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: from }, held.key, 256));
      const parts = [new TextEncoder().encode('farcooler-notice-v1'), x, ephemeral, bytes(held.point)];
      const material = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      parts.reduce((at, p) => (material.set(p, at), at + p.length), 0);
      const key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', material), 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(65, 77) }, key, all.slice(77));
      const summary = summaryOf(JSON.parse(new TextDecoder().decode(plain)));
      if (summary) return { ...summary, runner: RUNNER.test(held.runner) ? held.runner : null };
    } catch (error) {}
  }
  return null;
}
// Where a tap on \`line\` goes, as workspace-history.ts's workspaceUrl writes
// it: a ticket opens only on the Board (\`view=board\`; with no view a phone
// lands on Home), in its own workspace when the runner named it.
function openFor(runner, line) {
  if (!runner) return NEEDS;
  const at = '/?runner=' + runner + (line.workspace ? '&workspace=' + line.workspace : '');
  if (line.ticket) return at + '&view=board&ticket=' + line.ticket;
  if (line.terminal) return at + '&terminal=' + line.terminal;
  return NEEDS;
}
// One notification for everything that needs you, from every runner's newest
// summary; null when none could be opened.
function needsGroup(summaries) {
  const lines = summaries.flatMap(s => s.lines.map(line => ({ ...line, runner: s.runner })));
  if (!lines.length) return null;
  const count = summaries.reduce((n, s) => n + s.count, 0);
  const items = lines.map(l => ({ runner: l.runner, id: l.id }));
  if (count === 1) {
    return { title: lines[0].line, body: lines[0].about || 'Open Far Cooler to answer it.', open: openFor(lines[0].runner, lines[0]), items };
  }
  const listed = lines.map(l => l.about ? l.line + ': ' + l.about : l.line);
  if (count > lines.length) listed.push('and ' + (count - lines.length) + ' more');
  return { title: count + ' things need you', body: listed.join('\\n'), open: NEEDS, items };
}
function landingsOf(lines) {
  const [{ runner, workspace }] = lines;
  if (!runner || !workspace || lines.some(l => l.runner !== runner || l.workspace !== workspace)) return '/';
  return '/?runner=' + runner + '&workspace=' + workspace + '&view=landings';
}
// What landed, as one notification: \`summaries\` and whatever the one still
// showing names, so a second landing never takes the first off the screen.
async function landedGroup(summaries) {
  let lines = summaries.flatMap(s => s.lines.map(line => ({ ...line, runner: s.runner })));
  if (!lines.length) return null;
  let more = summaries.reduce((n, s) => n + s.count, 0) - lines.length;
  const showing = await self.registration.getNotifications({ tag: 'landed' }).catch(() => []);
  for (const { data } of showing) {
    if (!data || !Array.isArray(data.landed)) continue;
    const has = (all, line) => all.some(l => l.id === line.id && l.runner === line.runner);
    // Told again, it says what it said.
    if (lines.every(line => has(data.landed, line))) [lines, more] = [[...data.landed], data.more];
    else {
      lines.push(...data.landed.filter(line => !has(lines, line)));
      more += data.more;
    }
  }
  more += Math.max(0, lines.length - 20);
  lines.splice(20);
  const count = lines.length + more;
  const data = { landed: lines, more };
  if (count === 1) return { title: 'Landed: ' + lines[0].line, body: lines[0].about, data: { ...data, open: openFor(lines[0].runner, lines[0]) } };
  const listed = lines.slice(0, 5).map(l => l.about ? l.line + ': ' + l.about : l.line);
  if (count > listed.length) listed.push('and ' + (count - listed.length) + ' more');
  return { title: count + ' landed', body: listed.join('\\n'), data: { ...data, open: landingsOf(lines) } };
}
// The notification for \`notice\`, or null for one only its summary could word.
function saidOf(notice, group, landed) {
  const about = notice.opened && notice.opened.lines[0];
  if (notice.kind === 'needs_you') {
    return group ? { title: group.title, body: group.body, tag: 'needs-you', data: { open: group.open, items: group.items } }
      : { title: notice.title, body: notice.body, tag: 'needs-you', data: { open: NEEDS } };
  }
  if (notice.kind === 'orchestrator_finished') {
    return about ? { title: about.line, body: about.about || notice.body, tag: 'orchestrator-finished', data: { open: openFor(notice.opened.runner, about), pane: { runner: notice.opened.runner, terminal: about.terminal } } }
      : { title: notice.title, body: notice.body, tag: 'orchestrator-finished', data: { open: '/' } };
  }
  if (notice.kind === 'landed') return about && landed ? { ...landed, tag: 'landed' } : null;
  if (notice.kind === 'main_red') {
    if (!about) return null;
    const line = { ...about, runner: notice.opened.runner };
    return { title: about.line, body: about.about, tag: 'main-red-' + line.runner, data: { open: landingsOf([line]), red: { runner: line.runner, workspace: line.workspace } } };
  }
  if (notice.kind === 'resumed') {
    return about ? { title: about.line, body: notice.opened.lines.map(l => l.about).join('\\n'), tag: 'resumed-' + notice.opened.runner, data: { open: '/' } } : null;
  }
  if (Object.hasOwn(ALONE, notice.kind)) {
    const open = ALONE[notice.kind];
    const on = about && notice.opened.runner;
    return { title: about ? about.line : notice.title, body: about && about.about || notice.body, tag: open === '/?view=devices' ? 'notice-' + notice.id : on ? notice.kind + '-' + on : notice.kind,
      data: { open: on && open === '/?view=devices' ? '/?runner=' + on + '&view=devices' : open }, once: true };
  }
  return { title: notice.title, body: notice.body, tag: 'notice-' + notice.id, data: { open: '/' }, once: true };
}
function show(said, fresh) {
  return self.registration.showNotification(said.title, {
    body: said.body,
    tag: said.tag,
    ...(said.once ? { requireInteraction: true } : { renotify: fresh }),
    data: said.data,
  });
}
async function wake() {
  const notices = await accountNotices();
  const keys = notices.some(n => Array.isArray(n.sealed)) ? await noticeKeys() : new Map();
  for (const notice of notices) {
    const summary = keys.size ? await opened(notice, keys) : null;
    notice.opened = summary && KINDS[summary.kind] === notice.kind ? summary : null;
  }
  const group = needsGroup(notices.filter(n => n.kind === 'needs_you' && n.opened).map(n => n.opened));
  const shown = await caches.open(shownCache).catch(() => null);
  const fresh = [];
  for (const notice of notices) {
    const key = '/shown/' + encodeURIComponent(notice.id);
    if (shown && await shown.match(key)) continue;
    fresh.push([notice, key]);
  }
  const landed = await landedGroup(fresh.filter(([n]) => n.kind === 'landed' && n.opened).map(([n]) => n.opened));
  // Every runner's needs-you notice is one notification, shown once, and so
  // is every landing.
  const told = new Set();
  for (const [notice, key] of fresh) {
    const said = saidOf(notice, group, landed);
    if (said && !told.has(said.tag)) {
      told.add(said.tag);
      await show(said, true);
    }
    if (shown) await shown.put(key, new Response(''));
  }
  if (told.size) return;
  // Nothing new, but a push must show something: the newest again, quietly.
  // What needs you is the runners' word, so it stands until they say
  // otherwise; news is over once its notification has been taken down.
  for (const notice of notices) {
    if (!Object.values(KINDS).includes(notice.kind) || (notice.kind === 'needs_you' && !group)) continue;
    const said = saidOf(notice, group, notice.kind === 'landed' && notice.opened ? await landedGroup([notice.opened]) : null);
    if (!said || (notice.kind !== 'needs_you' && !(await self.registration.getNotifications({ tag: said.tag }).catch(() => [])).length)) continue;
    await show(said, false);
    return;
  }
  await self.registration.showNotification('Far Cooler', {
    body: 'Something needs your attention.',
    tag: 'needs-you',
    data: { open: NEEDS },
  });
}
self.addEventListener('push', event => {
  event.waitUntil(wake());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const open = event.notification.data && event.notification.data.open;
  event.waitUntil(self.clients.openWindow(open === '/' || OPEN.test(open || '') ? open : NEEDS));
});
`
