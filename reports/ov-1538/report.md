# ov-1538: the Go tunnel and the Go toolchain are deleted

The last ticket of the WebRTC cutover (`reports/ov-1502/report.md`, section 5).
Browsers reach runners over a WebRTC data channel (ov-1534 to ov-1537), so the
Go tunnel, its build scripts, its CI jobs and the node keys it admitted by are
gone. Base: `a9b81ce3d`, rebased onto `ead2129d2`, `13fc96f95` and now
`4fe3cc216`; the before counts below are rerun on `4fe3cc216`.

The owner put deletion first on Dec 5. Landing waits for ov-1657 (the runner's
refusals on the real path), and the orchestrator holds the ticket there.

## 1. Grep counts, before and after

Counted by `reports/ov-1538/counts.sh <rev|WORKTREE>`. "Lines" is matching
lines and "files" is files with a match.

The count leaves out recorded history: the content of past runs is evidence of
what happened then, and rewriting it would falsify it. Left out:

- `reports/` and `.claude/agent/reports/`: past tickets' reports
- `test/fixtures/landing-gate/`, `scripts/fixtures/` and `test/fixtures/plan-*.json`: recorded gate output and plans
- `scripts/ov-1326-report.md` and `scripts/rust-select-landings.json`: a past report and the dataset of past landings
- `proto/baseline/canary.proto`: the wire canary shipped, maintained by CI
- `crates/core/captures/`: recorded terminal screens

The Go file count covers the whole tree, `reports/` included.

| Pattern | Before (lines) | Before (files) | After (lines) | After (files) |
| --- | ---: | ---: | ---: | ---: |
| Go source files (`.go`, `go.mod`, `go.sum`) | 16 files | | **0** | |
| `tailcat`, any case | 892 | 134 | **0** | 0 |
| DERP (`derp`, `derper`, `derp_map`, `derp-hosts`) | 314 | 44 | **0** | 0 |
| `FARCOOLER_DERP_MAP` | 23 | 9 | **0** | 0 |
| `actions/setup-go` | 13 | 7 | **0** | 0 |
| `go build` / `go mod` in scripts (`scripts/`, `.github/`) | 17 | 7 | 2 | 1 |
| `tunnel-e2e`, `tunnel-smoke`, `tunnel-helper` | 58 | 25 | **0** | 0 |
| the helper binary (`farcooler-tunnel`, `tunnel_binary`) | 51 | 18 | **0** | 0 |
| `allowlist.rs` | 5 | 4 | **0** | 0 |
| `conn_blob`, `connBlob` | 125 | 38 | 2 | 1 |
| node key (`node_key`, `nodeKey`, `node-key`, `nodekey`) | 914 | 134 | 73 | 16 |
| `runner pipe` | 54 | 20 | 7 | 4 |
| the pipe module (`pipe::`, `PipeStream`, `argv_is_a_runner_pipe`) | 19 | 6 | **0** | 0 |
| `Reach::Pipe` | 5 | 3 | **0** | 0 |
| the pipe's trouble (`SshError::Tunnel`, `pipeFailed`, the `"tunnel"` word) | 29 | 7 | **0** | 0 |

Every remaining line is deliberate:

- **`conn_blob`: 2 lines in `proto/farcooler.proto`.** These are `reserved`
  entries, so the name can never be reused with another meaning on the wire.
- **Node key: 73 lines.**
  - `proto/farcooler.proto` (9 lines): `reserved` entries for
    `client.set_node_key` and its fields.
  - `crates/fence/src/node_key.rs`, `crates/daemon/src/enrollment/node_keys.rs`
    and their callers: the start-time migration that takes `--node-key` off
    lines written while the tunnel existed (section 4), and its tests.
  - Tests that assert a line carries none: `a_pairing_writes_only_the_client_and_scope.rs`,
    and `RemoteConversationTests.swift` (`!enroll.contains("--node-key")`).
  - `services/relay`: devices that sign a `nodeKey` (older Mac builds still in
    use) are still accepted, and the key is ignored. The `device_keys.node_key`
    column stays because relay migrations are additive only. The shared
    fixture `device-proof.json` keeps an old client's certificate for that
    path.
  - `RunnerReachTests.swift`: Tailscale's own peer keys in a recorded
    `tailscale status --json`. They aren't ours.
- **`runner pipe`: 6 lines.**
  - `SshConfigEntries.swift` and its test in `JoinApplyTests.swift`: a fence
    entry an older build wrote with `ProxyCommand <cli> runner pipe <id>` is
    recognized and dropped on the next write (section 2).
  - `a_remote_runner_is_reached_over_plain_ssh.rs`: the module doc saying the
    command is gone. The test beside it asserts that `runner pipe` is no longer
    a subcommand.
- **`go build` / `go mod`: 2 lines, both in `scripts/actionlint.sh`.** This
  is the one Go toolchain step left, kept on purpose. It builds third-party
  actionlint from source with our `queue:` patch
  (`scripts/actionlint/queue.patch`); a stock release binary rejects the
  `queue:` key our workflows use, so it can't stand in. It is not our Go, and
  no CI job runs it. The landing gate does: `landing_policy.py` adds it as the
  wire step "Workflow lint" for any lane that edits a workflow, so landing such
  a lane still needs Go on the machine (with `go mod download`, then
  `GOPROXY=off`). The count is scoped to `scripts/` and `.github/` because
  elsewhere the words appear as English ("go build the file", "go install it").
- **The browser's word "tunnel"** (`services/web/src/client/tunnel.ts`) names
  the WebRTC link. It has nothing to do with the deleted tunnel.

## 2. What was deleted

| | Removed |
| --- | --- |
| `crates/tailcat` (Rust and Go) | 5,394 lines |
| Go, everywhere (`crates/tailcat/go`, two Go TURN test servers, the ov-1502 spike's) | 4,012 lines in 16 files |
| Whole diff (`4fe3cc216..` this branch) | 306 files, +3,827 / −21,897 (net −18,070). The +3,827 includes 1,052 lines of new Swift tests (section 6) |
| The client's runner pipe (review round 1) | 18 files, +85 / −440 (net −355), `reports/` left out; `pipe.rs` alone is 215 |

By language, same range: Rust +1,716/−9,955, Swift +1,431/−5,251 (1,052 of
the added lines are the new tests in section 6), Go −3,589 (plus `go.mod` and
`go.sum`), workflow YAML +15/−421, shell +55/−717, Python +36/−209 and
Markdown +35/−748 (this report left out).

Deleted:

- **CI:**
  - `.github/workflows/tunnel-e2e.yml`
  - the `tunnel` and `tunnel-helper` jobs in `ci.yml`
  - `actions/setup-go` in `ci.yml`, `canary.yml`, `linux-binaries.yml` and `release.yml`
  - the bundle's tunnel and linkage checks
- **Scripts:** `build-tailcat.sh`, `build-tunnel-helper.sh`, `build-derper.sh`,
  `tunnel-e2e.sh`, `tunnel-smoke.sh` and `macos-bundle-native-test.py`.
  `derp-hosts-check.py`, `derp-hosts.yml` and the DERP hosts in the CSP had
  already gone with ov-1536.
- **The daemon:**
  - `allowlist.rs`, `rendezvous.rs`, `tunnel_gate.rs` and `build.rs`
  - the `tailcat` and `tailcat-helper` features
  - `FARCOOLER_DERP_MAP`
  - `client.set_node_key`, reserved in the proto
  - seven tunnel test files and their DERP server support
- **The client:**
  - `farcooler_client_mint_node_key`
  - the `node_key` argument of `farcooler_client_ceremony_offer`
  - `Reach::Tailcat`
  - the `token` and `derp_map` config keys: a stored config naming a token is
    refused with "pair it again"
  - the node key in device certificates. The signed statement keeps its fixed
    `node none` line, which the relay checks byte for byte.
  - the runner pipe, the Mac's `ProxyCommand` route, which nothing could reach
    once the Mac app's tunnel route went: `pipe.rs` and its SIGPIPE test,
    `Reach::Pipe`, the `pipe` config key, and `SshError::Tunnel` with its
    `tunnel` trouble word, which only the pipe raised. AgentKit's
    `RunnerTrouble.pipeFailed` and the fixture's `tunnel` entries went with it.
    The `pipe` key gets no refusal of its own, unlike `token`: the Mac app
    and the core ship in one bundle, and no app built on this core sends it.
- **The CLI:** `runner mint-node-key`, `runner store-node-key` and the tunnel
  helper in the Linux archive. The standalone Linux runner that landed in
  ov-1659 carried `farcooler-tunnel` as a fourth required binary; it is gone
  from `standalone_linux.rs`, `install-linux-runner.sh`,
  `package-linux-runner.sh` and their two tests. It never had a link in
  `~/.local/bin`; older release directories keep their copy, and nothing runs it.
  **One-time cost:** a Linux runner installed from an ov-1659 build updates
  with that build's own installer, which asks the archive for
  `farcooler-tunnel` by name, so its `tar -x` fails on the first archive
  without it and the update stops. Rerunning the current installer
  once fixes it. ov-1659 landed on Dec 6, hours before this rebase, so few
  runners can carry that installer. Shipping a placeholder binary to spare
  them would keep a tunnel name in every archive, which the acceptance rules
  out.
- **The web client:**
  - `crates/web/src/nodekey.rs`
  - the node key in the browser's stored device and the sealed copy: an old
    copy that holds one still opens, and the key is ignored
  - the fake tunnel helper in `csp-check.mjs`
- **The Mac app and AgentKit:**
  - the tunnel route, Mac node identity, node-key registration and
    rendezvous settings
  - the "Connecting through Tailcat failed" alternative-route prompt
  - the `~/.config/farcooler/<channel>/bin/farcooler` link the tunnel's
    `ProxyCommand` named. Hooks run the `~/.local/bin` links and never used it.
  - a tunneled runner's entry in Far Cooler's `~/.ssh/config` block. An older
    build wrote it with a `ProxyCommand ... runner pipe <id>` line and no
    address. Read as an address, it keyed as `direct:user@:22` and was
    re-rendered on every write as "a runner reached at its address". Now
    `SshConfig.entries` drops it, so the next write leaves it out
    (`aTunneledEntryAnOlderBuildWroteIsDroppedOnTheNextWrite`).
- **Docs:** the 2026-08-31 spike findings, and the tunnel sections of
  `releasing.md`, `runners.md`, `farcooler-design.md` and `CONTRIBUTING.md`.
  `runners.md` and the design doc now describe the WebRTC path.

## 3. What replaced what

- **The ceremony is version 3.** A browser's runner is granted as
  `Reach::Relay`, which carries nothing. The browser finds the runner in the
  account's directory, and the relay signals the session. On v2, the browser's
  grant carried a tunnel token the page no longer dialed with.
  - A v2 page and a v3 runner refuse each other with `version`, which tells
    the person to update, rather than failing on a field.
  - The web bundle and the runner CLI should therefore reach canary close
    together.
- **The Go TURN test servers are replaced by `crates/turnsrv`**, a small Rust
  TURN server that does UDP, TCP and TLS. It is built from crates the
  workspace already compiles. It stands in for Cloudflare TURN in
  `crates/rtc/tests/relayed_paths.rs` (`scripts/rtc-paths.sh`) and in the
  browser walk `rtc-walk.mjs`.
  - All 6 relayed-path tests pass against it.
  - With its permission check broken on purpose, 5 of the 6 fail. The
    remaining test checks that an untrusted TLS server gives no path, so it
    passes either way.
- **`tunnel-e2e`** is replaced by the WebRTC end-to-end tests that are already
  on main: `relayed_paths`, `cloudflare_turn` and the browser walks.

## 4. Node keys on `authorized_keys` lines

- **New lines carry none.** `a_pairing_writes_only_the_client_and_scope.rs`
  enrolls through the real RPC and asserts the line has no `--node-key`.
- **Old lines lose theirs.** Lines enrolled while the tunnel existed end their
  forced command with `--node-key <43 chars>`. sshd still runs those lines and
  the daemon ignores the flag, so those devices keep logging in.
  - At start, the daemon rewrites each such line once without the flag
    (`enrollment::strip_node_keys`, `fence::without_node_key`).
  - It rebuilds the line from the parsed key through `key_a_line`. It never
    splices text.
  - Only the exact spelling this product wrote is touched. A hand edit, an
    unknown scope or a passkey line the fence would refuse is left as it was.
  - A file with none gets no write and no backup.

**Not done here: enrolling a new web device end to end on a real runner**
(acceptance line 3, second half). It needs the owner's passkey browser and a
canary deploy of this build, and the builder may not deploy. Until then the
evidence is the tests below. CI's browser walks
(`csp-check.mjs --join`, `rtc-walk.mjs`) cover the join on isolated runners;
they need CI's Linux wasm toolchain, so they weren't run here.

## 5. CI minutes saved per run

Measured on main's run 47557846516 (`be58803da`, a full run).

| Where | What goes | Seconds |
| --- | --- | ---: |
| `Tunnel (Go)`, Linux job | the whole job (setup-go, gofmt, vet and test) | ~40 |
| `Tunnel helper (Go)`, Linux job | the whole job (setup-go, vet and test without cgo) | ~45 |
| `Rust (ubuntu-24.04)` | tailcat clippy, check and nextest steps; daemon `tailcat`/`tailcat-helper` clippy, check and tests | 266 |
| `Rust (macos-latest)` | the same steps on macOS | 336 |
| `Swift (app build + bundle checks)`, macOS | setup-go, the bundle linkage check, and the tunnel-linked check | 58, plus the Go archive build inside "Build Far Cooler.app" (not timed separately) |
| `Web bundles and browser checks`, Linux | setup-go | 10, less the new `cargo build -p farcooler-turnsrv` (to be measured on the first CI run) |

- **Per push:** about 12.6 runner-minutes, about 6.6 of them on macOS.
- **Also removed:**
  - the scheduled `tunnel-e2e` workflow (macOS)
  - setup-go and the Go builds in `canary.yml`, `linux-binaries.yml` and
    `release.yml` (each release run)

## 6. Verification on this machine

- **Clippy:** `cargo clippy --workspace --all-targets -- -D warnings` is clean.
- **Workspace crates:** fence, ceremony, protocol, client, rtc, workflow,
  transport, core, daemon-contracts and turnsrv. 1954 of 1958 pass.
  - The 4 failures are `against_a_real_daemon` permission-hook tests. They fail
    the same way at `a9b81ce3d`, so they are a hook problem on this machine,
    not this change.
- **Daemon and CLI:** 4887 of 4896 pass. The 9 failures (hook and quarantine
  tests) fail the same way at `a9b81ce3d`.
- **`crates/web`:** 97 pass. The wasm `farcooler-client` check passes.
- **Services:** `services/relay` 879 + 44 pass, and `services/web` 475 + 53
  pass. All the `tsc` checks pass.
- **Relayed paths:** `scripts/rtc-paths.sh` 6/6 (section 3).
- **Swift suites at `a4e4eb6e5`:** this is the landing gate's Swift step
  (`apps/macos/test.sh` with `FARCOOLER_MAC_TEST_AGENTKIT=1`).
  - AgentKit: 2,066 of 2,066 pass. `swift-test-guard: 2066 tests ran (floor 2066)`.
  - Mac app: 1,956 of 1,956 pass. The floor is 1,939.
  - Build output went to scratch, so `FARCOOLER_BIN` pointed the real-CLI
    tests at that build. Without it, 6 of those tests fail on a missing CLI.
  - **Open: both Mac runs exited 1 on the process guard, though no test
    failed.** Each time, one scratch `farcoolerd` was still running after
    `swift test` and had exited a second later (2 of 2 runs, PIDs 21619 and
    88135).
    - `ci-flake-tally.py` already counts "LEAKED farcoolerd" as a flake
      category.
    - I didn't run the base the same way, so it's unknown whether this branch
      causes the leak or this machine's setup does: a build under
      `$FARCOOLER_SCRATCH` with `FARCOOLER_BIN` set, at load around 20.
    - The landing gate's own Swift step will show it.
- **Test floors are kept, not lowered:** Mac 1,939 (unchanged) and AgentKit
  2,066 (was 2,054).
  - Deleting the tunnel removed 66 Mac and 32 AgentKit tests. Each tested code
    this branch deletes, so none could be restored.
  - The manager's finding (4b385d89) asked for the floors to be lowered to
    1,873 and 2,022. That isn't possible: the gate's `--no-drop` rejects any
    floor below the landing base, and that is what failed landing group 11441.
  - Instead, the branch adds 126 mutation-checked tests of shipping code that
    had none. For each one, its code was broken on purpose, the test went red,
    and the code was put back exactly. No waiver is needed.
  - `test-floor-check.py --base 2959135ad`, with and without `--no-drop`,
    passes: Mac floor 1,939 with drift +1, AgentKit floor 2,066 with drift 0.
- **Added AgentKit tests** (44, in `apps/shared/AgentKit/Tests/AgentKitTests/`,
  commit `ab076f8df`):
  - `RunnerRefusalWordsTests` (5): the add-limit and mid-upgrade refusals
  - `TicketStageTests` (5): ticket stages
  - `PlanRulingStateTests` (6): ruling state and ordering
  - `PlanGlyphAndSpanTests` (7): plan spans and card glyphs
  - `AgentTrayActivityTests` (5): the tray's activity line
  - `PlanAgentRoleTests` (2): agent roles
  - `PlanTrendTests` (3): theme trend bars
  - `DirectoryJoinTests` (3): which teams a runner may join
  - `FilesNormalizedTests` (4): path normalizing
  - `AgentEventFlagsTests` (4): config switches, queued-prompt pictures and
    the dead-link probe
- **Added Mac tests** (82, in `apps/macos/Tests/CeremonyTests/`, commits
  `4b36398e9` and `a4e4eb6e5`):
  - `PaneLayoutModelTests` (33): dividers and how far they move, neighbors,
    drop edges, decoding, the drag in progress, cell geometry
  - `WorktreeNamingTests` (24): worktree and branch naming, and the visit order
  - `PastedImageWordsTests` (15): pasted-image path quoting, and the progress
    and failure sentences
  - `ActionVerbWordsTests` (10): `ActionVerb` (failure lead, subject, which
    verbs settle each other) and `ActionCopy` (refused-before-sending words,
    the connection-failure test, the full failure sentence)
- **Wire job scripts:** proto-lint (all channels), canary-baseline,
  ci-changes, landing-gate, landing-policy, lane-gate, gate-evidence,
  macos-rust-tests, copy-lint, shared-core-lint and the other lints all pass.
