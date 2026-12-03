# ov-1591: how the relay, web app and site deploy, and the path to one standard

For the owner. You asked (Dec 2) why the relay and the web app should have
two security policies. They shouldn't, and in practice today they have one:
both are deployed with the same single Cloudflare token, reachable from any
branch. This report covers how each Worker deploys today, who and which
credentials can deploy it, where the secrets live, and a checklist from there
to the standard in `docs/deploy-standard.md`.

Everything here was read, not changed: workflow files, `gh` reads of the
repository's settings and run history, and the names (never values) of
secrets. Nothing in Cloudflare or GitHub was modified. Account ids and token
values are left out on purpose.

## The short version

1. **One Cloudflare token deploys everything.** `CLOUDFLARE_API_TOKEN` is a
   repository secret used by the relay, web, site, site-analytics, Canary
   appcast and Release appcast workflows, on every channel.
2. **Any branch can read that token.** There are no GitHub environments, so a
   repository secret goes to any workflow run on any ref. A branch that edits
   a workflow, or a `workflow_dispatch` on a branch, runs that branch's
   workflow file with the token. On Dec 2 an unmerged branch
   (`ov-1558-real-browser-real-runner`) was deployed to the canary relay this
   way. Canary's web app serves everyone with real passkey sessions.
3. **The promotion gate doesn't exist.** `promote.yml` pauses on an
   environment called `promote` "with required reviewers", but the repository
   has no environments at all. Its first run would create `promote` with no
   reviewers and go straight through. (It has never been dispatched: every
   preview and stable relay deploy so far was a manual dispatch of
   `relay.yml`.)
4. **Main isn't protected.** No branch protection and no rulesets: force-push
   and deletion of `main` are allowed.
5. **Every agent holds the owner's deploy power.** Agents run as the runner's
   Unix user, which holds three credentials:
   - an SSH key (`~/.ssh/github_ed25519`) registered on the owner's GitHub
     account, which is how `git push` reaches GitHub (`origin` is
     `git@github.com:taneliang/farcooler.git`);
   - a `gh` login with the `repo` and `workflow` scopes;
   - a `wrangler login` (OAuth with a refresh token) whose scopes include
     `workers_scripts:write`, `d1:write`, `workers_routes:write` and
     `ssl_certs:write`.

   The SSH key can push anything the owner can, workflow files and `main`
   included. The engine refuses `wrangler deploy` inside a published
   workflow's gate commands (ov-1201), but an agent's own shell can run
   `npx wrangler deploy` or `gh workflow run relay.yml -f environment=stable`
   directly, or push an edited deploy workflow to `main` over SSH.
6. **No rollback step, and the audit trail is thin.** No workflow can roll a
   Worker back. Deploys don't tag the Worker version with the commit, and
   with no environments GitHub keeps no deployment records, only run logs
   (90 days).

The fix is mostly settings you own (environments, rulesets, new tokens, the
runner's credentials), then one code change to the four deploy workflows.
Checklist below.

## How each one deploys today

| Worker (hostname) | Channel | What deploys it | Ref deployed | Who must approve |
| --- | --- | --- | --- | --- |
| `farcooler-relay-canary` (relay-canary) | canary | `relay.yml` on push to main touching `services/relay/**`; or any dispatch | main; **or any branch** by dispatch | nobody |
| `farcooler-relay-preview` (relay-preview) | preview | `relay.yml` dispatch; `promote.yml` (never run) | **any branch** by dispatch; the tag via promote | nobody |
| `farcooler-relay` (relay) | stable | `relay.yml` dispatch; `promote.yml` (never run) | **any branch** by dispatch; the tag via promote | nobody |
| `farcooler-relay-local` (relay-local) | local | `relay.yml` dispatch | any branch | nobody |
| `farcooler-web-canary` (app.canary) | canary | `web.yml` on push to main touching the client or its crates; dispatch | main; **or any branch** by dispatch | nobody |
| `farcooler-web` (app.farcooler.com) | stable | nothing yet (slice 17); the hostname doesn't answer today | n/a | n/a |
| `farcooler-site-canary` (canary.farcooler.com) | canary | `site.yml` on push to main touching `services/site/**` or `services/common/**`; dispatch | main; dispatch runs the branch's workflow file | nobody |
| `farcooler-site-preview` (preview.farcooler.com) | preview | `site.yml` dispatch; `promote.yml` (never run) | the tag, or the dispatching ref | nobody |
| `farcooler-site` (www, apex; the stable web app at `/app`) | stable | `site.yml` on **every push to main** touching the site (the page from main, the code from the newest stable tag); dispatch; `promote.yml` | stable tag's code plus **main's `public/`** | nobody |

Notes:

- The relay workflow runs its test suite and type check before migrating and
  deploying, and refuses to run if `CLOUDFLARE_ACCOUNT_ID` disagrees with the
  account pinned in `services/relay/wrangler.toml`. The web and site
  `wrangler.toml` files pin no account, so they deploy to whichever account
  the token's secret names.
- `farcooler-site` (www) carries the stable web app at `/app`, yet its
  `public/` directory ships from main on every landing that touches it, with
  no approval. A script in `public/` runs on the same origin as stable `/app`
  sessions. The marketing page is reviewed before it lands (your rule), but
  nothing enforces that.
- Relay dispatch history (from run logs): 25 dispatches since Aug 16, all but
  one from main. Stable 8 times and preview 9 (latest Oct 23); local 4;
  canary 3 from main (two failed) and once from a branch
  (`ov-1558-real-browser-real-runner`, Dec 2, about 19 hours before that
  work landed). Web: 7
  dispatches, all from main. Site: no dispatches.
- The Sparkle appcasts (`updates.farcooler.com`, the R2 bucket
  `farcooler-updates`) are written by `canary.yml` and `release.yml` with the
  same token. A forged appcast can't install unsigned code, because Sparkle
  checks the EdDSA signature, but it can point every Mac at an older signed
  build.

## Who and which credentials can deploy

| Credential | Where it lives | What it can deploy | Who can use it |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` (one token) | GitHub repository secret, set Aug 15 | Whatever its permission groups allow, which GitHub can't show. At least: every Worker, every channel, D1 migrations, R2 writes, analytics reads | Any workflow run on any ref of this repository: anyone who can push a branch or dispatch a workflow |
| The owner's SSH key `~/.ssh/github_ed25519` (`ssh -T git@github.com` answers "Hi taneliang") | Runner's Unix user; `~/.ssh/config` maps `github.com` to it. Without `IdentitiesOnly`, ssh also offers the default keys (`~/.ssh/id_rsa` exists), so any of those registered on the account counts too | Everything the owner's account can push: `main` directly, tags, and `.github/workflows/**` (GitHub's workflow-file check applies to tokens, not to SSH keys). So: edit a deploy workflow on `main`, which then runs with that channel's token | The owner, **and every agent the runner starts**. This is how every agent's `git push` reaches GitHub today |
| git's `osxkeychain` credential helper | Xcode's system git config (`credential.helper osxkeychain`); any `github.com` entry it holds is in the runner user's login keychain | Whatever credential it holds for `https://github.com`. Not read (reading it would print it). `origin` is SSH today, so it is used only by an HTTPS remote | The owner, and every agent the runner starts |
| The owner's `gh` login (`repo`, `workflow`, `gist`, `read:org`) | macOS keychain of the runner's Unix user | Push to main, push branches with changed workflows, dispatch any workflow on any ref, change settings and secrets (admin) | The owner, **and every agent the runner starts** |
| A `wrangler login` (OAuth, with refresh token) | `~/.wrangler/config/default.toml` of the runner's Unix user | Scopes include `workers_scripts:write`, `workers_routes:write`, `d1:write`, `ssl_certs:write`, `pages:write`, `workers_kv:write`, `queues:write`, `ai:write`: deploy or delete any Worker and migrate any D1 database in the account, from the laptop | The owner, **and every agent the runner starts** |
| Cloudflare dashboard members | Cloudflare | Everything their role allows | Not checked: reading Cloudflare's member list needs a credential this lane shouldn't use. See checklist item 1 |
| GitHub repository access | GitHub | As the `gh` row | One collaborator: the owner (admin). The repository is public; fork pull requests get no secrets and need approval to run |

## Where secrets live (names only)

**GitHub repository secrets** (no environment secrets exist):

- Deploys: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
- App signing and stores (not deploys, listed for completeness):
  `MACOS_CERTIFICATE`, `MACOS_CERTIFICATE_PASSWORD`, `MACOS_SIGN_IDENTITY`,
  `APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID`, `APP_STORE_ISSUER_ID`,
  `APP_STORE_KEY_ID`, `APP_STORE_KEY_P8`, `IOS_CERTIFICATE`,
  `IOS_CERTIFICATE_PASSWORD`, `ANDROID_UPLOAD_KEYSTORE_B64`,
  `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD`,
  `ANDROID_UPLOAD_STORE_PASSWORD`, `PLAY_SERVICE_ACCOUNT_JSON`,
  `CANARY_SPARKLE_KEY`, `PREVIEW_SPARKLE_KEY`, `STABLE_SPARKLE_KEY`

**GitHub repository variables:** `RELAY_DEPLOY` (turns relay deploys on),
`SPARKLE_PUBLISH`, `CANARY_PLAY`, `CANARY_TESTFLIGHT`,
`LOCAL_WORKOS_CLIENT_ID`, `CANARY_WORKOS_CLIENT_ID`,
`PREVIEW_WORKOS_CLIENT_ID`, `STABLE_WORKOS_CLIENT_ID`.

**Cloudflare Worker secrets**, set with `wrangler secret put` and never seen
by a workflow. Names from the Workers' code; which are set on which channel
is for `wrangler secret list` to say (checklist item 1):

- Relay: `WORKOS_API_KEY`, `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`,
  `APNS_TOPIC`, `FCM_SERVICE_ACCOUNT`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`,
  `WEB_PUSH_PRIVATE_JWK`, `WEB_PUSH_PUBLIC_KEY`, `VISITOR_SECRET`,
  `ANALYTICS_SALT`, `DEVICE_KEYS_ENFORCED` (a flag)
- Web app and site: none in their own code. `services/common/relay.ts`, which
  both share, names `VISITOR_SECRET`.
- The site's `ANALYTICS_TOKEN` is a plain variable in `wrangler.toml`: it is
  the public Web Analytics beacon token, published in every page by design.

**On the runner's Unix user:** the SSH key `~/.ssh/github_ed25519` (and any
default key ssh also offers), whatever `github.com` entry the `osxkeychain`
git helper holds, the `gh` keychain login and
`~/.wrangler/config/default.toml`, as above. The repository has no deploy
keys.

## The standard

`docs/deploy-standard.md`, one standard for the relay, web app and site. In
short:

1. Deploys run only in CI, only from `main` (or a tag `promote.yml` cut from
   it), canary included. Each deploy job declares an environment whose branch
   policy admits only `main`.
2. Main is protected (no force-push, no deletion), and no credential an
   agent can reach (SSH key, git credential helper or `gh` login) can change
   workflow files.
3. Stable and preview wait for the owner's approval, which agents' credential
   cannot give. Canary and local deploy on landing.
4. One Cloudflare token per service and channel, in that environment, with
   only the permission groups that job uses. Precisely: Cloudflare scopes
   Workers and D1 permissions to the whole account, not to one Worker, so
   splitting tokens names and contains them but does not stop a canary token
   from uploading the stable relay. What bounds it is rule 2. A second
   Cloudflare account for stable would, at the cost of canary and preview
   hostnames (and their passkeys); the standard explains why that waits.
5. No standing deploy credential on the runner, and no GitHub credential on
   it beyond one fine-grained token without the Workflows permission: no SSH
   key on the owner's account, no deploy key.
6. An audit trail: GitHub deployment records, Worker versions tagged with the
   commit and the run, Cloudflare's audit log naming the token.
7. A rollback step in CI, behind the same approval.
8. Deploy jobs get `contents: read`, and any third-party action in them is
   pinned by SHA.

## The checklist

In order: each step leaves deploys working. Items marked **owner** change a
token, secret or setting and stay yours. Items marked **lane** are code
changes a lane can make. They edit workflow files, which after step 7 only
you can push; step 4 comes before it, so it lands the usual way.

All commands assume:

```sh
R=taneliang/farcooler
```

### 1. Owner: read what Cloudflare already knows (read-only, before logging out)

- [ ] Which deploys did not come from CI, and which secrets are set where.
      Run from `services/relay` (wrangler needs a project directory):

  ```sh
  cd services/relay
  for w in farcooler-relay farcooler-relay-preview farcooler-relay-canary farcooler-relay-local \
           farcooler-web farcooler-web-canary farcooler-site farcooler-site-preview farcooler-site-canary; do
    echo "== $w"; npx wrangler deployments list --name "$w" 2>&1 | tail -n 40
  done
  for e in "" "--env preview" "--env canary" "--env local"; do
    echo "== relay $e"; npx wrangler secret list $e
  done
  ```

  `secret list` prints names only. A deployment whose source or author is not
  the CI token was made by hand.

- [ ] In the dashboard: **Manage Account → Members** (who has access, and with
      what role) and **My Profile → API Tokens** (which tokens exist; note the
      permission groups on the one stored as `CLOUDFLARE_API_TOKEN`).

### 2. Owner: create the environments

Stable and preview get you as a required reviewer; every environment admits
only `main`. (`prevent_self_review` stays off: you are the only reviewer and
runs you start must still be approvable.)

- [ ] Create them:

  ```sh
  OWNER_ID=$(gh api users/taneliang -q .id)
  make_env() {  # name, reviewers JSON
    gh api -X PUT "repos/$R/environments/$1" --input - <<EOF
  {"wait_timer":0,"prevent_self_review":false,"reviewers":$2,
   "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
  EOF
    gh api -X POST "repos/$R/environments/$1/deployment-branch-policies" -f name=main -f type=branch
  }
  ME="[{\"type\":\"User\",\"id\":$OWNER_ID}]"
  for e in promote relay-stable relay-preview site-production site-preview appcast-stable appcast-preview; do make_env "$e" "$ME"; done
  for e in relay-canary relay-local web-canary site-canary appcast-canary site-analytics; do make_env "$e" "[]"; done
  ```

  This also brings back the `promote` gate that `promote.yml` assumes.
  `web-stable` joins when slice 17 gives the stable web app a deploy.

- [ ] Check: `gh api repos/$R/environments -q '.environments[] | [.name, ([.protection_rules[].type] | join(","))] | @tsv'`
      lists 13 environments, with `required_reviewers` on the seven above.

### 3. Owner: one Cloudflare token per environment

- [ ] In **My Profile → API Tokens → Create Token → Custom token**, create one
      token per environment, named after it (for example
      `gh-relay-stable`), with the permission groups in the table in
      `docs/deploy-standard.md` rule 4, limited to the Far Cooler account
      and the `farcooler.com` zone, expiring within a year.
- [ ] Store each in its environment. `gh secret set` asks for the value, so
      it never reaches your shell history:

  ```sh
  for e in relay-stable relay-preview relay-canary relay-local web-canary \
           site-production site-preview site-canary \
           appcast-stable appcast-preview appcast-canary site-analytics; do
    echo "Paste the token for $e"; gh secret set CLOUDFLARE_API_TOKEN --env "$e" -R "$R"
  done
  ```

  The account id is not a secret: keep using the repository secret
  `CLOUDFLARE_ACCOUNT_ID`.

### 4. Lane: the deploy workflows use the environments

One lane, after step 3 (an environment secret overrides the repository secret
of the same name, so landing it earlier also works, on the old token):

- [ ] `relay.yml`: `environment: relay-${{ inputs.environment || 'canary' }}`
      on the deploy job; `permissions: contents: read`; `wrangler deploy`
      with `--tag "$GITHUB_SHA" --message "<run url>"`; a `rollback` input
      (a version id) that runs `wrangler rollback` in the same environment.
      Drop `local`'s use for branch tries (rule 1).
- [ ] `web.yml`: `environment: web-canary`, the same permissions, tag,
      message and rollback.
- [ ] `site.yml`: `environment: site-${{ matrix.channel }}`, the same
      permissions, tag, message and rollback; pin `account_id` in
      `services/site/wrangler.toml` and `services/web/wrangler.toml`, with the
      relay's check that the secret agrees.
- [ ] `canary.yml` and `release.yml`: the appcast-writing jobs declare
      `appcast-canary` / `appcast-${{ channel }}`; pin
      `softprops/action-gh-release` and `Swatinem/rust-cache` by SHA in any
      job that holds a token.
- [ ] `site-analytics.yml`: `environment: site-analytics`.
- [ ] A test in `scripts/` that fails if any job using
      `CLOUDFLARE_API_TOKEN` lacks an `environment:`, and watch it go red on
      a copy of today's `relay.yml` first.

### 5. Owner: remove the shared token

After step 4 has deployed every channel once on the new tokens:

- [ ] `gh secret delete CLOUDFLARE_API_TOKEN -R "$R"`
- [ ] Revoke the old token in **My Profile → API Tokens**.
- [ ] Check: a dispatch from a branch is refused before it starts:
      `gh workflow run relay.yml -R "$R" --ref <any-branch> -f environment=canary`
      then `gh run list -R "$R" -w relay.yml -L 1`. Expect a failed run that
      says the branch is not allowed to deploy to `relay-canary`.

### 6. Owner: protect main and the release tags

- [ ] Main: no deletion, no force-push, linear history.

  ```sh
  gh api -X POST "repos/$R/rulesets" --input - <<'EOF'
  {"name":"main","target":"branch","enforcement":"active",
   "conditions":{"ref_name":{"include":["refs/heads/main"],"exclude":[]}},
   "rules":[{"type":"deletion"},{"type":"non_fast_forward"},{"type":"required_linear_history"}]}
  EOF
  ```

- [ ] Release tags: only `promote.yml` (GitHub Actions, app id 15368, read
      from `gh api apps/github-actions -q .id`) or you can create, move or
      delete a `v*` tag.

  ```sh
  gh api -X POST "repos/$R/rulesets" --input - <<'EOF'
  {"name":"release tags","target":"tag","enforcement":"active",
   "conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},
   "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"}],
   "bypass_actors":[{"actor_type":"Integration","actor_id":15368,"bypass_mode":"always"},
                    {"actor_type":"RepositoryRole","actor_id":5,"bypass_mode":"always"}]}
  EOF
  ```

- [ ] Check: `gh api repos/$R/rulesets -q '.[].name'` lists both.

### 7. Owner: take deploy power off the runner

This is the step that stops an agent from deploying. It changes how agents
land work: they can still push main, open pull requests, rerun CI and start
a deploy, but a change to `.github/workflows/**` has to be pushed by you, and
stable and preview deploys wait for your approval on GitHub. That replaces
"deploy the relay anytime" (Oct 15) with "start it anytime; it goes when you
approve".

It also changes how git reaches GitHub. Today every `git push` goes over SSH
with your account's key, and that key can push workflow files: GitHub only
checks the Workflows permission on tokens. So the runner moves to HTTPS with
a fine-grained token, and your SSH key comes off your GitHub account. The
options, and which one holds:

| Push credential on the runner | Can it change `.github/workflows/**`? | Holds? |
| --- | --- | --- |
| Your SSH key (today) | Yes: it is your account | No |
| A repository deploy key with write access | Yes: deploy keys aren't checked for the Workflows permission, and can push `main` | No |
| HTTPS with a fine-grained token, no Workflows permission, as git's only `github.com` helper | No: GitHub refuses the push | **Yes, use this** |

- [ ] Drop the Cloudflare login: `npx wrangler logout`. From now on, set a
      Worker secret in the dashboard (**Workers & Pages → the Worker →
      Settings → Variables and Secrets**).
- [ ] Create a fine-grained token at
      <https://github.com/settings/personal-access-tokens/new>. Repository
      access: this repository, plus any other repository the runner pushes
      to (its other workspaces lose SSH push too, below). Permissions:
      Contents, Pull requests, Issues, Actions: read and write; Metadata:
      read; nothing else (no Workflows, Administration, Environments,
      Secrets, Variables, Deployments). Expiry within a year.
- [ ] Switch the runner's `gh` to it, so the keychain no longer holds your
      full login, and make `gh` git's credential helper for `github.com`:

  ```sh
  gh auth logout -h github.com -u taneliang
  gh auth login -h github.com   # choose HTTPS, then "Paste an authentication token"
  gh auth setup-git -h github.com
  ```

  `setup-git` writes an empty `credential.https://github.com.helper` first,
  which turns off the system `osxkeychain` helper for `github.com`, then adds
  `gh`. Keep your full GitHub session in the browser, where you approve
  deploys.
- [ ] Remove any `github.com` password or token the keychain helper still
      holds (prints nothing):

  ```sh
  printf 'protocol=https\nhost=github.com\n\n' | git credential-osxkeychain erase
  ```

- [ ] Move every repository the runner works in from SSH to HTTPS. Worktrees
      share their main checkout's config, so once per repository:

  ```sh
  git -C <main checkout> remote set-url origin https://github.com/taneliang/farcooler.git
  git -C <main checkout> remote -v      # repeat for each repository still showing git@github.com:
  ```

- [ ] Take your SSH keys off your GitHub account. List this Mac's public key
      fingerprints (public halves only):

  ```sh
  for f in ~/.ssh/*.pub; do ssh-keygen -lf "$f"; done
  ```

  Then at <https://github.com/settings/keys> delete every **authentication**
  key whose fingerprint is in that list: `github_ed25519` for certain, and
  `id_rsa` if it is there, because ssh offers default keys too. Use the
  browser: `gh ssh-key delete` needs the `admin:public_key` scope, which the
  runner's login shouldn't get. Then delete the `Host github.com` block from
  `~/.ssh/config`.
- [ ] From now on, push a workflow change from the GitHub web editor, or
      from a machine or macOS user that agents don't run as. Not from a
      second key on this user: a key that needs a touch (`ed25519-sk`) still
      lets an agent ask for a touch that looks like yours.
- [ ] Check each refusal, from the main checkout with a clean tree:

  ```sh
  test -e ~/.wrangler/config/default.toml && echo "STILL LOGGED IN" || echo "no wrangler login"
  ssh -T git@github.com                     # expect "Permission denied (publickey)"
  git remote get-url --push origin          # expect https://github.com/taneliang/farcooler.git
  gh api -X PUT "repos/$R/environments/probe"   # expect 403
  gh secret list -R "$R"                        # expect 403
  git switch -c ov-1591-probe
  echo '# probe' > .github/workflows/probe.yml && git add .github/workflows/probe.yml && git commit -m probe
  git push origin ov-1591-probe                 # what agents run: expect "refusing to allow ... workflow"
  git push "https://github.com/$R.git" ov-1591-probe   # over the token, named explicitly: the same refusal
  git push "git@github.com:$R.git" ov-1591-probe       # over SSH: expect "Permission denied (publickey)"
  git switch - && git branch -D ov-1591-probe
  ```

  If any of these succeeds, a credential on the runner can still do what it
  shouldn't: delete the probe branch (`git push origin --delete
  ov-1591-probe`) and find which one.

### 8. Owner, once a year: rotate

- [ ] Before each token's expiry, repeat step 3 for it and revoke the old
      one; renew the fine-grained token from step 7.

## What this doesn't cover

- A second Cloudflare account for stable (the standard's "Stronger, later").
- The app signing and store credentials. They follow the same pattern
  (environment secrets behind your approval) and are worth a follow-up
  ticket, but nothing here depends on them.
- Requiring a pull request with an approving review on `main`. With one
  person and agent-driven landings, the review lives in the engine's
  pipeline; GitHub can't see it, so the ruleset doesn't require it.
