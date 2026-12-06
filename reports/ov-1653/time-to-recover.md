# ov-1653: time to recover after a network change or a sleep

Measured on Dec 6, 2026, on this Mac, with the page built from 4418e841f plus
the harness changes in this commit. The tools were `services/web/test/browser/sleep-check.mjs`
with `--turnsrv`, the stand-in runner in `rtc-stub.mjs` (a headless Chromium
that holds a failed connection as the door does), and `crates/rtc`'s own
tests against the real door.

## What changed since the send-back

On the iPhone, after more than 30 s away, the runner's ICE had failed, so the
runner closed the session. The restart was then refused, and the fresh
session after it needed a passkey, which Safari asks for only inside a click.
Now:

- **The runner holds the session.** A session whose ICE failed keeps its peer
  connection, data channel and sshd splice for 15 minutes (`door::GRACE`).
  It gives up its slot to any new offer that needs one.
- **The page moves the connection on return.** After 20 s hidden, on a
  back-forward restore, or on `online`, the page moves the connection with an
  ICE restart. It retries for 45 s while there is no path.
- **The restart's check survives a freeze.** The check that a restarted
  connection carries something counts 8 s of looks rather than reading the
  clock, so a page frozen mid-check still gets its looks.
- **The runner resends at once.** The runner's SCTP now resends what was in
  flight as soon as the page is heard again (vendored rtc-sctp patch).

## Time to recover, per case

The WebKit runs use `--passkey-needs-click`: the software passkey refuses any
sign-in with no click behind it, as Safari does. A case that needs the
passkey therefore stops at Reconnect, and in a lock case that counts as a
failure.

"Time" is from the page becoming visible until the pane is back by itself,
or, in the lock cases, until a keystroke reaches the runner.

| Case | What happens | WebKit (needs a click) | Chromium (split panes) |
| --- | --- | --- | --- |
| lock-40s-new-network | Locked 40 s real. The TURN server under a relayed session goes and another comes, so the runner's ICE fails and the session is held. | No tap: 2.3 s, 1 ICE restart, no new session, no passkey | No tap: 2.0 s |
| lock-10min-new-network | The same, with the page's clock jumped 10 min | No tap: 2.3 s | No tap: 1.6 s |
| bg-1min-alive | Hidden 1 min, path still alive | No tap: 2.3 s (restart) | No tap: 1.7 s |
| bg-10min-alive | Hidden 10 min, path still alive | No tap: 2.3 s | No tap: 1.9 s |
| bg-1min-dead | The splice behind a live ICE path goes silent, as when the runner restarts and its SSH is gone | Needs a touch: Reconnect after 8.3 s | No tap: 9.1 s (fresh session) |
| bg-10min-dead | The same, 10 min | Needs a touch: Reconnect after 8.3 s | No tap: 8.6 s |
| lid-10min | Dead path, also offline while asleep | Needs a touch: Reconnect after 8.3 s | No tap: 8.7 s |
| idle-20s, bg-quick-alive, busy-runner-5s | No sleep, a short hide, a slow runner | Stays up | Stays up (both panes) |

Mutation check: with the stand-in ending a failed session at once (grace 0)
rather than holding it, lock-40s-new-network in WebKit goes red. The
connection the page tries to move is gone.

The dead cases are right to need a fresh session: the runner's end of the SSH
is gone, so no restart can mend it. A fresh session is signed with the
passkey, and Safari asks for that only after a click.

## rtc-walk, all three engines

These are recoveries from a network change the page saw (no sleep), with no
click and no reload.

| Engine | ICE restart | Restart refused, fresh session by itself |
| --- | --- | --- |
| Chromium | 6.2 s | 6.2 s |
| WebKit | 5.9 s | 6.4 s |
| Firefox | 9.1 s | 7.4 s |

All other steps pass, except "firefox direct": Firefox on this Mac connects
through a relay even when a direct pair is available. That's this machine's
known limit, which the walk's `--relayed-direct firefox` flag is for. It is
not a change from this ticket.

## Against the real door (crates/rtc)

| Test | Result |
| --- | --- |
| `a_session_whose_path_failed_is_held_for_the_page_to_move` | Held, then moved by a restart; the same channel echoes |
| `a_held_session_ends_when_its_grace_runs_out` | Ends `failed`; a later restart gets `no_session` |
| `a_held_session_gives_its_slot_to_a_new_one` | A held session is evicted for a new offer; a live one is not (`device_busy`) |
| `a_busy_session_held_carries_bytes_at_once_when_moved` | Held 8 s, then echo in 0 ms (upstream rtc-sctp: 5.1 s) |
| `a_busy_session_held_past_a_minute_…` (ignored, 70 s) | Held 68 s, then echo in 1.0 s (upstream: 25 s; 53 s with only the T3 limit lifted) |
| `a_relayed_session_held_after_its_path_failed_is_moved_by_a_restart` (`scripts/rtc-paths.sh`) | TURN over TCP: held, then moved, `relay`/`tcp` again; the restart was answered in 2.0 s |

## ov-1658 (silent closes after about 30 s idle, during network switches)

The cause on the runner's side is the same as this ticket's. webrtc-rs marks a
path disconnected after 5 s without traffic and failed 25 s later, about 30 s
in all. The door then ended the session `failed`, without a word the page
could act on. The door now holds that session for 15 minutes, and a page that
comes back moves it, so this fix should resolve ov-1658's closes.

To confirm, check on the iPhone that a network switch after 30 s idle shows
"moved to a new path" in the runner's log rather than "web session ended".

## Not covered

- A real iPhone. WebKit on macOS with the click rule stands in for Safari's
  passkey rule, and Playwright's fake clock and hidden state stand in for
  iOS freezing the page.
- In the WebKit runs, each case after the first logs a "page error". It
  comes from the `rtc/open` request that the next case's navigation cancels.
  The page catches that rejection (`dial`'s `call` has a `.catch`), but WebKit
  reports it anyway. The harness lists these errors and does not fail on
  them.
