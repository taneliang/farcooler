# ov-1981: the orchestrator pane, native, docked beside the page from 744 px

ov-1945's plan item 14, brought forward to come right after Needs you
(R-159: the orchestrator is the main surface). The pane is now React Native
in services/native. From 744 px it sits docked beside the page, both ways up.
Below 744 px it is a screen of its own, listed first after Needs you. It reads
a real runner through ov-1964's connection.

In short:

- **Against a real runner (all checks pass):**
  - The pane found the workday core's orchestrator and read its thread in
    50 ms.
  - A message from the pane reached the runner's compose gate 63 ms after
    the send.
  - The runner refused it, and the pane said why in the core's own sentence.
- **Drawn:** the app's own components, through react-native-web, docked at
  744 upright, 1133 landscape and 1376. On a phone they are their own screen.
- **Acceptance, as amended by the manager (Dec 19, 07:48, decision note
  8612f469) and now written into ov-1981's own Acceptance:**
  1. The orchestrator pane runs against a real runner, shown by
     react-native-web renders of the native app's pane.
  2. From 744 px it stays docked beside the page in both orientations, shown
     by react-native-web renders upright and landscape.

  Both are shown below. The Android and iOS Simulator screenshots are
  ov-2031.
- **Proven on a device: nothing yet.** Carson can run neither platform (see
  "What this doesn't show"). The device proof is one script,
  `services/native/scripts/pane-device-shots.sh`, for ov-2031 to run on
  the Mac runner or a host with KVM.
- **One test proof at the end:** both runs below were taken again on Dec 19
  on this branch's final code (with the `runner: dock` and `runner: sent`
  log lines and the `pane-box` / `pane-send` test ids), and both pass.

## What changed in the app

- **`src/screens/NativeOrchestrator.tsx`**, the port of the web's
  `Orchestrator.tsx` and `Thread.tsx`:
  - It uses the same selectors (`orchestratorTerminal`, `threadView`,
    `seatOf`, `primaryQuestion`) and the same actions (`say`, `stop`,
    `answer`, `restart`, `startOrchestrator`). Only the drawing is new.
  - The words are the core's: `glacierWords().thread`.
  - The thread is an inverted FlatList, so it stays at the bottom as lines
    arrive. Older rows are paged in as it scrolls up.
  - Each line selects its own entity: a row, an agent's live line, a landing,
    or a question card.
  - A question open on Needs you beside the pane shrinks to one line,
    "Open on Needs you", so the window draws it once.
  - A tool call opens to its input, its diff and its result.
  - The composer's text lives in the store, per workspace, as on the web.
    Moving between the phone's screens loses none of it, and a refused send
    keeps it, with Retry.
  - Send becomes Stop while the orchestrator works and the box is empty.
  - The pane also covers first run (the intro and its three asks) and the
    orchestrator's empty place (ov-1896: Restart or Start).
- **`src/pane.ts`** holds the rules as pure functions, so Node tests them:
  - `paneWidth(width)`: null below 744, then 340, 360 from 952, 400 from
    1100, and 456 from 1376 (the web's docked pane). These follow ov-1910
    option 2, the design ov-1976 builds on the web.
  - `paneSays`: first run, Stop, the "doing" line, and why a message didn't
    go, worked out as the web pane does.
- **`src/prose.ts`** draws an agent's reply as native Text blocks: paragraphs,
  headings, lists, quotes, fenced code, and inline code, strong, emphasis and
  links. Only http(s) links open. Anything else stays as written.
- **`App.tsx`** sets the frame:
  - The stack and the docked pane sit side by side. The pane has its own head
    and respects the safe area.
  - Turning a phone-sized window wide while the pane's own screen is open
    pops that screen, so the pane is drawn once.
  - On a real runner the app logs `runner: thread` to the local test setup
    each time the thread moves, as it logs `runner: needs`.
- **The bridge keeps a refusal's reason** (`core/bridge.ts`,
  `dom/GlacierCore.tsx`):
  - Before this change, the hidden component passed only the error's word
    (`refused`) to Hermes. It now passes fc-web's `code`, `what` and
    `detail` too, and the rejected Error carries them as on the web.
  - Without them, Glacier's `say` couldn't name the refusal, so the pane
    could show only the generic "not sent".
  - Answers on Needs you gain the same: `Refusal.code` and `what` now arrive.
- **`modules/fc-device`** loads with `requireOptionalNativeModule`:
  - On a device nothing changes.
  - Where the native module doesn't exist (react-native-web), each call
    refuses with a sentence, rather than the app failing at import.
- **`addressOf`** also reads a runner address from a web page's URL
  (`http://…/needs?at=…`), for the render below.

Web Glacier is unchanged. The fingerprint check says an over-the-air update
carries this change on both platforms; no native build is needed.

## The test proof

Each was run once, at the end, against the disposable workday core
(`web_workday_runner`) behind the real `farcooler web`. Its orchestrator was
started with `farcooler workspace start-orchestrator`.

### `npm run walk:runner`: [runner-walk.json](runner-walk.json), 20 of 20 checks

ov-1964's walk, with a step 5 for the pane:

- **What runs where:** headless Chrome runs the hidden component's real
  exported page. Node runs the app's own native half.
- **The runner's orchestrator:**
  - The Agents list named the orchestrator.
  - Its thread went live in 50 ms.
  - The pane drew what the runner held for it: the workspace's open question,
    as a card.
- **A message, as the pane sends it:**
  - It reached the runner's compose gate and came back in 63 ms as
    `not_an_agent` (code `resource-conflict`).
  - The pane said this in the core's sentence: "The orchestrator isn't
    running in this pane."
- **Why the runner refused:**
  - The workday core runs its agents as a stub, `/bin/sh -c exec sleep 600`.
  - The gate types only into a pane whose foreground process is the agent
    itself (`compose.rs`, `proven_again`).
  - That stub mode refuses a real agent, and there is no Claude sign-in here.
  - So no turn from the pane can reach the thread as a row on this runner.
- **Where the turn path is shown instead:** `test/pane.test.mjs` covers it
  over Glacier's real store, sync and push transport. A message goes as
  `say`, the runner's follow brings the turn back, Send becomes Stop, and
  Stop goes as `stop`.
- Needs you's checks from ov-1964 still pass, the page threw no errors, and
  the wasm loaded in 49 ms.

### `npm run shots:pane`: [shots/](shots/), 9 of 9 checks

The app's own React Native tree through react-native-web
(`expo export --platform web`), in headless Chrome, on the same kind of
runner:

- **Connecting:** `farcooler web` takes a session only from its own origin,
  so a small proxy passes `/local/session` and `/wire` through as from that
  origin, as the app's native sockets do.
- **The message:** it was typed and sent in the pane's box. The runner's
  refusal is said in the pane, and the words stay in the box.
- **Rotation:** the window was resized, not reloaded. Each width is measured
  as well as shot.

| shot | window | the pane |
|---|---|---|
| [744-upright.png](shots/744-upright.png) | 744 × 1133 | docked, 340 wide, at the right edge |
| [1133-landscape.png](shots/1133-landscape.png) | 1133 × 744 | docked, 400 wide |
| [1376-landscape.png](shots/1376-landscape.png) | 1376 × 1032 | docked, 456 wide |
| [390-phone.png](shots/390-phone.png) | 390 × 844 | none beside Needs you |
| [390-phone-orchestrator.png](shots/390-phone-orchestrator.png) | 390 × 844 | its own screen, the question as a full card |

Turned upright again after all of those, the pane is 340 wide with its box
and its refusal as they were.

### Rebased onto ov-2005 and ov-1965

On the rebase, Needs you is ov-2005's one shared screen (`shared/Needs.tsx`),
not `NativeNeeds` and its reply sheet, and the Glacier `WebNeeds` route is
gone. The orchestrator keeps its place right after it. Two fixes came with it:

- `NativeOrchestrator` takes its theme from `shared/theme`, where ov-2005
  moved it.
- The web stand-in for `fc-device` refuses ov-1965's two new calls,
  `signBytes` and `forgetSessionKey`, as it does the rest.

`npm run shots:pane` was run again on the rebased code (9 of 9, no page
errors); the shots above are that run. `npm test` (32 pass), `tsc --noEmit`
and `native-theme.mjs --check` pass.

### What this doesn't show: the acceptance's device screenshots

The first acceptance item asks for screenshots on Android and the iOS
Simulator. Neither can run on Carson:

- **iOS:** the iOS Simulator needs macOS.
- **Android:** an emulator here runs in software, because the engine's user
  isn't in the `kvm` group (`/dev/kvm` is `root:kvm`). ov-1963's software
  guest was starved at this load and never stayed up long enough to install
  the app. The load was 15 to 20 during this run.

When the ticket was sent back (Dec 19), every way to a device was checked
again from Carson:

- `/dev/kvm` is still `root:kvm` with mode 0660, and the engine's user isn't
  in `kvm`. `sudo` asks for a password.
- No Android SDK or emulator is installed any more, and the load was 12 on 12
  cores. ov-1963 and ov-1965 each ran a software guest here, and its
  system_server died before the APK installed. A third try wasn't made.
- No Mac is reachable over SSH from here.
- `.github/workflows/native.yml` has a macOS Simulator job, but `gh` can't
  dispatch it: the token in `GH_TOKEN` is invalid. A push alone doesn't start
  the job (it runs on main and on pull requests).

When it was sent back a second time (Dec 19, 07:27), nothing had changed:

- `/dev/kvm` is still `root:kvm` 0660. The engine's user is in `sudo` but
  not in `kvm`, and `sudo -n` needs a password.
- There is no `adb` or Android SDK, and no phone on USB. The load was 15 on
  12 cores.
- `GH_TOKEN` is still invalid. Without it, `gh` has no login at all.
- `~/.ssh/config` names one host (`blog`), and it isn't a Mac.

So the screenshots can't be taken from Carson. The manager amended the
acceptance (Dec 19, 07:48) so the renders above close items 1 and 2, and
moved the device screenshots to a follow-up ticket, ov-2031. The emulator
wasn't tried again: ov-1963's never reached the app here. A fourth check on
Dec 19 found the same: no `kvm` group, `GH_TOKEN` invalid, and the Pixel and
every Mac offline on Tailscale. For ov-2031, one of
these is needed:

- someone with the Mac runner or a KVM host runs
  `services/native/scripts/pane-device-shots.sh`, or
- the engine's user is added to `kvm` here (`sudo usermod -aG kvm e-liang`,
  then a new login), with an Android SDK installed.

**A sent message answered in the thread** wasn't added to the walk either.
The workday core's agents are `agent_stub::PROGRAM` (a sleep). The compose
gate proves the agent by its process: on Linux it reads
`/proc/<pid>/exe`, so a script named `claude` still shows as its
interpreter. It then reads claude's own screen before it types. To get
past that, a stand-in has to be a compiled `claude` that draws claude's
measured prompt and writes its transcript. That is a test fixture of its own,
for the daemon's crate, not for this port. The real claude can't be used:
the core refuses a real agent while stubs are on, and it would need a
sign-in. The walk still shows the send reaching the gate, and the pane
saying why the gate refused it.

The durable fix is the same as ov-1963's:

- **Android:** KVM for the engine's user, or a real phone.
- **iOS:** the Mac runner.

To take them there, install the app built from this branch on a booted
device, start the local test setup, and run the script once per device:

```sh
cd services/native
node local/server.mjs --port 8787 &
scripts/pane-device-shots.sh ios     <runner address> shots tablet   # an iPad Simulator
scripts/pane-device-shots.sh ios     <runner address> shots phone    # an iPhone Simulator
scripts/pane-device-shots.sh android <runner address> shots tablet   # a Pixel Tablet AVD, or a tablet
scripts/pane-device-shots.sh android <runner address> shots phone    # a phone AVD, or a phone
```

- It opens `farcooler-spike://runner?at=<address>` (ov-1964). `<address>` is
  a `farcooler web` address the device can reach.
- It waits on the app's own log lines, not the clock:
  - `runner: thread`: the pane read the orchestrator's thread.
  - `runner: dock`: the window's size and the pane's width. This change adds
    it.
  - `runner: sent`: a send from the pane, and the runner's answer. This
    change adds it too.
- **On a tablet:** shots upright with the thread read, then after a send,
  then turned to landscape. Each waits for `runner: dock` to say the pane is
  docked at that size.
- **On a phone:** Needs you with no pane, then the Orchestrator screen, read
  and after a send.
- **Android** taps the box and Send by their test ids (`pane-box`,
  `pane-send`, which this change adds) and types with `adb shell input`.
- **iOS** turns the Simulator with ⌘← and ⌘→. `simctl` can't tap, so the
  person running the script types the message the script names.
- It writes `local-log-<platform>-<form>.json` beside the shots.

What was checked here: the script parses (`bash -n`). Its log waits were
run against the real local test setup with posted notes: a dock line posted
after 4 s was waited for, and one that never came timed out. The device half
(adb, simctl, osascript) hasn't run anywhere.

What the render above does not cover, and the follow-up's device shots
would:

- React Native's own layout and text: here they are react-native-web's
  flexbox and Chrome's fonts.
- The keyboard's avoidance.
- Android's bridge crossing.

The Hermes bundle for both platforms does compile with the pane
(`expo export`: 2.3 MB of bytecode each).

## Left for later

- **Attaching files:** the bridge refuses a message with files (ov-1964). A
  file in the thread shows its name and size, without its picture.
- **The web's keys** (J / K, ⌘J, F6), for an iPad with a keyboard.
- **The question card's** Open and review buttons stay Needs you's, as in
  the web pane.
- **Why Stop failed:** it is said in the composer's refusal words, or the
  plain sentence. The web uses fc-web's `sendFailure` there, which the bridge
  doesn't offer yet.
- **The prose renderer** covers what replies mostly use, not all of
  CommonMark. Plan item 20 (react-native-web) is where the web and native
  threads would share one.

## Tests

- **`npm test`**, 20 pass:
  - The new `test/pane.test.mjs` covers the widths, `paneSays`, the prose
    blocks, and the pane's reads and writes over the push transport.
  - `core.test.mjs` gains a refusal's code and `what` across the bridge.
  - `runner.test.mjs` gains the web page's address.
  - `test/ts-resolve.mjs` now resolves a package that glacier-core imports
    (React, for its hooks) from the app's `node_modules`, as Metro does.
- **`npx tsc --noEmit`**, `native-theme.mjs --check`, and `expo export` for
  Android, iOS and the web.
- **The two runs above.**
