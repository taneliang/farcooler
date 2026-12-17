/// A push is a wake-up signal with nothing in it (services/relay/src/web-push.ts).
/// On each wake the worker asks the relay, through this Worker's API and this
/// browser's session, for the account's own notices (`account/notices`,
/// ov-1612 review): a runner connected to the account, say. Each it hasn't
/// shown before goes up in the relay's words, which a tap takes to the app to
/// remove it. With none new, or when the relay can't be asked (signed out,
/// offline), it shows the generic Needs You line, which names nothing: the
/// browser reads runner content after sign-in.
///
/// Since ov-1904 a wake for Needs You or for an orchestrator's finished turn is
/// a notice as well, so each has its own tag: a newer one replaces the one
/// still showing, and sounds again. Two wakes can find both notices on the
/// first; the second then shows the newest again, quietly, since a browser
/// must show something on every push.
///
/// A notice is shown once per browser: its id is kept in the worker's own
/// Cache Storage, which no page script reads.
export const NOTICES_SHOWN = 'fc-notices-shown'

export const pushWorker = `
const shownCache = ${JSON.stringify(NOTICES_SHOWN)};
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
function show(notice, fresh) {
  const own = notice.kind === 'needs_you' ? 'needs-you' : notice.kind === 'orchestrator_finished' ? 'orchestrator-finished' : null;
  return self.registration.showNotification(notice.title, {
    body: notice.body,
    tag: own || 'notice-' + notice.id,
    ...(own ? { renotify: fresh } : { requireInteraction: true }),
    data: { open: own === 'needs-you' ? '/?view=needs' : '/' },
  });
}
async function wake() {
  const notices = await accountNotices();
  const shown = await caches.open(shownCache).catch(() => null);
  const fresh = [];
  for (const notice of notices) {
    const key = '/shown/' + encodeURIComponent(notice.id);
    if (shown && await shown.match(key)) continue;
    fresh.push([notice, key]);
  }
  if (!fresh.length && notices.length && notices[0].kind === 'orchestrator_finished') {
    await show(notices[0], false);
    return;
  }
  if (!fresh.length) {
    await self.registration.showNotification('Far Cooler', {
      body: 'Something needs your attention.',
      tag: 'needs-you',
      data: { open: '/?view=needs' },
    });
    return;
  }
  for (const [notice, key] of fresh) {
    await show(notice, true);
    if (shown) await shown.put(key, new Response(''));
  }
}
self.addEventListener('push', event => {
  event.waitUntil(wake());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const open = event.notification.data && event.notification.data.open;
  event.waitUntil(self.clients.openWindow(open === '/' ? '/' : '/?view=needs'));
});
`
