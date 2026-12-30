# Web client

The Worker behind app.farcooler.com (and app.canary.farcooler.com). Its shell's
Content-Security-Policy names the build's exact files from `version.json`
(`src/headers.ts`).

## The signed-in app

This is the only client: the native Mac and phone apps are gone (ov-1547). People
reach their runners from here.

`scripts/build.mjs` bundles `src/client/app.ts` with Vite into one script and
one stylesheet, both served from `/a/` under the strict CSP.

- **Styling.** `src/client/tokens.css` is the one source of type, color (light,
  plus dark by `prefers-color-scheme` or `data-theme`), spacing, radius,
  elevation, motion and size. Nothing else writes a value:
  `scripts/token-lint.mjs` (`npm run lint:tokens`, part of `npm test`) fails on
  one. The Worker's own pages take the tokens through `src/page-tokens.ts`
  (`node scripts/page-tokens.mjs` after a token change). The app takes only the
  accent, amber, green, a diff's colors and spacing, through
  `node scripts/native-theme.mjs`.
- **Components.** `src/client/ui/` and `components.css`. Icons come from one
  sprite (`node scripts/sprite.mjs` writes it from lucide-static).
  `test/browser/gallery-part.mjs` draws every component with its states.
- **Shell.** Glacier's frame (`src/client/glacier/shell/`) draws the sidebar, the
  orchestrator pane and the page. `src/client/shell/` fills in what the frame
  doesn't draw: the pages before work, the runner's sheet and the page's notices.
  It shows `ShellStore` (`store.ts`), which `app.ts` and `work-screen.ts` write;
  feature logic stays in the Rust core.
- **Parked pages.** The status and enrollment screens
  are still DOM code in `index.html`'s `#parked` holder. `shell/shell.tsx`'s `Parked`
  puts them in the frame's page and back.
- **Actions.** A plain button is secondary, `.primary` is the filled accent and
  `aria-busy` is loading, the same looks as the `ui` buttons. Each view has at
  most one filled button; lists use `.prominent`.
- **Icon.** `src/client/icons/app-icon-1024.png` is the master of the app icon.
  The sizes beside it feed the favicon, the sidebar, the touch icon and
  `app.webmanifest`.
- **Glacier.** New screens are written in `src/client/glacier/`, to
  [`src/client/ARCHITECTURE.md`](src/client/ARCHITECTURE.md): one store,
  one subscription layer, selectors, and one virtual list (ov-1754). Its
  model (protocol, store, sync, select) is `services/glacier-core`, shared with
  `services/native` and imported as `@farcooler/glacier-core/...` (ov-1961).
  `scripts/glacier-lint.mjs` checks its import layers and that no module
  gains module-level state or a `setInterval`, and that the web reads no file
  of the app's outside `services/native/src/shared` (ov-2238).
  A screen ported to React Native is the web's too, through react-native-web
  (ov-2005): Needs you is `services/native/src/shared/Needs.tsx`, handed the
  web's list and glyph by `glacier/screens/needs-kit.tsx`. ARCHITECTURE.md,
  "Screens shared with the native app", says how it is built and styled.

Each `test/browser/*-part.mjs` named below is one part of a journey's walk
(`walk-*.mjs`) or of `layout-check.mjs`. `docs/browser-walks.md` maps them, and
says how to run one.

Under the frame there is only Glacier (ov-1778): no old footer, nav row or
Terminals list. The landing, and every old `#page=terminals` link, is the
Board; a terminal opens from the Agents list, which lists live agents and one
orchestrator. The runner at the sidebar's foot opens its sheet (health, switch
runner, Add a New Runner, Devices), Settings opens the account's (Account, Devices,
Saved Copies, Web Push, Sign Out), one line under Agents opens the lost terminals,
and the palette runs Commands, New Terminal and the rest.
`test/browser/shell-part.mjs` holds it at 390, 1100, 1280 and 1600 px.

`test/browser/frame-part.mjs` holds Glacier's frame (ov-1742: the sidebar,
the pane's four modes, the keyboard map, the palette and the Electron hooks)
to ov-1751's layout in Chrome. `node test/browser/layout-check.mjs page --part frame --shots DIR` also
writes its screenshots under DIR.

`test/browser/pane-part.mjs` holds the orchestrator pane (ov-1743) to
ov-1751's five states in Chrome: talking, an agent working, a question, a
landing and first run; a question answered here or on Needs you; the
composer's words sent as typed; and a 10,000-row thread paged from the newest.
`node test/browser/walk-chat.mjs page --part pane --shots DIR` writes its screenshots under DIR.

`test/browser/budget-check.mjs` holds Glacier to its performance budget
(`test/browser/budget.json`) over a 1,560-ticket board and a 10,000-row
thread in Chrome. The landing gate runs it with `--counts`, which fails only
on what load can't move (rows and nodes in the DOM, bytes, heap); the Perf
workflow (`.github/workflows/perf.yml`) judges its timings, the median of 5
fresh pages, against `budget.json` and the baselines in
`test/browser/perf-baseline.json` (`src/client/ARCHITECTURE.md`, "The
budget"). There each run also times a reference on its own runner, the
Board's first row as built from a pinned commit, and every timing is judged
against its baseline scaled by it, the large board's rows and keystroke echo
included, except the wall clocks to a painted frame and the zero baselines,
whose `_unscaled` in `perf-baseline.json` says why. The reference's page
takes the same steps too, and a short-burst check marked `"scaled": "own"`
is scaled by its own twin there. `--client today --wasm DIR` runs it on today's Board and chat for
comparison.

`test/browser/shell-part.mjs` covers keyboard focus order, the pickers and
dialogs, filled buttons and contrast at 320, 768 and 1280 px in both themes.

`test/browser/ticket-key-part.mjs` covers a ticket's card over a terminal
(ov-1613): the pointer resting on a key, and Tickets on Screen (Alt+Shift+J),
typing and watching, at 320, 768 and 1280 px with long titles. Which words are
keys is the core's (`crates/client/src/ticket_keys.rs`).

## Stories

Each component of `src/client/ui/`, and each of Glacier's sheets and dialogs, has stories in `test/stories/`
(ov-1919): one file per component, one export per state (empty, long text, many items, loading, error, disabled,
focus, open). They are Component Story Format 3, the format Storybook reads. `test/browser/stories-check.mjs`
draws every story at 390, 768, 1024 and 1280 px, light and dark, in Chromium under the shell's own CSP, and:

- compares it with its picture in `test/stories/shots/`;
- runs axe on it, failing on anything serious or critical;
- fails on anything cut off: the page or a dialog scrolling sideways, something past a dialog's edge, an open list
  outside the window or cut off by its dialog. A story drawn over the window (`window: true`) is laid out in
  WebKit too: the runner sheet of ov-1919 was cut off in Safari alone;
- walks a story with `keys` by keyboard: Enter opens it, focus goes in (and Tab stays in a dialog), Escape closes it
  and focus comes back.

```sh
node test/browser/stories-check.mjs                          # every story, about 3 minutes
node test/browser/stories-check.mjs --only select            # one file's, or --only select/Open for one story
node test/browser/stories-check.mjs --update                 # accept the pictures as they are now
node test/browser/stories-check.mjs --serve 6006             # browse them at http://localhost:6006
```

**Accepting a change.** A picture that differs fails, and is written with a copy marking what moved under `--out`
(by default `$TMPDIR/stories-check`; CI, which checks the stories in two halves, keeps them as the `stories-pictures-1` and
`-2` artifacts). Look at it; if the change is
meant, run with `--update` (and `--only` for just those) and commit the pictures. `--update` also deletes pictures
whose story is gone. The command is the same on carson and in CI, and so are the pictures: they are drawn by
playwright-core's own Chromium (the build `package-lock.json` pins) at device scale 1, with the DejaVu files in
`test/stories/fonts/` and no other font, each family the page names answered by DejaVu Sans (DejaVu Sans Mono for
`--font-mono`) so nothing falls back to a font of the machine's (ov-1956). On a Mac, or with `CHROME_PATH` set, the
check runs everything but the pictures.

A new story file goes in the check's `FILES`, which the check holds to the folder. A failure found and filed rather
than fixed goes in its `KNOWN`, with the ticket. The landing check runs only the story files whose bundle reads a
changed path (all of them for a stylesheet, `index.html` or the stories' own setup); CI runs them all. Storybook
itself was measured and not taken: its preview page has inline scripts, so no story could run under the shell's
CSP, and its test runner wants a vitest this package can't take (the commit that added the check has the numbers).
Nothing under `src/` may import a story; the check fails if one does.

## Links

An address names what it opens in words a person can read (ov-1885):
`?runner=carson&workspace=ov&view=board&ticket=ov-1885`. Each also takes the
UUID, which is tried first, and case is ignored.

| Parameter | Takes |
|---|---|
| `runner` | The runner's name on the Account page, in lowercase with anything but letters, digits, `-` and `_` a dash, or the name this browser saved it by. When two have the name the page asks which, showing host names; `studio-3f9a21c0` (the name and the install ID) names one. |
| `workspace` | Its task prefix, or one it had before that no workspace has taken since. |
| `ticket` | Its key, or a former key. |
| `worktree` | Its name in that workspace, or its short ID. |
| `terminal` | Its short ID: the last 8 characters of the UUID. |

Only the address is translated, in `src/client/readable-links.ts`. Everything
inside the page holds UUIDs, and each history entry keeps its UUID address in
`history.state.exact`, so Back and a reload land where they did whatever has
been renamed. Read where the page is with `links.here()`, never from
`location.search`; move it with `moveUrl`, and put `links.readable(url)` in an
`href`. The page writes a name only when it leads back to the same thing, and
the UUID otherwise. A word that names nothing says so and opens nothing else.

## Connecting to a runner

`src/client/tunnel.ts` opens a WebRTC data channel to the runner and SSH runs
over it; `runner-dial.ts` works out which of the account's runners to ask.
Signaling is this origin's `/api/relay/rtc/{open,send,poll}`, and the ICE
servers come with each session from the relay. A connection that dies is dialed
again as a new session, with no reload. The runner line (in the runner's sheet,
opened from the runner at the sidebar's foot) says "Connected
directly" or "Connected through a relay".

### One sign-in for every tab

An SSH login may cost a passkey touch, so tabs share one (ov-1898,
`src/client/shared`). A SharedWorker holds the SSH connection (`hub.ts`), and
each tab runs its own session on channels the worker opens. No browser has
WebRTC in a worker, so one tab's data channel carries the bytes. When that tab
reloads or closes, another tab, or the next page, dials the runner and takes the
stream up where it stopped (`keep-stream.ts`). The runner holds it for 60 s
meanwhile (`crates/rtc/src/keep.rs`, which has the wire). Nothing is signed for
anybody: what moves is one connection that sshd already authenticated, with the
passkey or a [session key](#session-keys), and
only to the same enrolled device. Sign Out in one tab ends it for all.

This needs a worker that outlives its last page (`extendedLifetime`), which
Chromium has. Safari and Firefox don't, so there each load signs in for itself.
So does each tab against a runner older than this. Five tabs share a login at
most: sshd allows ten channels on one (`MaxSessions`), and each tab is sure of
two, for its session and the terminal on screen. The worker counts the free
ones before a tab joins, since a runner may allow fewer. A tab that finds no room
signs in for itself, and is never put back on a login that refused it.

`test/browser/tabs-part.mjs` walks it. With `--door` it runs against the
runner's real end (`crates/rtc`'s `door` example) instead of the stand-in:

```sh
cargo build --manifest-path ../../Cargo.toml -p farcooler-rtc --example door
node test/browser/walk-reconnect.mjs daemon --part tabs --door ../../target/debug/examples/door --fake-daemon <fake_daemon>
```

The connect screen lists every runner of the account (`runner-choice.ts`,
ov-1873). Each one this browser opens is asked whether it answers: an offer
through the relay, ended as soon as the runner replies (`reach` in
`tunnel.ts`), with no passkey touch and nothing sent to its sshd. When the
runner the page opens on doesn't answer, the screen says so, and any other has
its own Connect. `test/browser/runner-choice-part.mjs` walks it at a phone's
and a laptop's width.

The shell's `connect-src` is `'self'` alone: no browser engine holds an ICE
server to that directive, so the TURN host is not listed (ov-1590). The whole
policy, and why each directive is what it is, is `shellCsp` in
`src/headers.ts`.

`test/browser/paths-part.mjs` walks the direct, relayed and changed-network paths
in Chromium, WebKit and Firefox against a stub relay (`rtc-stub.mjs`) and a
local TURN server (`crates/turnsrv`):

```sh
cargo build --manifest-path ../../Cargo.toml -p farcooler-turnsrv
node test/browser/walk-reconnect.mjs engines --turnsrv ../../target/debug/turnsrv --fake-daemon <fake_daemon>
```

`--cloudflare FILE` adds Chromium with its own UDP blocked, relayed through
real Cloudflare over TLS on 443. FILE holds short-lived credentials from
`generate-ice-servers`. CI doesn't run it, and `--engines none` runs it alone
(ov-1558).

Playwright's WebKit gets no server-reflexive candidate from any STUN server,
so the WebKit walks always relay (ov-1558).

Playwright's Linux WebKit, which CI runs, is built without WebAuthn. The walks'
software passkey then also supplies `PublicKeyCredential`, and `paths-part.mjs`
prints a line saying so. Without it, the page stops at "This browser can’t use
passkeys" before any connection is tried (ov-1553).

## Session keys

A passkey signs in to a runner once; then `session-key.ts` (ov-1899) has the
runner enroll a non-extractable WebCrypto key, kept in IndexedDB under
`session:<runner id>`, and later connections sign with that for 7 days, with no
touch. `SessionKeys.signIn` is the one place that picks between them. On a
login the SharedWorker makes for every tab, the tab that asked signs with the
key, as it does with the passkey; the worker never holds it. If sshd
refuses the key, crates/web asks for the passkey on the same connection, and that
touch enrolls the next key. After `farcooler join`, the runner has the first key
already: They Match's touch asked for it (`join-session.ts`, ov-2036), and the page
waits for `join/state` to say the runner has let it in. A browser that takes its
runners back with a synced passkey signs in with that same touch
(`restore-login.ts`). Until then it only has the relay's word for which host it
dialed, so a login that comes back accepted with nothing signed is refused, there
and in `crates/web/src/ssh.rs`. When its runner can't be reached, the next Use Passkey asks
with no dial first, inside its click, so the runners come back all the same. A page with a live key connects without waiting for a
click. The rules are the runner's (`crates/daemon/src/enrollment/session_keys.rs`),
and what the key is worth to an attacker is in
[the design](../../docs/farcooler-design.md), "A browser's session keys".
`test/session-key.test.ts` covers the choice, and the `revoke` part walks it
against a real sshd.

A phone's key can last until it is revoked (ov-2167). `devices.ts` lists those
apart, under Phones: one row for each phone, by the `phone` its keys carry on every
runner, and one Revoke for all of them. The web client never asks a runner to
keep a key: a browser has nothing to show for one.

## Saved recovery copies

Settings' **Saved Copies** (the sidebar's Settings, ⌘,) lists the signed-in account's passkey credential
ids, marks this browser's passkey, and lets the owner clear any copy, including
unreadable junk. Clearing removes recovery for every browser sharing that
passkey; it does not revoke the passkey or remove local runners. An active
browser can save again after its next touch.

A passkey touch leaves a readable shared copy alone. Local changes merge the
copy's authenticated runners with local runners (only changed local entries
replace a shared grant), and compare the previous ciphertext at the relay before writing.
Conflicts re-read and merge again, up to three attempts. Failed reads never
trigger an overwrite. A failed or timed-out Sign Out deletion offers Retry
Delete or Sign Out Anyway and explains that recovery may remain.
