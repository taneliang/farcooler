# The deploy standard: relay, web app and site

One standard for every Worker that serves Far Cooler: the relay
(`services/relay`), the web client (`services/web`) and the site
(`services/site`, which also serves the web app at `/app`). There is no
second, looser policy for the web app. Its code runs on an origin where people
hold enrolled passkey sessions, so whoever can deploy it can act as those
people, the same as whoever can deploy the relay.

Today's state, and the steps from it to this standard, are in
`reports/ov-1591/README.md` (ov-1591).

## What this protects against

A Cloudflare deploy credential, or the ability to make CI use one, lets its
holder replace the code that every signed-in browser and every runner talks
to. So the question for each credential is: which code, written by whom, can
reach it?

Three ways in are in scope:

1. **A branch nobody reviewed.** Any workflow that runs on a branch can read
   every repository secret, because a branch can edit the workflow file it
   runs. `workflow_dispatch` runs the workflow file from the ref it is given.
2. **An agent on the runner.** Agents run as the runner's Unix user. Whatever
   that user's keychain and dotfiles hold, every agent holds: today that is
   the owner's GitHub SSH key (which pushes workflow files and `main`), a
   full-scope `gh` login and a `wrangler login` with Workers write.
3. **A leaked token.** It should do one job, be named so the audit log says
   which one, and be revocable without breaking the others.

What the rules below leave to the engine, not to GitHub, is the second way
in when the agent goes through `main`: an agent can push `main`, and `main`
deploys canary. Rule 2 says exactly what holds there and what would make
GitHub enforce it.

## The rules

### 1. Deploys run only in CI, only from main

- Every deploy of the relay, web app or site, on every channel, is a GitHub
  Actions job. Nobody runs `wrangler deploy`, `wrangler versions deploy`,
  `wrangler rollback` or `wrangler d1 migrations apply --remote` from a laptop
  or a runner for any channel.
- The job's ref is `main`, or a `v*` tag that `promote.yml` cut from `main`.
  This holds for canary too: canary's web app serves everyone, with real
  passkey sessions, so it is production for the people on it. A branch is
  tried with `wrangler dev` and the tests, never on a deployed channel.
- Every deploy job declares a GitHub **environment**. That environment's
  deployment-branch policy admits only `main`, plus `v*` tags where a tag
  push deploys (rule 3). A job on any other ref is refused before it starts
  and never sees the environment's secrets.

### 2. Reviewed means landed through the pipeline, and main is protected

- Code reaches `main` only through the engine's pipeline, which includes the
  review station, and CI's gates run on it.
- **Who enforces that.** GitHub sees whatever identity pushes `main`. While
  that is the runner's token, which every agent holds, review station
  included, GitHub can't tell a reviewed landing from an agent's direct
  push. A check posted from the runner proves nothing, because any agent
  could post it. So review is enforced only when the approving identity
  lives off the runner, and `main` requires it:
  - the owner's approval on a pull request, with the runner on its own
    write-role GitHub account so the owner's bypass doesn't reach agents; or
  - a required `Review` check posted by GitHub Actions, from a review that
    runs in CI (not one that relays the runner's verdict), with the runner on
    its own account as above.

  Until one of those is in place, this rule is held by the engine and the
  agents, not by GitHub. The consequence, stated plainly: an agent that
  pushes `main` around the pipeline reaches canary relay and canary web (real
  passkey sessions) with no click. A promotion carries it on to stable if
  the owner approves without reading the diff, because the approval covers
  the run's inputs (a channel and a tag), not the code. Which option to
  adopt, and when, is the owner's call (`reports/ov-1591/README.md`,
  step 8). Every promotion run puts the diff in front of the owner before
  the approval.
- A ruleset on `main` refuses deletion and force-pushes and requires linear
  history.
- No ruleset gives a bypass to a role the runner's identity holds. While the
  runner acts as the owner's account, that means no admin bypass at all.
- No credential an agent can reach can change `.github/workflows/**`: not
  the one `git push` uses, and not any other on the runner's Unix user. That
  covers SSH keys and git credential helpers, not only `gh`. GitHub enforces
  it for one kind of credential only: a token without the Workflows
  permission cannot push a commit that touches a workflow file. An SSH key on
  the owner's account, and a deploy key with write access, push workflow
  files freely, so neither may be on the runner. A deploy workflow changes
  only when the owner pushes it, from somewhere agents don't run.

### 3. Stable and preview wait for the owner

- The environments for stable and preview (relay, web app, site) list the
  owner as a required reviewer. The run stops at the job with its inputs
  visible, and deploys only after the owner approves on GitHub.
- The credential agents hold cannot approve: it has no Deployments
  permission. An agent can still start a stable deploy (so the relay stays
  current, as before); the owner's click is what lets it through.
- Canary and local deploy without a click, on every landing, because a click
  per landing would be clicked without reading.
- A job that waits for a reviewer never shares a concurrency group with
  other work. A waiting job counts as in progress and holds its group until
  the owner clicks. So each deploy job's group is its environment
  (`relay-stable`, `site-production`, and so on), and none of them runs in
  the shared `background-macos` group.
- An environment admits `main`. An environment that a tag push deploys to
  (the appcasts, from `release.yml`) also admits `v*` tags, which only
  `promote.yml` can create.

### 4. One token per service and channel, holding only what that job uses

Each deploy job reads `CLOUDFLARE_API_TOKEN` from its own environment's
secrets, never from a repository secret. Each token is created in the
Cloudflare dashboard with only these permission groups:

| Token (environment) | Account permissions | Zone permissions (farcooler.com) |
| --- | --- | --- |
| relay, one per channel | Workers Scripts: Edit; D1: Edit; Account Settings: Read | Workers Routes: Edit |
| web app, one per channel | Workers Scripts: Edit; Account Settings: Read | Workers Routes: Edit |
| site, one per channel | Workers Scripts: Edit; Account Settings: Read | Workers Routes: Edit |
| appcast, one per channel (Sparkle feed in R2) | Workers R2 Storage: Edit | none |
| app update server (`updates`), after the owner's approval | Workers Scripts: Edit; Account Settings: Read | Workers Routes: Edit |
| site analytics (read only) | Account Analytics: Read | none |

What these tokens cannot do, precisely: **Cloudflare scopes Workers Scripts
and D1 permissions to a whole account, not to one Worker or one database.**
So the canary relay token can upload the stable relay's code if someone runs
`wrangler deploy` with it. Splitting tokens does not change that blast
radius. It buys three other things:

- the audit log names which token made a change, so a stable change made with
  a canary token stands out;
- revoking one token stops one job;
- the stable and preview tokens live behind the owner's approval, so a
  workflow on `main` that tried to read them still waits for the owner.

The control that actually bounds the canary token is rule 2: only code on
`main`, in workflow files only the owner can change, ever runs with it.
Whether that code was reviewed is enforced only as far as rule 2 says. The only way to make a canary token unable to touch stable is a second
Cloudflare account for stable; see "Stronger, later" below.

Tokens are created with an expiry of one year at most and replaced before it.

### 5. No standing deploy credential on the runner

- The runner's Unix user holds no Cloudflare credential: no `wrangler login`,
  no `CLOUDFLARE_API_TOKEN` in a dotfile or keychain item.
- Its only GitHub credential is a fine-grained token for the repositories
  the runner works in: Contents, Pull requests, Issues and Actions read and
  write; Metadata read. It has no Workflows, Administration, Environments,
  Secrets, Variables or Deployments permission. Once the runner has its own
  write-role GitHub account (rule 2), the token is that account's instead.
  For a repository the owner holds personally, that has to be a classic
  token with only the `repo` scope, because a fine-grained token can't
  reach a repository its account doesn't own.
- Git reaches GitHub over HTTPS with that token, through `gh` as the only
  credential helper for `github.com` (`gh auth setup-git`). No SSH key on
  the runner is registered on the owner's GitHub account, no repository has
  a deploy key, and the system `osxkeychain` helper holds no `github.com`
  entry.
- The owner's full GitHub session lives in the browser, not in the runner's
  `gh`.
- Worker secrets (`wrangler secret put`) are set by the owner in the
  Cloudflare dashboard, or with a token made for that one change and revoked
  after it. They never pass through a workflow.

### 6. Every deploy leaves a trail

- **GitHub:** a job with an `environment:` creates a deployment record (who,
  which commit, which environment, approved by whom). Run logs are kept the
  90 days GitHub allows for this repository; the deployment records are kept
  beyond that.
- **Cloudflare:** each deploy is a Worker version tagged with the commit and
  annotated with the run, so `wrangler deployments list` reads back to a run:
  `wrangler deploy --tag "$GITHUB_SHA" --message "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"`.
  The account audit log names the token that made each change, which is why
  each token is named for its service and channel.
- Logs never contain a secret. Secrets reach only the step that deploys, as
  environment variables, and nothing echoes them. This repository is public,
  so its run logs are too.

### 7. Rollback is a CI step

- Each deploy workflow takes a `rollback` input with a version id. The job
  runs in the same environment (so stable needs the same approval) and runs
  `wrangler rollback <version-id> --message <run url>`.
- A rollback restores the Worker's code and configuration, not D1's schema or
  data and not Worker secrets. The relay is safe to roll back because its
  migrations are additive only: an older relay ignores a column it does not
  know.
- Until that input exists, a rollback is a dispatch of the previous good tag
  (stable, preview) or a revert commit on `main` (canary).

### 8. Deploy jobs run little and pinned

- Each deploy job sets `permissions: contents: read` (`promote.yml`'s
  `contents: write` otherwise reaches the relay and site jobs it calls).
- An action in a job that holds a deploy token is GitHub's own
  (`actions/*`), or a third-party action pinned to a full commit SHA.

## Stronger, later

A second Cloudflare account holding only stable's Workers, D1 database and
the `farcooler.com` zone would make the non-stable tokens unable to touch
stable at all. It is not part of this standard because a Worker's custom
domain must be in the same account as its zone, so canary's and preview's
hostnames (including `app.canary.farcooler.com`, the canary passkey relying
party) would move to another domain. That breaks enrolled passkeys and the
relay URLs built into installed apps. Worth doing only alongside a planned
hostname change.
