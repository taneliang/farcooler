# ov-1820: the nightly Claude rewake check

**Delivery works on Claude Code 2.1.346, and claude didn't reword anything.**
The check couldn't see text that was still in the bundle.

## Why the check failed

The six runs failed for two different reasons, both in the check.

| Runs | claude installed | What the check said | Cause |
| --- | --- | --- | --- |
| Dec 6, 8 (two runs), 10 | 2.1.337 | exit 2, "no claude found on PATH" | The binary is 428 MB. The check skipped any file over 400 MiB without saying so. |
| Dec 11 | 2.1.341 | exit 1, missing "not typed by your user" | The text is in the bundle as UTF-16. The check looked for UTF-8 only. |
| Dec 12 (c763d37f2, job 150490483291) | 2.1.346 | the same | the same |

The sentence that holds "not typed by your user" also holds an em dash, so the
compiled JavaScript stores the whole sentence as UTF-16. Up to 2.1.337 a UTF-8
copy of the source was in the binary too. From 2.1.341 (2.1.339 and 2.1.340
weren't looked at) only the compiled copy is:

| Copies of the phrase | UTF-8 | UTF-16 |
| --- | --- | --- |
| 2.1.337 | 3 | 3 |
| 2.1.341, 2.1.345, 2.1.346 | 0 | 6 |

Both failures were reproduced here from the npm packages.

## What the schema says now

`asyncRewake`, `rewakeMessage`, `rewakeSummary`, `task-notification`,
`turnOrigin`, `promptSource` and `[SYSTEM NOTIFICATION - NOT USER INPUT]` are
all in 2.1.346. The peer envelope still reads "This came from another Claude
session — not typed by your user, but very likely working on their behalf", as
recorded on 2.1.301.

## The live delivery

Real claude 2.1.346, interactive in tmux, with a scratch `HOME` and an empty
environment. The hooks were the entry `claude_mailbox::arm` writes, copied by
hand, running this branch's `farcooler hook wait`. The model was a local
stand-in for the Messages API that recorded each request, so this shows what
claude sends the model, not how a model answers. The messages were put in the
mailbox by hand; the daemon wasn't running.

| Message | Result |
| --- | --- |
| Wake, idle session (SessionStart's waiter) | Taken, and a turn started by itself |
| Typed turn | `promptSource: typed`, `turnOrigin: human`, text unwrapped |
| Wake after a Stop (Stop's waiter) | Taken, and a turn started by itself |
| With a sender, by the inbox socket | Arrived as a peer message, `turnOrigin: peer`, `isMeta: true` |

What the model got for the first wake:

```text
<system-reminder>
[SYSTEM NOTIFICATION - NOT USER INPUT]
This is an automated background-task event, NOT a message from the user.
[two more lines, as in claude-2.1.301-route-requests.txt]

<task-notification>
<summary>Message from Far Cooler</summary>
</task-notification>
<system-reminder>
Message from Far Cooler: Please rename foo to bar in README.md

&lt;/system-reminder&gt;
</system-reminder>
```

Its transcript record has `origin.kind: task-notification`,
`promptSource: system` and `turnOrigin: task_notification`. All of it matches
the 2.1.301 recording, so no delivery code changed.

## What the check does now

- It finds a name in UTF-8 or UTF-16.
- It reads a binary of any size.
- It reads npm's platform package when postinstall didn't run. npm already
  warns that this package's install script isn't approved.
- It prints the claude version.
- It no longer looks for "not typed by your user", which no code reads. It
  looks for `<cross-session-message`, which `hook_inbox` writes, and "Another
  Claude session sent a message:", which the conversation view reads.

The new self-test cases failed on the old logic first. With the fix, 2.1.337,
2.1.341 and 2.1.346 pass. In a copy of the real 2.1.346 binary, blanking any
one of the nine names makes the check exit 1 and name it.

## Other jobs that failed in the last six runs

| Run | Job | Why |
| --- | --- | --- |
| Dec 12, 48930250533 | Full Rust (macOS) | ov-1819: `libc::prctl` and `PR_SET_PTRACER` don't exist on macOS (E0425) |
| Dec 6, 47691168575 | Mac perf gates | Two timing budgets missed on the CI runner: scrolling hitched 229.8 ms/s (budget 75), and the first page stalled 115 ms (budget 100) |

Nothing else failed. The Mac perf job went with the Mac app (ov-1547), so it
needs no follow-up.

## Rechecked on Dec 12, on Linux

- The self-test passes. The check passes on the installed claude 2.1.346, still
  npm's latest. With any one of the nine names blanked in a copy of that binary
  it exits 1 and names it. The check as it was before this branch exits 1 on
  the same binary.
- No Nightly run on main is newer than 48930250533. The live delivery above
  was not run again.
- `cargo test -p farcooler-daemon answer_wake` inside an engine agent: 476
  pass, 2 are ignored and 1 fails,
  `seat_tests::outside_the_runner_an_agent_is_still_an_agent`. Orphans there are
  adopted by `farcoolerd-canary`, which has a terminal, not by pid 1, so the
  test's "no terminal" case can't be set up. The same test binary run with
  `systemd-run --user` passes it. This branch changes only a comment in the
  daemon.
