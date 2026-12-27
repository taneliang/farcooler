# Runners

**A runner is one `farcoolerd`:** one Unix user, on one host, with its own
worktrees, its own `~/.ssh/authorized_keys` and its own user service (launchd on Mac,
`systemd --user` on Linux).

A host may carry several. Three engineers sharing a Linux box is three runners —
three fences, three key sets, three sets of worktrees, nothing shared — because
Far Cooler has no concept above the Unix user. That is the distinction this
document is about, and it is why the word is *runner* rather than *host*: a host
is the box, and there can be more than one runner on it.

Far Cooler drives runners over SSH. There is no Far Cooler network protocol, no
port to open on the runner, and no second set of credentials.
`farcooler --runner you@box worktree list` runs `ssh you@box farcoolerd --stdio`
and speaks the same protocol it speaks over a local Unix socket. (`--host` still
works: it lives in shell history and in scripts, and a vocabulary change is not a
reason to break either.)

Three consequences worth understanding before anything else:

- **A runner reachable by SSH is reachable by `--runner`, and one that is not, is
  not.** If you need to reach a host behind NAT from the command line, use
  Tailscale, a bastion, or an SSH config alias. Far Cooler does not reimplement
  any of that.

  A browser reaches a runner another way, over **WebRTC**: the relay passes
  the offer and answer between them, and the data channel that results is
  spliced to the runner's own sshd on loopback. The runner dials out, so
  nothing is opened on it and no address is needed, and a box behind NAT is
  reachable without any of the three above. It carries ordinary SSH inside,
  so it changes how a browser arrives and nothing about who is let in: see
  [Security posture](#security-posture). Either way, `--runner` is SSH: this
  is the browser's route, not the command line's.
- **Everything installs into your home directory.** No root, no package manager,
  no system service. A user who can SSH in can install Far Cooler; a user who
  cannot, cannot. This is also why runners are per-user rather than per-host.
- **Every name below carries the channel.** A release build installs and reaches
  for `farcoolerd`; a canary one installs and reaches for `farcoolerd-canary`,
  and likewise `-preview` and `-local`. So one runner can carry several channels
  at once without them meeting, and a build only ever talks to the daemon it put
  there. See [releasing.md](releasing.md).

## Standalone Mac runner (canary)

On an Apple silicon Mac running macOS 26 or later, sign in as the account that will run Far Cooler and
make sure Git and tmux are available. The launchd job searches
`~/.local/bin`, `~/.cargo/bin`, `/opt/homebrew/bin`, and `/usr/local/bin`
as well as the system paths. From a trusted Far Cooler checkout, run:

```sh
./scripts/install-mac-runner.sh
```

The installer verifies the canary-signed manifest and archive checksum, then
checks the executables' macOS code signatures. It puts the CLI and daemon in
`~/.local/bin` as `farcooler-canary` and `farcoolerd-canary`. Add that
directory to your shell's `PATH`, or use the full command path below. The
installer needs neither sudo nor any app.

The runner's job runs in your login session, the launchd `gui` domain, as
the app's runner did. launchd starts it at graphical login, including the
first login after reboot. It runs there because the agents it starts are
its children, and claude keeps its sign-in in the login keychain, which only
the login session can read. A job in the background `user` domain can list
that keychain but not read it, so every agent there stops at "Not logged
in". The installer and `--dry-run` refuse when the runner's job couldn't read
the keychain, or when nobody is logged in to the session to start it in.
Runners installed before this moved there ran in the `user` domain with a
second LaunchAgent that loaded them at login. Their next update moves them
and removes that agent. If SSH is already reachable before the first login,
SSH stdio sessions and CLI commands can start a runner on demand, but its
agents can't sign in until you log in.
Existing terminal processes live in tmux and can survive a runner restart.
A machine reboot ends those processes.

```sh
~/.local/bin/farcooler-canary status
launchctl print "gui/$(id -u)/com.farcooler.daemon.canary.standalone"
~/.local/bin/farcooler-canary runner update
~/.local/bin/farcooler-canary runner update --wait
```

`runner update` is the whole check-and-install step: it reads the signed
feed and says when the build is already current. `runner version` shows the
installed build and the newest one without installing anything. (They replace
the Mac app's `app update` and `app version`.)

An update waits for the runner's existing landing checks and pushes only
when you pass `--wait`. The new build starts with the same database,
install identity, and tmux server. The updater reloads its LaunchAgents
when their configuration changes. If startup fails on an existing
standalone installation, the updater restores the previous release and
LaunchAgent configuration and reports whether the old runner answered.
A database migration can prevent the old binary from starting. The
rollback leaves the runner database in place.

Use the log at
`~/Library/Logs/com.farcooler.FarCoolerCanary/farcoolerd.log`
if the job fails to start. Rerun the installer to retry registration or
apply a newer canary build.
The standalone runner follows the canary feed. Intel Mac artifact publication
and other channels are outside this rollout. The same feed carries the
[Linux runners](#download-the-canary-linux-runners).

### Move the Mac app's canary runner to standalone

The Mac app is no longer built, and its last canary can't be updated. If your
Mac still runs the app's canary runner, this moves it to the standalone runner.
The section goes away once everyone has moved.

To see what the move would do first, add `--dry-run`. It downloads and
verifies the build and runs every check the move runs. Then it prints the
links and LaunchAgents it would change and the recovery command, and stops.
It changes nothing, and it works with the app still open: it says to quit the
app instead of refusing.

The dry run also sends the running runner one `workflow get` from its own
process, as the orchestrator's commands after the move will come. The runner
knows a caller by its process: an agent in a pane, or a person in their own
terminal. So a command left running detached from the orchestrator's pane
(`nohup … &`) is refused before and after the move alike. If the runner
refuses it, the dry run fails and says so. Run the move from the
orchestrator's pane or your own terminal, not detached.

```sh
./scripts/install-mac-runner.sh --dry-run --migrate-app "/Applications/Far Cooler Canary.app"
```

Quit Far Cooler Canary first, then give the installer the app bundle's path.
The installer waits for the old daemon to shut down and unregisters the app's
agent before handing its runtime to launchd. Use `--wait` to let a landing
finish first.

```sh
./scripts/install-mac-runner.sh --wait --migrate-app "/Applications/Far Cooler Canary.app"
```

On the first move there's no earlier standalone release to go back to, so the
installer goes back to the app's runner. Before it changes anything, it checks
that the new build wouldn't upgrade the database past what the app's runner can
open. If it would, the installer stops. Update the app to a matching build,
open it once, quit it, and run the installer again. Otherwise it prints one
recovery command.

If anything fails after the old daemon starts to stop, including a new runner
that doesn't answer within 30 seconds, the installer removes the standalone
LaunchAgents, puts the CLI links back, asks the app to register its agent
again, and waits for the app's runner to answer. Keep the printed command. Run
it if the runner still doesn't answer, or if the installer was killed before it
finished. Terminals stay in tmux throughout. macOS may ask you to approve the
app's second registration. That hasn't been tested.

The install reuses the app runner's home at
`~/Library/Application Support/com.farcooler.FarCoolerCanary`, the existing
SSH enrollment, and the same-channel CLI links. Keep the app closed after
the handoff. Some existing panes and agent hook configurations can still
reference tools in the old bundle. Keep the bundle on disk while those
sessions are working and check remaining references before removing it.
A fresh runner still needs connecting and a browser added. Run
`~/.local/bin/farcooler-canary runner connect` in a terminal on this Mac and
type its code in your browser, then turn on Remote Login in System Settings,
choose this runner in your browser, and run the `join` command it shows here
(see [Connecting a runner](#connecting-a-runner)).

## Standalone Linux runner (canary)

A Linux computer can be a runner on its own, with no Mac and no SSH, on Ubuntu
24.04 or WSL2. The installer is the Mac one's Linux twin. It reads the same
signed feed and checks it the same way, and `runner update` keeps it current.
Do these steps in order, as the account that will run Far Cooler, never as
root.

1. **Install the tools.** Install tmux, which holds every terminal, plus git,
   bubblewrap, and what the installer checks the feed with:

   ```sh
   sudo apt install -y tmux git bubblewrap curl openssh-client
   ```

   On WSL2, turn systemd on first. Put this in `/etc/wsl.conf`:

   ```ini
   [boot]
   systemd=true
   ```

   then run `wsl --shutdown` from Windows and open the distribution again.

2. **Install the runner.** From a trusted Far Cooler checkout, run:

   ```sh
   ./scripts/install-linux-runner.sh
   ```

   It verifies the canary-signed manifest, then checks the archive's SHA-256
   before unpacking it. Each build goes into its own folder under
   `~/.local/share/farcooler-runner-canary/releases/`, and `current` points to
   the one in use. `farcooler-canary` and `farcoolerd-canary` in `~/.local/bin`
   link there, so add that folder to your `PATH`. The runner is the systemd user
   service `~/.config/systemd/user/farcooler-canary.service`. It's the same
   unit `runner install` writes over SSH, so a runner installed that way is
   taken over and stays under one service. The installer enables and starts
   it, then turns on lingering. Lingering is what keeps a user's services
   running after they sign out, and after a reboot before anyone signs in. If
   lingering can't be turned on, the installer says so and prints the
   `sudo loginctl enable-linger` command to run. The installer needs no sudo
   and no sshd. It does need a systemd user manager, which you have when
   you're signed in or lingering is on.

3. **Check that it answers.**

   ```sh
   farcooler-canary status
   systemctl --user status farcooler-canary
   journalctl --user -u farcooler-canary
   ```

   The runner's data, including `farcooler.db` and its `logs` folder, is in
   `~/.local/share/farcoolercanary`.

4. **Sign in to Claude.** Install Claude Code with its own installer, which
   puts `claude` in `~/.local/bin`. The runner's service has that folder on its
   `PATH`. Then sign in once:

   ```sh
   curl -fsSL https://claude.ai/install.sh | bash
   claude            # then /login, and open the link it prints in any browser
   ```

   On Linux, Claude Code keeps its sign-in in `~/.claude/.credentials.json`
   (only you can read it) and its settings in `~/.claude.json`. The runner runs
   as you, so the agents it starts read the same files, and no keychain is
   involved. That's unlike a Mac, where the sign-in is in the login keychain
   (see [above](#standalone-mac-runner-canary)).

5. **Sign in to GitHub.** Install `gh`, then sign in, keeping the token in a
   file:

   ```sh
   sudo apt install -y gh
   gh auth login --insecure-storage
   gh auth setup-git
   ```

   Without `--insecure-storage`, gh keeps its token in the desktop keyring when
   there is one. The keyring stays locked after a reboot until you sign in to
   the desktop, so a runner that lingering started first can't read it. The
   flag keeps the token in `~/.config/gh/hosts.yml` instead, which only you can
   read. `gh auth setup-git` makes git use gh for HTTPS remotes, so the
   engine's fetches and pushes over HTTPS sign in as gh does, whatever has
   been rebooted.

6. **Or push over SSH with your agent.** For an `ssh://` landing remote, the
   runner signs in with your SSH agent. A user service has no `SSH_AUTH_SOCK` of
   its own, so the runner asks the systemd user manager for one each time it
   needs it. Failing that, it looks for these agents' sockets in
   `$XDG_RUNTIME_DIR`: OpenSSH's (`openssh_agent`, or `ssh-agent.socket`), then
   GNOME's (`gcr/ssh`, `keyring/ssh`). On Ubuntu Desktop that's the agent you
   already use. A server has none, so give it one that lingering keeps:

   ```sh
   mkdir -p ~/.config/systemd/user
   printf '[Service]\nExecStart=/usr/bin/ssh-agent -D -a %%t/ssh-agent.socket\n\n[Install]\nWantedBy=default.target\n' \
     > ~/.config/systemd/user/ssh-agent.service
   systemctl --user daemon-reload && systemctl --user enable --now ssh-agent
   SSH_AUTH_SOCK="$XDG_RUNTIME_DIR/ssh-agent.socket" ssh-add
   ```

   An agent forgets its keys at reboot, so after one, run the `ssh-add` line
   again. HTTPS with gh (step 5) doesn't need that.

7. **Connect it to your account.** Run `farcooler-canary runner connect` and
   type its code in your browser. A browser reaches a runner over SSH, so to
   add one install sshd (`sudo apt install -y openssh-server`), then choose this
   runner in your browser and run the `join` command it shows here (see
   [Connecting a runner](#connecting-a-runner)).

To update, run:

```sh
farcooler-canary runner update          # or --wait, to let landings finish first
```

It runs the installer the current build carries, which reads the signed feed
and says when the build is already current. It works the way the Mac update
does. It waits for landings only with `--wait`. It stops the service, moves
`current`, and restarts the service. Then it waits up to 30 seconds for the
new build to answer as the service's own process. If it doesn't, the update
puts back the previous release and unit and restarts them. Older releases stay
on disk because running panes may still use their CLI.

An update needs no `workspace re-pin`. The engine's hook files name the CLI
under `current`, so a new build writes the same path. A workflow pinned by an
older build, whose hooks name a folder under `releases`, keeps running while
that folder is there.

`scripts/linux-runner-systemd-test.sh` runs all of this in CI on a real Ubuntu
24.04 with real systemd: install, sign out, update, a refused signature and
checksum, a rollback, and a push over ssh by the installed unit's daemon with
the account's agent.

## Move a runner to another machine

A runner's board and engine can move to another computer: every task, note,
theme, plan, workflow and its history, the workspaces' charters and lessons,
and the runner's identity. Almost all of it is one directory and one SQLite
file, so the move is a copy taken while the runner is stopped. The copy alone
won't start cleanly, though. The database and each published workflow store
absolute paths: the runtime directory, the repository checkouts and the
worktrees, and on a new machine (a Mac to Linux, say) every one of them
changes. `runner move` rewrites them on the copy. Background, and what each
file is, is in `reports/ov-1661.md`.

1. **Drain the engine on the old runner.** Nothing may be running or queued to
   start. Pause the start policy, let each run finish or cancel it, and wait
   until `farcooler-canary workflow get` shows no running items. Land or push
   every lane branch. Some runs can stay; see
   [Which runs survive a move](#which-runs-survive-a-move).

2. **Retire the old runner.** Agents in tmux outlive the daemon, so end them
   first: a running agent can still write to its worktree. Then, on the old
   runner, as its Unix user:

   ```sh
   farcooler-canary runner retire
   ```

   If it doesn't know the command, run `farcooler-canary runner update` first.

   This turns off its service (the LaunchAgent or the systemd unit) and stops
   its daemon. It also marks its runtime directory as retired, so nothing
   starts it again: not a login, a reboot, an update, an SSH connection or
   another `farcooler-canary` command, which says why instead. It changes none
   of the runner's data. Don't stop it with `launchctl bootout`, which lasts
   only until the next login. Then check that any `farcooler.db-journal` or
   `farcooler.db-wal` next to the database is empty: with anything in either,
   `farcooler.db` alone isn't all of the runner's data. Undo the retirement,
   which starts the runner and takes them in, and retire it again. An empty
   `farcooler.db-wal` is normal, and so is a `farcooler.db-shm`.

   Never run both runners: they share one identity. If you give up the move
   before the new runner starts, this puts the old one back:

   ```sh
   farcooler-canary runner retire --undo
   ```

3. **Install the new runner** (see
   [Standalone Linux runner](#standalone-linux-runner-canary), or `runner
   install` over SSH). Don't connect it or add browsers yet. Then, on the new
   runner, before copying anything:

   ```sh
   farcooler-canary runner move --begin
   ```

   This stops the runner and keeps it stopped. Until the move in step 5
   finishes, nothing starts a daemon on the half-copied files, and
   `farcooler-canary` commands say a move is in progress. To give up the move,
   run `farcooler-canary runner move --cancel`.

4. **Copy, as the new runner's own Unix user**, into its runtime directory
   (`~/.local/share/farcoolercanary` on Linux, mode 0700):
   - `farcooler.db`, `install-id`, `workspaces/` and `workflow-drafts/`;
   - from `workflow/`: `receipts/`, `landing.git`, every `output-wf1-*`,
     every `base-wf1:*`, and every `tree-wf1-*` or `tree-wf1:*` (the private
     worktrees of runs that didn't name one), without their build output;
   - the newest `farcooler.db.bak-v*`, as a fallback;
   - to keep the runner's place in your account, `runner-key` and `push.json`
     too (see step 7).

   Don't copy `runner-retired`, which marks the old runner. Don't copy sockets,
   `*.lock` files, hook settings, `farcooler-plugin/` or `tmux.conf` either:
   the new runner writes its own. Copy
   `~/.config/farcooler/config.toml`. Clone or copy each workspace's main
   checkout. Copy worktrees without their build output
   (`rsync -a --exclude target/`), or create them again from their pushed
   branches. Before going on, check that `farcooler.db` has the same SHA-256 on
   both machines.

5. **Rewrite the paths.** On the new runner, still stopped by step 3, name the
   old runtime directory and the old home. First a dry run, which changes
   nothing and lists every path it would rewrite and every workflow it would
   publish again:

   ```sh
   farcooler-canary runner move --dry-run \
     --from-root "/Users/you/Library/Application Support/com.farcooler.FarCoolerCanary" \
     --from-home /Users/you
   ```

   The new runtime directory is this runner's own, and the new home is
   `$HOME` (or `--home`). Add `--map OLD=NEW` for each checkout that sat
   anywhere else. When the list is right, run the same command without
   `--dry-run`. It:
   - refuses while an engine run is running or queued, or while a daemon holds
     the copy;
   - rewrites the stored paths in one transaction: repository roots and
     checkouts, worktrees, ticket lines, agents' working directories, check-in
     transcripts and members' Claude login folders. In the same transaction it
     rewrites each run's worktree path in the engine's state, current, earlier
     and archived, and the paths in its build-output clean-up records. A path
     under no old prefix is left alone and listed. The engine's event log and
     the records of steps it has already dispatched keep the old paths: they're
     history, and nothing runs from them;
   - publishes each workspace's workflow again with its paths moved, since a
     published workflow can't be edited. The new publication pins the engine's
     own hook files at the new root. If another pinned file reads differently
     at its new path, it says so: run `workspace re-pin` once the runner starts;
   - rewrites each main checkout's worktree records and runs
     `git worktree repair` from it.

   It only reads and writes the copy. A move stopped part way is finished by
   running it again: nothing it already moved matches an old prefix. Until it
   finishes, the runner won't start. When it finishes, the runner can.

6. **Start the new runner** (`systemctl --user start farcooler-canary.service`).
   It writes its hooks, plugin and `tmux.conf` again. Check
   `farcooler-canary status`, `task list --repo <repo>`, each
   `workspace charter`, `workflow get`, and that one ticket goes through Build,
   Review and landing.

7. **Set up what belongs to the machine.** Devices pin the old machine's SSH
   host key, so add the runner again on each one: Let This Browser In from the
   browser,
   then `farcooler-canary join` here. For the relay, either keep the copied
   `runner-key` and `push.json` (the relay sees the same runner; the old one
   must never start again) or leave them out and run
   `farcooler-canary runner connect --claim`. Sign in again where the old
   machine kept credentials in its keychain: run `claude` once, `gh auth
   login`, and have each member with their own Claude login sign in. Start
   orchestrators and lanes again from the board: panes and agents don't move.

8. **Keep the old copy.** Step 2 retired it, so it stays stopped. Delete it
   once the new runner has landed real work. To put a different runner on that
   computer later, delete the old copy first, then install one as usual: the
   install turns the service back on.

### Which runs survive a move

`runner move` goes by each run's phase:

| Run on the old runner | After the move |
| --- | --- |
| Waiting on an approval or a review | Still waiting at the same step, on the same commit. The engine moves it onto the moved workflow when the new runner starts. |
| Held | Still held. Resumed, it carries on from where it was held. |
| Failed | Still failed. Retried, it carries on as it would have on the old runner: it runs the failed step again, or goes back to its build if the review reached its send-back limit. |
| Done or cancelled | Kept as history. A cancelled ticket can be started again. |
| Anything else: running, starting, waiting for a slot, a dependency, an answer or its landing group, stalled, stopping or uncertain | The move refuses. Let it finish or cancel it on the old runner, then copy again. A step the engine has dispatched and not settled refuses the move too. |

A kept run carries on in its worktree at the new path, so copy that worktree
with its files. It keeps its place only if its workflow differs from the old one
in nothing but what the move changed. It starts again from the first step, on
the same branch, if either of these is true:

- It's held or failed, and you publish the workflow again before you resume or
  retry it. `workspace re-pin` is one such publication.
- It's held or failed and was already on an older publication than the one
  current at the move.

Workflow drafts you haven't approved aren't rewritten. Draft them again on the
new runner.

## What a Linux host needs

- **tmux.** Far Cooler keeps every terminal inside one, and that is what keeps
  your agents alive across disconnects. `runner install` refuses to proceed
  without it rather than installing successfully and being mysteriously broken.
- **git**, for worktrees.
- **bubblewrap** (`bwrap`) 0.10 or newer, or an older one your distribution
  patched to take `--bind-fd`, for workflows. Each step's agent runs in a view of
  this machine where your sign-ins (`~/.config/gh`, `~/.ssh`, npm, Cloudflare and
  the rest) are empty, and your ssh agent and Docker are out of reach. Without
  it, a step on a runner that is signed in to GitHub or has an ssh key fails and
  says to install it.
- **Linux 6.2 or newer, with Landlock on,** for workflows. It keeps the runner's
  own git to the repository it works in, so a link that an agent puts in the
  shared `.git` can't lead git's writes to another file of yours. From 5.13 most
  of this holds, and from 5.19 also for a push to a repository on the same
  machine. Without Landlock git runs with no such limit. The runner's log says
  which of these applies. To keep a
  repository's `.git`, or a folder in it, on another disk, use a bind mount and
  not a link. The runner's git writes through no link inside `.git`. Through a
  `.git` that is itself a link it writes only to a repository you added whose
  folder has another name, such as `store.git`. The log says when it refuses.
- **systemd with user sessions**, for the daemon to survive logout. Almost every
  modern distribution has this.
- **OpenSSH 8.4 or newer, for a browser to connect.** A browser's SSH key is a
  passkey, and sshd accepts passkey signatures from 8.4 on. On an older sshd
  (Ubuntu 20.04 has 8.2, RHEL 8 has 8.0) the runner doesn't offer passkeys
  (`passkey_keys`) and won't enroll one.
- **OpenSSH 9.1 or newer, for a browser to connect again without a touch.** After
  one passkey touch a browser keeps a key that opens the runner for 7 days. An
  older sshd (Ubuntu 22.04 has 8.9, Debian 11 has 8.4) can't read that key's
  expiry, so there every connection costs a touch.

```bash
ssh you@box 'sudo apt-get install -y tmux git bubblewrap'    # Debian, Ubuntu
ssh you@box 'sudo dnf install -y tmux git bubblewrap'        # Fedora, RHEL
ssh you@box 'sudo apk add tmux git bubblewrap'               # Alpine
```

## Installing

Download the canary binaries (below), or build them and push them:

```bash
./scripts/build-linux.sh x86_64      # or aarch64
farcooler runner install you@box
```

The binaries are static musl builds. A glibc build made on one distribution
refuses to start on an older one, and `GLIBC_2.38 not found` is the single most
common way a self-installed daemon fails. musl links everything in, so one
binary runs on Debian, Ubuntu, Alpine, Arch and a NAS alike.

If you cannot cross-compile, build on the runner itself and point the installer at
the result:

```bash
ssh you@box 'git clone <repo> farcooler && cd farcooler && cargo build --release'
farcooler runner install you@box --from /path/to/checkout/target/release
```

### Download the canary Linux runners

Canary publishes static binaries for x86_64 and aarch64 Linux in the
[Mac runner's](#standalone-mac-runner-canary) one signed manifest. A separate
job writes the Linux lines, so a Mac release problem never holds them back.
On your Mac, from a trusted Far Cooler checkout, run this with `slug` set to the host's
architecture. It stops at the first check that fails.

```sh
(
  set -eu
  slug=x86_64-linux   # or aarch64-linux
  feed=https://updates.farcooler.com/canary/runner
  checkout="$PWD"
  mkdir "farcooler-$slug"
  cd "farcooler-$slug"
  curl -fsS -o index "$feed/arm64/latest"
  sed '/^-----BEGIN SSH SIGNATURE-----$/,$d' index > manifest
  sed -n '/^-----BEGIN SSH SIGNATURE-----$/,$p' index > manifest.sig
  grep -o "canary ssh-ed25519 [A-Za-z0-9+/=]*" "$checkout/scripts/install-mac-runner.sh" > allowed
  ssh-keygen -Y verify -I canary -n runner@farcooler.com \
    -f allowed -s manifest.sig < manifest
  line="$(awk -v s="$slug" '$1 == "runner-v1" && $2 == "canary" && $3 == s' manifest)"
  build="$(echo "$line" | awk '{ print $4 }')"
  sum="$(echo "$line" | awk '{ print $5 }')"
  curl -fsS -o runner.tar.gz "$feed/$slug/$build-$sum.tar.gz"
  echo "$sum  runner.tar.gz" | shasum -a 256 -c -
  tar -xzf runner.tar.gz
)
```

The archive unpacks to a folder named for the architecture, holding
`farcooler`, `farcoolerd` and `farcooler-lfs-filter`.
Give that folder to `--from`, using the canary CLI. It installs the files on
the host under their canary names, and verifies each one's SHA-256 there:

```sh
farcooler-canary runner install you@box --from farcooler-x86_64-linux/x86_64-linux
```

Use the canary CLI only: any other channel's `farcooler` would install these
canary binaries under its own channel's names. To update the host, download
into a new folder and run `runner install` again.

### What `runner install` actually does

1. Checks `uname`. This SSH installer targets Linux. On macOS, use
   the [standalone Mac installer](#standalone-mac-runner-canary) locally. On
   the Linux computer itself, with no SSH, use the
   [standalone Linux installer](#standalone-linux-runner-canary).
2. Checks for tmux, and stops with instructions if it is missing.
3. Copies `farcoolerd` and `farcooler` to `~/.local/bin/`, each as `.new` first.
4. **Verifies the SHA-256 on the host before anything runs.** The transfer is
   already inside SSH, so this is not about the wire — it is about a truncated
   copy producing a half-written executable that then gets registered as a
   service. A mismatch leaves the bad file with its `.new` suffix, off the path,
   as evidence.
5. Writes `~/.config/systemd/user/farcooler.service` (`farcooler-canary.service`
   on canary, and likewise for each channel), with `~/.local/bin` on the
   service's `PATH`.
6. Runs `loginctl enable-linger`, so the daemon survives logout and reboot.
   Without lingering, systemd tears down your services the moment you log out —
   which is exactly the situation Far Cooler exists for. If lingering cannot be
   enabled, the installer says so plainly rather than reporting a success that
   will not survive the night.
7. Enables and starts the service.

### The first-key code

At its end, `runner install` prints a **first-key code**: 25 characters, made on
the computer the installer ran on. It's for a device with no other device to
approve it. The code works once, and only until a device of yours is allowed
admin actions there.

No browser can enter the code. To connect the first browser to a runner, choose
Add a New Runner in the web client and run the `farcooler join` command it shows, in
a terminal on the runner, as the runner's Unix user. After that, approve each
new browser from the Devices page of one that's already connected.

The runner keeps only the code's hash, and never a second one. So the installer
makes no code when the runner is the machine it runs on, since an agent there
could read it from the terminal: install from another computer. A runner
installed before codes existed gets one the first time the installer runs
against it. If the installer says one was already made, or already used, and
that wasn't you, delete the file it names on the runner and install again from
another computer. Until a runner has a code made that way, anything running as
its Unix user could make one of its own (ov-988 review B2).

## Connecting a runner

You add a runner once. A runner lets in a browser. Connect only opens a
session.

A runner gets into your Far Cooler account either way: `runner connect` lists
it, and `join` lists it and lets one browser in. Connecting lets nobody in, so
someone who gets into your account can see your runners in its list but can't
reach them. Another browser needs `join` again, or approval from a browser
that already opens the runner, never a second `runner connect`: that stops
before making a code and says so.

### Connect it to your account

```console
$ farcooler runner connect
To connect this runner (studio) to your Far Cooler account, open

    https://app.farcooler.com/connect

in a browser where you're signed in, and type this code:

    WDJB-MJHT

The code works once, for the next 10 minutes. Waiting…

alice@example.com confirmed it.
Connect studio to that account? [y/N] y
Connected. studio is in alice@example.com's account now, and can send it notifications.
```

In the browser, type the code at `/connect`. The page shows which runner is asking, where it asked from and when,
and what connecting lets it do. Press Connect Runner. Then answer `y` at the
runner, which names the account that confirmed: if it isn't yours, answer `n`,
because someone else typed the code first. Nothing is listed until you answer
`y`.

The code is only ever typed. It's never put in a link, so a code someone sends
you can't connect their runner to your account in one click.

- **`--name <name>`** sets how the runner appears in the account. The default
  is the computer's name. To change it later, use Rename on Account in the
  web app. It also shows the computer's host name and the install id that
  `farcooler status` prints, so you can tell two runners apart.
- **`--again`** connects a runner your account already lists, for one that
  stopped sending notifications.
- **`--yes`** connects without the question, for scripts. It still prints the
  account that confirmed.
- **`--claim`** takes the runner back from another account into the one that
  confirms, for a runner someone else connected (a plain connect never moves
  it, and says so). It signs a claim with the runner's own key, as
  `farcooler runner claim` does. Its old token stops working, and every role
  on it is dropped.

Each connect makes the relay send its own notice to every device on the
account, phones and every browser that turned on Web Push:
*A runner was connected to your account: studio connected from Berlin, DE. If
that wasn't you, open Far Cooler and remove it.* The words are the relay's,
with the name the runner gave when it asked, never anything else the runner
sends. A browser's push carries nothing; it wakes the browser, which reads the
notice from the relay and shows it as it is. Remove it from Account in the web
app. The runners screen also shows where each
connected runner asked from.

Wrong codes are limited to 10 per account in 10 minutes, and 30 per account
and 100 per address in a day. Past that, the page asks you to wait. A code is
8 letters from 20, so guessing one is very unlikely, and a guessed code would
still need a `y` at the runner, which names the guesser's account.

A connected runner saves its token as its push pairing, so its notifications
reach the account at once.

### Add a browser

Connecting lets no browser in. To open a runner from a browser, choose the
runner in that browser (Open in This Browser, or Set Up) and run the `join`
command it shows in a terminal on the runner. Add a New Runner shows the same
command for a computer that isn't in your account yet:

```bash
farcooler join <the code in the command>
```

On a runner that's already in your account, the terminal says so before it asks: the
command doesn't add it again, it only lets the browser in.

The terminal shows the account the command is for, by its verified email or else
its ID, and the browser's passkey. Check that the account is yours and the
passkey matches the browser, type `yes`, then check that the code the browser shows matches the one printed here,
and select They Match. Only then is the browser's key added to the runner, so a
code that doesn't match, or a command run on another computer than the one you
chose, adds nothing. The passkey prompt at They Match also approves the
browser's session key (below), so the browser goes on to open the runner without
asking again.

A command someone sent you would add this runner to their account and let their
browser in, so don't run one you didn't copy yourself. With `--relay`, the
terminal also names a relay that isn't Far Cooler's own, and shows the account's
ID only, since that relay could answer with any email. If the runner is already
paired with another account or relay, the terminal asks for a second `yes` before
replacing that pairing, and the account it had is told of the new browser too.

A runner new to your account sends the same security
notice as `runner connect`. A browser is only ever let
in by a command run on the runner, never by the relay, so the relay can't let
anyone into your runners, even if someone gets into your account. A command
works for two minutes. The runner needs SSH turned on (OpenSSH 8.4 or later).

The web page itself is another matter. It runs your SSH connection, so the page
you load from app.farcooler.com is trusted as much as the runner's own login is.
Whoever can change that page could have it ask your passkey to add a key. Two
things make that hard and visible: the runner adds a key from a browser only
after a passkey prompt that verifies you (a fingerprint, face or PIN, not only a
touch) and names exactly that key, whether at They Match or in the sign-in
the key comes with, taken once; each new device or session key on a runner
is pushed to the phones on the account that paired it. Deploying the page with
credentials of its own, behind a person's approval, is the third part, and is
the owner's to set up (`reports/ov-1948/report.md` has the steps).

### Session keys

The first time a browser opens a runner it asks for your passkey, and the
prompt verifies it's you, with your fingerprint, face or PIN. A passkey that
can't verify you, a security key without a PIN for instance, is asked once
more to approve the key. The browser then opens that runner without asking for 7 days, with a **session key** it made and the
runner enrolled. Your phone is told each time a browser adds one. The key allows whatever that browser's passkey does, so anyone
who can use that browser in those 7 days can open the runner. After 7 days, once
nobody has used the key for 3 days, or once it is revoked, the browser asks for
the passkey once more, which makes the next key. The key can't extend itself.

**A copy of the browser's files works until the key ends.** The page can't read
the key out, but the browser keeps it in its profile on disk. Someone who copies
that profile, as malware does, can open the runner from their own computer with
no passkey, and their use keeps the key from going idle. What stops them is the
key ending on the runner: at 7 days, after 3 days unused, on **Revoke**, or at
Sign Out. Deleting the browser's data, or the browser, ends nothing on the runner.

**Sign Out** revokes this browser's key on each runner it can reach, without
asking for the passkey, and disconnects its other tabs. If it can't reach one, it
names it and offers **Try Again** or **Sign Out Anyway**. A runner you leave that
way goes on taking the key until it ends, so revoke it from another browser if you
think this one's files were copied.

To end one sooner, open **Settings** > **Devices** and choose, under Session Keys,
**Revoke**. That browser is disconnected and needs its passkey to come back. To
keep a browser out altogether, choose **Remove** beside the device: its session
keys go too. From a terminal, `farcooler client list` shows each device's session
keys, and `farcooler client revoke` removes the device and its keys.

### Phones

The Far Cooler app asks for your passkey once for each runner. Its key is made in
the phone's own secure hardware and can't be copied off, so once the runner has
Apple's or Google's word for that, the key **lasts until you revoke it**, however long the phone goes unused. A phone
that can't show it, or a runner that can't reach a check it needs, keeps the
7-day key instead, which also ends after 3 days unused, and the app offers to renew it.

**If you lose a phone,** open **Settings** > **Devices** in any browser and choose
**Revoke** beside it, under Phones. That takes it off every runner you're connected
to, and names any that were offline: open Devices again once those are back.
Until then, whoever has the phone unlocked can open them. Each phone shows when it
was last used.

Signing out of the app deletes the phone's keys. The runner in use forgets its key
too; on the others it stays listed under Phones, with nothing behind it, until you
revoke it or sign in on that phone again.

## Using a runner

Every command takes `--runner`:

```bash
farcooler --runner you@box status
farcooler --runner you@box repo register ~/code/api
farcooler --runner you@box worktree create api "add auth" --branch feat/auth
farcooler --runner you@box terminal create <worktree> --preset claude
farcooler --runner you@box worktree list
```

Live terminal commands work too, and go over their own SSH session rather than
through the protocol — SSH is a byte pipe and so are they:

```bash
farcooler --runner you@box terminal stream <terminal>
farcooler --runner you@box terminal send <terminal> 'ls -la\n'
```

`terminal stream` prints the pane's raw output. With `--sizes`, which a client
can pass to a runner that advertises the `stream_size_markers` capability, it
also carries the pane's size: `ESC P > farcooler-size;<columns>;<rows> ESC \`
(a private DCS), written ahead of the first bytes the program writes at each
new size and once when the stream starts. An emulator that resizes there draws
a program's repaint after a resize at the size it was written for, rather than
wrapping it in the old grid. The runner removes any marker a program prints, so
every one in the stream is the runner's. Without `--sizes` there are none:
tmux and screen take some control strings as window titles, and a terminal has
no use for them.

Connections are multiplexed (`ControlMaster`), so a burst of commands does not
mean a burst of key exchanges. `BatchMode=yes` is always set: a host that wants
a password, or whose key has changed, fails immediately with SSH's own message
instead of hanging forever waiting for input a script will never provide.

## Checking a runner

```bash
farcooler runner status you@box
```

```
you@box
  os        Linux
  arch      x86_64
  tmux      /usr/bin/tmux
  daemon    farcoolerd 0.1.0
  cli       farcooler 0.1.0
  service   active
  linger    yes
```

`linger yes` is the one to check. Without it the runner stops answering when you
log out of it.

## Troubleshooting

**Where the runner's log is** — `farcoolerd` keeps its own log: `farcoolerd.log`
and up to two older files beside it (`.1`, `.2`), roughly 2 MB each. On a Mac it is
in `~/Library/Logs/com.farcooler.FarCooler` (the channel's name replaces
`FarCooler` on preview and canary), and `open` on that folder shows it in Finder. On a Linux runner it is the `logs` folder inside the data folder that holds
`farcooler.db`. It holds the daemon's warnings and the reasons it refused
something, never message or prompt text or a credential. Some lines name paths,
branch names or a git command's own error.

**"`farcoolerd --stdio` did not answer"** — the binary is not on the remote
user's `PATH`. `~/.local/bin` is added by the login shell, so check that the
runner's shell profile includes it, or re-run `runner install`. The message names
the binary this build actually asked for, so a canary client reports
`farcoolerd-canary` — a release daemon being present on that runner is not the
same thing as this one being installed.

**"runs protocol N; this client speaks M"** — the two sides are different
versions. Re-run `runner install` to bring the runner up to date, or update the
client.

**Everything derives `LOST`** — tmux is not answering on the runner. `farcooler
runner status` will show whether tmux is present; if the daemon is running but
tmux was killed, every terminal is honestly reported as lost rather than
guessed at.

**The runner goes away when you log out** — lingering is off. Fix with
`ssh you@box 'sudo loginctl enable-linger $USER'`.

**Two runners in Account have the same name.** This happens when a runner
is installed again, or when two computers have the same name. Account in the
web app shows each runner's host name and install id
(`On studio.local · Install 05a8fbf3`) and says when two share a name. Run
`farcooler status` on each computer: its `install id` line is the id Account
shows. Remove the row whose computer is gone, or choose Rename to change a
name in place. Renaming needs no passkey, and Rename won't give a runner a name
another runner in its team already has. A browser doesn't open a runner by its name: it opens
the one its grant names, by an id derived from the runner's install.

**A browser can't connect.** Every Can't connect screen shows the step that
fixes the problem. Add Again is for a runner whose host key changed. Let This
Browser In is for a runner that doesn't list this browser. Try Again is for a runner
that's offline. The screen offers the other step too, so you can always go on.

## Security posture

SSH is the only control-plane transport and the only authentication mechanism.
Far Cooler does not run a certificate authority, issue client certificates, or
pin its own identity key. OpenSSH already authenticates both directions, and the
asset being protected is a shell that SSH gates anyway. The QR ceremony that
enrolls a device is a pairing flow — earlier drafts of this page said there was
none — but what it puts on a runner is an ordinary SSH public key on a fenced
`authorized_keys` line, so there is still no Far Cooler credential to issue,
rotate, or recover. A browser's [session keys](#session-keys) are lines of the
same kind, and sshd itself ends them after 7 days. A [phone's](#phones) has no end.

**Anyone who runs as the runner's Unix user can take its directory ownership.**
A runner proves itself to the relay's directory with its own key, a file in its
runtime directory that only its Unix user can read. `farcooler runner claim
--account <id> --team <id>` signs a claim with that key, and the relay moves
the runner to that account's team at once, with no delay and no notice to the
current owner. Whoever can run a process as that user can do this: a person's
shell, every agent on the runner (their Bash tools included), and anyone with
`control` on it, who can type into a pane. They can also copy the key and claim
later from anywhere. The owner decided this is acceptable (ov-497, Oct 11):
being the runner's Unix user is the trust boundary, the same one that already
lets that user read the database and every worktree. Treat a runner's Unix
user as its owner. A proof names the relay it was printed for, so one made for
staging does nothing at production.

**A device is who sshd says it is, not who a socket connection says** (ov-1950).
A connection to the daemon's socket that names a device is admitted only from
`farcoolerd --stdio` running under root's `sshd`, with that device's `--client`
and `--scope` on its own command line, and it is served at no more than that
device's `authorized_keys` line grants. A pane, an agent or a script that
writes a phone's name on the socket is refused, `script` and `tmux new -d`
included. This is still not a boundary against the Unix user: that user can
`ssh localhost` with a key that has no forced command and run the relay naming
any device (capped at that device's line), or attach a debugger to a real
relay. It keeps the records honest about which device acted; it doesn't make
the runner's own user anyone less than its owner.

A remote client is granted `host_admin`, the same as a local one, because it has
already proved it is the Unix user who owns that runner's database and worktrees —
someone who could read them directly regardless. The daemon runs as that user
and never as root.

A browser's WebRTC session does not change any of that: what arrives down it
is handed to the sshd already on the host, which authenticates it exactly as it
authenticates a connection from the open internet. The runner answers an offer
only when one of the key fingerprints it names is on one of its own
`authorized_keys` lines, read fresh for every offer, and checks again while the
session is up, so revoking a device refuses its next offer and closes the
session it holds.

The session reaches the host's sshd, and a host may carry several runners, so
a browser one runner admits gets a TCP connection to the sshd that fronts every
runner there. Nothing is granted by this: each user's `authorized_keys` still
gates their own account, and a key that isn't on yours fails authentication
exactly as it would from the open internet.
