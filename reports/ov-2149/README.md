# ov-2149: release builds restore no cache

Finding M-1a of `reports/ov-1953/report.md`. **Canary's Linux builds take about 3 minutes longer, and its Mac build
under a minute.** No run with this change has happened on GitHub yet; the times below are from past runs.

| Acceptance item | State |
|---|---|
| `linux-binaries.yml` and `canary-mac.yml`'s `build` restore no compiled code | Done. They restore nothing at all |
| `ci-secrets-lint.py` refuses a cache in a job whose artifact a key-holding job signs or publishes | Done. On the workflows as they were, it names five jobs |
| Added build time | Below |
| Security review | The engine's, after this commit |

## No download cache either

The ticket allows a download cache that Cargo checks against the lockfile. Cargo doesn't check one:

- **Cargo compiles a tampered `.crate` it finds in its cache, even with `--locked`.** It checks the hash only when it downloads.
- **Restoring any cache can write any file.** `actions/cache` unpacks with `tar -P`, which allows paths outside the
  cached folder. So a cache whose contents are checked, as npm's are, is still a way in.

`cargo-cache-proof.sh` shows both on this machine, with the output in `cargo-cache-proof.txt`. Nobody has poisoned a real GitHub cache.

So the lint refuses every cache in these jobs, and three more lost theirs, all of npm's downloads:
`testflight.yml`'s `archive`, `web.yml`'s `build` and `site.yml`'s `build`.

## Added build time

From the public job times of Canary runs. The "Build" step, median:

| Build | Cache restored | No cache found | Added |
|---|---|---|---|
| Linux x86_64 | 7.4 min (3 runs, Dec 1) | 10.1 min (2 runs, Dec 1) | about 2.6 min |
| Linux aarch64 | 8.9 min (2 runs, Dec 1) | 11.4 min (3 runs, Dec 1) | about 2.5 min |
| Mac | 11.0 min (15 runs, Dec 19-24) | 11.7 min (6 runs, Dec 19-24) | about 0.7 min |

- These are small samples on machines that vary: with the cache, one Linux build took 5.8 minutes and another 9.3. Expect 2 to 4 minutes on Linux.
- Restoring the cache took 7 to 15 seconds, and saving one up to 48. Both are gone, so a job grows by less than its build does.
- None of the 28 runs I read from Dec 19-24 has a Linux build without a cache, so its numbers are from Dec 1, the day Rust was pinned.
- The slowest Linux job without a cache took 16 minutes of its 20. The limit is now 30. The Mac's stays at 45.
- npm: a few seconds a run. `npm ci` for the web takes 12 to 16 s without a cache and 6 to 10 s with one. TestFlight's took 10 and 11 s
  before it had a cache. `npm-retry.sh` still retries its dropped connections.

## What the lint follows

- It starts from jobs that read a secret, name a secrets environment, or have a token that can write a release or a package.
  `release.yml`'s `publish` has only such a token.
- It goes back through each artifact they download, through jobs in between, called workflows, and other runs when the download names one.
- A name or a download action it can't read counts as a match for everything.
- It can't see an artifact fetched inside a script, or a value passed as a job output.

## For the owner

Nothing to do: no secret, account or deploy changes.

## Found on the way, not changed

1. **`linux-binaries.yml` sets no `permissions:`**, so under `release.yml` and `promote.yml` its build, which runs third-party
   build scripts, gets their token that can write to the repository. `permissions: contents: read` in that file would fix it.
2. **`release.yml`'s `publish` downloads every artifact in the run.** In a promotion, `relay.yml` runs beside it, so
   its `node_modules` archive could end up on the release. `pattern: linux-*`, as `canary.yml` has, would fix it.
