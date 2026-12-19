# ov-2015: Web tests under 7.5 minutes

## Status: forecast, not measured

The first acceptance item (median of main's next 5 green runs, `scripts/ci-job-table.py --runs 5`) can only be
read after this lands. Agents hold no token to push or start a run (ov-1943). **Someone has to run that read after
landing**; until then the figures below are estimates.

## Why it was slow

The stories check ran beside the rest of Web tests (ov-1966) on a 4-CPU runner and slowed everything else: in
runs 50461273470, 50424608025 and 50420947317, `npm test` took 199-219 s and crates/web's `cargo test` 179-191 s.
With nothing beside them (50328749130) they took 72 and 42 s.

## What changed

- **A new job, `web-stories` ("Web stories (1/2)", "(2/2)")**, runs the stories check. It needs no Rust, only
  Node and the browsers. `Web` needs it and reports it.
- **`stories-check.mjs --shard I/N`** takes a share of the views, the WebKit views and the keyboard walks, dealt
  out kind by kind. Every one still runs once. Only part 1 looks for pictures whose story is gone, against the
  whole list.
- **Web tests** keeps every other step, with the same commands.
- A landing check is unchanged: `lane-gate.py` drops `--shard` and runs every story once.

## Width: still 11 jobs

The account has no room for a 12th: `ci-macos-capacity.py` puts the total at 20 of 20. So the halves take two
slots that are free early in a run. Until the Rust shards start, at most 9 jobs can run at once; the shards need
the test archive and the Web bundles, and now also `web-stories`. No set of 12 jobs can run at once, and
`ci-macos-capacity.py` requires the new edge (its self-test rejects ci.yml without it).

The cost: **if a stories half ends after the test archive, the Rust shards start late.** The archive ended 4.3 to
5.6 min into the three runs above. The forecast leaves about half a minute or more, less if a browser download is
slow. On a change that doesn't touch the web, the job is skipped and the shards don't wait.

## Forecast

From 50328749130's step times, where nothing ran beside the stories.

| job | run min | ends at min | was |
|--|--|--|--|
| Web tests | ~5.7 (setup 130 s, `npm test` 72 s, then the Engine view beside `cargo test` and the Chrome checks ~135 s) | ~6.3 | 10.6 (mean of 5) |
| Web stories, each half | ~3.2 (setup ~75 s, half of 218 s plus the bundle) | ~3.7 | – |

## Checks run on this tree

On carson, with `FARCOOLER_CHANNEL` and the other session variables unset:

- `stories-check.mjs --shard 1/2` and `2/2`: both passed, 624 of 1248 views and walks each (128 WebKit views and
  8 keyboard walks each), 140 and 210 s at a load of 20 to 30. `--shard 3/2` is refused.
- `ci-macos-capacity.py --self-test` (`ci.yml: (11, 0)`, total 20/20), `lane-gate.py --self-test`,
  `landing-policy-test.py`, `landing-gate-test.py`, `gate-evidence-test.py`, `rust-select-test.py`,
  `rust-shards.py --self-test`, `macos-rust-tests.py --self-test --check`, `ci-concurrency-test.py`,
  `ci-job-table.py --self-test`, `web-gate-inputs.py`, `ci-lock-check.py`, `ci-secrets-lint.py`, `ci-changes.py`,
  `file-size-budget.py`, `copy-lint.py`, `actionlint.sh`: passed.

Not run: CI itself, and the walks (nothing about them changed).
