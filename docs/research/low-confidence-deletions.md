# Low-confidence test deletions (ov-1805)

Swept on 2026-12-11: `farcooler-store`, `farcooler-core`,
`farcooler-protocol`, the ceremony and rtc crates, `services/web` and
`services/relay` vitest, and `scripts/*-test.py`. 35 tests deleted.

Rules, from the ticket:

- **(a)** guards a state the types, constructors or callers can't produce
- **(b)** checks a getter, re-export, framework or std guarantee, or a copied
  constant
- **(c)** kills no mutant another test doesn't, and no fix commit in the
  replay set needs it

A test that a bug fix added stays. A copied constant also stays when it is the
only thing that enforces a release, compatibility or security contract:
capability words, the method table, the client being off on stable, and the
list of migrations an older build may read past.

## Counts

| Crate or suite | Tests before | Tests after |
| --- | --- | --- |
| farcooler-protocol | 73 | 55 |
| farcooler-ceremony | 100 | 91 |
| farcooler-store | 694 | 690 |
| farcooler-core | 800 | 797 |
| farcooler-rtc | 62 | 62 |
| services/relay vitest | 925 | 925 |
| services/web vitest | 560 | 560 |
| scripts/*-test.py | unchanged | unchanged |

Rust counts are what `cargo nextest list` reports, ignored tests included.
Relay counts are `vitest list` over both configs: 880 after in `vitest.config.ts`,
and 45, unchanged, in `vitest.signal.config.ts`. One test was deleted and one
added, `test/storage-pop.test.ts`: the landing gate failed this branch on a
harness fault in `test/migrations.test.ts`, which `vitest.config.ts` now fixes.

## Mutation kill rate on the files that lost tests

cargo-mutants 27.1.0, `--in-place`. Killed / viable.

| Source file | Before | After |
| --- | --- | --- |
| protocol `lib.rs` | 23/71 | 24/71 |
| protocol, all of `src/*.rs` | 72/149 | 73/149 |
| ceremony `lib.rs` | 38/38 | 38/38 |
| store `migrate.rs` | 28/29 | 28/29 |
| store `review.rs` | 10/14 | 10/14 |
| core `theme.rs` | 38/41 | 38/41 |
| core `feed.rs` | 152/173 | 152/173 |
| relay `index.ts`, default route (by hand) | 1/1 | 1/1 |

- The other protocol files that lost tests hold only tests. They pin
  `proto/farcooler.proto`, which cargo-mutants doesn't mutate; see the lint
  evidence below.
- The one protocol mutant gained (`lib.rs:1215`, `*` to `+`) comes from no
  change in coverage. Read it as run-to-run noise, not a gain.
- Store: the "before" figure is the union of two runs, one with only the four
  deleted tests and one with every other test. All 13 mutants the four killed
  are killed without them. To fit 20 minutes, the second run went in two
  stages: everything but `engine_cutover` and `line_migration`, then the
  survivors against those two. One test was left out of both sides:
  `engine_cutover_storage_restore_refuses_replaced_journal_and_effect_leaves`
  asserts it finished within 2 s and fails on a loaded machine. It passes
  alone and was not changed.
- `feed.rs`: the deleted test alone kills 52 mutants. The rest of core kills
  all 52.

## Deletions

### farcooler-protocol

**Tag numbers, rule (b).** Each copies numbers from `proto/farcooler.proto`.
`scripts/proto-lint.py`, which CI's wire job and the gate run, refuses a
renumber. Checked by renumbering each of the 156 pinned fields one at a time:
the comparison with `proto/baseline/canary.proto` refused 151, and
`--since-baseline` refused the other 5, which are newer than that baseline
(`Request.task_notes`, `Result.task_notes_page`, `TaskChanged.parts`,
`TaskDetail.older_notes_before`, `TaskGetRequest.notes_limit`).

| Test in `crates/protocol/src` | Evidence |
| --- | --- |
| `ruling_wire_tests::rulings_hold_their_tags` | proto-lint |
| `ruling_wire_tests::the_owner_s_marks_hold_their_tags` | proto-lint |
| `cost_wire_tests::cost_holds_its_tags` | proto-lint |
| `line_wire_tests::the_line_holds_its_tags` | proto-lint |
| `plan_layer_tests::the_layer_holds_its_tags` | proto-lint |
| `task_starts_tests::waits_and_workers_hold_their_tags` | proto-lint |
| `board_reads_tests::read_state_holds_its_tags` | proto-lint |
| `tests::renamed_messages_keep_their_field_numbers` | proto-lint |
| `tests::workspace_additions_take_fresh_tags` | proto-lint |
| `tests::needs_you_takes_fresh_tags` | proto-lint |

**prost's own guarantees, rule (b).** prost skips unknown fields and reads back
what it wrote.

| Test in `crates/protocol/src` | Evidence |
| --- | --- |
| `ruling_wire_tests::a_plan_with_rulings_reads_the_same_to_an_older_app` | unknown fields are skipped |
| `ruling_wire_tests::the_new_fields_are_skipped_by_older_readers` | unknown fields are skipped |
| `cost_wire_tests::a_plan_with_cost_reads_the_same_to_an_older_app` | unknown fields are skipped |
| `line_wire_tests::a_plan_with_the_line_reads_back_whole` | encode, then decode |
| `plan_layer_tests::builds_before_the_layer_ignore_it` | unknown fields are skipped |
| `board_reads_tests::an_older_client_ignores_the_new_fields` | unknown fields are skipped |
| `lib::a_new_client_decodes_an_old_pages_event_as_unknown` | unknown fields are skipped |

**Impossible state, rule (a).**

| Test | Evidence |
| --- | --- |
| `tests::the_stamped_channel_is_one_of_the_four` | `CHANNEL` has type `Channel`, an enum of four variants |

### farcooler-ceremony (`crates/ceremony/src/lib.rs`)

Mutants on `lib.rs`: 38 of 38 viable killed with and without these nine.

| Test | Rule | Evidence |
| --- | --- | --- |
| `key_b_is_present_only_when_there_is_one` | (b) | reads back the argument just passed to `offer` |
| `an_offer_round_trips` | (b) | serde writes and reads one struct |
| `a_newer_version_is_refused_with_its_number` | (c) | `a_code_this_build_cannot_read_is_refused_before_the_account` refuses the same v99 |
| `a_reply_without_an_alternative_still_decodes` | (b) | serde's default for a missing `Option` |
| `every_runner_carries_the_host_key_to_pin` | (b) | `host_key` is a required field the fixture sets |
| `a_host_key_is_still_pinned_on_a_relayed_runner` | (b) | the same field on the other fixture |
| `a_manifest_round_trips_including_pending_runners` | (b) | serde round trip |
| `a_manifest_round_trips_both_kinds_of_reach` | (b) | serde round trip; the tagged wire shape keeps its own test |
| `a_key_always_derives_the_same_client_id` | (c) | `client_id` is a pure function; no mutant needs this test |

### farcooler-store

| Test | Rule | Evidence |
| --- | --- | --- |
| `migrate::tests::fresh_database_starts_at_version_zero` | (b) | a new SQLite database has no version row |
| `migrate::tests::migrating_advances_the_watermark` | (c) | `migrating_twice_is_a_safe_no_op` makes the same assertion |
| `review::tests::the_review_buffer_has_no_tables_left` | (a) | no code creates the four tables it names |
| `plan::tests::the_layer_s_migrations_are_marked` | (c) | `compat`'s `the_migrations_older_builds_may_read_past` lists every mark |

### farcooler-core

| Test | Rule | Evidence |
| --- | --- | --- |
| `theme::tests::the_old_palette_is_still_available_unchanged` | (b) | four colours copied from the built-in table |
| `theme::tests::light_and_dark_are_both_offered` | (b) | restates the built-in table |
| `feed::tests::print_all_four_rungs_for_representative_states` | (c) | `feed.rs` mutants: all 52 it kills are killed by other tests |

### services/relay

| Test in `test/relay.test.ts` | Rule | Evidence |
| --- | --- | --- |
| `no longer answers lookup or verify` | (c) | no such routes exist; with the default arm changed to answer 200, `does not invent routes` fails |

## Where nothing was deleted

- **farcooler-rtc.** The unit tests in `ice`, `link`, `signal` and `turn_tcp`
  each check real behaviour. The integration tests are ov-1803's to move.
- **services/web.** No clear case. `gives each rate limit a namespace no other
  Worker holds` overlaps `scripts/migration-lint.py`, but it also checks that
  the web Worker has both of its limits, so it stays. The header and CSP tests
  are ov-1804's to keep.
- **scripts/*-test.py.** They exercise gate and policy behaviour.
  `ci-concurrency-test.py`'s overlapping-runs test looks like a copied setting
  but came with a fix (ov-1157).
- **Store and core clusters** in section 3.3 of the test-architecture report
  are left for ov-1804.

## Kept although they look like candidates

- `an_absent_block_reason_is_absent_on_the_wire_and_an_empty_one_is_not`: a
  fix added it (`e847c6890`).
- Protocol tests that mix tag numbers with capability checks
  (`report_takes_fresh_tags`, `terminal_names_and_ports_take_fresh_tags`).
- `usage.rs` `every_model_on_the_pricing_page_has_its_listed_rates`: a copied
  table, but it guards a past price correction.
