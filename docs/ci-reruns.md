# Rerunning a flaky CI job

A published schema 2 definition can give an `AwaitCi` step a single retry for
named jobs (ov-1113). The rule belongs to the definition's `policies` map:

```json
"policies": {
  "flaky-ci": {
    "point": "ci.result",
    "step": "ci",
    "rule": { "rerun_failed": { "jobs": ["Rust (macos-latest)"], "times": 1 } }
  }
}
```

`step` names an `AwaitCi` step, including a group's step. The group inherits
its matching rules when formed. Job names match exactly. `times` must be 1;
empty lists, duplicate names, other step kinds and unknown rule fields are
refused. The optional `fallback: "accept"` keeps the result's published
route, as does leaving it out. It never marks red CI as passed.

The CI adapter's pinned environment must name its absolute `CI_GH` executable.
The engine adds `run rerun <id> --failed --repo <repository>` itself, using that
environment. The CI look command only reads. The runner's suggested adapter
reads the run's `run_attempt` and all failed job names from that exact attempt,
including every page of jobs. A custom adapter writes the same receipt:

```json
{
  "binding": "<FARCOOLER_OPERATION_BINDING>",
  "repository": "owner/repository",
  "run": {
    "id": 73,
    "run_attempt": 1,
    "name": "CI",
    "head_sha": "<FARCOOLER_CANDIDATE>",
    "event": "push",
    "status": "completed",
    "conclusion": "failure",
    "html_url": "https://github.com/owner/repository/actions/runs/73",
    "created_at": "2026-11-13T00:00:00Z"
  },
  "failed_jobs": ["Rust (macos-latest)"]
}
```

Old receipts without attempt or failed-job facts still route their CI result;
they cannot authorize a rerun. A receipt's binding, repository, workflow, event
and candidate are checked before its facts reach the rule.

When every failed job is listed, the reducer spends the count on the item and
emits a separate `RerunCi` effect. That effect records its send intent before
calling GitHub, then writes its own receipt. Success resumes `AwaitCi` on the
same commit. The adapter receives `FARCOOLER_CI_RUN` and must look at that run;
only a strictly newer attempt can finish the wait. A second red or an unlisted
failure follows the step's original rejection route. Its wait deadline starts
again after the rerun is accepted; restarting a wait retains that deadline.

Recovery never sends the rerun again. An existing receipt settles it; without
one, recovery reads the run and accepts only a newer attempt of the same run,
commit, workflow and event. If GitHub cannot confirm the send, the effect stays
`Uncertain`, with its count spent. Replaying the event log reads the recorded
CI facts and reproduces the same decisions without contacting GitHub.

A group's CI rejection fails the group unless the step routes it elsewhere. In
the push templates CI runs on the group's candidate branch before the push
(ov-1269), so a rejection there lands nothing and the tickets go back to their
builds. As with other CI
failures after a push, tickets keep the commit that already landed; rerunning
CI cannot undo a push or send those commits back through landing.

## Candidate branches

The repository's retry controller (`scripts/ci-runner-retry.py`) and the CI
wait's controller follower treat a `landing/<id>` run like a main run: one retry
of failed jobs, and retries of runner acquisition. A candidate's run is the
verdict main reuses, so without them a flaky test would send a whole group back.
A candidate whose branch has moved on or is gone is not rerun: its rerun would
cancel the newer candidate's run.

## Native runs

The controller also reruns a job of a Native run on main that never got a
machine, up to the same attempt limit as CI and macOS (ov-2059). It does not
rerun a red Native build or walk, which holds no landing. Native runs take turns
at the one background Mac, so once a newer main commit has its own run,
`native-supersede.yml` cancels the older ones still waiting for their turn, and
the controller does not bring them back. A run that has started finishes.

## The background Mac's queue

`background-macos` is first in, first out, and GitHub has no way to put one job
ahead of another. Two things keep it short (ov-2084):

- **An old Canary Mac build steps aside.** When its turn comes, `canary-mac.yml`
  asks on Linux whether a newer commit on main passed CI and the Mac lane and has
  its own Canary run. If so, it takes no Mac and its Mac publish is skipped. Its
  Linux build and publish carry on. A build that has started finishes, and is
  signed in the same turn.
- **A TestFlight upload isn't in it.** Its Mac jobs have a queue of their own,
  `testflight-macos`, on the fifth Mac, which nothing else uses, so an upload
  waits for no Canary, Native or Nightly job. `scripts/ci-macos-capacity.py`
  holds the count at five.

## TestFlight runs

The controller reruns a TestFlight job that never got a machine, for up to 12
hours after the run was started (ov-2163), if the repository's owner started the run from main and hasn't started
another upload since. It never reruns a real failure. The rerun is the same run:
same commit, same inputs, same `github.actor`, which every job in
`testflight.yml` requires to be the owner.

When the 12 hours end without a Mac, or GitHub's limit of 50 reruns does, the
controller opens an issue naming the run. Nothing on GitHub can message the
manager's session, so the manager checks the open issues, as for a red nightly.
A new upload gets 12 hours of its own.

## Changing a published workflow to candidate-first

A workflow published before ov-1269 pushes the target and then waits for CI, and
no engine update changes it. It has no `candidate` step, so no `landing/` branch
is ever pushed. To change it, export the bundle, put `candidate` after `fold`,
move `ci` before `push`, and publish the result as a draft for approval:

```sh
farcooler workflow bundle <workspace> |
  jq -f .claude/agent/reports/ov-1745/candidate.jq > bundle.json
farcooler workspace workflow-draft <workspace> --file bundle.json
```

The engine refuses a group that has a `candidate` step and a path into `push`
without a passed CI wait.
