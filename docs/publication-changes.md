# What a workflow change does to running tickets

Publishing a workflow applies at once. A run goes on from the step it is in, and meets each change when it gets to
the step that changed (ov-1906). It starts over only when the step it is in changed, or when its state means nothing
under the new workflow. The code is `crates/daemon/src/workflow_runtime/wire/publication_classes.rs`; the tests are
`publication_classes_tests.rs` beside it.

## The rules

- **A step in flight finishes under the definition it started with.** Nothing is stopped. The run moves to the new
  workflow when the step ends, and its next step runs as now published.
- **A step that only waits for a slot isn't started**, so it is asked for again and runs as now published. If a
  person approved it, the approval was for the old step, so a change to its work restarts the run. The same holds for
  a step that waits out a provider outage (ov-1686).
- **A change to the step a run is inside restarts the run** when that step ends. The engine keeps that on the run
  (`changed_step`), so a runner restart doesn't lose it. If the step fails and is tried again, or sends the run back,
  the run meets the new step anyway and doesn't restart. Publishing the step back as it was cancels the restart.
- **A run whose commit a review has rejected goes back, it doesn't restart** (ov-2054). While the other reviews of that
  commit report, a change to a review in flight waits for the next commit. If the run can't go on for another reason
  (the step it is at is gone, say), it restarts with every finding so far in the build's brief, and the round counts
  towards the re-scope limit. The re-scope stop itself comes at the next rejection.
- **A run that restarts** begins at its first step, on the branch it already has.
- **A landing group is a run of its own.** A changed gate starts the group over with its tickets; the tickets keep
  their builds and reviews. A group that has pushed finishes under its old definition.
- **A run doesn't go back for a step added behind it.** To hold it to a new gate, send it back to build.

A refused `workspace set-workflow` says what it refused and what to do instead: which change needs a person (the
landing remote, a check command, an approval), which field of the file is wrong, or which argument is out of date.
The words are in `crates/daemon/src/workflow_runtime/wire/publication_refusals.rs`, with a test for each kind.

`workspace set-workflow` prints, before it publishes, how many tickets restart and why each does. Afterwards the
reason is in the `AdoptPublication` event (`why`), in the run's `history` and in the `publication_restarted` notice.
While a run waits for its step to end, `workflow get` says so under `places.moving`. Each step's effect in the log
keeps the `definition_pin` and `policy_pin` it ran under.

## Every field

"Before" is what the engine did until ov-1906 to a run not yet done. "Restarted" means from its first step, once the
step in flight ended.

### The definition

| Field | Before | Now | Why any still restarts |
|---|---|---|---|
| `machine.build_slots` | Restarted | Carries on. The runner's next scan uses the new number | |
| `machine.build_jobs`, `load_limit`, `target_cap_gb` | Restarted | Carries on. Each step that starts later gets the new limit; a step in flight keeps its own | |
| `machine.disk_floor_gib`, `disk_margin_gib` | Restarted | Carries on. The next build to ask for space uses them | |
| `start_policy` | Carried on | Same: the next scan for starts and queueing | |
| `limits`, `send_backs`, `max_reworks` | Carried on | Same: checked at the next retry, return or send-back. What a run already spent stays | |
| `models` | Carried on if no step could start another agent's hooks, else restarted | Carries on. The next start of the step uses the new list; a picked model still listed is kept | A step a person approved, if its model is no longer listed: the approval was for that agent |
| `fallbacks` | Restarted | Carries on: the next usage limit | |
| `rework_target` | Restarted | Carries on: the next rejection goes to the new target | |
| `policies` (CI reruns) | Restarted | Carries on: the next red CI | A run in the middle of a rerun whose rule is gone: nothing says how to judge it |
| `script_policies` (hooks) | Restarted | Carries on: the next time the hook's point comes up. A call in flight finishes first | |
| `build_folders` | Restarted | Carries on: the next cleanup | |
| `source` | Restarted | Carries on: it's a label | |
| `schema` | Restarted | Restarts | Schema 1 and 2 count returns differently, so the run's counts don't carry |
| `groups` | Restarted | Carries on, field by field below | A ticket whose group is gone has no landing step to wait at |

### A step, in `stages` or in a group's `steps`

| Field | Before | Now | Why any still restarts |
|---|---|---|---|
| `routes` | Restarted | Carries on. A step in flight is routed as it started; one waiting on a verdict uses the new routes | |
| `limit`, `max_attempts` | Carried on | Same | |
| `kind`, `progression` | Restarted | Carries on unless the run is at that step, started or not | What it waits for (a person, an approval, a process) is no longer what the step asks |
| `operation` (arguments, environment) | Restarted | Carries on unless the run is inside that step and no review has rejected its commit | Its result would answer for a step nobody publishes any more |
| `id` (a rename) | Restarted | A removal and an addition | As a removal |
| A step added | Restarted | Carries on. Ahead of the run, the run gets to it; behind the run, it doesn't go back | |
| A step removed | Restarted | Carries on unless the run is at it, or was sent back by it, or it asked for changes in the review round still open | There is no step to go on from, or the run's return count names nothing |
| Steps reordered | Restarted | Carries on unless a step the run hasn't had yet moves behind it | The run would land without a step both workflows ask for |

### A landing group

| Field | Before | Now | Why any still restarts |
|---|---|---|---|
| `limit` | Carried on | Same: the next ticket to queue | |
| `steps` | The group was cancelled and its tickets restarted | As the table above, for the group only; the tickets stay in it | The group starts over if the step it is in changed: its candidate was judged by the old one |
| `exclusive` | The group was cancelled and its tickets restarted | Follows the adapter's landing target, so a change restarts every run | The branch was made for the other target |

### The adapter

Every step names the whole adapter by digest, so before ov-1906 any change here restarted every run, except
`dependency_seed`, an app update's own hook files, and `runner move`. The engine now compares only the parts a step
runs, and a run restarts only if it is inside such a step.

| Field | The steps it belongs to | Who still restarts, and why |
|---|---|---|
| `checks[n]` (a gate's command, environment, timeout) | The check or gate that runs it, and an agent review that runs it alongside | A run inside one: its answer is the old gate's |
| `harness` (agent command, hooks, prompt) | Builds and agent reviews | A run inside one |
| `reviewer` | Command reviews | A run inside one |
| `ci` | CI waits and the group's base wait | A run inside one |
| `pull_request` | Pull request steps | A run inside one |
| `landing.job`, `landing.config_digest` | Provision, landing, CI and pull request steps | A run inside one |
| `repository`, `landing_ref`, `landing.repository`, `landing.target` | All | Every run: its branch was cut from, and checked against, another target |
| `base` | None: each run recorded its base when it was provisioned | None |
| `security_reviews` | None: it is checked when the workflow is published | None |
| `dependency_seed` | None: it only warms a build's cache | None |
| `notifications` (beside the adapter) | None: the next notice uses it. A change restarted every run before | None |
