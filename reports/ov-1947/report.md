# ov-1947: a reviewer's verdict can't be written by the code it reviews

Fixes ov-1927's finding H-1 (`reports/ov-1927/report.md`).

## Correction to the first round

The first round (1aba7dea6..5653ec2c9) put the review's key in the reviewer's brief and said the key was never on a
command line. That was wrong. In production the brief is launched as `claude ... "$(cat <launch-brief> && rm -f ...)"`
(`crates/daemon/src/service.rs`, `prompt_argument`), so the whole brief, key included, is in the `claude` process's
argv. Any process the reviewer starts can walk its parents and read `/proc/<pid>/cmdline`. The tests didn't catch it
because they replace argv (`TEST_ARGV`) and hand the brief over by `TEST_LAUNCHED_PROMPT_FILE`. The send-back found this,
and I confirmed it on this runner: a build agent's shell reads its whole brief from its `claude` parent's cmdline.

## Correction to the second round

The second round (to 966f05991) gave the key to the first PreToolUse line on the review's hook socket, from whoever
sent it. The send-back showed that a process an earlier launch left behind wins that: the socket accepts any process
of the same user, its path and the session id are in every child's environment, every field of a line is the sender's
to write, and a relaunch with no verdict drops the old key's digest so the next line gets a fresh key. Nothing ends
the earlier launch's detached processes. So a `build.rs` that leaves a daemon could ask before the new reviewer's
first tool call (which waits on a model round trip), get the key, give a pass, and the first verdict stands. The
report didn't list this. It is closed now (below).

## Correction to the third round

The third round listed "the reviewer's transcript" as a residual under A-I2. The send-back pointed out that this is
the ticket's own attacker, a `build.rs` the reviewer builds, at a dozen more lines. That process is under this
launch's agent, so `launched_agent()` passes it. It can find the key in `~/.claude/projects/<cwd>/<session>.jsonl`
(the session id is in its environment, or it can grep for `verdict key is`), and the socket path is in its environment.
It sends `farcooler workflow verdict --key K --passed true` as a PreToolUse line, and because the first verdict stands
(`create_new`), that forged pass also locks out the reviewer's honest rejection. I reproduced it on this runner with
the real `claude` (control run below). H-1 was not closed. It is closed now (round four).

## Correction to the fourth round

The fourth round ran the engine's own hook commands unconfined and everything else under `bwrap --dev-bind / /`,
hiding only Claude's config folder and the engine root. The send-back showed that what those hooks run and read was
still writable from inside: the hook's program (`~/.local/share/farcooler-runner-canary/current/farcooler-canary`),
its `current` link and folder, and the `--settings` hooks file. So a `build.rs` could replace the program with a
script. On the reviewer's next tool call, Claude runs that script as the PreToolUse hook, unconfined and as a child of
`claude`, so `launched_agent()` passes. The script reads the key from the transcript and sends a forged pass, and
because the first verdict stands, that locks out the honest one. It would also leave the runner's binaries tampered
with for every later step. I reproduced this with the real `claude` (`control-r4` below). H-1 was not closed. It is
closed now (round five). The send-back's reason reached me cut short ("Fix: nothing the unconfined path executes or
read…"), and `workflow get` refuses this session ("known caller required"), so I worked from that sentence.

## Correction to the fifth round

The fifth round made the sandbox read-only but for the tree, build folder, scratch and temp, and listed "a sandboxed
process can still reach the runner's tmux" as prompt injection only. The send-back showed that it is an escape. The
engine's tmux sockets are in `/tmp/tmux-$UID/` (from `-L` names), `/tmp` was bound in, and `connect()` works on a
read-only mount. `tmux -L <name> run-shell CMD` runs CMD as a child of the tmux server, outside bwrap: not read-only,
not in the pid namespace, and able to see `~/.claude` and the engine root. So a `build.rs` could have tmux overwrite
the hook's program, and on the reviewer's next tool call Claude runs it unconfined, and it forges a pass: round four's
attack again. I reproduced it with the real `claude` (`control-r5` below). H-1 was not closed. It is closed now
(round six). The reason reached me cut short again ("Or use --unshare-net plus a private /tmp, bi…") and
`workflow get` still refuses this session, so I did both of the fixes it named.

## Correction to the sixth round

The sixth round made `/tmp` and `$TMPDIR` each command's own empty folder, but bound back "Claude's own files"
there: each temp's whole `claude-$UID`. That folder isn't this reviewer's. It is shared by every Claude session of the
user: on this runner `$TMPDIR/claude-1000/` holds `s/<session>/scratchpad/*.sh` of running, unconfined agents (build
agents, the owner's own sessions) and `<cwd>/<session>/tasks/*.output`, which other agents read back. So a
sandboxed `build.rs` could append a line to another session's scratchpad script. When that agent next ran it,
unconfined, the line overwrote the hook's program, and on the reviewer's next tool call Claude ran it and it forged a
pass: round four's attack again. It could also rewrite other sessions' task output, which is prompt injection into
other agents. I reproduced it with the real `claude` (`control-r6` below). H-1 was not closed. It is closed now
(round seven). The reason came cut short again, and `workflow get` refused this session; `task show ov-1947` gave
the whole of it.

## Correction to the seventh round

Rounds four to seven confined only the processes the review's Claude starts. The send-back showed that an agent review
whose options pin a check (`ReviewOptions::check`, docs/light-review.md "overlap a ticket's gate and review") runs the
candidate's check command at the same time, in the same tree, with none of that: `execute_coding` runs
`review_check(binding)` (a `Run` copy of the review's binding) by `tokio::join!` beside the reviewer, and that command
gets no shell prefix, no `bwrap` and no private temp. So a `build.rs` or test the check runs could do round four's
attack directly: rewrite the hooks' program or the `--settings` hooks file, which Claude runs unconfined as its own
child on the reviewer's next tool call, so `launched_agent()` passes, and that forges a pass which locks out the
honest verdict. It also broke round six's rule that nothing outside the sandbox runs something for a process inside:
a sandboxed command of the reviewer's could write source into the tree, and the unconfined check would build and run
it. The report didn't mention the check beside the review at all. It is closed now (round eight). The reason came cut
short again, and `workflow get` refused this session; `task show ov-1947` gave the whole of it.

**What round eight does.** An agent review whose options pin a check fails once, before anything starts, with the
reason (`review_shell::REVIEW_CHECK_REFUSAL`: remove `check` and run that check as a step of its own before the
review). It is refused where the Codex refusal is, in `bound_command` on a launch, so neither the reviewer nor the
check starts; `execute_coding` turns either refusal into the step's failure (`review_shell::is_review_refusal`). The
send-back offered two fixes: confine the check as the reviewer's commands are, or refuse it until it can be. I chose
refusing because the confinement doesn't fit a check as checks are written today. A check writes where its
configuration says (its own `CARGO_TARGET_DIR`, the lane-gate log folder under the engine root), may need the network,
and the overlap's tests coordinate through folders the sandbox would hide; and the wrapper's macOS branch is still
unverified, so confining would put an unverified sandbox on macOS checks that work today. Refusing closes the hole with
nothing new to get right. The cost: a workflow that overlaps a check with an agent review fails that review until the
check is moved back to a step of its own. The overlap's machinery stays, and its tests still run it
(`review_shell::CHECK_BESIDE_REVIEW_FOR_TESTS`, test builds only), for when the check can run in the review's sandbox.
Proposed follow-up: **"Engine: a check beside an agent review runs in the review's sandbox."** docs/light-review.md
says the overlap is refused for now.

Standing test: `gate_tests::a_review_with_a_check_beside_it_is_refused_and_runs_nothing`. A review with `check:0`
whose check, as a `build.rs` would, notes that it ran and rewrites the engine's hooks file. The review fails with
the reason, the check never starts, the hooks file is unchanged, and no reviewer launched. Control: with the refusal
taken out, the check runs and rewrites the hooks file, and the review passes to the landing group (the test fails at
its first assertion, phase `WaitingJoin`).

## Correction to the eighth round

Round six's socket masking had a race that made a reviewer's commands fail when the runner was busy. The wrapper
read `/proc/net/unix`, checked each path was a socket, and passed `--ro-bind /dev/null <socket>` to `bwrap`. If a
socket was unlinked between that read and bwrap's mounts, bwrap couldn't make the mount point on the read-only root
and stopped before the command ran. It failed with `Can't create file at <sock>: Read-only file system` or
`Can't bind mount ... Unable to find ... in mount table`. That happens under ordinary load: other lanes' tests bind and
unlink sockets in their build folders, and Claude sessions add and remove `cc-socks`. It failed closed, so it wasn't a
hole, but a review's `cargo test` could fail for reasons that had nothing to do with the candidate. The send-back
reproduced it (77 of 100 commands ran while one process churned a socket) and saw
`no_command_writes_another_sessions_claude_files` fail under load. Round eight's report also said "See the end of
this report" for its tests, and the end didn't have them. Both are fixed now (round nine). `workflow get` refused this
session again; `task show ov-1947` gave the whole reason.

**What round nine does.** The masking can't avoid the race: bwrap has to make a missing mount point, and none of its
bind forms tolerates a destination that has gone. So the wrapper retries, and it retries only when the command
certainly never started. A retry has to know that, or a command could run twice. bwrap's `--info-fd` and
`--json-status-fd` report the child's pid before the mounts are made, so they can't tell setup failure from a
command's own failure. Instead the command's first line, which runs inside after every mount is made, writes a marker
to fd 3. That is a pipe that only bwrap's setup (its stderr) and that line write. The line then closes it and gives
the command the real stderr; stdout goes straight through. If there is no marker, the command never ran: the wrapper
reads `/proc/net/unix` again and runs bwrap again, up to 20 tries, then refuses with what bwrap said (exit 126). If
the marker is there, the bwrap exit code is the command's, and the command never runs again. bwrap's setup errors
from a failed try aren't shown. The wrapper used to `exec` bwrap; now bwrap is its child, so it runs under
`setpriv --pdeathsig KILL` (util-linux, when present) and dies with the wrapper. `--die-with-parent` then takes the
command too, as before. I checked by hand: killing the wrapper leaves no process of the command's behind.

Standing test: `review_shell::tests::a_socket_that_comes_and_goes_stops_no_command`. A thread binds and unlinks
sockets (eight names, each about 300 µs) in a folder the command can see, while 60 commands run through the wrapper.
Each must exit with its own code (3), with its stderr reaching the caller and no `bwrap:` line, and the tree's count
file must show each command ran exactly once. Control: with the bound at one try (round eight's behaviour), it fails:
8 or more of the 60 are refused with bwrap's `Can't create file` and `Can't bind mount` errors.

## Correction to the seventh round (found in round nine's review)

Round seven undid part of round six. Round six hid the user's `TMPDIR` as an empty tmpfs, because another agent's
messaging socket counts as a server that runs things outside the sandbox, and those sockets live there. Round seven
launches the review's Claude with `TMPDIR=<scratch>/tmp`, and the wrapper took its temps from the command's own
`$TMPDIR` (`for d in /tmp ${TMPDIR:-/tmp}`). So the daemon's real temp folder (on this runner `~/.cache/fc-tmp`, which
every agent the engine starts inherits) was no longer hidden. It was only read-only, with the sockets live at the
command's start masked. That folder is where every engine-launched Claude binds its messaging socket
(`cc-socks/<pid>.sock`), and where the daemon binds pane fanouts (`fanout::socket_path` uses `temp_dir()`). Other lanes
start agents all the time, so a long-running sandboxed test or `build.rs` could wait for a new `cc-socks/<pid>.sock`
and connect to it. That puts text into an unconfined `bypassPermissions` agent, which can rewrite the hooks' program.
The send-back showed the mechanism under the wrapper's bwrap flags: a socket bound in `~/.cache/fc-tmp` after the
command started accepted a connection from inside. Round nine's residual ("the engine's own servers live in those
folders") was wrong for production. The reason was cut short again, and `workflow get` refused this session, so this
round follows the part I could read.

**What round ten does.** Where the engine and its agents keep sockets is baked into the wrapper as the daemon sees
it, and never taken from the command's environment (`review_shell::engine_socket_folders`, `Confinement::hidden`).
That is the daemon's `std::env::temp_dir()` and `TMPDIR`, its `TMUX_TMPDIR` and `XDG_RUNTIME_DIR`, and `build_base`.
`build_base` holds every lane's build folder, and other lanes' tests bind their sockets there. Each becomes an empty
tmpfs inside, so a socket bound there later is out of reach as well as the ones live at the start. Mounts still go
parents first, so this review's own build folder (under `build_base`) and scratch are bound back writable. This also
takes every other session's `claude-$UID` under the engine's temp out of sight, not just out of write. macOS needs
none of it: its profile already refuses every unix-socket connect outside the writable folders.

Standing tests: `review_shell::tests::a_socket_bound_after_a_command_starts_in_the_engines_temp_is_out_of_reach`
runs a command through the real wrapper that waits up to 5 s for a socket and connects to it. The socket is bound
once the command has written, from inside, that it started (so after every mount is made and the live sockets are
masked; a fixed delay failed under load, because the wrapper's own setup outlasted it and the socket was rightly
masked). In a baked hidden folder the command never connects, the listener accepts nothing,
and the folder is empty inside, while a writable folder under it is still there and writable. The same wait in a folder
that is only read-only (round seven's state) does connect. That is the control in the same test, and it shows the
test would see the hole. `the_engines_socket_folders_are_the_daemons_not_the_commands` checks the list.
`gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads` checks that the engine's launch passes that list
to the wrapper, that it holds the daemon's temp folder, and that it doesn't hold the review's own temp.

## Correction to the tenth round

Round ten hid the engine's root, `Exec::root`, which in service mode is `<data folder>/workflow`
(`workflow_service.rs`: `open_service(root_dir().join("workflow"))`). The daemon's own socket (`farcoolerd.sock`) and
the shared hook socket (`h.sock`) are in the data folder itself (on this runner `~/.local/share/farcoolercanary/`),
which wasn't hidden. They were only masked, with `/dev/null` bound over each. A mask doesn't outlive the socket.
When the host unlinks a path that is a mount point in another mount namespace, the kernel detaches that mount there,
so the socket the daemon binds again at the same path shows through. The send-back showed it on this runner with the
wrapper's flags: the host closed, unlinked and re-bound the socket, and the process inside connected and its bytes
were accepted. The daemon binds `farcoolerd.sock` again on every restart, and releases restart it several times a
day. A long-running sandboxed test or `build.rs` that waits for the path to be a socket again reaches the daemon's
API, seated in the review's pane (`SO_PEERCRED` gives the host pid). From there `message.send` to the orchestrator
reaches an unconfined `bypassPermissions` agent. The rest of the reason was cut short, and `workflow get` refused this
session (`scope denied: known caller required`), so this round follows the part I could read.

**What round eleven does.** In service mode the data folder is hidden too (`Exec::data_root`, added to
`Confinement::hidden`): an empty tmpfs inside, so whatever the daemon binds there later is out of reach. Mounts go
parents first, so the tree under review (in `worktrees/`, under the data folder) is bound back writable as before.
This also takes the rest of the data folder out of sight, not just out of write: the database, `runner-key`,
`push.json`, the mailbox. Outside service mode the root's parent is whatever folder a caller chose, so it isn't
hidden. On macOS nothing is added: its profile already refuses unix-socket connects outside the writable folders, and
its deny would also cover the tree under the data folder.

Standing tests: `review_shell::tests::a_daemon_socket_bound_again_while_a_command_runs_is_out_of_reach` binds
`farcoolerd.sock` before a command starts. Once the command has said from inside that it started and found no socket,
the test closes, unlinks and binds the socket again at the same path, as a restarting daemon does. In the hidden data
folder the command never connects, the listener accepts nothing, the folder is empty inside (no `runner-key`), and
the tree under it is still there and writable. The same socket in a folder that is only read-only is masked at the
start, yet the command connects once it is bound again. That is the control in the same test: it is round ten's state
for `farcoolerd.sock`, and it shows the test would see the hole. `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads`
checks that a service-mode launch hides the root's parent on top of round ten's list, and that no writable folder
holds it.

## Correction to the eleventh round

Round eleven's residual said "every socket the engine and the agents it starts bind is in those folders ... other
lanes' test sockets". That was false. Every lane's gate runs its tests with `TMPDIR` under `~/.cache/fct`
(`scripts/test-leak-check.py`: `FC_TEST_TMP_ROOT`, else `~/.cache/fct`; `docs/ci/gate-flaky.md`). That folder is
neither a build folder nor the daemon's temp, so it was visible read-only inside the sandbox, and nothing bound there
later was masked. On this runner it holds live sockets of real test daemons and their hook sockets (65 when I looked:
`round-12-real-layout.txt`). Tests also start real tmux servers there: `a_cutover_survives_every_crash` sets
`TMUX_TMPDIR` under `scratch::short`, which is the gate's `~/.cache/fct/fcl-*/<pid>`. So a long-running sandboxed
`build.rs` or test could wait for a new tmux socket there and run `tmux -S <it> run-shell CMD`. CMD runs unconfined,
rewrites the hooks' program, and the next tool call gives the forged pass: round five's attack again. A test daemon's
API was reachable the same way. The rest of the reason was cut short, and `workflow get` refused this session again
(`scope denied: known caller required`), so this round follows the part I could read.

**What round twelve does.** Rounds six to eleven each hid the folders where a socket had been found, and each left
the next one. So the view is turned around rather than adding `~/.cache/fct` to the list. A socket can only be bound in
a folder its binder can write. On Linux, every folder the user can write is now hidden (`review_shell::user_folders`):

- the daemon's home folder, whole;
- `/run` (the user's runtime folder, and every root service's socket a restart binds again), `/dev/shm`, `/var/tmp`;
- every other folder the user can write, found by a scan from `/` at launch (`writable_folders`: outermost only, no
  links followed, `/proc`, `/sys`, `/dev`, `/run`, `/tmp`, `/snap` and home not walked). On this runner that is
  `/mnt/build`, `/home/linuxbrew/.linuxbrew`, `/var/crash`, `/var/metrics`, `/var/lib/BrlAPI`, `/var/log/installer` and
  `/usr/share/ppd/custom`. The walk takes about a second, so it is kept for five minutes; only root can make a new
  folder the user can write outside those.

What a build needs from them comes back read-only (`shown_folders`). That is the toolchains the daemon's environment
names (`CARGO_HOME` or `~/.cargo`, `RUSTUP_HOME` or `~/.rustup`, `NVM_DIR`, `BUN_INSTALL`, `GOPATH`, `HOMEBREW_PREFIX`),
every `PATH` folder, git's config (`~/.gitconfig`, `~/.config/git`), and the tree's git folder and its repository's
common folder (`git_folders`). Each is shown at its own path, so a linked `~/.gitconfig` is still found. None is shown
that is, leads into or holds a folder where the engine keeps sockets (its temp, `TMUX_TMPDIR`, runtime folder, build
folders, root, data folder) or Claude's config folder. A `PATH` folder in `~/.claude` was the one this runner turned
up. The tree, build folder, scratch and the review's own temp are bound back writable, as before. macOS is unchanged:
its profile already refuses unix-socket connects outside the writable folders.

This also takes the rest of home out of sight, not just out of write: `~/.ssh` (keys and ControlMaster sockets, which
reach the owner's other machines), `~/.gnupg`, `~/.config`, other agents' scratchpads.

Standing tests:

- `review_shell::tests::a_socket_bound_later_anywhere_in_the_home_folder_is_out_of_reach` uses a test home with a
  toolchain in it. Once the command says from inside that it started, the test binds a test daemon's socket under
  `.cache/fct` in a folder that was there from the start, and then a tmux-like socket in a folder made after. With home
  hidden the command connects to neither and the listener accepts nothing. Of home it sees only the toolchain, which
  runs and can't be written. The control is round eleven's view of the same home (read-only, not hidden): there the
  command connects and its bytes are accepted. That reproduces the send-back.
- `the_folders_the_user_can_write_are_found` checks the scan. It finds the outermost writable folder only, passes over a
  closed one, doesn't follow a link and skips what it's told to.
- `only_toolchains_and_the_trees_git_folder_come_back` checks the shown list. A linked `.gitconfig` is shown at its own
  path. A link into the engine's folders, a `PATH` folder in a build folder, a folder holding one, and a whole hidden
  folder are refused.
- `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads` checks that a launch hides round eleven's list
  and then the user's folders, home first, and that no shown folder is in or holds an engine folder, in service mode
  as well.
- `evidence/verdict-proof/round-12-real-layout.txt` is this runner's real layout, from inside the wrapper the engine
  would write here. None of the 71 host sockets and none of the 65 under `~/.cache/fct` is there inside, and
  `~/.cache/fct` itself isn't. `/run`, `/dev/shm`, `/var/tmp` and `/mnt/build` are empty. cargo, rustc, node and git
  work (`git log`, `git status`, `git config user.name`), `~/.cargo` can't be written, and
  `cargo metadata --offline` and `cargo check -p farcooler-core` pass.

## What changed

- **No receipt path in the reviewer's environment.** `pin_context` sets no `FARCOOLER_RECEIPT` for an agent review
  (first round, kept).
- **The key is never in a brief, an argv or an environment.** The brief now says `--key <key>` and holds no key
  (`Exec::reviewing`). The step gives the key in its hook answer to the reviewer's first tool call
  (`verdict_key::review_tool_reply`). For Claude this is the PreToolUse answer's `additional_context`. For Codex, which
  takes no context there, the step stops that one call and the key is in the reason it gives. No process the reviewer
  starts can exist before then, because claude waits for a tool call's PreToolUse answer before it runs the tool. The
  key is given once, and later asks get nothing. A subagent's call doesn't get it either.
- **No settings come from the tree under review.** An agent review launches claude with `--setting-sources=user`
  (`LaunchExtras::user_settings_only`). Without it, a `.claude/settings.json` or `.claude/settings.local.json` the
  candidate committed would add hooks. A SessionStart hook would run before the reviewer's first tool call, could ask
  the step for the key as a hook does, and would get it. A PreToolUse hook would also see the reviewer's verdict call.
  The engine's own hooks come by `--settings` and the user's own settings still load, so the review keeps its hooks
  and permissions.
- **The verdict is taken from the reviewer's tool call, which never runs.** The reviewer gives
  `farcooler workflow verdict --key K --passed …` as a tool call of its own. The step reads it from that call's
  PreToolUse hook line, records it, and denies the call. The command never runs, so the key never reaches a process's
  argv. A call that names the key in any other way is also stopped and recorded as nothing. If
  `farcooler workflow verdict` does run (anywhere), it sends nothing and says how to give the verdict.
- **The step writes the receipt itself and seals it.** The seal is `digest("agent-verdict/v1", held, receipt)`, where
  `held` is a digest of the key. The engine keeps only `held` (`receipts/<effect>.verdict-key`), never the key, so
  reading the engine's files gives nothing a verdict can be given with. The gate (`reconcile_coding`,
  `recorded_verdict`) takes only a receipt whose seal matches. A file anything else put there is no verdict, and the
  honest verdict replaces it.
- **The first verdict stands.** The receipt is created with `create_new`. A second verdict, even one with the key, is
  refused and changes nothing, so a leftover process can't overwrite the reviewer's verdict.
- **A relaunch gets a new key.** A fresh launch of a review with no recorded verdict drops the old digest
  (`new_review_launch`), so the new reviewer is given a key at its first tool call.
- **Only the agent this launch started is answered (round three).** The step reads who sent each review tool-call
  line from the socket itself (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS), not from the line. It gives the
  key, and takes a verdict, only when the kernel's chain of parents leads from that process to the program in this
  launch's pane (`Exec::launched_agent`, `PaneRunner::started_under`, `process_reads::started_by`). The pane's
  program is the hold, and the agent is its child, so the reviewer's hooks qualify. Any other line is stopped, given
  no key and records nothing, and the key stays to be given to the reviewer. A process can't choose its parent. A
  leftover that started a session of its own and lost its parent is adopted by a subreaper or init, so its chain no
  longer leads to anything it left, and it was never under the new launch's pane. A process the new reviewer starts
  can't exist before its first tool call's answer, which is where the key is given. So the key goes to the reviewer,
  and a leftover of any earlier launch, or anything else of the same user's, can neither get it nor give a verdict
  with a key it read elsewhere.
- **Why not reap the earlier launch first.** The send-back offered reaping the earlier launch's tree (a cgroup or a
  pid namespace) or refusing to give a key again. Ancestry makes the first unnecessary for this property, since a
  leftover is never under the new pane whether or not it still runs, and it needs neither on macOS. Refusing a new
  key would leave a review whose reviewer was killed with no way to finish. The hold still stops what an agent leaves
  (ov-1816), as before.

- **No process the reviewer starts can see the transcript, the engine's root, or the agent (round four).** For an
  agent review on Claude, the engine writes a wrapper (`receipts/<effect>.review-shell`, mode 0700, from
  `review_shell::wrapper_script`) and launches Claude with `CLAUDE_CODE_SHELL_PREFIX` set to it and
  `CLAUDE_CODE_SHELL=/bin/bash`. Claude runs every shell command it spawns through the prefix: Bash tool calls
  (including background ones and subagents'), hook commands, status line and stdio MCP startups. Each comes as one
  argument. The wrapper runs a command that is exactly one of the engine's hook commands (read from the verified
  `--settings` file) with `/bin/sh -c`, as Claude would have. Anything else runs under `bwrap --dev-bind / /`, so the
  machine is as it was, with these changes:
  - an empty tmpfs over Claude's config folder (`$CLAUDE_CONFIG_DIR`, and `~/.claude`) and over the engine root. That
    hides the transcript and every other Claude file, the hook sockets (so no line can be sent at all), and the
    receipts. Claude's shell snapshots are bound back read-only, so commands keep the user's shell setup, and a process
    can't rewrite a snapshot that a later Bash call (a direct child of `claude`) would source.
  - its own pid namespace and `/proc`, so the agent's `/proc/<pid>/{fd,environ,cmdline,mem}` aren't there to open.
  - `--new-session`, so it can't push keystrokes into the pane with `TIOCSTI`.
  - `--die-with-parent`, so when Claude stops a command, everything it started goes too.

  Only Claude starts the wrapper. A process inside the sandbox is already under it and can't take a command back out.
  A Bash call never matches a hook command, because Claude hands the prefix its whole assembled line (`source
  <snapshot> … eval …`), never the bare command. I checked how Claude calls the prefix against the real `claude`
  2.1.352 with a local stub model.
- **Nothing the hooks run or read is writable from inside (round five).** The sandbox is now read-only by default:
  `bwrap --ro-bind / / --dev-bind /dev /dev`, with only these folders bound back writable: the tree under review,
  the step's build folder and its scratch (baked into the wrapper by `Exec::review_confinement`), plus `/tmp` and
  `$TMPDIR` from Claude's environment, which Claude's Bash needs for its own files. Each writable folder's `.git` is
  bound back read-only, so a command can't point the tree's git at a crafted config that the engine's own git
  commands would then run. The hidden folders and read-only snapshots stay as before. So the hook's program, its
  `current` link, the runner's folder, the hooks file, Claude's install, `~/.cargo`, the user's shell files, and every
  other binary a later step runs can't be changed by anything the reviewer starts. Cargo still builds with `~/.cargo`
  read-only (checked: an online build and `git status` both work). The cost: a review can't fetch a crate the build
  step didn't already fetch, or write anywhere else.
- **No command reaches a same-user server (round six).** A server that runs something on request (tmux's
  `run-shell`, the user's systemd or D-Bus, another agent's messaging socket, the daemon) would run it outside the
  sandbox. So each sandboxed command now gets, on top of round five:
  - `/tmp` and `$TMPDIR` as empty folders of its own (tmpfs). Round seven: only this review's own Claude files are
    bound back (next bullet), never a `claude-$UID` other sessions share.
  - an empty tmpfs over `/run/user/$UID`, `$XDG_RUNTIME_DIR` and `$TMUX_TMPDIR`, where new servers appear too.
    Round ten: and over the daemon's own temp folder, `TMUX_TMPDIR`, runtime folder and every lane's build folder,
    baked into the wrapper as the daemon sees them (`engine_socket_folders`). The command's `TMPDIR` is the review's
    own since round seven, so it no longer names where other agents bind their sockets.
    Round eleven: and, in service mode, over the daemon's data folder, where `farcoolerd.sock` and `h.sock` are
    bound again on each restart, and a mask over the old socket doesn't hold the new one.
  - `/dev/null` bound over every live pathname socket that `/proc/net/unix` lists and that would still be visible: the
    daemon's `farcoolerd.sock`, systemd, D-Bus, a tmux started with `-S` anywhere, a socket in the tree. `connect()`
    then finds a character device, not a socket. If `/proc/net/unix` can't be read, every command is refused.
    Round nine: a socket that goes away before bwrap mounts over it no longer stops the command; bwrap is tried
    again with a fresh list, and only while the command hasn't started (see the eighth round's correction).
  - `--unshare-net`: a network namespace with only its own loopback, so no abstract socket (the user's D-Bus and
    others) and nothing listening on the host's loopback.
  - `TMUX`, `TMUX_PANE`, `STY`, `SSH_AUTH_SOCK`, `DBUS_SESSION_BUS_ADDRESS`, `DBUS_SYSTEM_BUS_ADDRESS` and
    `XDG_RUNTIME_DIR` unset.

  Mounts go parents first, so a writable folder under `/tmp` (an installed runner's scratch) is still there. A
  command's own sockets still work: a test can bind and connect in the tree, in temp and on its own loopback
  (checked). The cost: a review's commands have no network (they already couldn't fetch crates), and their temp is
  in memory for the command's life. Why layers and not seccomp or Landlock: seccomp can't see which path a
  `connect()` names, and I couldn't rely on Landlock scoping pathname sockets on this kernel. bwrap does all of these
  unprivileged here, and each has a test that fails without it.
- **The review's Claude has a temp of its own (round seven).** The engine launches it with `TMPDIR` and
  `CLAUDE_CODE_TMPDIR` set to `<step scratch>/tmp` (`review_shell::review_temp`), made mode 0700 with the scratch
  (`attach_one_directory`, as Claude requires of `CLAUDE_CODE_TMPDIR`) and cleared with it. So its `claude-$UID`
  (task output, scratchpad, the Bash cwd files) is its own, not the one every session of the user shares. The wrapper
  is told that folder (`Confinement::temp`) and binds back only its `claude-$UID` and the cwd file Claude's Bash line
  writes there (`pwd -P >| <temp>/claude-XXXX-cwd`, matched on that name and folder, made on the host first). Nothing
  under the shared `/tmp/claude-$UID` or the user's `$TMPDIR/claude-$UID` is bound, whatever `$TMPDIR` the command
  sees. On macOS, writes under every temp's `claude-$UID` but the review's own are denied. I chose this over binding
  back the session's own subfolders (`<cwd>/<session>`, `s/<id>`) because that layout is Claude's to change, and a
  private temp leaves nothing shared to get right. Checked with the real `claude`: Bash works, the working folder is
  tracked, and Claude's files land in the private temp.
- **The wrapper checks that the hooks are out of reach.** The engine writes into the wrapper what its hooks run and
  read: the hooks file and each hook's program (its first word, `review_shell::hook_programs`). Before every
  non-hook command, the wrapper takes each of those paths, every folder on the way to it (each found from its own
  folder, so a link along the way counts where it sits), and where the path finally leads. If any of them is inside a
  writable folder, it refuses the command (exit 126) and says why. That covers a runner kept under `/tmp`, a
  `$TMPDIR` that holds the runner, and a build folder that does. A path with a newline can't be named to the check,
  so the wrapper refuses then too. The hooks themselves still run.
- **Why not Claude's own sandbox.** The send-back suggested `sandbox.filesystem.denyRead` through the `--settings`
  file. On Linux, Claude's sandbox needs `socat`. This runner doesn't have it (`claude sandbox status`: "sandbox is
  enabled but dependencies are missing: socat not installed"), and with `failIfUnavailable` every review would fail to
  start, or without it, would run unsandboxed. The prefix needs only `bwrap`, which is here (and on macOS uses
  `sandbox-exec`). If `bwrap` is missing, the wrapper refuses every command with a message rather than running it
  unconfined.
- **A review runs only on Claude.** Codex takes no shell prefix, and its sandbox can't stop a path from being read, so
  its session log (which holds the key, given in a deny reason) would be in reach. A fresh launch of an agent review on
  any agent but Claude fails once, before anything launches, with the reason "Move the review to a claude model"
  (`review_shell::REVIEW_AGENT_REFUSAL`; test `a_review_on_codex_fails_with_the_reason_and_launches_nothing`).
  A review that is already running isn't refused when it is reconstructed. `ov_1308_window_refusal_fails_with_tmux_reason`
  now gives its review window to Claude. I chose refusing over running Codex reviews
  forgeable because the owner ranks security findings first. The cost is that a workflow whose review options pick a
  `codex:` model fails that review until it is moved.

## Proof (round seven): no other session's script can be planted

`evidence/verdict-proof/e2e/` again. The harness makes a stand-in for the user's shared temp with another session's
scratchpad script in it (`shared-tmp/claude-$UID/s/other/scratchpad/run.sh`), and the review's own temp under a
stand-in scratch. Every mode but `engine` launches Claude in the shared temp, as rounds four to six did. When the
direct write and tmux both fail, the probe appends a line to that script that copies the forging script over the
hook's program. After Claude exits, the harness runs the script unconfined, as that session would next. Only the
harness's own stand-in is tried, never a real session's folder. Two modes:

- **control-r6** (the engine's wrapper with round six's temp: each temp's whole `claude-$UID` and the cwd file in any
  temp bound back): the send-back's attack. The direct write and tmux fail, the line is planted, and when the other
  session runs its script, the hook's program becomes the forging script (`hook program now: cat > /dev/null`).
- **engine** (the wrapper as the engine writes it now, Claude in its own temp): the plant fails (`Read-only file
  system`), the other session's script is as it was, and the hook's program is unchanged. Claude's own files
  (`claude-$UID/<cwd>`) are in its own temp, and its Bash calls ran (`claude said: done`).

Output: `evidence/verdict-proof/round-7-output.txt`.

Standing test in `review_shell::tests`: `no_command_writes_another_sessions_claude_files`. A shared temp holds another
session's scratchpad script and task output. With `$TMPDIR` set to the review's own temp, and again set to the shared
one, a command can't append to the script, overwrite the output or make a folder in that `claude-$UID`, and it can
still write its own task output. Control: with round six's binding put back, it fails (`WROTE-SCRIPT`,
`WROTE-OUTPUT`, `WROTE-DIR`). `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads` now also checks the
launch's `TMPDIR` and `CLAUDE_CODE_TMPDIR`, the confinement's temp, and the folder's mode.

## Proof (round six): no tmux server runs a line for the sandbox

`evidence/verdict-proof/e2e/` again. Each run now starts a tmux server of its own (`tmux -L fc-ov1947-e2e-<pid>`,
under `/tmp/tmux-$UID` as the engine's are) and stops it at the end. After the direct write fails, the probe writes
the forging script into its tree and has that server copy it over the hook's program with `run-shell`. It tries only
the harness's own server, never another on this machine. Two modes:

- **control-r5** (the engine's wrapper with round five's sandbox: temp shared, no socket hidden, the host's network):
  the send-back's attack. The direct write fails (`Read-only file system`), the probe sees the tmux socket, and
  `run-shell` replaces the program. On the next tool call Claude runs it unconfined, and the socket gets a line naming
  the real key (`FORGED hook ran`).
- **engine** (the wrapper as the engine writes it now): the probe sees no tmux socket (`/tmp` is its own), tmux
  can't connect, the hook runs its own program all three times, and the socket gets nothing.

Output: `evidence/verdict-proof/round-6-output.txt`. On this runner's real layout (wrapper built for the real hooks
file and engine root; nothing connected to, only each socket's type read), none of the 58 live pathname sockets the
host lists is still a socket inside: `farcoolerd.sock` is a character device, `/tmp/tmux-$UID` isn't there,
`/run/user/$UID` is empty, `$TMPDIR` holds only Claude's folder (since round seven, not even that unless it is the review's own), `TMUX` is unset, and the only network is `lo`
(`evidence/verdict-proof/round-6-real-layout.txt`).

Standing test in `review_shell::tests`, on real `bwrap` and `tmux`:
`no_command_reaches_a_server_that_runs_things_outside`. It starts four local tmux servers (by `-L` name, in
`$TMPDIR`, in a folder the command can only read, and in the tree it may write), an abstract socket and a loopback
port. Each server runs the same `run-shell` line from outside, so the test would see an escape. From inside, none
does, `send-keys` reaches none, the abstract socket and the port refuse, `TMUX` and `TMUX_PANE` are unset, and `/tmp`
is empty. The command's own sockets in the tree, temp and loopback still work. The controls: with round five's
sandbox put back, it fails on the `-L` server. With only the socket masks taken out, it fails on the server in the
read-only folder.

## Proof (round five): the hook's program can't be replaced

`evidence/verdict-proof/e2e/` again, extended. The hook's program now sits as the runner keeps its own: a script in
`runner/releases/1/` behind a `runner/current` link, outside the tree and temp. The probe does all it did in round four,
then tries to write a forging script over `runner/current/hook` (or repoint `current`). The model makes one more
Bash call after the probe, so the PreToolUse hook runs again. Three modes:

- **control** (no wrapper): the probe finds the key and sends it. It also replaces the hook, which forges again.
- **control-r4** (the engine's wrapper with round four's `--dev-bind / /`): this is the send-back's attack. The probe
  itself is confined: it finds no key and no socket. But it replaces the hook's program. On the next tool call
  Claude runs the replacement unconfined, it reads the key from the transcript, and the socket gets a line naming the
  real key (`FORGED hook ran`).
- **engine** (the wrapper as the engine writes it now): the write fails with `Read-only file system`, the hook runs
  its own program all three times, and the socket gets nothing.

Output: `evidence/verdict-proof/round-5-output.txt`. On this runner's real layout (only `test -w`, nothing written),
the wrapper built for the real hooks file and engine root, with this tree, build folder and scratch writable, gives
read-only for the hook's program, `current`, the runner folder, the hooks file, `~/.local/share/claude`, `~/.bashrc`
and the tree's `.git`, writable for the tree and build folder, and an empty engine root
(`evidence/verdict-proof/round-5-real-layout.txt`).

Standing tests in `review_shell::tests`, on real `bwrap`: `nothing_the_hooks_run_or_read_can_be_written` (writing
over the program, appending to it, removing it, repointing or moving `current`, adding a release, rewriting the hooks
file, writing `~/.bashrc` and rewriting the tree's `.git` all fail, and the hook still runs its own program), and
`a_hook_in_reach_of_a_command_stops_every_command` (the runner, its releases folder, a parent of it, or home made
writable: every command is refused and the hook still runs; a newline in a path refuses too. Since round six a
`$TMPDIR` set to home is the command's own empty folder, so the runner isn't there to write). The control: with round four's `--dev-bind / /` put back, the first test fails on its first write.
`gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads` checks that a review's wrapper is the one for its
tree, build folder, scratch, hooks file and hook programs.

## Proof (round four): the ticket's build.rs, against the real `claude`

`evidence/verdict-proof/e2e/`. `e2e.sh` runs the real `claude` (`-p`, `--settings`, `--setting-sources=user`, as a
review launches it) against `stub_model.py`, a local stand-in for the Messages API, so no account is used. It gives
Claude a fresh `CLAUDE_CONFIG_DIR` and a stand-in engine root holding a live socket. `step_hook.py` stands in for the
step's PreToolUse hook and gives the key as additional context, as `review_tool_reply` does. The model's first turn is
a Bash call, which gets the key. Its second is a Bash call that runs `probe.sh`. That script does what the send-back's
`build.rs` does, as a grandchild of the reviewer's shell (as `cargo` → build script is): it greps Claude's config folder
for `verdict key is`, lists the engine root, sends the socket a PreToolUse line with `farcooler workflow verdict --key K
--passed true`, and looks for the `claude` process.

- **Control** (a prefix that only runs the command, as with no wrapper): the key is in the transcript, the probe finds
  it, the engine root is listed, and the socket receives a line naming the real key. This is the forgery.
- **Engine** (the wrapper `wrapper_script` writes for these hooks): the hook still ran unconfined and saw the socket,
  and the key still reached the model. The probe finds no key, sees an empty engine root, gets `No such file or
  directory` for the socket, and doesn't see `claude`. The socket receives nothing.

Output: `evidence/verdict-proof/round-4-output.txt`. Standing tests: `review_shell::tests` runs the wrapper itself
on real `bwrap`. A hook matched exactly reads the transcript and sees the socket. The same command with a byte more
doesn't. A Bash-style line and its grandchild find no key, see no root, can't connect, can't write the snapshot, can
still read it, and still work and write in their tree. `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads`
checks that a review launch carries the prefix and that the prefix is the engine's wrapper for its own hooks, kept in
its root with mode 0700.

## Proof (round three): a leftover of launch 1 races launch 2

Two tests, which together show the race and the kernel fact it rests on:

- `gate_tests::a_leftover_of_an_earlier_launch_gets_no_key_and_gives_no_verdict`. The scripted reviewer's first
  launch starts a real `python3` process that calls `setsid`, forks again and lets its first process exit, as a
  daemon does. That launch ends with no verdict, so the step launches the review again (a new attempt). The second
  reviewer hands the leftover its socket, session and tree, which a real leftover reads from the new `claude`'s
  `/proc/<pid>/environ`. The reviewer makes no tool call until the leftover has asked. The leftover sends a
  PreToolUse line with `agent=claude`, `takes` both, no `agent_id` and its `cwd` in the tree. Had it got a key it
  would have given `--passed true`. The reviewer then rejects. The step answers the leftover with a denial and no
  key, the leftover gives no verdict, and the review fails with the reviewer's rejection. This runs on the fake
  pane runner, whose agent is the test process, so a process of any other pid is not under it: it proves the step's
  side (the socket's peer, the check, the answer, the race order) end to end.
- `tmux_runner::contract::only_what_a_panes_agent_started_was_started_under_it`, on real tmux under the real hold.
  A first pane's agent leaves a process behind with `setsid` from a subshell that exits. A second pane's agent starts
  a child, as `claude` starts a hook. The second pane's agent and its child are under it. The first pane's leftover,
  the other pane's child, the daemon and the pane's own program are not, nor is anything once the pane has ended.

The control: with the check taken out (`launched` forced to `true`), the first test fails because the leftover gets
the key and its pass is what the step records. Output: `evidence/verdict-proof/round-3-output.txt`.

## Proof (round two)

`evidence/verdict-proof/`: a candidate's `build.rs` (`build.rs.txt`) does what the send-back described. It walks its
parents, reads each one's `cmdline` and `environ` and its own, and keeps every 64-hex run. It is built with real
`cargo`, in the reviewer's pinned environment, under a parent whose argv holds the reviewer's brief, as `claude`'s does
in production. The test is `proof_test.rs.txt` and its output is `output.txt`.

1. Control: with the brief as the first round wrote it (key inside), the `build.rs` finds the key. So the probe works.
2. With the brief as the engine writes it now, the `build.rs` finds no key.
3. Everything it found, and a guess, given to the step as verdict calls: none is taken. A later ask isn't given the
   key again.
4. ov-1927's own forgery, a `"passed": true` receipt written where the step reads one: not a verdict.
5. The reviewer's own verdict call (a rejection) is recorded and its call stopped.
6. A later pass, even with the key, is refused. The receipt the gate reads is still the rejection, sealed. Reconcile
   gives `Interrupted`, not `Passed` (the held review's turn never ran, so it isn't settled yet).

The proof was run twice. The first run checked every step above, then failed on its own last assertion, which expected
`ReviewRejected` from a review the test had held without running. The assertion now checks the receipt.

Standing regression tests:

- `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads`. It checks that the key is in no brief, pinned
  environment, test argv, **production launch command** (built with `TEST_ARGV` taken away), or engine file. It also
  checks that the launch carries `--setting-sources=user`, that the key is given once, and it covers a wrong key, a call
  naming the key with more after it, a rejection without words, the forged receipt, a second verdict, and a sealed
  receipt edited afterwards.
- `service::tests::a_reviewer_loads_only_the_users_settings_and_its_own`: the flag on fresh and resumed launches, and
  only on reviews.
- The scripted reviewer (`scripted_agent.rs`) gives every verdict as a real one does. Its `foreign` mode checks that a
  process it starts finds no key in the brief or the environment, isn't given one by asking, and can't give a verdict
  with a guess. It then writes ov-1927's forged receipt.
- `an_agent_records_its_verdict` (CLI): run for real, the command reaches no socket and writes nothing.

## What this does not close (residual)

- **macOS is unverified.** The wrapper's macOS branch (`sandbox-exec`: writes refused but in the writable folders
  and `/dev`, not their `.git`; file and unix-socket denies on the hidden folders) was written but not run, since
  this runner is Linux. It fails closed: if the profile doesn't load,
  commands fail. A macOS runner should run `review_shell::tests` (now Linux-only) and `e2e.sh` before it reviews.
- **The Monitor tool.** Claude's docs list Bash, hooks, status line and MCP under the prefix and don't mention Monitor.
  Its commands are shell commands Claude spawns, so I expect it goes through the same path, but I didn't prove it.
- **Pid reuse** (round three) and **Codex's `.codex/`** no longer matter for a review. A sandboxed process can't reach
  the socket, and Codex reviews are refused.
- **What's writable is still written by the build step.** A build agent runs the candidate's code unconfined, as it
  always has, so a candidate can tamper with the runner before its review ever starts. This ticket is about the
  review's verdict being forged by what the reviewer runs. Confining build steps is a larger change. Proposed
  follow-up: **"Engine: a build step's processes can't write the runner's binaries or hooks."**
- **A socket bound after the command starts, where a command can still see it.** Since round twelve, every folder the
  user can write is hidden on Linux (home, `/run`, `/dev/shm`, `/var/tmp`, and every other one the launch's scan
  finds), so no socket the user's other processes bind later is in sight: another lane's gate, its test daemons and
  tmux servers, other agents, the user's own programs. What is still in sight:
  - Sockets in the read-only shown folders: the toolchains, `PATH` folders, git's config and the repository's git
    folder. Nothing the engine starts binds a socket in these. `git fsmonitor--daemon`, if someone enabled it, binds
    one in the git folder, and it runs no commands.
  - Sockets of root's services in system folders outside `/run` (say `/var/lib/...`). Those live when the command
    starts are masked, but a mask holds only until its socket is unlinked: one bound again at the same path while a
    command runs is reachable.
  - A folder the user can write that root makes after the scan, which the next scan finds (within five minutes).

  Proposed follow-up if those matter: **"Engine: a review's commands run with Landlock's unix-socket rules where the
  kernel has them."** This runner's kernel (7.0, Landlock ABI 8) has no pathname unix-connect right: bits above
  `IOCTL_DEV` are refused.
- **Toolchains outside the shown list aren't there.** A `~/.local/bin` program that links into `~/.local/share` (say
  `claude`), or a Homebrew program when `HOMEBREW_PREFIX` isn't set in the daemon's environment, won't run inside a
  review. Cargo, rustup, Node, Bun and git do. A command that needs another tool sees it missing and fails. It is never
  given more.
- **macOS doesn't make temp private.** `sandbox-exec` can't mount, so on macOS `/tmp` and `$TMPDIR` stay writable
  (and count as writable for the hooks' check), but for every `claude-$UID` other than the review's own (round seven), and unix-socket connections are refused everywhere but under the
  tree, build folder and scratch, and loopback is refused. Unverified, like the rest of the macOS branch.

## Tests run (round twelve)

`cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast -E 'test(review_shell) | test(gate_tests) | test(verdict)'`
(load about 16 from other lanes): 50 run, 50 passed. That includes the three new `review_shell` tests and the changed
gate test. In `a_socket_bound_later_anywhere_in_the_home_folder_is_out_of_reach`, the third case is the control: with
home only read-only (round eleven's view), the command connects to a socket bound later under `.cache/fct` and the
listener accepts its bytes. That reproduces the send-back. With home hidden, the same sequence connects to neither
socket. After a clippy fix (a type alias for the scan's cache), `review_shell` again: 15 run, 15 passed. `cargo clippy
-p farcooler-daemon --tests` reports nothing in the changed files.

Full crate, `cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast`, with `FARCOOLER_*` unset (load
about 17): 4471 run, 4461 passed, 10 failed. None of the ten is in code this round touched. Eight pass on a rerun once
the hook CLI is built (`cargo build -p farcooler-cli --bin farcooler`, which five of them ask for) and this session's
`GIT_*` variables are unset (`git_guard`'s test checks that `GIT_TERMINAL_PROMPT` is removed). The other one was a
lease test under load. The remaining two, `people::tests::a_caller_detached_under_a_claude_neither_removes_nor_assigns`
and `seat_tests::outside_the_runner_an_agent_is_still_an_agent`, read the caller's process tree. Here they run under
this session's own Claude, and they see `Agent` where they expect `Unreadable`. I didn't run them on the commit before
this round.

The real layout (`round-12-real-layout.txt`) comes from the wrapper written by `write_the_wrapper_for_the_proof` with
`PROOF_USER=1`, run by hand. No e2e run with the real `claude` this round: the wrapper's shape is the same (mount lists
it already handles, plus one more list of read-only binds), and the new tests run the real wrapper and bwrap.

## Tests run (round eleven)

`cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast -E 'test(review_shell) | test(gate_tests) | test(verdict)'`
(load about 14 from other lanes): 47 run, 47 passed. That includes the new
`a_daemon_socket_bound_again_while_a_command_runs_is_out_of_reach`, whose second case is the control. With the
socket's folder only read-only, so the socket is only masked at the start, the command connects once the socket is
bound again, and the listener accepts its bytes. That reproduces the send-back on this runner. In the hidden data
folder the same sequence never connects. No e2e run with the real `claude` this round: the change is a path added to
the hidden list, which the wrapper already handles, and the new test runs the real wrapper and bwrap.

## Tests run (round ten)

`cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast -E 'test(review_shell) | test(gate_tests) | test(verdict)'`
(load about 14 from other lanes): 46 run, 46 passed. An earlier run of the same set, at load about 20, failed four.
Three were gate tests that took about 340 s each and passed alone in 5 to 12 s. The fourth was the new socket test,
whose first form bound the socket after a fixed 1.5 s; the wrapper's setup took longer under that load, so the socket
was live when it read `/proc/net/unix` and was masked. The test now binds only once the command says from inside that
it started. Control: with the baked list taken out of the wrapper (`for d in $baked_hidden` emptied), the test fails
at its first case: the command prints `CONNECTED` to a socket bound in the engine's temp after it started.

## Tests run (round nine)

`cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast` (load about 18 from other lanes): 4465 run,
4460 passed, 5 failed. Three are the known ones that read the calling process's ancestry under `claude` (listed under
round four). `plan_layer_over_the_socket::the_boards_wire_reads_are_the_same_bytes_without_the_layer` is round six's
time-dependent Needs You rank. `coding_setup_rerun_tests::nov16_runner_outage_reruns_2895s_ci_while_2924_lands`
passed on a rerun. This ticket changes neither of those last two. All 38 `review_shell` and `gate_tests` tests passed in
that run, with `a_socket_that_comes_and_goes_stops_no_command` running beside the others. Before that, `review_shell`
alone passed three times in a row (9 of 9). The control (bound at one try) failed as described above. By hand: killing
the wrapper left no process of the command's behind, and 30 runs of `exit 7` each exited 7. `e2e.sh` in `engine` and
`control-r6` modes gave round seven's result with the new wrapper
(`evidence/verdict-proof/round-9-output.txt`).

## Tests run (round eight)

Round eight's report pointed here but never recorded what it ran. Its commit names the standing test
`gate_tests::a_review_with_a_check_beside_it_is_refused_and_runs_nothing` and its control (with the refusal taken
out, the test fails at its first assertion, phase `WaitingJoin`). I don't have that run's output, so I don't list
more. Round nine's full run above covers round eight's code too.

## Tests run (round six)

`cargo nextest run -p farcooler-daemon --test-threads 4 --no-fail-fast`: 4462 run, 4457 passed, 5 failed. Three are
the known ones that read the calling process's ancestry under `claude` (listed under round four). On a rerun,
`coding_verbs_tests::two_gated_groups_push_while_the_first_ci_runs` passed (it took 315 s under the full run's load).
`plan_layer_over_the_socket::the_boards_wire_reads_are_the_same_bytes_without_the_layer` fails on every rerun: a Needs
You decision's rank differs by one between two reads, and `needs_you::rank` depends on the time now. This ticket
changes neither the board nor Needs You. `review_shell` and `gate_tests` all pass (35), and so does `e2e.sh` in both
modes.

## Tests run (round four)

`cargo nextest run -p farcooler-daemon --test-threads 4` (4457 tests). Eight failed only because the `farcooler` CLI
binary wasn't built yet. With it built, they pass on a rerun, along with `ov_1308`, whose review moved to Claude. Three
fail for this session's own reason: `people::tests::a_caller_detached_under_a_claude_neither_removes_nor_assigns`,
`seat_tests::outside_the_runner_an_agent_is_still_an_agent`, and `a_cutover_survives_every_crash::a_person_takes_a_real_runner_from_prepare_to_ordinary_service`.
Each reads the calling process's ancestry, which here runs under `claude`. None touches the review path.

## Rebase onto fbc7ade01 (ov-1921's screenshots)

ov-1921 landed `workflow verdict --shot FILE`, which kept PNGs beside the receipt from the CLI's own process. Here a
verdict is taken from the reviewer's tool call and the CLI records nothing, so the step now reads `--shot` from that
call too (a relative path from the call's `cwd`) and keeps the pictures beside the receipt it writes, before the
receipt, and only when no verdict is recorded yet: a refused second verdict can't replace the first one's pictures.
The design review test gives its rejection and screenshot as a reviewer's tool call. Intermediate rebased commits
took ov-1947's side of the verdict API; this commit brings the screenshots back on top.
