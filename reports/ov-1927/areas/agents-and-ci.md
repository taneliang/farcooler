# ov-1927 area review: secrets on disk, the agents' reach, the supply chain and releases

This area's findings are written up in [../report.md](../report.md):

| Severity | Findings |
|---|---|
| Critical | C-1 |
| High | H-1, H-2 |
| Medium | M-1, M-2, M-3 |
| Low | L-1, L-2 |
| Info | A-I1, A-I2, A-I3 |

The evidence is in two places:
- [../evidence/github-settings.txt](../evidence/github-settings.txt): read-only GitHub API calls, secret names only.
- [../evidence/verdict-proof/](../evidence/verdict-proof/): H-1. The candidate's `build.rs` is stored as
  `build.rs.txt`, so nothing in this repository can build it by accident.

## What the agents can reach (B6)

Agents run as the runner's Unix user. Everything that user can read, they can read.

Reachable from an agent:
- The owner's `gh` login (`~/.config/gh/hosts.yml`, scopes `repo, workflow`).
- `~/.ssh` and `SSH_AUTH_SOCK`.
- The runner's `push.json` relay token.
- Every worktree, the tmux sockets and the daemon socket.

What the daemon withholds or scrubs:
- `gh` runs without `GH_TOKEN`/`GITHUB_TOKEN` (`crates/daemon/src/gh_inert.rs:31-34`). That only covers the
  environment, not the file.
- Claude logins strip the owner's API credentials (`claude_logins.rs:75`, `claude_key_exports.rs:72`).
- Effect runners call `env_clear()` (`effect_runner.rs:81, 120, 149`).
- The native hook socket checks the peer uid, caps line size, matches session and cwd, and never grants permissions
  (`coding_native.rs:573-598`). Forging a hook can end a step early or late, but carries no authority.
- Remote admin actions need a trusted key's signature over the exact request (`step_up.rs:1-60, 377-392`).

**Where it bites:**
- C-1: the agent can push a workflow file.
- H-1: the code under review can write its reviewer's verdict.
- M-3: a socket preamble can name any device.

## Checked and held

- **Release signatures:** `ssh-keygen -Y verify -I canary -n runner@farcooler.com` against a pinned key
  (`scripts/install-linux-runner.sh:77-82`, `install-mac-runner.sh:62-66`). The pin decodes to the same key as
  `scripts/mac-runner-public-keys.txt`. The signed line binds format, channel, platform, build and SHA-256. Rollback
  below the installed build is refused, and a symlinked binary is refused (`:88-136`). Downloads use
  `curl --proto '=https' -q`.
- **Updater:** `runner update` runs the installer compiled into the signed binary (`crates/cli/src/standalone_linux.rs:30, 177-179`).
- **Secrets on disk:**
  - Runner key: a 0700 directory with owner and mode checked, a `create_new` 0600 temp file hard-linked into place,
    `O_NOFOLLOW` loads, a fingerprint-only `Debug`, and `Zeroizing` (`runner_key.rs:75-130`).
  - First-key code: hash only, `create_new` 0600 (`first_key.rs:107-124`).
  - Mailbox 0700/0600 (`agent-hooks/src/mailbox.rs:99-115`), daemon log 0700/0600 (`daemon_log.rs:86-92, 160-165`),
    and `O_NOFOLLOW` 0600 workflow locks.
- **Logging:** no token, secret, cookie, code or key found in any `tracing`, `println` or `console.*` line.
- **CI triggers:** no `pull_request_target`. The `workflow_run` workflows check out the default branch, pass titles
  through `env:`, and gate on `head_branch == main`. `web.yml` requires the CI run's head repository to be this one
  (`:127-132`).
- **Lockfiles:** all three npm lockfiles are complete, with integrity hashes and registry-only sources.
  `wrangler.toml` pins the account and is checked against the secret (`relay.yml:142-152`).
- **Apple runners:** GitHub-hosted, not self-hosted, so nothing persists between jobs.

## Not verified

- Whether a ruleset or setting at the organisation level adds protection the repository-level API doesn't show. The
  repository is under a user account, so there is probably no organisation.
- A live-daemon proof of M-3.
