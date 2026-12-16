# ov-1886: each rule tested once, at its own layer

Test plan item 10 (docs/research/test-architecture.md section 7). The owner map
is [`docs/test-owners.md`](../../docs/test-owners.md).

## What went

| Rule | Deleted | What still tests it |
| --- | --- | --- |
| Worktree removal | the client's clean-removal test; the RPC test's second clean removal | the service tests (clean), the RPC test (typed name, now the right one too), the client's dirty test and the CLI test (wiring) |
| Adopted tree with changes | `workflow_service/adopt.rs` | the unit test in `named_tree.rs` (now also: the refusal is a sentence), `git.rs` (hooks files), the adopt wiring test |
| Copied `configured` | the second adapter script and config builder | `tests/fixtures/coding_adapter.py` and `coding_config.rs`, included by both |
| Taken named tree | nothing | see below |

**Taken named tree.** Section 3.4 lists the CLI test as a repeat, but it runs
against a fake link and checks only the CLI's own sentences
(`plan_agent_start::taken`). No runner test covers those, so it stays as the
command's one wiring test.

Added: one staged-file assertion in an existing `git.rs` test, and one unit test
beside `wire_history::archived_value`. The first complete proof showed that only
the deleted adopt test reached those two lines in its filter.

**The other four repeats in section 3.4** (agent rows, a large board, CSP and
migration order) are not on the ticket's deletion list, so their tests stay. The
first version of the map left them out and said it covered section 3.4. It now
names each one's owner and which plan item takes the repeat. No item takes the
CLI's `workflow_get_large_board` or the migration checks. The adopted-tree rule
also names `Exec::verify_tree`.

## Count and wall time

`cargo nextest run -p farcooler-daemon -p farcooler-client --test-threads 4`,
12 cores, shared machine, `FARCOOLER_*` unset, `farcooler` CLI built.

| | Before (2d75b4ab9) | After (d23fe1f34) |
| --- | --- | --- |
| Tests run (30 more ignored) | 4995 | 4993 |
| Wall time | 1914 s | 1569 s |
| Load average, start to end | 18.4 to 11.6 | 8.9 to 8.3 |
| Failures | 3 | the same 3 |

The final head runs 4994 (`cargo nextest list`): the `wire_history` test came
after the timing.

**Don't read the 345 s as a saving.** The two deleted tests took 5.0 test-seconds
between them, about 1 s of wall time on 4 threads. The rest is load. An earlier
pair, without the CLI built, went the other way (1413 s before, 1647 s after).

The three failures need a person's process ancestry and fail from an agent
session on both sides: `a_caller_detached_under_a_claude_neither_removes_nor_assigns`,
`outside_the_runner_an_agent_is_still_an_agent`,
`a_person_takes_a_real_runner_from_prepare_to_ordinary_service`.

## Proof

**Holds**: [run 49896157970](https://github.com/taneliang/farcooler/actions/runs/49896157970),
base `2d75b4ab9`, head `891531d2e`, table in
[`proof-49896157970.md`](proof-49896157970.md). No covered line is lost. The
change has no production code, so there are no mutants.

Its filter is the owner layers and the wiring tests, on both sides.

Earlier runs:

- 49878246865: no daemon coverage. Two `rpc_over_socket` tests fail under the
  proof's `cargo test` on base and head alike
  (`a_pane_split_with_the_changes_preset_is_a_changes_pane`,
  `a_web_page_opens_as_a_pane_beside_the_focused_one`); later runs skip them.
- 49887200094: no coverage. `--skip` given before `--` was read wrongly.
- 49889341492: two lines lost, covered as above.

`workflow_service_process_bootstrap_restart_coding_offline_and_joined_shutdown`
failed once in a filtered local run and passed in every run after it.
