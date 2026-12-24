# ov-2164: the pod checksums didn't match a Mac's

Native run 51668332826 stopped at "Prebuild and install pods". **No pod had changed. The pins were written with an
older Ruby, which spells the same podspecs differently.**

## The cause

CocoaPods writes each local podspec as JSON and hashes that text. Ruby's `json` library changed how it writes an empty
list or object in version 2.8:

| Ruby | `json` | An empty list | Used by |
|---|---|---|---|
| 3.3.7 | 2.7.2 | `[`, a blank line, `]` | ov-2146, to write the pins |
| 3.4.13 | 2.9.1 | `[]` | GitHub's `xcode-27` image |
| 4.0.10 | 3.1.0 | `[]` | checked here as well |

A dependency with no version is an empty list, so 107 of the 118 checksums differed. The rest have no empty list, or
come from CocoaPods' own server. Paths, `FC_TEST_BUILD`, the CocoaPods version and macOS itself don't matter: CocoaPods
1.17.0 on Linux with Ruby 4.0.10 gives all 107 of the Mac's checksums.

## What changed

- **`Podfile.lock`** has the Mac's 107 checksums. Nothing else in it changed, and `pods.json` didn't change.
- **`scripts/pods.mjs`** pins one spelling, `[]`, and translates for a computer whose Ruby writes the other. CocoaPods
  still refuses a podspec that isn't pinned before it downloads any pod.
- **The Podfile's checksum is now checked in a test build too.** Its Podfile differs from the real app's only in the
  target's name, so `native.yml` finds a stale one before TestFlight does.
- **A mismatch prints the fix.** `native.yml` lists each value that differs, then installs without the pins only to
  print a patch for both files, and fails. TestFlight's job never installs without the pins: it prints the podspec, Podfile
  and archive values it has by then.

## What ran here

Real CocoaPods 1.17.0 on Linux, with stand-ins for macOS's commands:

| Run | Result |
|---|---|
| `pin`, Ruby 3.3.7 | the same `Podfile.lock` and `pods.json` as committed |
| `install`, Ruby 3.4.13, test build | passes |
| `install`, Ruby 4.0.10, real app | passes |
| `install`, Ruby 3.3.7, real app | passes on its second try, under its own checksums |
| `install` with one podspec's and one archive's pin changed, real app | refused, both named |
| The same, test build | refused, then a patch that restores both pins |

`test/pins.test.mjs` holds the same cases with a stand-in for CocoaPods.

## What only a Mac can show

The red run stopped before these, so the next `native.yml` run is their first on a Mac:

- **The four folder hashes in `pods.json`.** macOS's `tar`, `cp` and `find` unpack them there. The archives have nothing
  known to unpack differently: no `._` files, no names that differ only in case, and the `Headers` folders the podspecs
  choose among are identical.
- **The real app's Podfile checksum**, `806de07d…`. The red run was a test build and didn't compare it.
- **CocoaPods' post-install steps** with the real Xcode.

If one is wrong, the log of that run has the patch.
