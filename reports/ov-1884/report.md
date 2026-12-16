# ov-1884: one integration binary per crate

The daemon, cli, client and rtc crates each have one integration test binary, `tests/it/` (`main.rs` plus one
module a file). Test plan item 11 (docs/research/test-architecture.md section 7).

## Test counts (`cargo nextest list`, `--profile ci`, Linux)

| Crate | Tests before | Tests after | Of them integration (ignored tests included in totals) | Integration binaries |
|---|---|---|---|---|
| farcooler-daemon | 4454 (28 ignored) | 4454 (28 ignored) | 547 | 75 -> 1 |
| farcooler-cli | 693 (2 ignored) | 693 (2 ignored) | 60 | 19 -> 1 |
| farcooler-client | 565 (2 ignored) | 565 (2 ignored) | 73 | 11 -> 1 |
| farcooler-rtc | 62 (14 ignored) | 62 (14 ignored) | 40 | 12 -> 1 |
| workspace | 8194 | 8194 | | 161 -> 48 |

The lists match test for test, not only by count: every old `binary::name` is a new `it` test `binary::name`,
with the same ignored flag, and there are none extra.

## Archive build (`scripts/rust-archive.sh`, so `cargo nextest archive --workspace`)

Each run followed `cargo clean -p` of every workspace package (third-party crates stayed built), with CI's
`CARGO_PROFILE_*_DEBUG=0` and `STRIP=symbols`, on a 12-core Linux machine.

| | Run 1 | Run 2 | Run 3 | Median | Archive size |
|---|---|---|---|---|---|
| Before (de33dc78e) | 184.5 s | 116.9 s | 163.9 s | 163.9 s | 917.5 MB |
| After | 99.0 s | 108.7 s | 104.6 s | 104.6 s | 246.5 MB |

The machine was shared with other builds: load before each run was 6.9, 12.4 and 12.0 (before) and 8.9, 11.3
and 10.4 (after). Read the time saving as rough. The size does not depend on load (under 0.1 MB between runs).
The four crates' integration binaries went from 2,453 MB to 210 MB, stripped and uncompressed.

## Filters and partitions

- `scripts/rust-shards.py` on the new archive: 8131 runnable tests, each in exactly one of 4 shards (1971,
  2024, 2044, 2092). Hash partitions go by test name, and names changed, so tests moved between shards.
- Each `.config/nextest.toml` override, the macOS selection and `scripts/ubuntu-defaults-test.sh` picked the
  same tests before and after (old expression on the old archive, new on the new): 19, 91, 49, 4, 25, 3, 2614
  and 165 tests.
- `macos-rust-tests.py --inventory` against the Linux list reports one unmatched module, `code_identity`, which
  Linux has no tests in, before or after. The Mac job checks it on a Mac.

## What changed besides moving files

No assertion or test logic changed. These had to change with the move:

- `mod common;` and the like became one declaration in `main.rs` and `use crate::...` in each module.
- `include_str!` and `#[path]` paths gained a `../`.
- Tests that run themselves again with `--exact <name>` now pass `module::name`. Two of those strings sit in
  test bodies (`an_orchestrator_starts_from_its_home`, `removing_asks_for_its_name`); the rest are in helpers,
  and three `as_a_person` wrappers add the module. A wrong name runs no test and can pass, so one full run had
  a temporary check that each `common::as_a_person` child ran one test. All did.
- Selection by binary name: nextest overrides, `landing_area.py`, `landing_policy.py`, `macos-rust-tests.py`,
  `ubuntu-defaults-test.sh` and the four `rtc-*.sh` scripts now select by module inside `it`.

## Run

The four crates' integration tests, `--test-threads 6`, with the session's `FARCOOLER_*` variables unset: 701
passed, 1 failed, 18 skipped. The failure, `a_person_takes_a_real_runner_from_prepare_to_ordinary_service`
("person required"), fails the same way on de33dc78e from this agent session, whose processes it takes for an
agent. CI has no agent above its tests. Clippy `--all-targets -D warnings` is clean on the four crates, and the
gate script self-tests pass. No GitHub test proof, as the ticket says.

## Worth knowing

- A new integration test file in these crates needs its `mod` line in `tests/it/main.rs`, or it is not built.
- A branch in flight that adds `crates/<these>/tests/foo.rs` still builds it as its own binary, but
  `mod common;` there no longer resolves. Move it into `tests/it/` when landing.
- `cargo test` now runs a crate's integration tests as threads of one process, and some set environment
  variables. nextest (one process a test) is unaffected and is what CI and the gate use.
