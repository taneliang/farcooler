# ov-1953: fix tickets for the manager to file

Each is one review, in the order to file them. IDs refer to [report.md](report.md). **Owner** marks what only the owner
can do.

## 1. (C-1) The repository-level secret copies are gone, and main is protected: Critical

**Filed as ov-2141**, held until Jan 5. It doesn't cover step 3, the ruleset. The owner can do that from a phone now.

**Owner, on GitHub's website:**
1. For each secret a workflow still reads, set it in the environment ov-1942's report lists, then delete the
   repository-level copy. Values can't be read back, so make a new one where the old isn't kept.
2. Delete outright the ones no workflow reads: the Android and Play ones, `PREVIEW_SPARKLE_KEY` and `STABLE_SPARKLE_KEY`,
   if they are kept elsewhere.
3. Add a ruleset on `main`: no force-push, no deletion, and changes to `.github/workflows/**` only by the owner.

**Acceptance:** Settings shows no repository-level secret; one Canary, one web deploy and one TestFlight `check` pass
afterwards; the manager records the date on ov-1942.

## 2. (C-1) The owner's GitHub login leaves the runner host: Critical

**Filed as ov-2140**, in progress, which hides the file from agents. Items 1 and 4 below aren't in it.

**Acceptance:**
1. The engine pushes and reads CI with a credential of its own that has no `workflow` scope. A landing that changes a
   workflow waits for the owner.
2. The owner's `repo, workflow` login is off the host (**owner**), or agents run as a user or in a sandbox that can't read it.
3. A test in an agent step's environment shows a direct read of `~/.config/gh/hosts.yml` gets no usable login.
4. `testflight.yml`'s comment says what the environment does and doesn't stop until ticket 1 is done.

## 3. (W-1) Session keys end at Sign Out and when idle: High

**Acceptance:**
1. Sign Out revokes this browser's key on each runner it can reach, and names those it couldn't.
2. The runner refuses a key unused for N hours (**owner** picks N), from the last use it already keeps.
3. `session-key.ts` and `docs/runners.md` say a copy of the browser's files works until the key ends.
4. A test for each of 1 and 2.

## 4. (E-1) Reviews and checks read the bytes that will land: High

**Acceptance:**
1. `GIT_NO_REPLACE_OBJECTS=1` is set in `git_guard` and in every Build, Check, Run and Review step's environment.
2. Before each check, review and approval, the engine refuses a tree with `assume-unchanged` or `skip-worktree` entries.
   The reviewer's git ignores the repository's `textconv`, external diff and `info/attributes`. A fresh checkout the
   engine makes for each review would do both.
3. Tests run both scripts in `evidence/reviewer-view/` against the real engine code: each is refused, or the reviewer sees
   the real bytes.
4. A test shows a replace ref can't make `pass_carry` keep an approval, and the report says what the approval card shows.

## 5. (E-2) Checks run without the owner's GitHub login: Medium

**ov-2140's first item covers this.** File it only if that lands without the Check and Run steps.

**Acceptance:** `scope_step` applies to Check and Run as well as Build and Review; ov-1943's test covers all four; the
quick checks and the landing check still pass. ov-2087's draft is published after this.

## 6. (U-1) The export can't reach the update key: Medium, before Jan 6

**Acceptance:**
1. The export runs where it can't write the checkout, read the owner's home, or see the owner's processes and terminal: a
   container or another user. Or it runs on another machine, and the signing machine runs no package code.
2. When it ends, nothing it started is alive, `setsid` included. `reports/ov-1953/evidence/sign-proof/` becomes the test
   and reports false for all three.
3. The README and the comment on `runExport` match.

**Owner:** wait for this before making the key.

## 7. (U-2) The app's native code is pinned: Medium

**Acceptance:**
1. A committed `Podfile.lock`, or a list of every pod's version and checksum, is compared after `pod install` in
   `testflight.yml`'s `archive` job, which fails on a difference.
2. The hash of React Native's and Expo's prebuilt archives comes from this repository, not from the server that has the file.
3. Gradle dependency verification is on for release builds.
4. A test changes one pinned value and the check fails.

## 8. (J-1) `farcooler join` names the account and warns the old one: Medium

**Acceptance:**
1. The prompt shows the account (verified email, else ID), and the relay's host when it isn't this build's own.
2. Replacing a pairing with another relay or account takes a separate yes.
3. The new-device notice goes to the pairing held before the join too.
4. Tests: a paired runner with a foreign relay, and an unpaired runner with someone else's code.

## 9. (S-1a) A sign-in signature enrolls only the key it names: Medium

**Acceptance:**
1. The assertion that enrolls a session key commits to that key's fingerprint. If one prompt can't do both, ask twice.
2. A test shows a login proof presented with another key is refused.

## 10. (M-1a) Release binaries are built without a shared compiled cache: Medium

**Acceptance:**
1. `linux-binaries.yml` and `canary-mac.yml`'s `build` job restore no compiled code. A download cache Cargo checks
   against the lockfile is fine.
2. `ci-secrets-lint.py` also refuses a cache in any job whose artifact a key-holding job signs or publishes.
3. The report gives the added build time.

## 11. (P-1, R-1) A push token doesn't prove who owns a phone: Low

**Acceptance:**
1. Sign-out deletes a `devices` or `app_push` row only for the account its refresh token proves, or with an install secret.
2. Taking another account's row needs that secret; otherwise 409.
3. Handing a phone to another account still works, after an offline sign-out too.
4. The app registers again on returning to the front once the last time is over a day old.

## 12. (P-2) A crash report can't speak for the runner: Low

**Acceptance:**
1. `crash.report` is taken only from an enrolled owner device, not from a pane or the local socket.
2. OS, version, build and binary are held to real shapes. The strings in `evidence/crash-proof/` are refused, and the
   existing fixture passes.
3. A repeat doesn't replace an intent someone has edited.

## 13. (P-3) Replacing a device's key tells the owner: Low

**Acceptance:** `client.rekey` sends the new-device notice, or is removed if no supported client uses it. A test lists
every route that writes a key and checks each one tells the owner.

## 14. (A-1) The app's agent links show where they go: Low

**Acceptance:** the web's `hostNote` rule, shared and not copied, is used in the orchestrator's and a ticket's thread.
Tests: another host, the same host, `app.farcooler.com@evil.example`, and a lookalike letter.

## 15. (A-2) The app's sign-in comes back over https: Low

**Acceptance:** the redirect is an https address on the app host, on iOS and Android; tests refuse the old scheme; the
report names the iOS versions that lose sign-in. **Owner:** change the redirect at WorkOS, and remove the old one once no
installed app uses it.

## 16. (W-3) A retired host key stays retired: Low

**Acceptance:** a rotation puts the old fingerprint in the signed pin statement and the sealed copy. A test signs out,
signs in, and refuses the old statement.

## 17. (D-1) CI audits every lockfile: Low

**Acceptance:** `dependency-audit` covers `services/native`, `services/updates` and `tools/ci-wrangler`, and fails when a
`package-lock.json` is in no list.

## 18. (E-3) Security routing covers the engine's guards and the signing code: Low

**Acceptance:** every path marked `skip` in `evidence/reviewer-view/routing.txt` goes to `security`, or the report says why
not. The rules for them come before the test-folder skips. A test lists the paths. The list has 31 rules and the cap is
said to be 32, so some must be merged.

## Still to file from ov-1927

Tickets 13 (R-2), 14 (R-3), 15 (R-4) and 18 (F-c) can be filed as written there. From ticket 20, only items 2 (`push.json`)
and 4 (web headers) are left.
