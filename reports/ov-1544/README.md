# ov-1544 · Standalone runner publishes from Canary

**Status: fixed on the branch. The first acceptance line is still open.** It
needs a Canary run on main, which can only happen after this lands. There is no
run to link yet, and `canary/runner/arm64/latest` returned 404 on 29 November.

## What was wrong

- **P1:** `package-mac-runner.sh` passed `--test-requirement` text with no
  leading `=`, so `codesign` read it as a file path. Both failed jobs
  ([46191376543](https://github.com/taneliang/farcooler/actions/runs/46191376543),
  [46195458636](https://github.com/taneliang/farcooler/actions/runs/46195458636))
  show that error. Notarization comes before this step and had passed.
- **Why CI stayed green:** `mac-runner-package-test.py` never ran the packaging
  script, and only Canary ran the test.
- **P2:** the script and test read `apps/macos/sparkle-public-keys.txt`.
- **P5:** Linux archives were only workflow artifacts.

## What changed

- The requirement has its `=`.
- The test runs the real packaging script. With the shipped requirement,
  `codesign` must read it and refuse an ad-hoc binary. The rest of the script
  then runs with a requirement the fixture meets, and its feed is installed.
- CI runs the test in **Rust native test archive (macOS)**.
- The canary public key is in `scripts/mac-runner-public-keys.txt`. The signer
  still refuses a private key that doesn't match it.
- One signed manifest at `canary/runner/arm64/latest` has a line each for
  `arm64`, `x86_64-linux` and `aarch64-linux`. Each archive is under
  `canary/runner/<platform>/`. `latest` is uploaded last.
- In `canary.yml`, Linux also builds for runner-only commits. **The Mac runner
  now needs a successful Linux build**, so a Linux failure holds back both.
- `canary-shipped.py` counts a published runner as a ship, so the wire baseline
  records it even when no app ships.
- [runners.md](../../docs/runners.md#download-the-canary-linux-runners) has the
  download, verification and `runner install --from` commands.

## The test failing on the old text

New script and test, with the old requirement text:

```text
AssertionError: CompletedProcess(args=['/bin/bash', '<tmp>/tree/scripts/package-mac-runner.sh', ...], returncode=1, stdout='', stderr='anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists: No such file or directory\ninvalid requirement specification\n')
```

With the `=`, it passes.

## Checked on this Mac

- The unmodified packaging script, on the three Developer ID binaries from the
  installed Canary app and both Linux archives from run 46191376543, signed
  with the **public test key**. It passed. Nothing was installed or published.
- The runners.md commands, on that feed through a `file://` URL: both Linux
  archives verified and unpacked. A tampered one stopped before unpacking.
- `proto-lint.py`, `canary-shipped.py`, `canary-plan.py` and `ci-changes.py`
  self-tests, `landing-policy-test.py` and the `lane-gate.py` self-test (both
  without the engine's `FARCOOLER_*` variables), `macos-rust-tests.py`,
  `copy-lint.py` and `file-size-budget.py`.
- `actionlint` on both workflows reports only `queue: max`, which was there
  before.

Not checked: the workflow itself, signing with the real key, the R2 upload, and
`runner install --from` against a Linux host.

## Landing gate: expired quarantine entries

The first landing gate failed in `quarantine-test.py`. Both lines in
`.config/quarantine.txt` expired on 29 November. This ticket didn't cause it,
and `origin/main` had the same two lines.

Following the orchestrator's ruling, both dates are now 2026-12-06, with the
same tickets. Other lanes make the identical edit. ov-1539 owns the test fixes.

**When landing:** squash this branch. `42cc5dd2b` removed both lines before the
ruling arrived, and `2727a3384` restored them with the new dates. Replayed one
commit at a time onto a main that already has those dates, `42cc5dd2b` would
conflict. The branch's net change to the file is only the two dates.

The landing gate passed on `2727a3384`. One test was flaky:
`people::roles_tests::a_rep_never_edits_the_charter` failed once, then passed on
its rerun. This branch changes no Rust code.

For ov-1539: before the ruling, each listed test passed 200 of 200 runs on this
Mac, eight at a time. The hook test passed another 200 under the gate's git
environment. One-minute load at the end of each batch was between 6 and 15.
That doesn't rule out a rarer flake at higher load.

## After landing

When the Canary run's **Standalone Mac runner** job is green, link it here.
Then, from a checkout:

1. `curl -s -o /dev/null -w '%{http_code}\n' https://updates.farcooler.com/canary/runner/arm64/latest`
   should print `200`.
2. Run the [download commands](../../docs/runners.md#download-the-canary-linux-runners)
   with `slug=arm64`. They check the signature and the archive's checksum
   without installing. The Mac archive unpacks straight into `farcooler-arm64/`.
3. In that folder, run `codesign --verify --strict` on `farcooler-canary`,
   `farcoolerd-canary` and `farcooler-lfs-filter`.
4. Repeat step 2 with each Linux `slug`.
