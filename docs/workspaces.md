# Workspaces and worktrees

A **workspace** is one line of work in a repository. It has its own board of
tasks, its own charter (the rules for how that work gets done), and its own
orchestrator: the lead agent you talk to about it. You keep one line of work,
and one conversation, separate from the rest by giving it a workspace.

A **worktree** is a directory git made, with its branch. Agents do their work in
worktrees, and a workspace owns the worktrees its agents are using.

Every repository starts with one workspace, called Main. When a thread of work
grows large enough to crowd out the rest, you split it off into a workspace of
its own. A runner too old to know about workspaces still shows its repository's
single board, with no orchestrator.

## The words

Six nouns, each with one meaning, in the web client and on the command line.

- **Workspace**: a line of work, with its board, its charter, its orchestrator,
  and the worktrees it owns.
- **Orchestrator**: a workspace's lead agent. It reads the charter, puts work on
  the board, dispatches agents, and asks you when it needs a decision. It
  manages the work; it doesn't do it. A workspace has at most one.
- **Board**: a workspace's tasks, by status: Backlog, To Do, In Progress, Needs
  Decision, In Review, Done and Canceled.
- **Task**: one card on a board, with a key such as `bil-9`.
- **Agent**: a coding agent (Claude, Codex or Cursor) running in a terminal. A
  terminal that runs a shell instead is just a terminal.
- **Worktree**: a directory and its branch, and everything done to one:
  creating it, removing it, reviewing its changes, opening it in an editor. The
  repository's own checkout is its **main checkout**.

A workspace owns worktrees; a worktree belongs to at most one workspace. A
worktree no workspace owns is **Unclaimed**. Worktrees are disposable: the
orchestrator makes one when it dispatches a task and removes it when the work
lands.

The engine releases a run's build output when it enters review, join or
landing, or ends. Build output remains available to its checks. The published workflow's `build_folders`
list selects the folders; omitting it uses the engine's built-in default list,
which starts with `target`. An empty list disables
build-folder cleanup for runs. Patterns are relative to the run's own worktree, and `*` matches one
directory component. Groups inherit the same published folder policy and record
cleanup on the same transitions as ticket runs. When a group lands, fails or is
cancelled, its disposable fold/gate checkout is removed after its running effects
settle. Split groups rebuild their smaller folds. Output is never parked for the
next group. The folder list does not retain finished group checkouts. Git references
retain the group's commits (including a detached HEAD); durable logs and receipts
remain outside the checkout. Recovery also releases known finished groups left
behind by older engines; unknown directories stay untouched.

Run build-folder cleanup preserves tracked files, git metadata and everything outside those
folders. Selected `build/` directories include Gradle's generated `build/reports/`
output. Keep durable evidence in the workspace's `reports/` directory, outside
build output; reports nested in other output folders remain protected.
It skips folders with open files, trees another live run uses, and
Uncertain runs. Each attempt records bytes freed or a skip reason in the
`workflow get` response's `build_cleanup` results, keyed by item and run. Repeating an engine read or recovering an
interrupted build-folder attempt doesn't repeat deletion. Recovery finishes interrupted
removal of a known finished group's private checkout, even when only part of the tree
remains. It rechecks ownership, open files and claims, and retains commits through Git's
surviving worktree registration before pruning it. Interrupted attempts report
`bytes freed unknown` in the result's reasons, with a zero byte-count placeholder;
recovery never presents the remaining tree size as the total freed. Temporary preflight
blockers keep reconciliation retryable, including when the checkout has lost its `.git`
link. A build-folder removal that returns an error also reports unknown bytes, since
it may already have removed part of the output.

A day after a ticket is done, the engine removes the worktree it made for it. The branch and its commits stay.
The worktree is kept whole if it has uncommitted changes, an ignored file nothing would make again, a terminal
or a process in it, or no branch checked out, or if another ticket that used it isn't finished. The runner's log
names each one kept and why. The engine looks again every hour. A reopened ticket starts its day over.

Only a folder a run made is removed. The run writes a record as it makes one, with the folder's path and inode and an
id that is also in git's record of the worktree, and all three must match. A person's worktree or clone is therefore
kept, even where the engine's was and on the same branch. So is one the engine made before it wrote such records;
remove that in the app.

If a file can't be deleted, the worktree stays listed and the reason names the file. Fix it, and remove the worktree
again. When the engine was removing it, it also tries again by itself an hour later: it puts the missing files back
from git, runs the same checks, and removes it, so anything changed there since keeps it. The same holds if the
runner stops while deleting. A folder
that isn't git's worktree of that repository, such as a separate clone at the same path, is never deleted.

## What needs you

**Needs You** is one list of everything waiting on you, from every workspace on
every runner. In the web client it's in the sidebar. Each item names its workspace, and there are four kinds, most urgent
first:

- **An agent asking permission**, such as to run a command. Answer it in place
  with **Allow** or **Deny**.
- **A blocked agent** that needs you at its terminal. **Open** takes you there.
- **A decision** the orchestrator has asked you for. Answer it in place with one
  of its options, or with **Answer…** when it has none. Your answer goes on the
  task, and the orchestrator picks it up from there.
- **A task ready for review.** **Review** opens its changes. Needs You never
  approves work for you: the charter says who lands it.

An item leaves the list once it's answered. If you answer a permission ask that
someone else already answered, the item keeps the line "Someone already
answered this." under its buttons until the list catches up.

The count beside Needs You is the number of items. Each workspace in the
switcher carries its own share of that count. If you turn on notifications in
your browser, the runner sends a Web Push when something needs you. Opening it
takes you to Needs You, not to the item.

Some things aren't items, on purpose. An agent that finished its turn keeps its
checkmark and its notification, and a worktree with unread changes keeps its dot,
but neither waits in Needs You. An orchestrator finishes every turn, so its
finished turn is only an unread dot on its workspace.

From a terminal, `farcooler needs-you` prints the same list. The phone app keeps
each workspace's list to itself: Needs you there is the workspace you're in.

## A workspace, in the web client

Open the web client (app.farcooler.com, or app.canary.farcooler.com for a
canary) and sign in. It shows one runner at a time, with that runner's
connection and daemon health, and a switcher for the others. The workspace
picker names each workspace with its repository.

The orchestrator is in reach from every workspace page, beside whatever you're
looking at. Tell it what you want done in plain words. It puts the work on the
board, dispatches agents, and reports back from the board, not from memory. It
writes down what it decides, so its work survives a restart. The first time you
talk to a new orchestrator, it interviews you for the charter: how work gets
from idea to landed, what done means, who reviews, what it may decide alone.
The conversation can be shown as a chat or as the orchestrator's raw terminal.
You can paste or drop images into it, and it draws the Markdown, tables, images
and files an agent sends back. A draft you haven't sent survives a reload. When
a send fails, the page says why.

The sidebar has the workspace's sections:

- **Terminals**: every terminal on the runner, the ones you start by hand in
  a repository's main checkout and each worktree's. Open one to type in it.
  **New Terminal** starts a shell, or an agent (Claude Code, Codex or Cursor,
  with a model), in a worktree you choose. You can rename, close or restart a
  terminal, and recover a lost one.
- **Needs You**: the list above.
- **Board**: the workspace's tasks, by status, with **Unread** for what has
  finished, is new, or is waiting on you, until you open the task. **Mark Board
  Read** clears it at once.
- **Plan**: the orchestrator's plan, with its stages, landings and the Engine
  view of runs, drafts and gates. Rows link to their tickets and terminals.

The command palette finds a workspace, task, worktree or terminal by name, and
runs the page's commands. Its shortcuts can be remapped, and they never take a
key that a focused terminal needs. Back and Forward in your browser work, and
every workspace, task and terminal has a stable link.

**One writer per terminal.** A terminal has one writer at a time. Anyone else
who opens it sees why they can't type, and another device can take the
terminal over explicitly.

**The board** is sectioned by status, with Needs Decision first. Each task is a
compact row: its key and title, and under them what it's waiting on and who's
working it. Done and Canceled start collapsed. The orchestrator owns the task
list: it files tasks, moves them and closes them, so there's no New Task form.
To add or change one, ask the orchestrator. Answering an agent's question still
works from the task.

**What the web client doesn't do.** Some things that the old Mac app did are
gone, and there's a replacement for each:

- Adding a repository, and creating, renaming or archiving a workspace:
  `farcooler repo register` and `farcooler workspace`, or ask the orchestrator.
- Opening a worktree in an editor, and managed SSH config for editors: set up
  plain SSH by hand.
- Admin, such as members, people and a member's Claude sign-in:
  `farcooler member` and `farcooler people` in a terminal on the runner.
- Tiled panes, saved layouts and an embedded web pane: `farcooler layout`,
  tmux and browser tabs.

## Following a task to its changes

Select a task, from the board, Needs You or the command palette, to open it. It
takes the main area. At the top are the task's key and title, its agent's state
("claude working", "claude idle", "claude needs you"), and the status menu,
which moves the task. Under it are the task's parts:

- **Overview** is the task itself: what it's for, what counts as done (a
  checklist, met lines struck through), its notes, newest first, and, when it's
  waiting on a decision, the question with its answers. The text is Markdown, so
  paragraphs, lists, `code`, bold, italic and links show as written.
- **Agent** is the agent's terminal.
- **Changes** is the worktree's diff: changed files, diffs, inline comments and
  approval. You come back to the same review position after a reload.

A task with nothing started says so on its Agent and Changes parts. **Start
Work** starts an agent on it. To say what you want done about a task, ask the
orchestrator; its message box is beside the task.

A task with no agent still reaches its worktree and changes, so a finished
task in review is one click from its diff.

## Worktrees

A worktree isn't a place of its own; you reach it from what it's for.

- **Under a task.** Each task names its worktree beside its key (⎇
  tax-rounding), and its Changes show that worktree's diff.
- **From Terminals.** Each worktree's terminals are listed under it, such as a
  dev server you run while reviewing. The repository's own checkout, its
  **main checkout**, is listed the same way, and so are worktrees no task has.
- **From the command palette**, which finds a worktree by its name, its branch,
  or the key of the task it's for.

You can create a worktree, resume a branch in one, and start work in it from the
web client. Renaming, hiding, moving and removing one are CLI commands:
`farcooler worktree hide`, `unhide`, `assign` and `remove`. Or ask the
orchestrator. To move a worktree to another workspace, run `farcooler worktree
assign`. Worktrees no workspace owns are Unclaimed, and they're listed under
Main.

The orchestrator's own terminal isn't listed under a worktree: it's the
orchestrator.

## Starting an orchestrator

A workspace with no orchestrator says so, with **Start Orchestrator**. Choose
Claude, Codex or Cursor, and it starts working on its own: it reads the charter
(or interviews you for one, if there isn't one yet) and then the board. You
don't need to type anything to get it going. You can start one from the
workspace's orchestrator pane in the web client.

If an orchestrator's terminal is lost, its conversation says "Orchestrator Stopped". **Restart** picks the conversation back up where it left
off, and **Replace…** starts a new one. Replacing asks you to confirm first,
because the orchestrator running now closes. From a terminal:

```
farcooler workspace start-orchestrator Billing --harness claude
farcooler workspace start-orchestrator Billing --harness codex --replace
```

## Adopting an orchestrator you already started

If you already have an agent running in a repository's main checkout, you don't
have to start another. Make it the orchestrator:

- **From a terminal**, run `farcooler terminal set-role <terminal>
  orchestrator`. The same command takes `agent` and `shell`.

Only a person seats an orchestrator or steps one down, from their own shell. An agent's pane is refused, in every workspace: the orchestrator
publishes its workspace's workflow, so a builder that could take the seat could
publish too.

A workspace has at most one orchestrator. If it already has one, the command
refuses, and you step the old one down first (`set-role` with `agent` or
`shell`). The old orchestrator then keeps running as an ordinary terminal, and
yours takes over the board.

## Splitting off a workspace

When one thread of work is crowding out the rest, ask the orchestrator to split
it off. It asks you for a name and a short task prefix (such as `bil`, so tasks
read `bil-9`), then:

1. creates the workspace, with a charter copied from Main's and edited down to
   this line of work;
2. moves the tasks, and the worktrees their agents work in;
3. writes a handoff on one of the moved tasks: open questions, your preferences
   for this work, what was tried and dropped;
4. starts the new workspace's orchestrator, pointed at that handoff.

The new orchestrator reads the handoff before anything else, so it starts with
what the old conversation knew. From then on, that work belongs to the new
workspace, and you talk to its orchestrator about it.

A workspace's prefix can change (`workspace set-prefix`). The runner remembers
the old one, so links and commands that use it keep finding the workspace until
another workspace takes it.

The orchestrator points the new one at its handoff with `--read`:

```
farcooler workspace create --repo overnight --name Billing --prefix bil
farcooler workspace start-orchestrator Billing --harness claude --read bil-3
```

## Reading the rule off a sentence

Ask what the sentence is *about*. If it is about one directory and branch, or
the terminals, agents, and changes inside it, the word is *worktree*. If it is
about a line of work, its board, or the orchestrator driving it, the word is
*workspace*.

**Worktree**, because the sentence is about one directory and branch:

- `New Worktree`, `Creating worktree…`, `Couldn't create the worktree.`,
  `Created the worktree, but couldn't start Claude Code.` — making one.
- `Remove Worktree…`, `Remove worktree for X?`, `Removing this worktree didn't
  finish.`, `This worktree has uncommitted changes. Enter its name to remove
  it.` — taking one away.
- `Find Worktree or Agent`, `Search worktrees and agents`, `No worktrees on any
  connected runner.`, `worktrees to review` — finding, listing, and counting
  them.
- `A terminal runs one agent, or one shell, inside this worktree.`, `No agent
  is running in this worktree, so there's nowhere to send these yet.` — the
  terminals and agents inside one.
- `Show what this worktree changed, in a pane`, `Nothing uncommitted. The
  worktree is clean.` — its diff, which is how you watch an agent's progress.
- `Open this worktree in your editor`, `Use {path} for the worktree path` — a
  path handed to another program.
- `Already checked out in another worktree` — git's own constraint, in git's
  own words.

**Workspace**, because the sentence is about a line of work:

- `New Workspace…`, `Start Orchestrator`, `Show Charter`, `No orchestrator` — a
  workspace's board, charter and orchestrator, which there's one of per line of
  work rather than one per directory.
- `Move to Workspace` and `Unclaimed` — which worktrees a workspace owns.

A sentence that teaches the relationship needs both words: a workspace owns
worktrees; a worktree belongs to at most one workspace.

## One vocabulary everywhere

The CLI, the wire labels, and the code identifiers follow the same rule as the
copy. There is one user, and every surface updates together, so there is no
older script or older client to keep speaking the old words for.
`farcooler worktree` creates, lists, adopts, hides, reorders, removes and
assigns worktrees, and searches their files (`create`, `list`, `adopt`,
`branches`, `hide`, `unhide`, `reorder`, `assign`, `remove`, `file-search`).
`farcooler workspace` has `create`, `list`, `show`, `rename`, `set-prefix`,
`delete` and `start-orchestrator`. `farcooler task` works a board. The wire
methods for worktrees are `worktree.*`.

Renames never reach the bytes. Protobuf puts field numbers on the wire, not
names, and those numbers are frozen. A few values are also kept in their old
spelling on purpose, because running terminals and runners already installed
depend on them: the capability values a runner advertises, the tmux tag
`@farcooler_workspace_id`, and the error string `workspaces-exist`.

## Why this is written down

The surfaces drifted apart on this word once already, and a person who checks one
surface and then another would meet both spellings of the same sentence. A stated
rule holds where a one-time sweep does not: a new string has an answer before
anyone has to argue about it.

Every surface moves together when a string changes sides.

## Join conflicts and review

When a landing fold cannot cherry-pick a candidate, it diagnoses every member
against the landing base and the healthy members already applied. With a split
conflict route, only conflicting tickets return to Build in their existing
worktrees; the healthy batch retries together. That retry spends none of the
fold's back edges, whatever its limit. Other published conflict routes still
apply, and a group that ends before a push returns its tickets to Build.

A ticket with nothing left to land, because its commits are already on the
target, is not sent back. It passes its join at the fold, and closes there as
landed when the join is its last step.

Each returned ticket's build brief lists only the files its own commits conflict
in, and says whether they conflict with main or with which earlier ticket. It
names the landing base and asks for a rebase, tests, and a commit. This return
spends neither the join's back-edge allowance nor a review rework iteration;
repeated landing races do not exhaust a reviewed ticket, but 10 fold returns in
a row fail it. A busy build resource still queues the ticket normally.

After a rebase, the workflow runs its configured checks and review again, even
when the rebase was conflict-free. Review evidence is pinned to the candidate
commit; a changed base or conflict resolution produces a new candidate. The
engine does not infer that an earlier review applies to it. A clean automatic
fold continues to the group's gates without sending the ticket back to Build.

### Closing work completed outside its workflow run

An engine run owns its card's status and plan stage. Hand edits are refused;
the workspace's orchestrator can record an external completion with
`farcooler workflow close <workspace> <key> --run <run> --pin <pin>`, using
the run identity and revision from `workflow get` and the usual
`--command-id`, `--revision`, `--epoch`, and `--sequence` mutation flags.
Choose one outcome:

- `--sha <full-commit>` verifies that the commit is on the run's pinned landing
  target, then marks the card Done and its plan stage Landed.
- `--continues-under <other-key>` requires another open engine ticket in the
  same workspace, then marks the old card Cancelled and its stage Dropped.

Both remove the old card from Now. The outcome stays in the engine event log
and archived run. Any pending operation is stopped before the final move,
using the same recoverable stop protocol as cancellation. An active landing
group must be settled first. A retry with the same command identity returns
its durable receipt.
