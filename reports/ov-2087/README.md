# ov-2087: the quick checks run before the reviews

When a build ends, the landing check's lints, type checks and file budgets now run before any review. A failure goes
straight back to the build with its output. **This starts only when the manager publishes the workflow draft below.**

Of the last 20 landing-check failures, this would have caught **9**, including both of Dec 23's.

## What was wrong

- `scripts/lane-gate.py --quick-only` has existed since ov-1443, but no published workflow ever ran it. The draft that
  added it (`377555ae38a3`, ov-1460, Nov 28) was replaced, and none of the approved drafts since has the step.
- It would have missed both Dec 23 failures anyway. It left out every check that needs `npm ci`: `glacier-lint` and
  the web, relay and site type checks.

## What changed

- `--quick-only` now also runs `glacier-lint`, the web, relay and site type checks, and the workflow lint. It takes
  them from the landing check's own plan, after the landing check's own rules have skipped what the change doesn't reach.
- It reports every failure, not only the first, and runs six checks at a time.
- It runs no test suite: the gate's slow self-tests are left out, and the other scripts' self-tests run only when a
  script or workflow changed.
- The landing check still runs everything it ran before.
- **Drift is a test failure.** A new step in ci.yml's wire, web, relay or site job must be a quick check or be named as
  left out, or `ReviewChecksTests` fails.

## The last 20 landing-check failures

Dec 18 13:02 to Dec 23 13:35, from the runner's landing receipts. "Caught" means I ran the new quick checks on the
ticket's own commit, against the main it started from, and the same check failed. ov-1950 is the exception: its base
is too old for this change, so I ran its two failing commands directly.

| Check | Failures | Caught | Tickets |
|---|---|---|---|
| Browser walks | 5 | 0 | ov-1760, ov-2005, ov-2032, ov-2056, ov-2033 with ov-2069 |
| Rust tests | 4 | 0 | ov-1760 four times (alone or in a batch); one also failed a walk, below |
| `daemon-layers.py` | 3 | 3 | ov-1950, ov-1994, ov-1926 |
| `test-leak-check.py --lint` | 2 | 2 | ov-1987, ov-1950 (the same landing as above) |
| `glacier-lint.mjs` | 2 | 2 | ov-2022, ov-2039 |
| `tsc` on the web client | 1 | 1 | ov-2005 |
| `file-size-budget.py` | 1 | 1 | ov-2035 |
| `macos-rust-tests.py --check` | 1 | 1 | ov-2068 |
| `proto-lint.py` | 1 | 0 | ov-2028 |
| Clippy, with the Apple check | 1 | 0 | ov-1950 |
| `rust-select-test.py` | 1 | 0 | ov-1965 |

The rows add up to 22 because two landings failed two of these checks: ov-1950 on Dec 18 14:31, and ov-1760 on Dec 18
20:08.

- **ov-2028 is a quick check but not caught.** It renamed a field that had reached main after the ticket started, so it
  passes against its own base.
- **ov-2005 is caught only in a clean checkout.** Its error was a package that `services/native` had and the landing
  tree didn't. The step runs in the builder's worktree, so if the builder had installed `services/native`, it would pass.

## Time

On carson, on a commit that had failed its landing check:

| Change | Load | Time |
|---|---|---|
| Daemon only | 20 | 12 s |
| ov-2039, the builder's web packages in place | 20 | 13 s |
| ov-2039, installing the web packages | 21 | 28 s |
| ov-2005, installing web, relay and site | 16 | 28 s |

An earlier version took 69 s on ov-2005 at load 32, with a second replay beside it. That is over the minute, so a
fresh install in three services on a very loaded machine may still pass it.

## The manager's steps

Do this after this branch lands. The step runs the ticket's own copy of the script, so a ticket built from an older
main gets the older checks, without `glacier-lint`.

```sh
farcooler-canary workflow bundle overnight > today.json
python3 reports/ov-2087/add-quick-checks.py today.json > draft.json
diff <(python3 -m json.tool today.json) <(python3 -m json.tool draft.json)   # one check, one step, nothing else
farcooler-canary workspace workflow-draft overnight --file draft.json
```

Compare the diff with [`workflow-main.diff`](workflow-main.diff). I made that and [`workflow-main.json`](workflow-main.json)
from the newest approved draft (`9b8596fa6602`, Dec 23), not from a fresh export. The runner re-pins the steps when the
draft is filed. I haven't filed it.

What the step does once published:

- A failure goes to the same worktree and branch, with up to 4 KB of the output in the build's brief. As after a review,
  it is a new agent session.
- It counts toward no review round. The step has its own limit: the fifth failure on one ticket stops its run.

## Choices

- **Clippy is left out.** It failed one landing of the 20 and took about 100 s there, and it takes minutes from cold,
  so it doesn't fit in a minute. `lane-gate.py --clippy-only` exists if you want it as a step of its own.
- **An install is skipped when the builder's packages already match the lock file.** `npm ci` took up to 44 s under load.
- **If `npm ci` times out on the network**, its checks are left to the landing check. The builder can't fix that.

## Tests

- `scripts/landing-policy-test.py ReviewChecksTests`: selection, drift, the install, and reporting of failures.
- `crates/workflow/tests/review_round.rs`,
  `quick_checks_send_a_build_back_before_any_review_and_spend_no_round`: this draft's definition, run by the real engine
  rules.
- I haven't run the draft on a live runner: filing it is the manager's step.
