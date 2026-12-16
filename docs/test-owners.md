# Which layer tests which rule

A rule is asserted once, at the layer that enforces it. A layer above keeps one
wiring test for each RPC or command: it shows the call reaches the rule and the
answer gets back, and it doesn't run the rule's cases again. This is item 10 of
[`research/test-architecture.md`](research/test-architecture.md); the rules
below are the repeats its section 3.4 found.

Paths are under `crates/`.

## Removing a worktree

| Rule | Owner | Owner tests |
| --- | --- | --- |
| What counts as uncommitted work: a dirty tree, a tree already gone, Far Cooler's own files | daemon service (`removal_needs_confirmation`, `git::is_dirty`) | `daemon/src/service_remove_worktree_tests.rs`, the removal tests in `daemon/src/service.rs`, the hooks-file tests in `daemon/src/git.rs` |
| Removing a dirty tree needs its name typed: none or a wrong one is refused, the right one removes it | daemon RPC (`worktree.remove`) | `removal_rpc_preserves_the_dirty_worktree_confirmation` in `daemon/src/rpc_scope_tests.rs` |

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
| A tree with changes isn't adopted: the step fails with a sentence, and the changes stay | workflow runtime (`refuse_adopting_changes`) | `an_adopted_tree_with_changes_is_refused_and_left_as_it_is` in `daemon/src/workflow_runtime/named_tree.rs` |
| The hooks files Far Cooler writes are not changes; staged or tracked ones, and files beside them, are | daemon git (`git::is_dirty`) | the hooks-file tests in `daemon/src/git.rs` |
| A taken name or branch is refused at Start, before anything is made | workflow runtime (`prepare_start`) | `workflow_service_refuses_a_bad_or_taken_named_tree_at_start` in `daemon/tests/it/workflow_service_over_socket.rs` |
| What `agent dispatch` says for each refusal | CLI (`plan_agent_start::taken`) | `a_named_worktree_covers_the_run_and_a_taken_one_is_said` in `cli/src/plan_agent_dispatch_tests.rs` |

The wiring test for a Start that adopts is
`workflow_service_a_start_adopts_a_branch_with_work_and_a_closed_ticket_reopens`.

The CLI row is not a repeat of the runner's: its link is a fake, and it checks
only the CLI's words.

## Fixtures

The coding workflow's adapter script and `CodingConfig` are written once, in
`daemon/tests/fixtures/coding_adapter.py` and `coding_config.rs`. The engine's
tests (`coding_tests.rs`) and the over-socket tests
(`workflow_service_over_socket.rs`) both include them.
