# ov-1699: runner move over engine-owned tickets: rehearsal

## Input

- carson, CLI built from this branch at e54cf49f3 (`~/Dev/fc-ov-1699`, `cargo build -p farcooler-cli --bin farcooler`).
- `~/.cache/fcm-rehearsal` was copied to `~/.cache/fcm-rehearsal-ov1699` and only the copy was used. The original's
  `farcooler.db` is unchanged (sha256 1ea3f131…ae24 before and after).
- **The snapshot had no fences.** Its `farcooler.db` (v71) held 74 triggers. The live Mac database (v71) holds 137,
  and the 63 missing ones are every `workflow_excludes_*`, `engine_fence_*` and terminal fence. An earlier rehearsal
  workaround had dropped them, so a run over the snapshot as it was couldn't show the fix. The copy got all 63 back,
  taken by name from the live Mac database (read only), for a total of 137, which matches the live runner. That
  includes `workflow_excludes_ticket_lines_update`, the trigger that failed the first rehearsal.
- The v70 `.bak-v70` beside it has every fence but predates the settled runs. Run over it, the move correctly
  refuses: "The engine has runs that are running or queued: …ov-1497 (Running)…".
- The board has 17 engine-owned, not-at-rest tickets with a Mac `ticket_lines.worktree_path`.

## Command

    env FARCOOLER_HOME=$HOME/.cache/fcm-rehearsal-ov1699 ~/Dev/fc-ov-1699/target/debug/farcooler runner move --dry-run \
      --from-root '/Users/e-liang/Library/Application Support/com.farcooler.FarCoolerCanary' \
      --from-home /Users/e-liang --map /Users/e-liang/Dev/overnight=/home/e-liang/Dev/farcooler

Exit 0. No `Check:` line: the earlier "native settings changed: <root>/workflow-claude-hooks-*.json" warning is gone.

## Summary

```
Dry run: nothing was written. Run it again without --dry-run to move.

Prefixes, longest first
  /Users/e-liang/Library/Application Support/com.farcooler.FarCoolerCanary -> /home/e-liang/.cache/fcm-rehearsal-ov1699
  /Users/e-liang/Dev/overnight -> /home/e-liang/Dev/farcooler
  /Users/e-liang -> /home/e-liang

Would rewrite 573 paths
   109 agents.session_cwd
     4 repositories.canonical_git_dir
     1 repository_roots.path
   183 ticket_lines.worktree_path
   276 worktrees.worktree_path

Left 41 paths alone, under no old prefix (relative .claude/worktrees/* lines and paths outside the prefixes)

Would publish 1 workflow again
  Main, workspace 01a0e3c7-3e2c-7ed0-b31c-0cc0d7401571: wf1:a19c2fb9f676 -> wf1:63f9194b6ca0
    /Users/e-liang/Library/Android/sdk -> /home/e-liang/Library/Android/sdk
    /Users/e-liang -> /home/e-liang
    /opt/homebrew/bin:/Users/e-liang/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin -> /opt/homebrew/bin:/home/e-liang/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin
    /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Users/e-liang/.cargo/bin -> /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/home/e-liang/.cargo/bin
    /Users/e-liang/.cargo/bin:/usr/bin:/bin -> /home/e-liang/.cargo/bin:/usr/bin:/bin
    /Users/e-liang/Library/Application Support/com.farcooler.FarCoolerCanary/workflow-codex-hooks-6676013d8597ebc6.json -> /home/e-liang/.cache/fcm-rehearsal-ov1699/workflow-codex-hooks-6676013d8597ebc6.json
    /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/Users/e-liang/.local/bin:/Users/e-liang/.cargo/bin -> /usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin:/home/e-liang/.local/bin:/home/e-liang/.cargo/bin
    /Users/e-liang/Library/Application Support/com.farcooler.FarCoolerCanary/workflow-claude-hooks-71c940a353627bea.json -> /home/e-liang/.cache/fcm-rehearsal-ov1699/workflow-claude-hooks-71c940a353627bea.json
    /Users/e-liang/Dev/overnight -> /home/e-liang/Dev/farcooler

Left 1 run alone
  ov-1656, WaitingReview: waiting on a person: the engine moves it onto the new workflow when the runner starts

Worktrees
  272 Missing: none of the old runner's worktrees are on carson (expected; the real move copies or re-creates them).
```
