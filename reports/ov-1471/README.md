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

After that, `farcooler-canary web` alone opens it again.

The script needs cargo (from rustup), Node with npm, tmux, git, and binaryen's `wasm-opt`. If any is missing, it says which one and how to install it. It installs the wasm-bindgen CLI that Cargo.lock pins into its own build cache.

Verified on macOS from this branch, with `PREFIX` and `FARCOOLER_HOME` pointed at a scratch directory and `--no-open --port 0`. It built, installed both binaries and the client, started the installed `farcoolerd-canary`, and served the page marked as local. The launch token it printed traded for a session (200). It was not run end to end on Linux, where the build steps are the same ones CI already runs.

Arguments after the script's name go to `farcooler web`:

- `--port N` serves on port N. The default is fixed per channel (stable 47820, preview 47821, canary 47822, local 47823), so the bookmark and the kept session stay valid. `0` picks a free port.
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
  - The page POSTs the launch token to `/local/session` and receives a session token that lasts 30 days. It keeps that token in this origin's localStorage, which no page on another port can read.
  - It offers the session token as a WebSocket subprotocol beside `farcooler.v1`.
  - The bridge stores only SHA-256 digests of tokens, in a 0600 file under the core's runtime directory.
  - Running `farcooler web` again while a bridge is already up mints a new launch link for that bridge instead of failing on the busy port.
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
| Kept session | A bookmark reopens on the kept session; a used launch token opens nothing in another browser context |
| Workday | Picks a checkout and starts Codex; tmux degrades and recovers on the same connection; a lost terminal is recovered; a second tab is read-only; the native input pipe takes over with the draft kept |
| Browser reconnect | The bridge is stopped and started on the same port under the open page, which reconnects with Reconnect |
| Workday, cont. | Answers Needs You, reads the committed diff, follows the landing in Plan, and runs the shared terminals walk (`terminals-walk.mjs`, now also used by csp-check.mjs): a shell in a chosen worktree, a restarted shell, Claude Code with a chosen model, and a restarted orchestrator |

A second scenario restarts the daemon and checks replay. It uses a fresh core with stub agents and a worktree with a shell. The page types `before-7`, then `farcooler daemon stop` runs. The page reconnects, the bridge starts the daemon again, and the test confirms that the reattached shell's replay frames carry `before-7` and that `after-8` can be typed.

Results:

- **macOS** (Darwin 27.2, arm64): passed.
- **Linux** (Ubuntu 24.04 arm64 in a Lima VM, tmux 3.4, musl debug builds): passed with the same output. No core, bridge or tmux server was left running afterward.
- **CI:** the suite is a new step in the `web-bundles` job on ubuntu-latest, "Walk a workday on a local core". It reuses the binaries the hosted workday step builds. It runs on the first push of this branch.

Each check was broken on purpose to confirm it can fail:

- When the bridge bound `0.0.0.0`, both scenarios failed with "listens beyond loopback: *:PORT".
- When the bridge accepted any token, the run failed with "a made-up token is refused".

Unit tests:

- crates/web `a_local_core_opens_a_channel_per_session` drives `LocalLink` over real SSH channel streams to the fake runner. The control session goes on the first stream and a pane opens a second one.
- `local_web_tests.rs` covers the Host, Origin and token verdicts, request parsing, and the session store's single use, expiry and file mode.
- `test/local.test.ts` covers the page's token trade and its WebSocket channel.

## WSL2

Not run: no Windows machine was available. **ov-1639** ("Web: local mode verified under WSL2") tracks it. Nothing in the design is Linux-distribution- or kernel-specific. What could differ under WSL2:

- **A Windows browser reaching the bridge.** WSL2 forwards `127.0.0.1` from Windows into the distribution. This is on by default in NAT mode and also works in mirrored mode. The Host check requires exactly `127.0.0.1:P`. A browser that reaches the bridge by another name, such as the distribution's IP, gets 421 on purpose.
- **Opening the browser.** Under WSL (`WSL_DISTRO_NAME` set), `farcooler web` tries `wslview` first, then `cmd.exe /c start ""`. If both fail, it prints the address to open.
- **The suite inside WSL** with headless Chromium should behave as it does on Linux.

## Decisions taken without asking

- **A loopback bridge in the CLI, not a new service.** `farcooler web` runs in the foreground and starts the daemon itself, so there is nothing new to install, register or remove. A login item or systemd unit can run it later.
- **Tokens even on loopback.** Any local process or page can reach 127.0.0.1. The fragment launch token, the session token and the Host and Origin checks keep other pages and other users' processes out. The daemon then admits the bridge as the owner, as it admits the owner's own CLI.
- **Fixed ports per channel**, so a bookmark and its kept session survive restarts. `--port 0` remains for tests.
- **Canary for the install script**, because a build of main is canary. The installed names are channel-suffixed, so they don't collide with a stable install.
