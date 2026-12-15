# A daemon change's landing check, from 13-20 minutes to under 5 (ov-1867)

**Acceptance 3 is still open.** It asks for the wall time of three real daemon landing checks after this
lands. This work can't produce those before it lands. What's here instead is replays of three real
landings through the new gate. "After it lands" says how to read the real ones.

| Replayed change | Engine's check, Dec 14 | New gate, 4 test threads | Tests run |
| --- | ---: | ---: | ---: |
| ov-1863 (2 test files) | 876 s | 193 s | 121 |
| ov-1858 (30 daemon files) | 883 s | 334 s | 812 |
| ov-1860 (30 daemon files, mostly engine tests) | 928 s | 424 s | 545 |
| ov-1858, no dependencies kept | 883 s | 557 s | 812 |

Local runs on carson are held to 4 test threads. The gate itself uses 16. At 4 threads the test run was
25, 158 and 249 s of those times. **Estimate, not measured:** at 16 threads they come to about 180, 230
and 260 s, if the pool keeps as busy as it did on Dec 14 (14 of 16) and tests slow by a fifth.

The first check after landing has no dependencies kept, so expect 7 to 9 minutes for that one.

## Where the time went

ov-1858's check on Dec 14, 883 s. The other daemon checks that day had the same shape.

| Rust lane | Seconds |
| --- | ---: |
| Leak-check self-tests, before anything else starts | 40 |
| `cargo build --workspace --bins`, from nothing (418 crates) | 254 |
| Build the daemon's 78 test binaries | 162 |
| Run 4,405 tests on 16 threads | 383 |
| Other first checks, doctests, reruns and the rest | 44 |

So it was 416 s of compiling and 383 s of testing, one after the other. The other lanes ran beside it and
would have been over 5 minutes too: web 653 s, Clippy and Apple 488 s, gate self-tests 479 s.

- **Tests picked.** The selector works by crate. Any file under `crates/daemon` picks the whole daemon:
  4,400 tests, whether the change is one line or thirty files. `workflow_runtime` is 42% of the test time
  and `watch` is 16%.
- **Compiling from nothing.** The engine gives each landing a fresh checkout. Builders start from a
  dependency seed, but landing checks don't get one, and its debug level differs from the gate's, so it
  wouldn't fit. About 400 third-party crates were compiled again in each target folder.
- **Why apple-check ran.** ov-1862's rule did what it says. It reads the whole text of each changed file,
  and 15 of ov-1858's match it, `service.rs` and `effect_runner.rs` among them.
- **Why the engine fixture ran.** The web job runs for any Rust change. One of its steps has a daemon unit
  test write the Engine view's page, so it built the daemon's unit tests again (269 s).
- **Why the gate self-tests ran.** Two of them copy the daemon's `lib.rs` and `rpc.rs` into fixtures, so
  those files are listed as inputs. ov-1858 changed both.

## What changed

All of it applies only under `--landing`. `ci.yml` and CI's skip list are untouched.

1. **Daemon tests by module** (`scripts/landing_area.py`). docs/landing-check.md has the rule.
2. **Third-party crates carry over** between landing checks. Build: 254 s to 56 s. Clippy: 263 s to 67 s.
   Apple check: 179 s to 56 s. Workspace crates are always compiled.
3. **The web job is skipped** when nothing it builds or reads changed.
4. **The gate's own self-tests are skipped** when their scripts didn't change.

Two of the ticket's suggestions I measured and left out:

- **Clippy on affected crates only.** With dependencies compiled, the daemon alone takes 64 s and the
  workspace 68 s.
- **A narrower apple-check.** I tried judging changed lines instead of whole files. Neither commit that
  broke macOS (ov-1819, ov-1829) has a changed line that names a platform, so it would have missed both.
  At 56 s in a lane that ends at 180 s, the check no longer costs wall time.

## What this can miss

A daemon change that breaks a test outside its own modules now passes the local check. CI runs all 4,400
on the landing's candidate, so with `ci: true` main doesn't move; the cost is finding out later. The gap is
widest for `workflow_runtime.rs`, `watch.rs`, `service.rs` and `rpc.rs`, which much of the daemon uses.
`rust-selection.json` lists what each check left out, under `narrowed`.

I also replayed ov-1863 with a failing test planted in a changed module. The gate failed on it, reran it
three times, and named it "caused by change". That failing run took 517 s, because the gate builds the
base commit from nothing to judge a failing test. This work doesn't change that.

## Fixed in review: the gate's own tests emptied the dependency folder

`test_build_admission_waits_for_load_and_takes_the_heavy_lock` calls `run_jobs` on the real checkout as a
landing, with the environment cleared. That took the kept crates out of `~/.cache/farcooler-landing-deps`,
and the next landing check would have started cold. Now `run_jobs` touches the folder only when asked, and
only `gate()` asks.

I ran the gate's tests with a planted folder in a stand-in home and `CARGO_TARGET_DIR` unset. The old code
moved the planted crate out. With the fix, `landing-policy-test.py`, `landing-gate-test.py`,
`gate-evidence-test.py` and `lane-gate.py --self-test` all left it, and the checkout's `target/`, as they were.

## After it lands

`python3 reports/ov-1867/checks.py 1` lists the engine's recent checks, and
`python3 reports/ov-1867/lanes.py <output folder>` splits one by lane. Skip the first daemon check, which
fills the dependency folder, and read the next three.
