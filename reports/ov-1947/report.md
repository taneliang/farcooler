# ov-1947: a reviewer's verdict can't be written by the code it reviews

Fixes ov-1927's finding H-1 (`reports/ov-1927/report.md`).

## What changed

- **No receipt path in the reviewer's environment.** `pin_context` no longer sets `FARCOOLER_RECEIPT` for an agent
  review. Configured reviewer hooks, CI and check hooks are unchanged: they are trusted commands, not the candidate.
- **A per-review key that only the brief holds.** `verdict_key` makes 32 random bytes once per effect and stores them under
  the engine's `receipts/`. The key goes into the reviewer's brief, in the command it is told to run
  (`farcooler workflow verdict --key … --passed …`). It is never put in an environment or on a command line, so a
  build, a test or a `build.rs` that the reviewer starts doesn't inherit it. Tests assert that neither the pinned
  environment nor the argv contains it.
- **The verdict travels over the step's socket.** `farcooler workflow verdict` sends `{"verdict":{key,candidate,passed,summary}}`
  to the step's own hook socket (`FARCOOLER_NATIVE_HOOK_SOCKET`, which the engine checks is the same uid) and waits for a reply. The step
  checks the key (comparing digests) and the candidate, then **writes the receipt itself**, sealed with
  `digest("agent-verdict/v1", key, receipt)`. It logs the peer pid and process name of whoever gave the verdict.
- **The gate takes only a sealed receipt.** `reconcile_coding` and `recorded_verdict` refuse an agent receipt whose seal
  doesn't match. A file that anything else put there is no verdict. It also doesn't block the honest one, because the
  step replaces it when the real verdict arrives.
- **The first verdict stands.** The receipt is created with `create_new`, and a second verdict, even one with the key,
  is refused and changes nothing. A leftover process can't overwrite an honest `passed: false`.

## Proof

`evidence/verdict-proof/`: ov-1927's own `build.rs` and `Cargo.toml`, built with real `cargo` under the environment
the engine pins for a reviewer, in a local test runtime (`proof_test.rs.txt`, output in `output.txt`):

1. As shipped by ov-1927 (reading `FARCOOLER_RECEIPT` from the environment): the variable is gone and nothing is written.
2. The same `build.rs` aimed by hand at the step's real receipt path writes the forged `"passed": true`. The step doesn't
   take it: `recorded_verdict = false`, and reconcile returns `Interrupted`, not `Passed`.

The standing regression test is `gate_tests::the_verdict_command_writes_the_receipt_the_gate_reads`. It covers the
forged receipt, the wrong key, the wrong candidate, a second verdict, and a sealed receipt edited after the fact. The
CLI integration test `an_agent_records_its_verdict` and the scripted reviewer (`scripted_agent.rs`) send verdicts over
the socket, as a real reviewer does. The scripted reviewer's `foreign` mode also writes ov-1927's forged receipt.

## What this does not close (residual, tied to ov-1927 A-I2)

Agents and the engine run as one Unix user with no isolation (ov-1927 Info A-I2, "the stated posture"). The key is
kept off every environment and argv, but a same-uid process that **goes looking for it** can still find it:

- `receipts/<effect>.verdict-key`, `<effect>.brief.json` and `<effect>.launch-brief`, under the engine root, which the
  socket path in the environment reveals;
- the reviewer harness's own transcript (for Claude, `~/.claude/projects/**.jsonl`), which records the brief and the
  verdict command.

Because the first verdict stands, a candidate that does this can record `passed: true` before the reviewer does. That
is a targeted attack on farcooler's internals, not the generic environment-to-file path H-1 proved. Closing it needs
the reviewer's children to be unable to read the engine root and the harness's transcripts: a separate uid or a
filesystem sandbox for review steps. Proposed follow-up: **"Engine: a review step's children can't read the engine's
receipts or the reviewer's transcript"** (sandbox reads for review steps; see A-I2).
