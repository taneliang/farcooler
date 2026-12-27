# Browser walks: one for each user journey

Every check of the web client in a real browser belongs to one of seven user journeys, or to layout. Each journey
has one walk (ov-1890; the plan is item 12 in docs/research/test-architecture.md). This page says which walk covers
what, and where each older script went.

## Running one

A walk has **stages**, by what they need. A stage's **parts** run side by side in one Chromium. Run them from
`services/web`:

```sh
node test/browser/walk-chat.mjs page                  # every part of the stage
node test/browser/walk-ticket.mjs page --part work    # one part
node test/browser/walk-chat.mjs page --shots DIR      # screenshots under DIR/<part>
node test/browser/walk-chat.mjs page --workers 1      # one part at a time
```

| Stage | Needs | Where it runs |
| --- | --- | --- |
| `page` | Harness pages. Some need `WEB_WASM_DIR`, and walk-ticket needs `WORK_VIEW_BIN` | The landing check and CI |
| `dist` | The built client in `dist/` | CI |
| `daemon` | `dist/`, sshd, and `--fake-daemon` | CI, a plain `scripts/lane-gate.py`, and the landing check when the change reaches it |
| `engines` | As `daemon`, with `--turnsrv`, and Chromium, WebKit and Firefox | CI |
| `runner` | `dist/`, sshd, tmux, `--workday-runner` and `--workday-cli` | CI, a plain `scripts/lane-gate.py`, and the landing check when the change reaches it |

The landing check runs a stage only when the change reaches a file that stage's parts load
(`scripts/landing_reach.py`). It reads the parts from the walk's own list, so keep that a plain list of quoted paths.
A `daemon` or `runner` stage is also reached by the client it serves, and a `runner` stage by the runner's RPC
(ov-1974, docs/landing-check.md "The walks a change reaches").

To add a check, put it in the part that already walks that screen. Add a part only for something no part sets up.

## The map

Parts are `services/web/test/browser/<part>-part.mjs`.

| Journey | Walk | Stage: parts | What was there before |
| --- | --- | --- | --- |
| Join a runner | `walk-join.mjs` | page: `connect` | connect-capture |
| | | daemon: `runner-choice`, `readable-link` | runner-choice-check, readable-link-check |
| | | runner: `join` | csp-check `--join`, steps 1 and 2. Also a second runner added from a terminal of the first's, and a link to a terminal that is gone, which both land on the Board (ov-2035). They Match goes on to connect with no second prompt (ov-2036) |
| Start a ticket and land it | `walk-ticket.mjs` | page: `work`, `ticket-key`, `board-glacier`, `ticket-glacier`, `landings`, `plan` | work-check, ticket-check, board-glacier-check; `ticket-glacier` is the ticket's page (ov-1757), in the place of board-check, `landings` is the Landings page (ov-1759), and `plan` is the Plan (ov-1758), in the place of plan-render-check |
| | | runner: `workday` | csp-check `--workday-runner` |
| | | runner: `local-core` | local-workday, all but its daemon restart |
| Answer a needs-you, from a phone and from the keyboard | `walk-needs-you.mjs` | page: `needs` | needs-check |
| | | daemon: `runners` | csp-check: every runner, workspaces, the Plan, ticket detail and the PDF decision, whose row reads its wait line (ov-1977). Also the rows that open what they name (ov-1894), and stopped agents and the orchestrator's Restart and Start (ov-1896) |
| Chat with an agent | `walk-chat.mjs` | page: `pane` | pane-check |
| | | daemon: `terminals` | csp-check: twelve terminals, echo under load, shortcuts and drafts, images, an agent page's two tabs, the orchestrator pane's draft, reply and files (ov-1895), the low session limit |
| Enrol and revoke a device | `walk-device.mjs` | dist: `passkey-keep`, `pins` | passkey-keep-check, pins-check. Also a synced passkey bringing the runners back while the runner never answers, in a browser that prompts only inside a click (ov-2036) |
| | | daemon: `enroll` | csp-check: the passkey, enrollment, a teammate’s Join going straight on to connect (ov-2036), reconnects, the altered pin, recovery from the sealed copy, a pin statement the relay made up for a host that asks for no signature (ov-2036), the sibling domain, Sign Out |
| | | runner: `revoke` | csp-check `--join`, steps 3 to 5. Also session keys (ov-1899): no touch for a reload or a new connection, one for an expired, idle or revoked key. And Add a Device, whose sheet says when the approved browser is in (ov-2037). And a new key's notification opening Devices (ov-2130). And Sign Out ending the session key on the runner, over the page's connection and with none open (ov-2144) |
| Sleep and reconnect | `walk-reconnect.mjs` | daemon: `sleep` | sleep-check. No case may need a tap, with a passkey that wants a click, and each ends with the terminal’s scrollback, cursor and scroll position as they were (ov-1688). The network-change and past-grace cases need `--turnsrv`. In Firefox the three `lock-*` cases fail: its connection is closed by the time it wakes, so it makes a new session (with no tap) where the walk expects the held one to move |
| | | daemon: `tabs` | New (ov-1898): a reload, a second tab and a closed tab each cost no touch; tabs that lose the connection together sign in once; seven tabs with a terminal, and two on a runner that allows two channels, all work; Sign Out ends it for all. Reopening (ov-1930): a reload and a cold reopen at `/` land on the last runner, page and ticket with no touch, choosing another runner moves where the next reopen lands, and after Sign Out a reopen shows the chooser |
| | | engines: `paths` | rtc-walk |
| | | engines: `slow-passkey` | New (ov-1900): a passkey that answers after sshd's `LoginGraceTime` ran out is asked again on a new login, and the page connects. One that fails every prompt asking for PRF shows its error under Details, and Use Passkey asks without it (ov-1903) |
| | | runner: `idle`, `restart` | idle-check; local-workday's daemon restart |
| Move a runner | `services/relay/test/e2e/connect-walk.mjs` | the one script, unchanged | Steps 4 and 5 move a runner between accounts (`--claim`). Steps 1 to 3 are the runner's side of joining, and stay because they set that up |
| None: layout | `layout-check.mjs` | page: `frame`, `shell`, `gallery`, `terminal-focus` | frame-check, shell-check, gallery-check |
| None: each component alone | `stories-check.mjs` | its own script, not a journey: it runs Chromium with a font setup of its own, and WebKit | New (ov-1919): every story in `test/stories/` at four widths and two themes, against its picture, with axe and the keyboard walk. `services/web/README.md`, "Stories" |

Shared by the parts, and never run alone:

| File | What it holds |
| --- | --- |
| `journey.mjs` | The runner of stages and parts |
| `app-host.mjs` | The built client under production's CSP, in front of real sshds. It fails a part on any CSP violation or page error |
| `dial-trace.mjs` | Both ends of every dial, on one clock (ov-2191): the page, the relay, the stand-in runner and its connection to sshd. A part of `app-host.mjs` that stops prints it, with the end of sshd's log, so "studio didn't answer" comes with where it was lost |
| `stand-in-voice.mjs` | The stand-in runner's end of a data channel, in a worker: in a page, Chromium can call a new channel `connecting` for good, and refuse to send on it (ov-2191). `test/stand-in-voice.test.ts` runs its orders |
| `local-host.mjs` | The same client through `farcooler web`. It fails a part on any request that leaves the computer |
| `workday-steps.mjs` | One workday's steps, for `workday` and `local-core` |
| `join-walk.mjs`, `join-stub.mjs` | Joining's steps, for `join` and `revoke`, and the relay's join routes |
| `terminals-walk.mjs`, `late-read-walk.mjs`, `walk-parts.mjs` (`signsInAlone` loads a page as Safari does, with no shared connection), `frame-steps.mjs`, `shell-audit.mjs`, `rtc-stub.mjs`, `measure.mjs`, `perf.mjs` | Steps and helpers, as before |

## What stays in vitest

| Rule | Owner |
| --- | --- |
| The shell's CSP, directive by directive, and each given once | `services/web/test/headers.test.ts` |
| The frame's pure rules: widths to pane modes, the key map, region order, the palette's matches | `services/web/test/glacier-shell.test.ts`. `frame` checks that a real page follows them |

vitest here runs in a Workers pool with no layout, so nothing that measures a box can move to it.

## In the browser, but not a journey

| Script | What it is for |
| --- | --- |
| `budget-check.mjs`, `perf-compare.mjs`, `board-profile.mjs` | Performance. The first two run in CI and perf.yml |
| `review-check.mjs` | Started by a Rust test, `crates/client/src/session/workflow/tests/socket/web_review.rs` |
| `account-capture`, `phone-capture`, `screens-capture` | Screenshots for a person, run by hand |
