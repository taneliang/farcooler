# ov-2365: reopening the app connects again quickly

Coming back to the app took a whole new sign-in to the runner each time, after about seven seconds in which the app
did nothing useful. The runner was holding the old session all along. The app now takes that session up again, and a
return never says that the connection was lost unless a try has failed or ten seconds have passed.

| Time from the front to live rows | Before | After |
|---|---|---|
| Walk, 150 ms round trip, session held by the runner | 7.6 s, "lost" shown at 6.0 s | **1.4 s**, no line |
| Walk, 320 ms (the network in the pictures), session held | 13.6 s, "lost" shown at 9.0 s | **2.7 s**, no line |
| Walk, 150 ms, the runner no longer has the session | not run | 4.0 s, no line |
| Walk, 320 ms, the runner no longer has the session | not run | 7.2 s, no line |

These are single runs of `services/native/scripts/reopen-walk.mjs` on carson at a load of about 20. **The time after has
not been measured on an iPhone**: that needs a build. What the walk leaves out is under "What the walk is".

The 3 s aim is met where the runner still holds the session, which is for 15 minutes after it lost the phone. It isn't
met after that.

## Where the time went, on the real path

From the runner's log (`farcoolerd.log`): 34 connections of the owner's iPhone through the real relay, Dec 29 to Jan 2
UTC. The pictures were taken at 02:26 and 02:27 UTC on Jan 2. The first two steps and the relay's are not in that log:
they are from the code, and the walk shows the first two.

| Step | Good network (127 to 156 ms) | In the pictures (309 to 404 ms) | Why |
|---|---|---|---|
| The app notices that the link is dead | 3 to 9 s | 3 to 9 s | It took the old link for live, and only the quiet-link rule ended it: a probe, 3 s, a probe, 3 s |
| Waiting to dial | 1 s | 1 s | The first retry's delay, which a return didn't skip, since the loss was heard after it |
| The relay opens a session, and passes the offer on | about 1 s (estimate) | about 1 s (estimate) | Two calls, one after the other, each with several database lookups at the relay |
| Offer to a connected channel | 1.6 to 2.2 s | 3.2 to 4.2 s | The phone's candidates came 0.4 to 2.2 s after its offer: each waited for the relay to answer the offer, then crossed by itself. The first poll for the answer waited for it too |
| Signing in to the first read | 1.3 to 2.9 s | 3.2 to 5.8 s, once 9.7 s | About ten round trips: SSH's, then the session's own |

Two leads in the ticket are not causes. The `ChannelBind` 400s come in bursts after the first candidates, and the STUN
request times out about 8 s after the channel is up. Neither delays a connection.

In every return in the pictures the log has `a web session lost its path; holding it for the page to move it`, and nothing
came to move it. The web client does that (ov-1653). The app never did.

## What changed

- **The session from before is asked for first** (`runner/back.ts`, `linkBack`), and moved to the phone's network with an
  ICE restart, as the web client does. It needs no login.
- **A new one is dialed at once** if the runner has let it go, and beside it if it takes more than 4 s. The first to answer
  is used. Nothing waits for a retry from the background, and a dial that iOS froze is let go. A message sent while a new
  one is dialed waits for it, and goes once.
- **The page's lost probe no longer holds everything up.** What the page sends as it wakes goes to the dead path, and SCTP
  waits up to 3 s to send it again. Three small packets on the new path have it sent at once: 2.6 s became 1.4 s.
- **The offer carries the candidates found in its first 200 ms**, and the page asks for the answer without waiting for
  the relay to say the offer went. This is `tunnel.ts`, so the web client has it too.
- **What is said.** What was read before is there at once, with one small turning mark in the bar
  over it ([picture](sign.png)) and the answers held. The mark is in the page's header, before its button, or in the chat's
  name plate, so it covers nothing that is read or pressed and moves no row. The line comes when a try has failed, as for any loss, or ten seconds after the app came to the front.
  A loss while the app is in front is said after 3 s, as before.

## The check

- `test/reopen.test.mjs`: the connection, the line and the screen's own code on a made clock. A connection that ended as the
  app left, while it was away or as it came back must never show the line.
- `scripts/reopen-walk.mjs`: the same with the real page, `crates/rtc`'s real end, a real sshd and a real core. It fails on
  the code from before this ticket, on the line.

### What the walk is

Chrome stands in for iOS's web view. It is stopped as a process for 30 s, and its path is ended meanwhile. Each packet and
each call to the relay takes the round trip named, but the real relay's own work on a call isn't there: about half a
second a call by the log, and there are two before the path can come back. Expect a real return to be that much slower.

To measure a build on the phone: its log says `runner: back` with `ms`, and the runner's says `a held web session has a path
again`.

The mark was looked at in the web build only, in iOS's look and Android's. In iOS's own header it is a bar item like the
ticket's ⋯, which was not seen, nor on iPhone Duo with its bar at the side.

## For the manager

1. **Returns after 15 minutes** still need the whole login. Holding sessions longer is one constant (`GRACE` in
   `crates/rtc/src/door.rs`), but it keeps a signed-in session open longer, so it isn't mine to change. Fewer round trips in
   the login is the other way.
2. **An ended sign-in token** costs a refused call, a refresh and a second try on the first call after a long absence.
   Refreshing it before would save those trips (not measured). It touches sign-in, so it is left.
3. **`scripts/remote-walk.mjs` fails on main** where it draws the Board: `draw-board.mjs` can't bundle the native header any
   more. With only that drawing stubbed, its 40 checks pass here.
