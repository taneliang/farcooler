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

## What this does not close (residual, tied to ov-1927 A-I2)

Agents and the engine run as one Unix user with no isolation (ov-1927 Info A-I2, the stated posture). The key is now
on no argv, in no environment and in no engine file, and only processes under this launch's agent are answered. A
process **this launch's reviewer starts** after its first tool call is under the agent too, and two ways remain to it:

- **The reviewer's transcript.** Claude writes the hook's context and the verdict call's input to
  `~/.claude/projects/<dir>/<session>.jsonl`, and the session id is in the reviewer's environment
  (`FARCOOLER_NATIVE_SESSION`). Codex keeps its own session log. A process the reviewer starts that **goes looking in
  the harness's own files** can read the key there and send the verdict before the reviewer does. A leftover of an
  earlier launch that reads the same file is refused now, because it isn't under this launch's agent.
- **The harness's own settings.** The same process can add a hook to the user's `~/.claude/settings.json`. If the
  harness loads it, that hook runs under the agent and sees the verdict call's input. This is the same class: a
  same-uid process changing the harness's own files.
- **Pid reuse.** The sender's pid is read when it connects. A sender that connects and exits, whose pid is then
  taken by a new process under the agent before the step reads its parents, would pass. Linux's sequential pids make
  this hard to arrange. Linux 6.5's `SO_PEERPIDFD` would pin it, and that is a small follow-up.
- **Candidate hooks in Codex.** `--setting-sources=user` is Claude's flag. A Codex reviewer gets its hooks from the
  engine's pinned `.codex/hooks.json` and the per-launch override, but this ticket didn't audit what else Codex reads
  from a worktree's `.codex/`.

Closing the first two needs the reviewer's children to be unable to read or change the harness's files: a separate uid or a
filesystem sandbox for review steps. Proposed follow-up: **"Engine: a review step's children can't read the reviewer's
transcript or the engine's files"** (sandbox reads for review steps; see A-I2). A second, smaller follow-up: **"Engine:
a Codex reviewer loads nothing from the worktree's `.codex/` but the engine's hooks."**
