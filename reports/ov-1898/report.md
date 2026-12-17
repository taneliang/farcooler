# ov-1898: one sign-in for every tab

In Chromium, reloading and opening more tabs no longer ask for the passkey: every tab shares one SSH login, and a reload
picks it up again. Safari and Firefox are unchanged, because their workers end with the last page. Both ends changed, so
this works only once the runner is updated too.

## What asks for a touch

Chromium, measured by `tabs-part.mjs` against a real sshd, with the build before this change and the build after. Safari
is listed from what the page does there and from probes of Playwright's WebKit; nothing was measured on a real Safari.

| Situation | Chromium before | Chromium now | Safari, before and now |
| --- | --- | --- | --- |
| Reload | 1 touch and a click | **0, no click** | 1 touch and a click |
| Second tab | 1 touch and a click | **0, no click** | 1 touch and a click |
| New tab, or back on the site, within about 30 s of closing the last one | 1 touch and a click | **0, no click** | 1 touch and a click |
| New tab, later than that | 1 touch and a click | 1 touch and a click | 1 touch and a click |
| Network change | 0 | 0 | 0 |
| Idle with the tab open | 0 | 0 | 0 |
| Sleep of 15 minutes or less | 0 | 0 | 0 |
| Longer sleep, a runner restart, or 24 hours connected | 1 touch a tab | **1 touch for all tabs** | 1 touch and a click a tab |
| A fourth tab, while three are open | 1 touch and a click | 1 touch and a click; a fifth and sixth then cost 0 | 1 touch and a click |
| A second runner's first sign-in | 1 touch and a click | 1 touch and a click | 1 touch and a click |
| Reload with two runners | 1 touch and a click each | **0, no click** | 1 touch and a click each |

- "Back on the site" was measured after 3 s away. The 30 s is Chromium's documented limit, not measured here.
- Idle was measured for 20 s. An open tab probes the runner every 3 s, so the runner's one-hour idle limit does not
  reach it.
- The long sleep, restart and 24-hour rows were measured by dropping the connection at the runner, with one and two tabs.
  15 minutes is the runner's existing limit for holding a connection whose network went.
- "Reload with two runners" before this change follows from one touch a connection; only the "now" was measured.

## Seen failing first

`tabs-part.mjs`, a new part of the reconnect walk, on the build before this change:

```
- a reload cost 1 touches and a click
- a second tab cost 1 touches and a click
- reloading the tab that carries the connection cost 1 touches and a click
- leaving the site and coming back cost 1 touches and a click
- two tabs hold 2 connections to sshd, not one
- a tab’s connection outlived Sign Out in another
```

Review then found that a full login locked new tabs out: the tab was refused a channel, and Try Again put it back on the
same login. The walk now opens five tabs with a split each, and two tabs on a runner that allows two channels. On the
build that was reviewed:

```
- tab 4: #terminal never showed its terminal
- tab 4 said ["studio couldn’t open a channel for this terminal. Wait a moment, then try again.", …]
- the walk stopped: … status: Can’t connect to studio          (tab 5)
```

The worker now counts a login's free channels before a second tab joins it, by opening bare ones and closing them, and a
tab that was refused its session is never put back on that login.

It passes now, against the walks' stand-in runner and against the runner's real Rust end (`--door`). The real one found a
bug the stand-in hid: an ended connection's goodbye was lost, and the runner held the connection for its 60 s.

## How it works

A SharedWorker alone is not enough: no browser has WebRTC in a worker, and Chromium can't hand a data channel to one.

- **The worker holds the SSH login.** Each tab runs its own session on channels of that login.
- **One tab carries the bytes** over its data channel. When that tab goes, another tab or the next page takes over.
- **The runner waits 60 s** for that, holding the connection to sshd, and both ends resend what the other missed.

## The threat model

Keys and signing are unchanged, and every new SSH login still costs one touch.

- To take a connection up, a page must be the same enrolled device, know a random token given inside the encrypted
  channel, and hold the SSH session's keys, which stay in the worker's memory.
- Revoking a device ends a waiting connection, as does stopping the runner. The 24-hour limit counts from the login, not
  from the last reload.
- Once the runner ends a tab's session, as it does to a removed device, that login is never joined again: the next
  connection is a new login that sshd checks. The first version got this wrong. The removed browser rejoined its old
  login every 3 s, and the daemon closed each session. The `revoke` walk caught it.
- Only tabs with the same account, key, runner, host key and login name share.

Three things do behave differently:

- A login can outlive the last tab, by about 30 s in the browser and 60 s at the runner. It used to end with the page.
- Someone who reopens the site in that time is connected without a touch.
- Sign Out in one tab now ends the connection in every tab.

## Limits

- **Three tabs share a login.** sshd allows ten channels on one connection, and a tab can need three: its session and a
  split's two terminals. A fourth tab signs in for itself, with one touch as before, and the fifth and sixth share its
  login.
- **A runner set to fewer channels shares less.** Tabs share a login only if the runner has shown it allows three channels
  for each. With `MaxSessions` below 6, every tab open at the same time signs in for itself, as before. A reload still
  costs nothing.
- **Fewer terminals stay attached** with more tabs open: 7 with one tab, 3 each with two, 2 each with three. The rest
  reattach when opened.
- **With no way to the runner**, a reload says "Connecting" for up to 20 s before it offers Connect.
- **A deploy that changes the worker or its wasm bindings costs one touch**, since new pages start a new worker.
- **Against an older runner nothing changes**: it can't hold a connection for the next page, so each tab signs in for
  itself.

## What was run

On carson, after the rebase onto 359dd86a6 (the redrawn Plan), on a fresh build:

- The reconnect walk: tabs (against both runner ends), sleep in Chromium with two panes (with the
  "locked, then a new network" cases), paths in Chromium, WebKit and
  Firefox, idle and daemon restart.
- The device, chat, needs-you, join and ticket walks, against the fake daemon or harness pages and, where they have a
  `runner` stage, against real runners. Also the layout check. The ticket walk's `engine` stage was not run.
- The web unit tests, the tests of crates/web and crates/rtc, type checks, lints and size gate.

The join walk failed once: `runner-choice` read the address before the account's runner names had arrived, which the page
does not wait for. The walk now waits for them, and passed the nine runs after that.

One failure is not from this change, and happened the same way on the build before it: Firefox fails the sleep walk's two
"locked, then a new network" cases, which CI skips. It was not run again after the rebase.

Before the rebase, two failures happened once each in Chromium, while other walks were running, and I did not find the cause. Neither came
back:

- "Locked 40 s, then a new network": the pane was up, but a keystroke did not reach the runner. It passed in the three
  runs after that.
- "UDP blocked, only TURN over UDP": the case ran past its 240 s limit. It passed in the eight runs after that.

A third showed up then, while checking the review's fix: twice, the first Connect of a walk ended in "Can't connect to studio", once on
the reviewed build and once on the new one. I did not find the cause. It did not come back in the runs after that.
