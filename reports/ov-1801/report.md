# ov-1801: the section 6 proof, on GitHub

This replaces the INCOMPLETE local proof in the message of 05c49c06a.

Base `eae12f350` (main), head `b0a4e2824`. No source or test file changed
after that head. Both sides ran `farcooler-client`'s whole suite.

- Mutants and fix replay: [run 49160600357](https://github.com/taneliang/farcooler/actions/runs/49160600357)
- Coverage: [run 49162281971](https://github.com/taneliang/farcooler/actions/runs/49162281971)

## (3) Mutants: the same 210 on both sides

| File | Old suite killed / viable | New suite killed / viable |
| --- | --- | --- |
| `session.rs` | 113/188 (60.1%) | 114/188 (60.6%) |
| `session/files.rs` | 8/8 (100%) | 8/8 (100%) |
| `session/board_reads.rs` | 3/3 (100%) | 3/3 (100%) |
| All | 124/199 (62.3%) | 125/199 (62.8%) |

Killed is caught plus timed out. 11 mutants are unviable on both sides.

No mutant the old suite killed is missed by the new one. One goes the other
way (`activity_since`, `+` to `*`). Each mutant's result on both sides is in
[mutants.tsv](mutants.tsv).

`mutants-run-table.md` is the run's own table and says `session.rs` doesn't
hold, naming three `now_millis` mutants at line 1645. That is a false match in
`scripts/test-proof.py`: it pairs mutants by description only, and
`session.rs` has two `now_millis`. The native one (line 1635) is caught on
both sides. The one at line 1645 is `cfg(target_arch = "wasm32")`, is never
built here, and is missed on both sides. `session.rs` is unchanged between
base and head, so `mutants.tsv` compares by exact line and column. The script
is ov-1844's and isn't changed on this branch.

## (2) Coverage: no line lost

[coverage.md](coverage.md) is the diff. The lines the review named are covered
on both sides:

| File | Lines | Old | New |
| --- | --- | --- | --- |
| `ffi/sealed_reply.rs` | 38-44, 63 | covered (21/24 in all) | covered (21/24 in all) |
| `ffi.rs` | 345-348, 408 | covered (1063/1254 in all) | covered (1064/1254 in all) |

So the drop in the earlier local run came from how it was measured, and
nothing needed restoring. `board_reads.rs` and `files.rs` count fewer covered
lines because their in-file tests were deleted.

The GitHub run covers `farcooler-client`. For `farcooler-cli` the local
measurement in 05c49c06a stands.

## (1) Fix replay

| Fix | Taken out | Result |
| --- | --- | --- |
| 2df33f7c0 (ov-1538), as before | `enroll_client`'s `node_key` argument | red: 9 E0061, doesn't compile |
| 2df33f7c0, behavioural stand-in | [the patch](replay-2df33f7c0.patch) | red: 29 pass, 2 fail |
| 64195fd23 (ov-1638) | nothing: the fix touched only the test | nothing to revert |

**The second row is not a revert of the fix.** The six tests this ticket moved
passed an empty node key, so putting the old behaviour back changes nothing
they can see, in the old suite or the new. The patch breaks the same call the
fix edited: it mis-threads the two `bool`s beside the removed argument. The
two tests that go red are
`a_mac_enrolls_twice_and_gets_a_line_with_a_shell_behind_it` and
`a_plain_line_is_refused_at_any_scope_but_host_admin`.

## What the run needed that the workflow lacks

`test-proof.yml` runs `cargo test --package farcooler-client`, which builds
neither `farcoolerd` nor `farcooler`, and the real-daemon tests need both. So
both baselines failed. Under `cargo llvm-cov` the in-process runner also needs
the CLI on `PATH` as `farcooler-local`. [proof-tooling.patch](proof-tooling.patch)
is what the proof runs added. It was on the pushed proof commit only, not on
this branch. The mutant run was made before the `farcooler-local` line was
added, and all 20 of its shards passed their baselines without it.
