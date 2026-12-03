/// A push is a wake-up signal with nothing in it (services/relay/src/web-push.ts).
/// On each wake the worker asks the relay, through this Worker's API and this
/// browser's session, for the account's own notices (`account/notices`,
/// ov-1612 review): a runner connected to the account, say. Each it hasn't
/// shown before goes up in the relay's words, which a tap takes to the app to
/// remove it. With none new, or when the relay can't be asked (signed out,
/// offline), it shows the generic Needs You line, which names nothing: the
/// browser reads runner content after sign-in.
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
async function wake() {
  const notices = await accountNotices();
  const shown = await caches.open(shownCache).catch(() => null);
  const fresh = [];
  for (const notice of notices) {
    const key = '/shown/' + encodeURIComponent(notice.id);
    if (shown && await shown.match(key)) continue;
    fresh.push([notice, key]);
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
    await self.registration.showNotification(notice.title, {
      body: notice.body,
      tag: 'notice-' + notice.id,
      requireInteraction: true,
      data: { open: '/' },
    });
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
