# Far Cooler

**Run a fleet of coding agents on machines you own, and keep it moving from
any browser.**

Far Cooler runs Claude Code, Codex, Cursor and opencode in real terminals on a
*runner*: your Mac, or a Linux box you can SSH to. Each piece of work gets its
own git worktree. An orchestrator agent keeps the task board, dispatches the
agents and asks you when it needs a decision, and everything waiting on you
shows up in Needs You. You work with all of it in the web client.

![Far Cooler's workspace: the plan, with the questions waiting on you, the work being built and the work in review, beside the orchestrator's terminal](docs/images/hero.png)

> **Early software.** There's no stable release yet. Runners ship as canary
> builds from every push to `main`, and they break sometimes.

## Who it's for

- **A developer running several agents at once**, who wants one place to see
  what's moving, what's stuck and what needs a decision, from the desk or
  away from it.
- **A small team that shares a codebase** and wants to share the layer above
  it: one orchestrator that holds the plan, with each person reaching it
  through their own agent.

It runs on machines you own. It isn't a hosted service.

## Why Far Cooler

- **Real terminals, not a transcript.** Every agent runs its own TUI inside
  tmux on the runner, exactly as if you'd typed the command yourself, with its
  colors and its cursor. When you'd rather read it as a conversation, flip the
  pane into the conversation view.
- **Your agents keep working when you leave.** The terminals belong to the
  runner, not the browser. Close the laptop, lose signal, close the tab: the
  agents are still there when you come back.
- **It doesn't guess what's alive.** Far Cooler never stores "running." It asks
  tmux every time, and a terminal that died says **Lost** rather than showing a
  status that went stale.
- **One list of what needs you.** Needs You collects, from every runner, the
  agents asking permission (answer with **Allow** or **Deny**), agents blocked
  at their terminal, decisions the orchestrator asked you for, and work ready
  for review. You can turn on notifications in the browser, so a decision reaches you
  when the tab is closed.
- **You manage the orchestrator, not the tasks.** Tell the orchestrator what
  you want in plain words. It writes a charter for how work gets done with you,
  puts the work on the board, starts agents in fresh worktrees, and reports
  back from the board.
- **Your machines, with a passkey.** The web client reaches a runner over a
  direct, encrypted connection, signed in with a passkey, and each browser is
  approved before it can connect. There's no port to open on the runner and no password to
  keep.

## For a team

A team works through one orchestrator on a shared runner. Each person talks
to their own agent, called a *rep*, rather than to the orchestrator directly.
The rep carries their words to the orchestrator and the orchestrator's
questions back, so everyone's asks stay their own.

- **Anyone can change the plan.** Every member can set the themes, the order
  of work and what's next, and the orchestrator carries it out.
- **Anyone can answer a Needs You item.** Every member sees the same list and
  can answer any item on it. Each item says who it's for, and answering
  someone else's asks you to confirm first.
- **Each person's agents run on their own Claude login** on the shared
  runner, and a pane says whose login it uses.
- **Review is part of the loop.** Work waiting on a reviewer says who it's
  waiting on, and review requests and threads arrive in Needs You.

The team features are early. One orchestrator and one set of agents is still
the unit: Far Cooler doesn't run in the cloud, so capacity is whatever your
runners have. Add
people with `farcooler member add`; see `farcooler member --help`.

## What's in the box

| | |
| --- | --- |
| **Web client** | The full workspace, in any modern browser: the orchestrator's conversation, the board, every worktree's terminals, each branch's changes a commit at a time, the Engine view, and Needs You. Open it at [app.farcooler.com](https://app.farcooler.com) (canary builds use app.canary.farcooler.com). |
| **Runners** | `farcoolerd` on a Mac or a Linux box. It owns the terminals, worktrees and the board, and keeps working when no browser is open. |
| **Command line** | `farcooler` does setup and administration, and most of what the web client does, on this machine or on any runner with `--runner you@box`. |

Every task card says which agent is on it and when it starts, and an
orchestrator's subagents show up as agents of their own.

A few words carry the whole product. A **workspace** is one line of work in a
repository, with its own **board** of tasks, its own charter and its own
**orchestrator**. A **worktree** is a directory and branch an agent works in.
A **runner** is one `farcoolerd` daemon, for one Unix user on one host.
[`docs/workspaces.md`](docs/workspaces.md) walks through all of it.

## Requirements

- **A browser** with passkey support. That's the only thing you need on the
  device you work from.
- **A Mac runner:** macOS 26 or later on Apple silicon, with `tmux`. The
  canary build is the only channel for now.
- **A Linux runner:** x86_64 or aarch64, with `tmux`, `git` and systemd user
  sessions, reachable over SSH. Everything installs into your home directory;
  no root needed. See [`docs/runners.md`](docs/runners.md).
- **The agents themselves:** install and sign in to `claude`, `codex`,
  `cursor-agent` or `opencode` on the runner. Far Cooler runs them; it doesn't
  replace them.
- **A Far Cooler account**, to sign in to the web client and to get
  notifications.

## Get started

1. **Install a runner.** On a Mac, run `scripts/install-mac-runner.sh` from a
   checkout. It downloads the newest canary runner, checks its signature, and
   starts it at login. On a Linux box, `farcooler runner install you@box` from
   a machine that has the `farcooler` command installs it over SSH. Later,
   `farcooler runner update` brings a runner up to date.
2. **Connect your browser.** Open the web client, sign in, and choose Add
   a New Runner. It shows a `farcooler join` command with a code in it. Run that in a
   terminal on the runner, and compare the codes the two sides show. After
   that, approve each new browser from the Devices page of one that's already
   connected.
3. **Add a repository** with `farcooler repo register`. It
   starts with one workspace, called Main.
4. **Start the orchestrator** from the workspace's navigator. The first time,
   it interviews you for the charter: how work gets from idea to landed, what
   done means, who reviews, and what it may decide alone. Then tell it what you
   want done.

Members and people are managed in a terminal on the runner, with
`farcooler member` and `farcooler people`.

Canary, preview and stable are separate channels, each with its own daemon,
database and command (`farcooler-canary` for the canary), so trying a canary
never touches a fleet you depend on. Only canary has a runner release path
today. [`docs/releasing.md`](docs/releasing.md) explains the channels.

## From the command line

```sh
farcooler needs-you                          # what's waiting on you, most urgent first
farcooler task list --repo my-app            # a repository's board
farcooler report --since 7d                  # what got done, and how much of you it needed
farcooler --runner you@box worktree list     # any command, on another runner
```

`farcooler --help` lists the rest, from worktrees and terminals to device
enrollment.

## Learn more

- [`docs/workspaces.md`](docs/workspaces.md): workspaces, the orchestrator,
  the board and Needs You.
- [`docs/runners.md`](docs/runners.md): installing and troubleshooting a Mac or
  Linux runner, and its security posture.
- [`docs/adapters.md`](docs/adapters.md): how a runner recognizes an agent,
  and adding one of your own.
- [`docs/farcooler-design.md`](docs/farcooler-design.md): the design, and why
  state is derived from tmux rather than stored.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md)
covers building every part, running the tests and checks, and the repository's
conventions.

## License

Copyright © 2026 E-Liang Tan. Far Cooler is licensed under the
[MIT License](LICENSE).
