# ov-1897: ⌘K finds tickets by key or title

Gap 11 of [ov-1893](../ov-1893.md).

| Before | After | Phone, dark |
|---|---|---|
| ![No command matches](shots/before-1280.png) | ![The ticket, listed](shots/after-1280.png) | ![The same at 320 px](shots/after-phone-dark.png) |

These come from the workday walk on a real runner: the same words, typed into the old build and the new one.

## How it works

- Typing in ⌘K lists up to 30 of the workspace's tickets: by key, whole or its start, then by words of the title in any order (case and accents aside). Enter opens one.
- A typed key puts its tickets first. Otherwise commands that say the words stay first.
- The palette reads the whole board in summary form the first time it opens, then only what changed since that revision. A runner too old for summaries is read whole each time.
- The Board's lists, and what it reads, are unchanged.
- Only the workspace on show is searched, as the Board shows only that one.

## Speed on a large board

The ov-1883 fixture (`seed_board`), 5,000 cards, 80% done. [`seed_dump.rs`](seed_dump.rs) reads it through the runner's `task.list` summary call, and [`measure.mjs`](measure.mjs) projects the rows with the built wasm core and times the palette in headless Chromium. Three runs, on a 12-core Linux host at load 2 to 3.

| Step | Time or size |
|---|---|
| Runner: read all 5,000 summaries (debug build) | 43 ms, 553 KB on the wire |
| Core: project them | 105 ms |
| ⌘K until they are searchable, rows already at the page | 22 to 26 ms |
| A keystroke, until drawn: median / worst | 16.5 ms / 17.6 ms (one frame) |

So the first ⌘K on such a board waits for the read, which is mostly the link: 553 KB at this size, about 200 KB at the ov board's 1,761 tickets (in proportion, not measured). "Loading…" shows while nothing else matches. Later openings ask only for what changed.

To run it again, from the repository's root:

```sh
cat reports/ov-1897/seed_dump.rs >> crates/daemon/src/rpc_task_summaries_tests.rs
SEED_OUT=/absolute/rows.json cargo test -p farcooler-daemon --lib ov1897_dump -- --nocapture
git checkout crates/daemon/src/rpc_task_summaries_tests.rs
crates/web/build.sh --channel canary --out /absolute/wasm   # from a clean tree
cd services/web && node ../../reports/ov-1897/measure.mjs /absolute/rows.json /absolute/wasm
```

## Checks, each seen failing first

| Check | Where | Seen failing with |
|---|---|---|
| Opens a ticket on a tab never opened, by key | `walk-ticket page`, `board-glacier` | the old source |
| A key's start in order, and title words | same | the old source |
| No ticket before typing, none under ⌘O | same | a matcher that takes no words as all, with ⌘O reading tickets |
| A keystroke over 6,500 tickets takes about a frame | same | every match listed (median 83 ms, worst 666 ms) |
| Real runner: found by title and by key, opened on its page under its address, and left again | `walk-ticket runner`, `workday` | the old build (no ticket listed); a build that opens no ticket (no ticket page) |
| Read once, then only changes | `test/glacier-search.test.ts` | the old source |
| Matching and order | same | the matcher broken (no case fold, no sort) and uncapped |

The first version of the real-runner step waited for the old ticket dialog, which this path never opens, so it failed on every run. The page was right. With the step fixed, on 16 December, from `831d6a227`: the whole `walk-ticket runner` stage passed, and then the `workday` part passed 8 more times in a row.

Review saw one other failure in 16 runs: the ticket never listed within 30 s. It did not recur in the 9 runs above, and its cause is unknown. The step now types only once the palette's box has the focus, which rules out lost keys, and on a timeout it prints what was typed, whether the tickets were still loading and what was listed.

## Rebase onto `7602f228d`

The one conflict was `KINDS` in `protocol/messages.ts`: it now lists both this ticket's `found` and ov-1896's `seat`. The commit hashes above are from before the rebase.

On the rebased code these passed: both TypeScript checks, `glacier-lint`, `shared-core-lint`, the file-size budget, `npm test`, the `glacier` tests of `farcooler-client` with and without `web`, the canary bundle with its size gate, `budget-check --counts`, `layout-check page`, the `page` stage of `walk-needs-you`, `walk-ticket`, `walk-chat` and `walk-join`, and `walk-ticket runner` (with `workday`).
