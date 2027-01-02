# ov-2382: a held session lasts its 15 minutes, and the app keeps the one it has

Two separate faults made the phone sign in again so often.

1. **The runner's own sshd ended held sessions after three and a half minutes.** The runner now keeps sshd satisfied for
   the whole 15 minutes.
2. **The app threw away sessions that it could have kept.** When the network changed with the app open, or after a few
   seconds away, it signed in from the start. It now moves the session it has.

The first needs a runner release, the second an app build. Neither needs the other. **Nothing here has been measured on
an iPhone yet.**

## What ended a held session early

carson's sshd is set (`/etc/ssh/sshd_config.d/99-dev-host-hardening.conf`) to ask a silent client whether it is there
every 30 s, and to end it when 6 asks go unanswered. A phone in the background answers nothing. So sshd ended the
session about 210 s after the phone's last packet, which is about 180 s after the runner logs that the path is lost. The
shortest in the log is 181 s.

The rest lasted longer, up to 621 s, because sshd asks only after 30 s in which nothing at all passed on the connection.
Live data on its way to the phone puts the next ask off. Measured on a scratch sshd of carson's version (OpenSSH 10.2),
asking every 1 s, 6 times, with a frozen client:

| Output to the client | Ended after |
|---|---|
| none | 6.2 and 6.5 s |
| every 1.7 s | 11.5 s |
| every 0.9 s, and every 0.3 s | not ended in 37.8 s, when the run stopped |

**The fix** uses that rule. While a device is silent, the runner sends it an empty message every 10 s, which every client
already skips. It stops 16 minutes after the device's last request: 15 for the hold, and one for the loss to be noticed.
The 15 minutes themselves are unchanged.

**The test** is `crates/transport/tests/a_held_session_lasts.rs`. On a made clock, with live data waiting to go to the
phone, it holds a session for 930 s under a model of sshd's rule, and has the phone answer on it after 14 minutes. Before
the fix it failed with "sshd (30 s, 6 times) ended the held session".

## What the phone did on Jan 2 (UTC)

| Time | What happened | Why |
|---|---|---|
| 07:57:52 | d453: a whole sign-in, finished 07:57:55.0 and thrown away at 07:57:55.8 | The path was back at 07:57:47.6, but the app had begun a second sign-in after a fixed 4 s, and didn't know that the runner had already said yes |
| 07:58:14 | 82c3: ended by the phone | Its last packet was at 07:58:02.4, with the app open. The app never watched the path, so nothing moved it, and after 9 s of silence the page gave the session up |
| 07:58:48 | de684 beside 1e7a, which it then closed | The app was back after less than 20 s. For so short a time it only *asked* the old session, on a path that was dead, and after 4 s signed in beside it |

These reasons are from the code and the runner's log together. The walk shows the second and third happening in the app
from before.

## What changed in the app

- **The app watches the path while it is open**, and moves the session when the path goes. Silence no longer ends a
  session that is being moved, or while the app is away.
- **After a short time away it asks for 2 s, then moves the session.** A move that finds no network is tried again for
  40 s.
- **A move that works isn't raced.** A new sign-in is begun beside it only if the runner hasn't answered in 6 s, or the
  path isn't back 12 s after it answered.
- **The phone says why it ends a session**, and the runner logs it: `silence`, `socket-close`, `replaced`, `not-moved`
  (couldn't be had back), `not-needed` (a second sign-in that lost).

## Measured

`services/native/scripts/reopen-walk.mjs`: the real page, the runner's real end of the connection, a real sshd set as
carson's, and a real core, by a slowed path. Each is one run. Times are to live rows, on carson at loads of 4 to 36.

| Case | Round trip | App before | App after |
|---|---|---|---|
| Network changes with the app open | 320 ms, up to 200 more | 15.6 s, new sign-in | **10.5 s**, same session |
| The same | 850 ms, up to 300 more | not run | 12.1 s, same session |
| 12 s away, path gone | 320 ms, up to 200 more | 12.3 s, new sign-in | **6.3 s**, same session |
| The same | 850 ms, up to 300 more | not run | 11.1 s, same session |
| 45 s away, held | 850 ms, up to 300 more | 8.1 s, and a second sign-in begun | 7.7 s, no second |
| The same | 320 ms, up to 200 more | not run | 3.2 s, no second |
| The runner has let it go | 320 ms, up to 200 more | not run | 9.7 s, new sign-in |
| **14 minutes away, held** | 320 ms, up to 200 more | not run | **6.6 s**, same session, no second |

The race saved no time: at 850 ms the move won with it and without it. With the app open, most of the time is
noticing that the path is gone (4 to 6 s).

## What the runner's line says now

`web session ended` has `ended_by` beside its reason:

| `ended_by` | Meaning |
|---|---|
| `phone` | The phone left. `reason` has its word |
| `phone-silent` | The path was lost and the session wasn't being held |
| `sshd` | sshd ended it |
| `hold-over` | The 15 minutes ran out |
| `hold-given-up` | A held session was let go to make room |
| `runner` | The runner's own doing: a key taken off, a limit |

`crates/rtc/tests/it/who_ended_it.rs` holds the first four apart.

## Limits

- **Older sshd versions aren't tested.** The fix rests on how OpenSSH 10.2 counts silence. If a version asks even while
  data passes, it would still end a held session early. The `sshd` word in the log would show it.
- **Very much live data can still end a held session**, once every buffer between the runner and the phone is full.
- **A dead device on plain ssh stays longer**: sshd now ends it up to about 16 minutes later than it did.
- The web client gets the longer hold too, since it is the runner's.

I didn't take two other ways. Changing carson's sshd settings would fix one computer, and it is the owner's to change.
Having the phone leave answers with the runner in advance needs a change in the page, the core and the runner, and fails
when the path goes before the app is put away.
