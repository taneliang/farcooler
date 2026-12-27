# ov-2158: security routing covers the engine's guards and the signing code

All 29 paths in [`routing.txt`](../ov-1953/evidence/reviewer-view/routing.txt) now go to `security`, with no exceptions.
**This starts only when the workflow draft below is published.** I haven't filed it.

## What changed

- Eight rules for what was skipped now sit before the test skips: `**/*.toml`, `**/*local**`, `crates/**/*step_up*`,
  `crates/daemon/src/**git**`, `crates/daemon/src/workflow_drafts.rs`, `**/review_shell*`, `**/scripts/**` and
  `services/*/src/*`.
- `verdict_key.rs` already went to `security`, by a key rule. That rule stays after the test skips: the file's path has
  no test folder or test name, so the skips can't take it.
- To fit the cap of 32 (`MAX_RULES`), ten rules are merged into wider ones. Nothing the old list sent to `security` is
  skipped now. The list is exactly 32, so the next rule needs another merge.
- `crates/daemon/src/workflow_runtime/coding/guard_route_tests.rs` lists the 29 paths and checks them against the draft.

## The cost

The wider rules take more than the 29 paths.

| | Before | After |
|---|---|---|
| Tracked files sent to `security` (of 6,559 before this report) | 289 | 645 |
| Of the last 200 non-merge commits, those sent to `security` | 47 | 115 |

Expect about two and a half times as many security reviews. Commits aren't tickets, so this is an estimate of the rate.

- `**/scripts/**` accounts for the most: 237 of the 356 added files. I kept it whole, because the landing check runs
  many scripts beyond the ones the review named.
- `services/*/src/*` also takes the files directly in `services/native/src`, such as `App.tsx`.
- `**/*sign**` also takes anything with "design" in its file or folder name. `**/*local**` also takes `local_time.rs`.

To cut the number, narrow those rules. Each narrowing needs more rules than the cap has room for, so the cap would have
to rise too.

## The owner's or manager's steps

After this branch lands:

```sh
farcooler-canary workflow bundle overnight > today.json
python3 reports/ov-2158/guard-routes.py today.json > draft.json
diff <(python3 -m json.tool today.json) <(python3 -m json.tool draft.json)   # the `sec` step's rules, nothing else
farcooler-canary workspace workflow-draft overnight --file draft.json
```

Then approve the draft. Compare the diff with [`workflow-main.diff`](workflow-main.diff). I made that and
[`workflow-main.json`](workflow-main.json) from ov-2087's draft, not from a fresh export. The script stops if `sec` has a
rule it doesn't know.

No secret, account or deploy is involved.
