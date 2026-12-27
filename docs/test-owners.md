# Which layer tests which rule

A rule is asserted once, at the layer that enforces it. A layer above keeps one
wiring test for each RPC or command: it shows the call reaches the rule and the
answer gets back, and it doesn't run the rule's cases again. This is item 10 of
[`research/test-architecture.md`](research/test-architecture.md). Its section
3.4 lists seven repeats. Item 10 settles three of them, and the copied fixture,
in the first three sections below. The other four are mapped under
[Repeats not deleted yet](#repeats-not-deleted-yet).

Paths are under `crates/` unless they start with `services/` or `scripts/`.

## Removing a worktree

| Rule | Owner | Owner tests |
| --- | --- | --- |
| What counts as uncommitted work: a dirty tree, a tree already gone, Far Cooler's own files | daemon service (`removal_needs_confirmation`, `git::is_dirty`) | `daemon/src/service_remove_worktree_tests.rs`, the removal tests in `daemon/src/service.rs`, the hooks-file tests in `daemon/src/git.rs` |
| Removing a dirty tree needs its name typed: none or a wrong one is refused, the right one removes it | daemon RPC (`worktree.remove`) | `removal_rpc_preserves_the_dirty_worktree_confirmation` in `daemon/src/rpc_scope_tests.rs` |
| A removal that fails keeps its row, names the file and can be asked again; a folder that isn't git's worktree of the repository is never deleted | daemon (`worktree_removal`) | `daemon/src/service_remove_worktree_tests.rs` |

Wiring tests above the owner:

- `Session::remove_worktree`: `removing_a_dirty_worktree_needs_the_task_name_typed`
  in `client/tests/it/against_a_real_daemon.rs`.
- `farcooler worktree remove` and `root remove`: `cli/tests/it/removing_asks_for_its_name.rs`,
  which owns the CLI's `code: confirmation-required` line.

A clean tree needs no name. That is the service's case, and the layers above
don't run it again.

## A run's worktree

| Rule | Owner | Owner tests |
| --- | --- | --- |
| A tree with changes isn't adopted: the step fails with a sentence, and the changes stay | workflow runtime (`refuse_adopting_changes`) | `an_adopted_tree_with_changes_is_refused_and_left_as_it_is` in `daemon/src/workflow_runtime/wire/named_tree.rs` |
| The same tree changed after Provision made it, before the step is read back: the step fails with a sentence that names the file | workflow runtime (`Exec::verify_tree`, `coding_execute.rs`) | `workflow_coding_a_provisioned_tree_changed_before_its_reconcile_fails_the_step_with_the_sentence` in `daemon/src/workflow_runtime/coding/coding_tests.rs` |
| The hooks files Far Cooler writes are not changes; staged or tracked ones, and files beside them, are | daemon git (`git::is_dirty`) | the hooks-file tests in `daemon/src/git.rs` |
| A taken name or branch is refused at Start, before anything is made | workflow runtime (`prepare_start`) | `workflow_service_refuses_a_bad_or_taken_named_tree_at_start` in `daemon/tests/it/workflow_service_over_socket.rs` |
| What `agent dispatch` says for each refusal | CLI (`plan_agent_start::taken`) | `a_named_worktree_covers_the_run_and_a_taken_one_is_said` in `cli/src/plan_agent_dispatch_tests.rs` |

The wiring test for a Start that adopts is
`workflow_service_a_start_adopts_a_branch_with_work_and_a_closed_ticket_reopens`.

The CLI row is not a repeat of the runner's: its link is a fake, and it checks
only the CLI's words.

## Repeats not deleted yet

Item 10's deletion list doesn't include these four, so every test here stays.
This says which layer owns each rule, and which item in section 7 of the plan
takes the layer above.

| Rule | Owner | Owner tests | Above the owner, and who takes it |
| --- | --- | --- | --- |
| Agent rows page, follow, and come back after a restart, on each transport | daemon (`agent.rows`, `agent.rows_follow`) | `daemon/tests/it/agent_rows_over_every_transport.rs` | None. Item 9 |
| The daemon's replies on a large board fit the frame, or are paged | daemon (`task_ops`, `rpc_task_summaries`, `rpc_plan`, the workflow reads) | `a_long_board_lists_within_the_frame_cap` in `daemon/src/task_ops.rs`, `a_large_boards_first_read_is_small_and_done_is_paged` in `daemon/src/rpc_task_summaries_tests.rs`, the larger-than-one-frame tests in `daemon/src/rpc_plan/detail.rs`, `engine_reads_a_large_board_with_the_shipped_request` in `daemon/src/workflow_runtime/coding/process_logs.rs` | `cli/tests/it/plan_large_board.rs`: item 8 seeds it from a shared fixture. `cli/tests/it/workflow_get_large_board.rs`, the shape of the engine's test: no item names it. `an_announce_on_a_board_of_hundreds_of_failed_groups_costs_the_caller_nothing` (`daemon/src/watch/landing_changed_tests.rs`, over `plan_layer`) is about an announce's cost, not this rule |
| The shell's CSP is exactly the expected policy | the site's Worker (`services/web/src/headers.ts`) | `services/web/test/headers.test.ts` | None compares it again since item 12. The walks on the built client (`services/web/test/browser/app-host.mjs`) fail on a violation in Chromium, which is not a repeat |
| Migration numbers are not claimed twice, and relay files have no gap | `scripts/migration-lint.py` | its `--self-test`, and the run over the tree (`ci.yml`) | No item in section 7 names the two rows below |
| A store migration that older builds can live with stays at its place in the list, marked `Welcome` | store (`MIGRATIONS`) | `migrations_an_older_build_can_open_are_welcome` in `store/src/migrate_tests.rs`, one row for each | |
| Relay migrations are additive, and a shipped one is not edited | relay | `services/relay/test/migrations.test.ts` | |

## Fixtures

The coding workflow's adapter script and `CodingConfig` are written once, in
`daemon/tests/fixtures/coding_adapter.py` and `coding_config.rs`. The engine's
tests (`coding_tests.rs`) and the over-socket tests
(`workflow_service_over_socket.rs`) both include them.
