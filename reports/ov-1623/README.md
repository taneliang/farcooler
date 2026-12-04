# ov-1623 · Web links that went silent

The ov-1518 soak (2026-12-03, 18:15Z to 20:15Z) logged three page links that ended `reason=failed` with a `socket-close` about 32 s after the runner last heard from them. This change makes a page say why it opens each link and why it lets one go, so the runner's log lines them up.

## What the runner's log already shows

The runner's log for that window has a timeline the soak summary didn't. It names no client and no session here. Times are UTC.

| Time | Runner log line |
| --- | --- |
| 18:15:15 | A web session is offered. It connects at 18:15:16, and SSH begins at 18:15:21. |
| 18:21:06 | A second link is dialed, and SSH begins at 18:21:11. |
| 18:22:03 | A third link is dialed, and SSH begins at 18:22:08. |
| 18:22:13 | The 18:21:06 link fails. It was last heard 31.6 s earlier, at about 18:21:41. |
| 18:23:19 | The 18:22:03 link fails. It was last heard 32.4 s earlier, at about 18:22:47. |
| 18:24:13 | Two links are offered within one millisecond. One connects in 1.4 s, the other in 21 s. SSH begins once, at 18:24:40. |
| 18:25:58 | The 18:24:40 SSH link fails. It was last heard 32.0 s earlier, at about 18:25:26. |
| 20:20:57 | The 18:15:15 session ends `reason=closed` after `held_s=7542`, and its SSH link ends `cause=silence` at 20:21:01. |

The page's first link stayed up through every drop. The three that failed were extra links from the same browser, opened while the first was still up. Each one went quiet 20 to 55 s before the next was dialed, and the runner then waited out WebRTC's 30 s ICE consent check. That is what a tab or window does when it is closed or navigated away. The browser tears down its peer connection without a goodbye, and before this change the page sent no word of its own: no relay `end` and no `link.ending`. The page also reloads itself on back and forward to another runner (`workspace-history.ts`, `work-screen.ts`) and navigates when a runner is picked. Every link the page lets go while it stays open was already closed out loud, with the relay told and `pc.close()`.

So the leading cause is pages that went away without a word. A fresh soak with this build confirms it or rules it out, because each new link now says why it opened.

## What changed

- **The page says why each link opens.** `link.opening {why, after}` (Request tag 680) carries the reason: `page-open`, `page-reload` or `page-back` for a page's first link (from Navigation Timing), `connect`, `reconnect` (with `after`, how the last link ended), or `beside`. The runner logs `a device link opened client=… why=… after=…`, and the page logs `far cooler: link opened why=… after=…` to the console.
- **A page that goes away says so, and closes its links.** On `pagehide`, the wasm client sends `link.ending page-leave` over SSH, every dialed connection sends the relay `end page-leave` with `fetch` keepalive, and then each closes its peer connection itself (`page-leave.ts`). A page kept in the back-forward cache does the same, and on `pageshow` it dials ahead and shows Reconnect.
- **Why the close, not the relay's word.** The relay drops an `end` for a link past its signaling session (`services/relay/src/signal.ts`: 5 min after the last signaling message, 10 min at most) and answers 404. A tab closed after long use, the usual case, would still have reached the runner only when ICE gave up 30 s on. The close (an SCTP stream reset and a DTLS close_notify) reaches it at any age: `crates/rtc/tests/a_page_that_leaves.rs` shows the door ends such a session in under a second, as `closed` or `peer_closed`, with no relay word. An unloading page runs no more tasks after `pagehide`, only microtasks, so the close waits 64 microtasks for the SSH word to reach the data channel, never a timer. One `pagehide` listener runs each link's `leave` before any connection starts closing, whatever order they were added in. Whether the SSH word is still flushed before Chrome's close is best effort; the close itself is not.
- **A page that replaces a link says so.** `connectTo` lets any previous front link go with `replaced`.
- **The door logs the page's word.** A page's `end` is logged as `peer: closed`, `peer: page-leave` or `peer: replaced`, and as `peer: other` for any other text (before this change, the page's own text went into the log). A peer connection that closes is logged `peer_closed`. Before this change it was logged `failed`, the same as ICE giving up.

## Not settled here

- **Acceptance items 1 and 3 need a soak.** Both need a two-hour soak with the page open on a runner and a web build that include this change. `scripts/web-link-soak.py` (ov-1518) is not on main yet. It counts any `socket-close` near another begin as a drop. It should count `page-leave` and `replaced` as asked for, as it does `sign-out`, and read `a device link opened` beside each end.
- **One of the two links offered at 18:24:13 never logged an end.** Neither the door nor SSH logged one in the rest of the log, so a door session may have been held open with nothing on it. Worth its own ticket.
