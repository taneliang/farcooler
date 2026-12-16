# ov-1726: web checks as parallel families

## Result
- `lane-gate --landing --only web,relay` on carson, main (05c5496b8) merged: web part **231 s**
  (bar 420 s), all steps passed, relay passed (`npm test` 32 s). One sample, warm cache.
- Load: the families are admitted one by one under `machine_limits.load_limit()`, and their
  builds share one job pool (MAKEFLAGS FIFO) and run niced; load stayed within the limit.
- The same steps run as before. `landing-policy-test.py` checks every step of the serial plan is
  in exactly one family, in order; steps the landing gate skips on main (browser walks, ov-1856)
  show as skipped rows, not dropped ones.
- Earlier, before main's ov-1856 moved the walks to CI: cold 664 s, warm 367 s.

## What it does
- The web plan runs as CI's families side by side (`landing_policy.run_web`), two split again
  (web-engine, web-sleep), under the same heavy lock, one `npm ci`, one build pool.
- Third-party build output of the wasm check/module, the fake daemon and the walks' binaries is
  cached in `~/.cache/farcooler-gate` while the gate holds the cache's own flock (`.lock` there, taken
  without waiting; if a gate or a paused builder has it, this gate builds in its own targets instead,
  as the heavy lock is no proof of sole use) (`FARCOOLER_GATE_CACHE=off` turns it off). Local crates are pruned so a checkout is always compiled from its own source.
- Main's own web changes stay: the wasm check as `web-wasm`, web builds sharing the archive's
  target (ov-1744) and the walks' build thread. Steps built in the archive's target are marked
  `shares_target` and skip the family cache; `web-wasm` uses the cached wasm target.

## After the merge with main
- Main's ov-1773 records the keystroke echo instead of failing on it, so this branch's echo
  rerun (web-echo, FC_ECHO_*, the 250 ms landing bound) is removed; csp-check is main's.
- `scripts/landing-policy-test.py`: 77 of 78 pass. The one failure,
  `test_the_default_store_is_beside_the_engines_landing_tree`, fails because this worktree's
  folder name matches the landing-tree pattern; it is not about this change.
- `scripts/lane-gate.py --self-test`: ok.
- A cold cache has not been measured since the merge; the cache lives in `~/.cache/farcooler-gate`.
