# ov-1817: dependency seeds under Cargo's per-package build layout

## Cold against seeded, on carson

One run each of `cargo test --workspace --no-run --locked` with Cargo 1.100.1, each in a fresh checkout of the
branch with a new target folder. The seed was built by `scripts/dependency-seed.py`. The seeded target was
`cp -a --reflink=always` of it, which keeps file times as the engine's clone now does.

| Run | Time | Third-party artifacts compiled | Reused | Load average, start to end (12 cores) |
|---|---|---|---|---|
| Cold | 380 s | 473 | 0 | 15.7 to 19.2 |
| Seeded | 187 s | 4 | 469 | 19.2 to 23.3 |

Other work was running on carson, more of it during the seeded run, so the times are rough.
The four compiled from the seed are `webrtc` and `rtc-sctp`, which are patched in from `crates/rtc/vendor/`,
and `rtc` and `rtc-datachannel`, which depend on them. Cargo judges a path crate by file times, and the new
checkout's vendored files are newer than the seed.

The seed itself took 421 s: 698 third-party units kept, no workspace file left, 2.3 GB (23.4 GB before stripping).

## Other readers of `target/debug/.fingerprint`

- `build_cleanup/generated.rs`: broke. It took `.fingerprint` as proof of a Cargo profile, so an incremental
  session with no unit left to date it was never reclaimed. Fixed.
- `build_cleanup/generated/cargo.rs`: already reads both layouts.

## Follow-up, not done here

The two vendored crates stay in a seed, as they did before. A registry crate is fresh by version, but these are
fresh by file time, so a builder whose checkout predates the seed and whose vendored source differs from the
seed's commit could reuse the seed's build of them. Stripping every path crate would close this, and would cost
each build those two crates and their dependents.
