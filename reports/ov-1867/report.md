# A daemon change's landing check: 14-15 minutes before, 3 to 9 in replays (ov-1867)

**Acceptance 3 is still open.** It asks for the wall time of three real daemon landing checks after this
lands, which can't exist yet. These are replays of three real landings through the new gate. "After it
lands" says how to read the real ones.

| Replayed change | Engine's check, Dec 14 | New gate, 4 test threads | Test run | Tests |
| --- | ---: | ---: | ---: | ---: |
| ov-1863 (2 test files) | 876 s | 195 s | 25 s | 121 |
| ov-1858 (30 daemon files) | 883 s | 384 s | 166 s | 812 |
| ov-1860 (30 daemon files and `.config/nextest.toml`) | 928 s | 554 s | 267 s | 545 |
| ov-1858, no dependencies kept | 883 s | 584 s | 161 s | 812 |

- **Only ov-1863's replay measured under 5 minutes.** Local runs on carson are held to 4 test threads; the
  gate itself uses 16. **Estimate, not measured:** at 16, ov-1858 comes to about 275 s, if the pool keeps as
  busy as on Dec 14 (14 of 16) and tests slow by a fifth. Another builder was compiling during that replay.
  An earlier one on a quieter machine took 334 s.
- **A daemon change that also edits the gate's inputs stays over 5 minutes.** ov-1860 changed
  `.config/nextest.toml`, so the gate's own self-tests ran, one after another, for 490 s. More test threads
  won't help that. At least 26 of the 114 daemon tickets in the two weeks to Dec 14 changed such a file. An
  earlier replay of ov-1860 took 424 s; those self-tests didn't run in it.
- **The first check after landing** has no dependencies kept: expect up to 10 minutes.

## Fixed after review: the dependency store never worked on this runner

The store was in `~/.cache`, on `/dev/sda2`. Landing trees are on the nvme mount. Crates move by rename,
which fails between mounts, so nothing was ever kept and every check would have started cold. The earlier
replays missed it because they didn't use the engine's layout.

- The store is now `<runner>/workflow/landing-deps`, beside the `tree-wf1-*` landing trees. It can't end up on
  another mount, wherever the runner's data is. The engine's cleanup only looks at `tree-wf1-*` names there.
- The gate tries a rename before it strips anything. If that fails it says why and leaves the target whole.
  I ran that with a store in `~/.cache`, the failing case from the review: nothing was lost.
- What was taken and kept is now a row in the gate's summary table, so a store that stops working shows.
- A `--landing` run in a person's own checkout no longer strips that checkout's `target/`.

`reports/ov-1867/replay.sh` made the table above. Each replay is a fresh `tree-wf1-*` checkout under one
stand-in workflow folder, with the store at its default place. Each warm one took 4 target folders from the
check before it and kept 1.8 GB for the next. One run is left out: a real landing check started during it, the
engine paused this step for 14 minutes, and five tests timed out or failed, then passed alone.
`replays.txt` has it.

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
  At 56 to 91 s, in a lane that ends with or before the tests, the check costs no wall time.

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
landing, with the environment cleared. That took the kept crates out of the store, then in `~/.cache`, and
the next landing check would have started cold. Now `run_jobs` touches the folder only when asked, and
only `gate()` asks.

I ran the gate's tests with a planted folder in a stand-in home and `CARGO_TARGET_DIR` unset. The old code
moved the planted crate out. With the fix, `landing-policy-test.py`, `landing-gate-test.py`,
`gate-evidence-test.py` and `lane-gate.py --self-test` all left it, and the checkout's `target/`, as they were.

## After it lands

`python3 reports/ov-1867/checks.py 1` lists the engine's recent checks, and
`python3 reports/ov-1867/lanes.py <output folder>` splits one by lane. Skip the first daemon check, which
fills the dependency folder, and read the next three. Each one's summary should have a `compiled
dependencies` row that says `4 target folder(s) from the last landing check`.
