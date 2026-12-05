# ov-1471: a local core with a local web client

This is step 5 of the parity order in [reports/ov-1439/parity.md](../ov-1439/parity.md). `farcooler web` serves the web client on 127.0.0.1 from this computer. The page reaches this computer's own core with:

- no account, relay or passkey;
- no SSH;
- no network port beyond loopback.

The owner decided this on Nov 26: a plain browser against a local service, with no Electron.

## Install and first run

From a clean checkout, on Linux, on macOS, or in Linux under WSL2:

```sh
scripts/local-web.sh
```

The script does four things:

1. It builds the browser module, the web client, the CLI and the core as the canary channel.
2. It installs `farcooler-canary` and `farcoolerd-canary` into `~/.local/bin`, and the client into `~/.local/share/farcooler-web`.
3. It starts the core.
4. It opens Far Cooler in your browser.

After that, `farcooler-canary web` alone opens it again. Run it each time: each run serves on a new port, so there is no bookmark to keep (see "The boundary between OS users" below).

The script needs cargo (from rustup), Node with npm, tmux, git, and binaryen's `wasm-opt`. If any is missing, it says which one and how to install it. It installs the wasm-bindgen CLI that Cargo.lock pins into its own build cache.

Verified on macOS from this branch, with `PREFIX` and `FARCOOLER_HOME` pointed at a scratch directory and `--no-open --port 0`, before the Dec 4 change that removed `--port`. The script's build and install steps didn't change with it. It built, installed both binaries and the client, started the installed `farcoolerd-canary`, and served the page marked as local. The launch token it printed traded for a session (200). It was not run end to end on Linux, where the build steps are the same ones CI already runs.

Arguments after the script's name go to `farcooler web`:

- `--no-open` prints the address instead of opening a browser.
- `--assets DIR` serves a different build.

## How it works

```
browser ──http/ws 127.0.0.1:P──▶ farcooler web (bridge) ──unix socket──▶ farcoolerd ──▶ tmux -L farcooler-<install id>
```

- **One origin.** The bridge serves the same build the hosted site serves, from `http://127.0.0.1:P`. It adds `<meta name="farcooler-local">` to index.html. The page sees the meta tag and skips the account, the relay and SSH. Everything after the connection is the hosted page's own code: the reconnector, the panes and their replay, the writer lease, Needs You, the diff, and the Plan.
- **One WebSocket per channel.** Each WebSocket to `/wire` is spliced to the daemon's Unix socket. crates/web's `connectLocal` runs the ordinary session over these channels: the first channel carries control, and each pane opens another (`local::LocalLink`, an `ssh::Exec` that opens a WebSocket instead of an SSH channel). The liveness link watches every channel the same way it watches a tunnel.
- **The daemon starts on demand.** It starts when the bridge starts. It starts again when a channel finds the socket gone: after `farcooler daemon stop`, a crash, or an update.
- **Tokens.**
  - `farcooler web` mints a single-use launch token that lasts 10 minutes. It hands the token to the browser in the URL fragment, which no server or log sees.
  - The page POSTs the launch token to `/local/session` and receives a session token. It keeps that token in this origin's localStorage, so a reload or a second tab in the same run opens without a new link.
  - It offers the session token as a WebSocket subprotocol beside `farcooler.v1`.
  - The bridge stores only SHA-256 digests of tokens, in a 0600 file under the core's runtime directory.
  - Running `farcooler web` again while a bridge is up mints a new launch link for that bridge, once the bridge proves it is the owner's (below).
- **The boundary between OS users.** Another OS user on this computer can reach 127.0.0.1, and while no bridge holds the bridge's port, that user can listen on it. A page they serve there has the bridge's own origin. It can read everything the page kept in that origin's storage, and it can register a service worker there that would see the next launch link opened on that origin. Port and origin checks can't stop this, because it is the same port. So the bridge keeps no secret past its run, and it never serves on an origin a page has used before:
  - **Every token dies with its run.** A bridge's start drops every token an earlier run gave, including runs that crashed without cleaning up. Its exit (Ctrl-C or SIGTERM) drops its own. A token read off the page during an outage opens nothing on the next run.
  - **Each run takes a port no earlier run served on.** The bridge binds a free port, checks it against the ports earlier runs used (the newest 4096, kept beside the tokens), and tries again if it matches. A squatter's page or service worker on an old origin never sees a new launch link, because new links never go to old origins.
  - **A running bridge must prove itself.** The token file also holds the running bridge's port and a random secret. The runtime directory is 0700, so no other user can read either. A second `farcooler web` sends a fresh nonce to `/local/hello` and accepts the bridge only if it answers with a SHA-256 proof of the secret over that nonce. A server that can't answer, such as a squatter on the port of a crashed run, is never sent a launch token or opened in the browser. The command starts a new bridge on a new port instead.
  - **What is still possible.** If you open an old Far Cooler address while a squatter holds it, you load the squatter's page. It can show you anything, but it can't reach your core: everything it can read is dead, and new links never go to its origin. One case is outside this boundary. A website you visit could make your browser load a port another user is holding, before Far Cooler ever uses that port. If that port were later the one a run picked, that user's service worker could catch the launch link. This needs a hostile local user, a hostile website and a port collision all at once. Chromium's Private Network Access rules increasingly block public sites from loading loopback addresses.
- **What is refused.**
  - A Host other than exactly `127.0.0.1:P` gets 421, which blocks DNS rebinding. `localhost:P` is redirected to `127.0.0.1:P`.
  - Any other Origin on a WebSocket or POST gets 403.
  - A missing or made-up token gets 403.
  - A body to `/local/session` that is not `application/json` is refused, so a cross-site form cannot be a "simple request".
  - The page's CSP is the hosted shell's, with `worker-src 'none'` and `form-action 'self'`.
- **Isolated tmux.** Each core runs its own tmux server, `tmux -L farcooler-<install id>` with its own config, so a person's own tmux sessions are never touched. This was already true and is unchanged.
- **The Mac app is unchanged.** Nothing in the daemon changed. The CLI gained a command, and the web client gained a mode that only the bridge's meta tag turns on.

## Tests

`services/web/test/browser/local-workday.mjs` is the step 4 workday suite run against a real `farcooler web` bridge and a real core. The core is the same `web_workday_runner` the hosted suite uses. Chromium blocks every request that doesn't go to 127.0.0.1 and counts it as a failure. The suite also fails on any CSP violation.

The workday run:

| Check | What it does |
|---|---|
| Offline, no account | Opens with only the launch token, with every off-host request refused |
| Loopback only | `lsof` (falling back to `ss`) lists every socket the bridge and the core listen on; anything that isn't 127.0.0.1 or ::1 fails |
| Refusals | The page's own token opens a channel; a made-up token, no token, another origin, and another Host are each refused |
| Relaunch and kept session | A second `farcooler web` mints a working launch link for the running bridge; the address reopens on the token kept in this run; a used launch token opens nothing in another browser context |
| Workday | Picks a checkout and starts Codex; tmux degrades and recovers on the same connection; a lost terminal is recovered; a second tab is read-only; the native input pipe takes over with the draft kept |
| Browser reconnect, past a squatter | The bridge is killed under the open page without ending its run, and a squatting server takes its port. A bookmark loads the squatter's page, which reads the kept session token. `farcooler web` then asks the squatter to prove the run's secret, gets no proof, and starts a bridge on a new port. That bridge refuses the stolen token on `/wire` and `/local/session`, even with forged Host and Origin headers. The old tab says to run `farcooler web`, and the new launch link brings back the selected terminal with the writer lease |
| Workday, cont. | Answers Needs You, reads the committed diff, follows the landing in Plan, and runs the shared terminals walk (`terminals-walk.mjs`, now also used by csp-check.mjs): a shell in a chosen worktree, a restarted shell, Claude Code with a chosen model, and a restarted orchestrator |

A second scenario restarts the daemon and checks replay. It uses a fresh core with stub agents and a worktree with a shell. The page types `before-7`, then `farcooler daemon stop` runs. The page reconnects, the bridge starts the daemon again, and the test confirms that the reattached shell's replay frames carry `before-7` and that `after-8` can be typed.

Results:

- **macOS** (Darwin 27.2, arm64): passed, including after the Dec 4 change (squatter, relaunch and run-scoped tokens).
- **Linux** (Ubuntu 24.04 arm64 in a Lima VM, tmux 3.4, musl debug builds): passed with the same output before the Dec 4 change. No core, bridge or tmux server was left running afterward. The changed suite was not re-run in a VM. Its Linux run is the CI step below.
- **CI:** the suite is a new step in the `web-bundles` job on ubuntu-latest, "Walk a workday on a local core". It reuses the binaries the hosted workday step builds. It runs on the first push of this branch.

Each check was broken on purpose to confirm it can fail:

- When the bridge bound `0.0.0.0`, both scenarios failed with "listens beyond loopback: *:PORT".
- When the bridge accepted any token, the run failed with "a made-up token is refused".
- When a new run kept the earlier run's sessions, the run failed with "the stolen token is refused by the next run: 101". The unit test `every_token_dies_with_its_run` failed too.
- When `farcooler web` trusted any server that answered `/local/hello`, `only_the_bridge_holding_the_runs_secret_is_sent_a_launch` failed.

Unit tests:

- crates/web `a_local_core_opens_a_channel_per_session` drives `LocalLink` over real SSH channel streams to the fake runner. The control session goes on the first stream and a pane opens a second one.
- `local_web_tests.rs` covers the Host, Origin and token verdicts, request parsing, and the session store's single use, expiry and file mode. It also covers request targets that aren't paths, which get 400 before any redirect. It checks that every token dies with its run and that ports are remembered. Last, it runs a fake hello responder against the real bridge's handler: only the real one is accepted.
- `test/local.test.ts` covers the page's token trade and its WebSocket channel.

## WSL2

Not run: no Windows machine was available. **ov-1639** ("Web: local mode verified under WSL2") tracks it. Nothing in the design is Linux-distribution- or kernel-specific. What could differ under WSL2:

- **A Windows browser reaching the bridge.** WSL2 forwards `127.0.0.1` from Windows into the distribution. This is on by default in NAT mode and also works in mirrored mode. The Host check requires exactly `127.0.0.1:P`. A browser that reaches the bridge by another name, such as the distribution's IP, gets 421 on purpose.
- **Opening the browser.** Under WSL (`WSL_DISTRO_NAME` set), `farcooler web` tries `wslview` first, then `cmd.exe /c start ""`. If both fail, it prints the address to open.
- **The suite inside WSL** with headless Chromium should behave as it does on Linux.

## Decisions taken without asking

- **A loopback bridge in the CLI, not a new service.** `farcooler web` runs in the foreground and starts the daemon itself, so there is nothing new to install, register or remove. A login item or systemd unit can run it later.
- **Tokens even on loopback.** Any local process or page can reach 127.0.0.1. The fragment launch token, the session token and the Host and Origin checks keep other pages and other users' processes out. The daemon then admits the bridge as the owner, as it admits the owner's own CLI.
- **Sessions die with the bridge, and each run gets a new port** (review of Dec 4). The first review found that a fixed port let another user squat the origin while the bridge was down and steal the kept 30-day session. Of the fixes it offered, all three are combined here. Run-scoped tokens alone would leave a squatter's service worker on the fixed origin able to catch the next launch link, and a new, never-used port per run closes that. The cost is that there is no bookmark: `farcooler web` is how you open Far Cooler, and a bridge restart needs that command again. `--port` was removed.
- **Canary for the install script**, because a build of main is canary. The installed names are channel-suffixed, so they don't collide with a stable install.
