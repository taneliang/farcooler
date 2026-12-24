# ov-2136: app tickets stop meeting in App.tsx

**Of the last 10 native tickets, 4 would still have met in `App.tsx`. 6 did.** It is 175 lines now, from 531, and nothing the app does changed.

| Ticket | Places it changed in `App.tsx` | Now |
|---|---|---|
| ov-2113, switch workspace | 10 | **0** |
| ov-2114, a ticket's agent | 1 | **0** |
| ov-2111, says when it isn't connected | 15 | 2 |
| ov-2115, renew the key | 9 | 2 |
| ov-2089, each system's look | 12 | 5 |
| ov-2103, a failed screen | 12 | 5 |
| ov-2112, ov-2130, ov-2137, ov-2139 | 0 | 0 |

The four that would still meet each put something new round **every** screen: the connection, the key offer, the header, the
catch for a failed screen. Putting those round each other is what `App.tsx` is for. A ticket about one screen, or one shared thing, no longer opens it.

## They still share other files

8 of the 10 share some file of the app's code with another, before and after. The split doesn't touch these:

| File | Tickets |
|---|---|
| `src/runner/link.ts` | 4 |
| `account/words.ts`, `dom/GlacierCore.tsx`, `notices/shown.ts`, `runner/remote.ts`, `screens/Connection.tsx`, `screens/KeyOffer.tsx`, `screens/NativeOrchestrator.tsx`, `screens/ticket-kit.tsx`, `shared/Ticket.tsx` | 3 each |
| `services/native/README.md` | 8 |

Of the new files, three tickets would have met in `wiring/pane.tsx`, and two each in `connection.ts`, `loaded.ts`, the Board's, the ticket's and `Runner.tsx`.

How it was counted: `node reports/ov-2136/src/replay.mjs`. It sends each changed line of the old `App.tsx` to the file that holds it now. Seven
places had no clear match and were placed by hand (`src/moved.json`); `--hunks` prints every one. It counts files, not merge
conflicts: two tickets can share a file and still merge.

## Where things are

- `src/wiring/screens/`: a file per screen, which registers it. Home and The runner, which were written in `App.tsx`, are in `src/screens/`.
- `src/wiring/`: a file each for the connection, notices, the workspace, the runner in use, links, faults, the window, the pane and the rest.
- Attachments were never in `App.tsx`: ov-2112 put them in `screens/attaching.tsx` and `runner/uploads.ts`, and they stay there.
- "This device" keeps its one line in `App.tsx`, as do the list of screens that offer a key and the catch round each screen: tests read them there.

## One test file changed, in two places

The ticket asked for both the move and unchanged tests. They disagree in `system-look.test.mjs`, which reads source files by path:

- **Two paths.** Home and The runner are now read from `src/screens/Home.tsx` and `src/screens/Runner.tsx`. What is checked is the same.
- **The header's guard.** "The header has no color of ours" read only `header.tsx` and `App.tsx`. The screens' options moved out of `App.tsx`,
  so it still passed but no longer saw them. Review found this. It now lists and reads every file in `src/wiring/` and `src/screens/`, so a new
  screen is held too. That is wider than before: the other screens' files weren't read.

The guard was tried with each of `headerStyle`, `headerTintColor`, `headerTitleStyle` and `headerBlurEffect` in Home's and the account's
registration, `wiring/pane.tsx`, `screens/Home.tsx`, `App.tsx` and a new screen's file. It failed all 24 times, naming the file.

## What was run

| Check | Result |
|---|---|
| Native tests, and types | 340 pass, 6 skipped, 0 fail |
| `app-walk.mjs` (ov-2104) | No page errors. At 390 px, the everyday flows and a lost connection on a ticket; folded, sleep, a day away and a screen left; open, offline, renewing and seven days |
| `shell-shots.mjs`, in each system's look | Passes. 276 of 286 pictures are identical to the old app's; the other 10 catch a press fading, a focus ring or the terminal's cursor at another moment, and those vary between two runs of the old app too |
| `failed-screen-shots.mjs` | Passes, all 14 pictures identical |
| `pane-shots.mjs` | Fails 2 checks, and the same 2 on the old app |

Not run: an iPhone, a Simulator or an Android emulator, which this machine hasn't got. `native.yml` runs those.

`one-export.test.mjs` failed once **before** the change, reading a line its stand-in had half written, and then hung. It passed after. It is a flake in that test, for a ticket of its own.
