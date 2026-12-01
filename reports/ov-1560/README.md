# Dependency seed verification (ov-1560)

On Nov 30, 2026, GitHub's main was `da82562535f9dee9466612f72792fc4626c4829a`. The Canary engine's seed ledger had `"current": null`. Its log for that commit shows both Cargo commands completed before the script hit `TypeError: stat() got an unexpected keyword argument 'follow_symlinks'` while sizing the output.

The new self-test failed with the same exception under this Mac's `/usr/bin/python3` 3.9.6 before the fix. It passed after switching to `Path.lstat()`. The test includes a dangling symlink and a hard link so allocation counts the link itself and counts each hard-linked file once. The macOS native Rust archive job runs the self-test with the system interpreter.

The engine now shows the last seed failure in `farcooler plan` and in `plan --json` as `dependency_seed_warning`. The ledger carries the reason across daemon restarts and clears it after a successful seed. With an empty ledger, the Plan also explains a disk hold. The existing adapter still runs `/usr/bin/python3 scripts/dependency-seed.py`.

## Seed and disk admission

The cold seed ran under the system Python on this arm64 Mac with Rust 1.98.1. It used a clean archive of main, with only the patched seed script copied in, and started with 99.2 GiB free. The script disabled incremental compilation and stripped workspace output between the full-workspace test and binary builds. Both Cargo commands completed in a total of 474.76 seconds including sizing and stripping. The larger pre-strip target was **9.89 GiB** and the finished seed was **1.79 GiB**.

The previous 91 GiB threshold budgeted 20 GiB for the seed. The measured target supports **85 GiB** of free space at admission. That includes 14 GiB for the seed (4.1 GiB above the measurement), 61 GiB for a landing check, and a 10 GiB margin. The normal builder threshold stays at 71 GiB.

I moved the finished seed from workflow scratch to the Canary engine's protected seed directory after rechecking GitHub main. I atomically set the live `dependency-seed/ledger.json` to `{"current":"da82562535f9dee9466612f72792fc4626c4829a","retired":[]}`. This bootstrap used the patched script before the branch landed.

## Builder timing

Both runs used the same main source and command, with a fresh target for the cold build and an APFS clone of the finished seed for the seeded build.

```sh
cargo test -p farcooler-daemon -p farcooler-store -p farcooler-workflow --lib --no-run --locked
```

| Measurement | Cold | Seeded |
| --- | ---: | ---: |
| Wall time | 163.80 s | 60.60 s |
| User CPU time | 758.31 s | 142.31 s |
| Cargo compile entries | 414 | 19 |

The seeded run took **63% less wall time**. Both runs rebuilt 18 workspace crates. The seeded run also rebuilt the vendored WebRTC crate and reused the other 395 compile entries. The first part of the cold run overlapped a separate CLI test build on this Mac. The CPU times and compile counts show the amount of compilation avoided independently of that overlap.

Cargo timing excludes scratch setup. A separate APFS clone of the installed seed into this ticket's scratch took 0.13 seconds, including Python startup.

## Refresh after main advanced

GitHub main advanced to `8a5de371de18275a75534582ac6255a74e67c525`. The installed adapter ran the older script from that commit and hit the same Python exception. A clean archive of the new main with the patched script and an APFS clone of the previous dependency cache completed both Cargo commands in **320.77 seconds**. It started with **79.0 GiB** free. Its largest pre-strip target measured **10.62 GiB**, and the finished seed measured **1.79 GiB**. The 14 GiB seed budget leaves 3.38 GiB above that peak.

After the engine finished cleaning up its failed attempt, I rechecked GitHub main and installed the completed seed. The live ledger now names `8a5de371de18275a75534582ac6255a74e67c525` and records the previous seed for engine cleanup.

## Verification

The system Python self-test passed. The affected Rust suites passed 6 dependency-seed tests, 14 builder-resource tests, 13 Plan JSON tests, and 176 CLI Plan tests. The landing-policy suite passed all 26 tests, and `actionlint` accepted the CI change.

The first landing gate timed out waiting for the host-key refusal message in the delayed Chromium walk. The fixture used to reload as soon as IndexedDB reported that the put request succeeded. An explicit transaction-abort probe showed that the old helper could report success while the edit was rolled back. The helper now waits for the transaction to commit, and the probe verified both abort reporting and persistence across an immediate reload. The full walk with the gate's 100 ms tunnel delay then passed, including host-key refusal without a passkey touch and 20.4 ms p95 keystroke echo after subtracting the configured round-trip delay.
