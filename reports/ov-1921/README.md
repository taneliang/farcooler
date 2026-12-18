# ov-1921: a design review for UI changes

## Summary

- **The workflow gets two more steps after gate-0.** `ui` is a route step: it reads the ticket's changed paths and
  answers `design` or `skip`. `design` is an agent review with a brief of its own. A ticket that changes the web
  client's UI is reviewed at gate-0, then at `design`, then goes on to the owner's path rules (`route`). A ticket that
  doesn't is sent from `ui` straight to `route`. A ticket that is both UI and owner-ask goes through gate-0 and
  `design`, then waits at `approve`. A design rejection sends the ticket back to `build`, as gate-0's does. Its fix
  round then goes through gate-0 again.
- **The engine needed two changes, both built and tested.**
  1. A route step can answer labels of the definition's own (`"labels": ["skip", "design"]`). Before, it could answer
     only the landing routes `push`, `ask` and `pull_request`.
  2. `workflow verdict --shot FILE` keeps a reviewer's screenshots beside its receipt. The reviewer's scratch folder
     is cleared when its step ends, so pictures left there would be gone before the fix round.

  A per-step review brief already existed (`ReviewOptions.prompt`, ov-1071), so the brief uses it unchanged.
- **Cost per UI ticket**, from dry runs on two landed UI tickets: **2.3 and 6.3 minutes, and 89.6k and 84.6k
  tokens.** That is about 4 minutes and 87k tokens on average, on Opus. Both dry runs passed, so neither would have
  caught anything. See "Dry runs" for why, and for what that says about the step.
- **I couldn't export today's definition.** `farcooler-canary workflow bundle` (and `workflow get`) refuse an engine
  agent with "scope denied: known caller required". So the ready bundle and its diff are made against the newest bundle
  in the repository, `reports/ov-1460/workflow-main.json`. `add-design-review.py` makes the same change to whatever is
  live. **The manager should run it on a fresh export**, as shown below.

## For the manager: publishing it

```sh
farcooler-canary workflow bundle overnight > today.json
python3 reports/ov-1921/add-design-review.py today.json > draft.json
diff <(python3 -m json.tool today.json) <(python3 -m json.tool draft.json)   # the change below, and nothing else
farcooler-canary workspace workflow-draft overnight --file draft.json
```

The script inserts the two steps from [`design-step.json`](design-step.json) right after gate-0. It pins them to the
configuration that gate-0 pins, and adds `models.design`. Nothing else in the bundle changes. It refuses a bundle with
no `gate-0` or `route` step, and one that already has the design review.

The runner must be on a build with this branch before the draft publishes. An older runner refuses route rules that
carry `labels` ("unsound path rules"), and its `workflow verdict` has no `--shot`.

- [`workflow-main.json`](workflow-main.json): ready to publish. It is ov-1460's bundle with the change.
- [`workflow-main.diff`](workflow-main.diff): the exact diff against ov-1460's bundle, pretty-printed. The new
  argument lines are long because each is one JSON string. Here they are decoded:

`ui`'s rules (`operation.arguments[1]`), first match per file:

| Glob | Label | Why |
|---|---|---|
| `services/web/src/client/generated/**` | skip | The wire types generated from Rust. They draw nothing. |
| `services/web/src/client/glacier/protocol/**` | skip | The runner protocol layer. Screens never import it (`ARCHITECTURE.md`). |
| `services/web/src/client/glacier/sync/**` | skip | Subscriptions and reads from the runner. Nothing on screen comes from here. |
| `services/web/src/client/**` | design | Every screen, sheet, dialog and component (`.tsx`, and the older pages' `.ts`), every stylesheet (`tokens.css`, `app.css`, `glacier/*.css`), the icons, `index.html`, and the page copy (`copy.ts`, `say.ts`). The older pages draw from plain `.ts` files (ov-1902 changed `connect.ts`), so no extension rule can split screens from logic. Store and select changes stay in, because they change what a screen shows. |
| `crates/client/src/glacier_*.rs` | design | Glacier's words, glyphs and reasons live in the core (R-112: "Every word, glyph and reason", `glacier_plan.rs`). A wording change there is a UI change. |
| `crates/client/src/glacier_*/**` | design | The same, for the screens split into folders (`glacier_landings/`, `glacier_plan/`). |
| anything else | skip | The default. |

A ticket takes `design` when any one of its files does. Test files under `services/web/test/` are not UI on their own.

`design`: an agent review (`limit` 3, so up to three send-backs), `rejected` → `build`. Its models are `claude:opus`
first, then `claude:sonnet`. Opus is the default because the step is judgement over pictures, and both dry runs ran on
Opus. The brief is [`design-brief.txt`](design-brief.txt), word for word what the step pins. A test checks that the two
match. It comes after the engine's own review brief, which already covers the range, the scratch folder and the
verdict command.

### What the owner sees in the draft's summary

`workflow_summary` now gives a review that only a route's own label reaches a line of its own: "An agent reviews
tickets routed to `design` at `design`, and it must give a verdict. Path rules (first match per file): …; otherwise
`skip`." Without this, the draft would have said "An agent reviews each ticket" twice.

## What was built

| Piece | Where |
|---|---|
| Route rules with labels of their own: 2 to 8 plain words, never `passed` or `rejected`. Default and rules must use them. The most careful file decides, ordered as listed. | `crates/daemon-contracts/src/path_routes.rs` (`labels`, `answer`) |
| The route step answers the label, and its fact records it | `crates/daemon/src/workflow_runtime/coding_verbs.rs` (`route_paths`) |
| Publication refuses a label of the step's own that has no route, since such a label would fail every ticket that took it | `crates/daemon/src/workflow_runtime/coding.rs` |
| `workflow verdict --shot FILE`: up to 12 PNGs of at most 4 MB each, no links, no two with the same name. They are copied to `<receipt>.shots/` before the receipt is written, and the summary ends with `Screenshots: <folder>/`. If any one is refused, nothing is kept. | `crates/daemon/src/workflow_runtime/verdict_shots.rs`, `coding_execute.rs` (`write_agent_verdict_with_shots`), `crates/cli/src/workflow.rs` |
| The draft summary's line | `crates/daemon/src/workflow_summary.rs` (`routed_to`) |

Labels are opt-in. Rules without `labels` serialize exactly as before, so every published route pin is unchanged.

## Tests

`crates/daemon/src/workflow_runtime/design_review_tests.rs` runs the real runtime with scripted agents. It uses main's
shape with the fragment exactly as it will be published (gate-0, `ui`, `design`, `route`, `approve`, join). gate-0
reviews with Sonnet and `design` with Opus, so the record of which reviews ran, and in what order, shows the path each
ticket took:

| Ticket changes | Ends at | Reviews |
|---|---|---|
| `crates/daemon/src/a.rs` | join | gate-0 |
| `services/web/src/client/glacier/screens/Plan.tsx` | join | gate-0, design |
| the same, with `services/web/**` owner-ask | approve (waiting for the owner) | gate-0, design |
| `services/site/public/index.html` (owner-ask only) | approve | gate-0 |
| `services/web/src/client/generated/wire-types.ts` | join | gate-0 |
| `crates/client/src/glacier_plan.rs` | join | gate-0, design |

Two more tests:

- **A design rejection.** The reviewer is launched with the engine's brief followed by the design brief. It rejects
  with one screenshot. The picture is kept under the receipts folder, the finding ends with where it is, the ticket goes
  back to build, and the fix round runs gate-0 and `design` again before the join.
- **An unrouted label and the draft summary.** Removing either label's route is refused at publication. The summary
  names the design review and its rules. The pinned brief equals `design-brief.txt`.

Unit tests cover the labels in `path_routes.rs` (most careful file, first match, default, the landing routes
unchanged, malformed label sets) and the screenshots in `verdict_shots.rs` (kept under their own names; not a PNG, a
link, too large, a duplicate name or too many keeps nothing). main's own bundle check
(`main_bundle_runs_the_lane_rules`, `FARCOOLER_OV1071_BUNDLE=reports/ov-1921/workflow-main.json`) passes on the new
bundle.

## Dry runs: cost and catch

I ran the brief by hand as the reviewer would, on two landed UI tickets. Each run had the ticket's own range, a
worktree at its landed commit, an Opus agent, and no help from me. The minutes are each agent's wall time. The tokens
are the agent's total as reported by the harness.

| Ticket | Draws | Minutes | Tokens | Verdict |
|---|---|---:|---:|---|
| ov-1758, the Plan redrawn (3434e0439..359dd86a6) | The Plan, four states (default, a ruling opened, Next being edited, empty) × 4 widths × 2 themes, and ov-1751's `plan.html` at 1280 and 390 | 2.3 | 89,568 | passed |
| ov-1902, Connect a Runner's request line (02a708529..99565ac49) | The Connect page, asking and empty states × 4 widths × 2 themes. ov-1751 does not draw this page. | 6.3 | 84,647 | passed |

**Per UI ticket: about 4 minutes and 87k tokens on Opus**, for a ticket that passes on the first round. Most of the
tokens are pictures, about 1.5 to 2.5k each, plus the diff and the branch's report. Most of the time is setup. ov-1902
needed the wasm module (`crates/web/test-module.sh`: 1.6 minutes, mostly building wasm-bindgen-cli 0.2.126, which the
lockfile pins but which wasn't cached), and its screenshot script hung for 3 minutes before it was stopped. A rejection
adds a fix round: a build, gate-0 again, and `design` again.

**What it would have caught: nothing on these two, and I think that is right.** I looked at the pictures myself:
[the Plan at 1280](dry-run/ov-1758-plan-1280-light.png) beside [ov-1751's](dry-run/ov-1758-ov-1751-plan-1280-light.png),
and [the Connect page at 390](dry-run/ov-1902-connect-asking-390-light.png) and
[at 1280, dark](dry-run/ov-1902-connect-asking-1280-dark.png).

- **ov-1758.** Every place it differs from the drawing is explained in the branch's README ("Where it differs from the
  drawing"). A DOM check across all 32 views found no sideways scroll and no clipped text.
- **ov-1902.** It removes one warning style. The line left behind uses the page's muted body text and the app's words
  ("Connected from …" on Add Runner).
- **Seen but out of scope.** The ov-1758 reviewer correctly left out two things: the phone top bar says "Far Cooler"
  where ov-1751 says "Plan", and the orchestrator pane folds at 768 and 1024. Both belong to the shell, not the ticket.
  The ov-1902 reviewer saw that a long runner name's heading runs past the body text's measure at 768 and up. The
  change doesn't draw that, and it was the same before. It could be its own ticket.

So these two runs show the cost and that the step doesn't send back clean work. They don't show that it catches
defects. The tickets that motivated the step are better tests of that: the Runner sheet (ov-1920) and the clipped
dialog (ov-1919). One limit is already known: ov-1919's runner sheet was cut off **in WebKit alone**. The brief's
screenshots are Chromium, except where ov-1919's stories exist (`stories-check.mjs` lays out window stories in WebKit
too). A dry run on ov-1920's change would answer it. That is the next step for this theme.

### What the dry runs changed in the brief

Both runs used the first brief. I revised it from what the reviewers reported. The revised brief has not been run
again.

- **Stories.** They exist only once ov-1919 lands. The brief now says "if present" and gives the fallback.
- **Widths.** A walk part's `--shots` takes only the widths its tests use: Plan 1280 and phone, Connect 320/768/1280.
  The brief now says to copy the part's `open()` into a script and set the widths. It also says to load packages with
  `createRequire`, and to run the script under `timeout 300`.
- **ov-1751's drawings.** They are drawn at 1280 and 390 only, inside a stage that is scaled down, with the theme set by
  `data-theme`. The brief now gives the selectors and the attribute, and how to judge 768 and 1024.
- **Screens ov-1751 doesn't draw** (sign-in, enrolment, Add runner). The brief now holds these to the tokens and to a
  "before", taken from `$FARCOOLER_BASE`.
- **Targets.** The diff is narrowed to `services/web/src/client` and Glacier's core files. A stylesheet class counts
  only when added or changed, not removed. States are named.
- **Setup.** The wasm module (`WEB_WASM_DIR`) and `npm ci` are named.

A walk-side `--widths` option would let a reviewer skip copying a part. It's not built here: it's a change to
`journey.mjs` and every part, beyond this ticket.

## What this doesn't do

- Publish anything: the manager publishes it.
- Change gate-0, the route, `approve` or the join.
- Run on the Mac or phone apps' UI. Only the web client is routed.
