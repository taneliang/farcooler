# ov-1947: a reviewer's verdict can't be written by the code it reviews

Fixes ov-1927's finding H-1 (`reports/ov-1927/report.md`).

## Correction to the first round

The first round (1aba7dea6..5653ec2c9) put the review's key in the reviewer's brief and said the key was never on a
command line. That was wrong. In production the brief is launched as `claude ... "$(cat <launch-brief> && rm -f ...)"`
(`crates/daemon/src/service.rs`, `prompt_argument`), so the whole brief, key included, is in the `claude` process's
argv. Any process the reviewer starts can walk its parents and read `/proc/<pid>/cmdline`. The tests didn't catch it
because they replace argv (`TEST_ARGV`) and hand the brief over by `TEST_LAUNCHED_PROMPT_FILE`. The send-back found this,
and I confirmed it on this runner: a build agent's shell reads its whole brief from its `claude` parent's cmdline.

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

## Proof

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
on no argv, in no environment and in no engine file. It does pass through the reviewer harness's conversation, and
that conversation is written to disk:

- **The reviewer's transcript.** Claude writes the hook's context and the verdict call's input to
  `~/.claude/projects/<dir>/<session>.jsonl`, and the session id is in the reviewer's environment
  (`FARCOOLER_NATIVE_SESSION`). Codex keeps its own session log. A same-uid process the reviewer starts after the first
  tool call that **goes looking in the harness's own files** can read the key there. It can then send the verdict as a
  hook line before the reviewer does, and because the first verdict stands, its verdict wins. This needs the harness's
  storage layout and a forged hook line, not just its environment. It is the narrowest exposure possible while a
  same-uid model holds the secret, but it is real, and it is not closed here.
- **Candidate hooks in Codex.** `--setting-sources=user` is Claude's flag. A Codex reviewer gets its hooks from the
  engine's pinned `.codex/hooks.json` and the per-launch override, but this ticket didn't audit what else Codex reads
  from a worktree's `.codex/`.

Closing the transcript path needs the reviewer's children to be unable to read the harness's files: a separate uid or a
filesystem sandbox for review steps. Proposed follow-up: **"Engine: a review step's children can't read the reviewer's
transcript or the engine's files"** (sandbox reads for review steps; see A-I2). A second, smaller follow-up: **"Engine:
a Codex reviewer loads nothing from the worktree's `.codex/` but the engine's hooks."**
