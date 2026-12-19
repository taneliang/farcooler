# ov-1971: architecture and security reviews, routed by path

## Summary

- **Four more steps, between the design review and the owner's path rules.** `arch` is a route step: a ticket that
  changes the engine, the protocol, the store or the shared core goes to the `architecture` review, any other skips to
  `sec`. `sec` is a route step too: a ticket that changes auth, keys, the fence, the relay, the content policy, crypto,
  secrets or a dependency goes to the `security` review, any other skips to `route`. Every ticket passes both route
  steps in turn, so **a change that touches both kinds of path gets both reviews**, architecture first. A rejection from
  either sends the ticket back to `build`, as gate-0's and design's do, and the fix round goes through the reviews again.
- **No engine change.** ov-1921 built everything this needs: route rules with labels of the definition's own, the
  agent review with a brief of its own, publication refusing an unrouted label, and the draft summary's line for a
  routed review. This ticket is rules, two briefs, a script, a ready bundle and the tests.
- **Each brief asks for a concrete failure path (architecture) or exploit path (security), or none.** A send-back
  must name the sequence or the attacker, the file and line, and what breaks or what they get. A pass says "No failure
  path found" or "No exploit path found", and what was checked.

## For the manager: publishing it

```sh
farcooler-canary workflow bundle overnight > today.json
python3 reports/ov-1971/add-arch-security-reviews.py today.json > draft.json
diff <(python3 -m json.tool today.json) <(python3 -m json.tool draft.json)   # the change below, and nothing else
farcooler-canary workspace workflow-draft overnight --file draft.json
```

The script inserts the four steps from [`review-steps.json`](review-steps.json) just before `route`, pins them to the
configuration gate-0 pins, and adds `models.architecture` and `models.security`. Any step before them that went to
`route` now goes to `arch`: on today's main that is `ui`'s `skip` (ov-1921). On a bundle without the design review,
gate-0's passing ticket flows on to `arch` by position. It refuses a bundle with no `gate-0` or `route`, and one that
already has either review.

`workflow bundle` refuses an engine agent ("scope denied: known caller required"), as it did for ov-1921, so the ready
bundle and its diff are against ov-1921's bundle, the newest in the repository:

- [`workflow-main.json`](workflow-main.json): ov-1921's bundle with the change, ready to publish.
- [`workflow-main.diff`](workflow-main.diff): the exact diff, pretty-printed.

The runner needs ov-1921's build (route labels), which is already on main.

## The route rules

First match per file; a ticket takes the review when any one of its files does. Both steps skip the report folders and
tests (`reports/**`, `**/*_tests.rs`, `**/test*/**`, and for security `**/*.test.ts`; architecture also skips
`**/fixtures/**` and `crates/core/captures/**`): those don't ship, and gate-0 reads them.

`arch` → `architecture`:

| Glob | Why |
|---|---|
| `crates/workflow/**` | The engine: definition, machine, reducers, publication |
| `crates/daemon-contracts/**` | What the engine's steps pin and answer (path routes, landing templates) |
| `crates/daemon/src/workflow_runtime/**`, `crates/daemon/src/workflow_*`, `crates/daemon/src/engine_*` | The engine's runtime in the daemon |
| `crates/protocol/**`, `crates/transport/**` | The wire, and its framing and connection |
| `crates/store/**` | The store and its migrations |
| `crates/core/**`, `crates/agent-core/**`, `services/glacier-core/**` | The shared core, Rust and TypeScript |

`sec` → `security`:

| Glob | Concern |
|---|---|
| `**/Cargo.*`, `**/package*.json` | A dependency. The rule can't tell a new one from a version bump, so the brief says to check the lockfile and pass quickly when no package is new. |
| `crates/fence/**` | The fence |
| `crates/ceremony/**`, `**/*seal*` | Crypto: seals and signatures |
| `services/relay/**`, `services/common/**` | The relay, and the session and origin code it shares with the Workers |
| `crates/web/src/**` | The browser's passkey, session key, enrolment and SSH handshake |
| `crates/daemon/src/enrollment/**`, `**/*enroll*`, `**/*grant*`, `**/*access*`, `**/*scope*` | Enrolment, grants, access and scope |
| `crates/**/*key*.rs`, `**/*session-key*`, `**/*passkey*`, `**/*vault*` | Keys |
| `**/*sign_in*`, `**/sign-*`, `**/*login*`, `**/*ssh*` | Auth |
| `services/web/src/*.ts`, `crates/cli/src/local_web.rs` | The content policy: the web Worker's headers, CSP and its report, and the local web server's CSP. `*` keeps the client's screens out. |
| `**/*secret*`, `crates/core/src/redact.rs`, `**/wrangler.toml`, `.github/**` | Secrets: the secrets lint, redaction, Worker bindings, CI's secrets |

The security rules are 31 of the 32 a step may pin. Several are name globs (`*key*`, `*access*`), chosen to catch the
next file of that kind without a rule edit; they also catch a few files that aren't security (`enroll_view.rs`). That
costs a review that passes, and I took that over missing one.

## Models

Both reviews list `claude:opus` first, then `claude:sonnet`: they are judgement over code the ticket's own builder
wrote, and a cheaper model's pass would be the weaker check. The manager can pick Sonnet per run.

## Tests

`crates/daemon/src/workflow_runtime/arch_security_review_tests.rs`, on main's shape as the script leaves it (gate-0,
ov-1921's `ui` and `design`, then `arch`, `architecture`, `sec`, `security`, `route`, `approve`, join):

- **The route rules**, read from `review-steps.json`: 55 paths, each with the label `arch` and `sec` answer (engine,
  protocol, store and core files; each security concern; files of both kinds; UI, CLI, docs, tests, reports and
  fixtures that take neither), a ticket with one file of each kind taking both, and no change taking the defaults.
- **The real runtime, with scripted agents**, each review on a model of its own so the reviews file shows the path:

  | Ticket changes | Ends at | Reviews |
  |---|---|---|
  | `crates/cli/src/workflow.rs` | join | gate-0 |
  | `crates/workflow/src/machine.rs` | join | gate-0, architecture |
  | `crates/fence/src/scope.rs` | join | gate-0, security |
  | both of those | join | gate-0, architecture, security |
  | `crates/store/src/member_login_policy.rs` (one file of both) | join | gate-0, architecture, security |
  | a screen, the store, `Cargo.lock` and an owner-ask file | approve | gate-0, design, architecture, security |

- **The briefs and the draft**: each pinned brief equals its `.txt`, fits a review's options, and asks for a concrete
  failure or exploit path or none; removing any of the four labels' routes is refused at publication; the summary
  names both reviews and their rules.

## What this doesn't do

- Publish anything: the manager publishes it.
- Change gate-0, the design review, `route`, `approve` or the join.
- Dry-run the briefs on landed tickets. ov-1921's dry runs cost about 4 minutes and 87k tokens a UI ticket on Opus;
  these reviews read code instead of drawing screens, so they should cost less, but that is unmeasured. A dry run on a
  landed engine ticket and a landed relay ticket is the next step.
