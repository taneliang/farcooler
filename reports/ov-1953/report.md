# ov-1953: weekly security review, Dec 24

**The Critical from last week, C-1, is still open.** I told the manager as soon as I had checked, and they confirmed it
on GitHub the same day and filed ov-2140 and ov-2141. Last week's other findings are mostly fixed well; what remains is ranked below, with this week's new findings.

Reviewed at `e4a986f49`, against [last week's report](../ov-1927/report.md) (main at 51f3083fb) and its
[threat model](../ov-1927/threat-model.md) (T1–T6, A1–A10). [tickets.md](tickets.md) has a one-review ticket for each fix.
The area studied in depth is update signing and the update server (ov-2007, ov-2047, ov-2106).

"Proved" means a local run, with output in [evidence/](evidence/). "Read" means code reading only. Nothing touched the
live relay, app, runner or GitHub. The npm audits asked the public registry about our lockfiles.

## Ranked findings

| ID | Severity | Attacker | Finding | Basis |
|---|---|---|---|---|
| C-1 | **Critical**, open | T5, T4 | Release secrets have repository-level copies any branch push can read, and agents can still read the owner's GitHub login | The manager's GitHub check + a local check |
| W-1 | High, partly fixed | T2 | A copied browser profile is still a shell for up to 7 days, and Sign Out doesn't end it | Proved last week; fix read |
| E-1 | High, **new** | T5 | A builder can show the reviewer one change and land another | Git steps proved; engine not run |
| E-2 | Medium | T5, T4 | The quick checks and the landing check run the candidate's own scripts with the owner's GitHub login in reach | Read |
| U-1 | Medium, **before Jan 6** | T4 | Signing an app update runs hundreds of packages' code as the user who then types the key's passphrase | Proved in part |
| U-2 | Medium | T4 | The iPhone app ships native code that no lockfile pins | Read |
| J-1 | Medium | Remote, by persuasion | `farcooler join` doesn't name the account, and can send the "new key" notice to the attacker | Read |
| S-1a | Medium | T3 | A sign-in signature can enroll a key the page chose | Read; the code says so |
| M-1a | Medium | T4 | Release builds restore compiled code from a cache that other jobs on main can write | Read; the cache step is inferred |
| P-1 | Low | Holder of a push token | A push token alone silences the iPhone's "key added" notices (R-1, now wider) | Proved |
| P-2 | Low | T5 | A crash report lets an agent write on the board as the runner | Validators proved; path read |
| P-3 | Low | T2 | Replacing a device's key tells nobody | Read |
| A-1 | Low | T5 | In the app, an agent's link can show one host and open another (W-4 again) | Parser proved; screen read |
| A-2 | Low | Another phone app | It can start a sign-in as Far Cooler and collect the relay session | Read; one step unverified |
| W-3 | Low, partly fixed | T3 | Sign Out erases the floor that stops a host-key rollback | Read |
| E-3 | Low | T5 | The engine's own guards and the app's signing code get no security review | Rules replayed |
| D-1 | Low | T4 | CI audits neither the app's nor the update server's packages | Read + audit run |
| R-2, R-3, R-4, F-c | Low, open | As last week | Unchanged since ov-1927 | Read |

## Last week's findings

| ID | Now | How well |
|---|---|---|
| C-1 | **Open** | See below |
| S-1 | Partly | Adding a device from a browser needs a verified passkey prompt over that request, and every new key is pushed to the owner. S-1a is the gap. The page is still trusted by design |
| H-1 | **Fixed** for forging, on Linux | By reading, a review's commands can't get the verdict key, and the first sealed verdict stands. Codex reviews are refused. The macOS branch is unchecked. E-1 gets a pass without forging one. Build steps are still unconfined, as ov-1947 says |
| H-2 | **Fixed** | Publish jobs install nothing. A job with no secret installs wrangler from a lockfile without scripts and hands it over. `ci-lock-check.py` holds this and passes |
| W-1 | Partly | Keys and their last use are listed and can be revoked. Sign Out and idle time still end nothing |
| M-1 | Mostly | Builds and signing are separate jobs. M-1a remains |
| M-2 | **Fixed** | Every Action is pinned by commit SHA, checked in CI |
| M-3 | Fixed as designed | A preamble needs sshd above it, and scope is capped at the device's line. Not attacked further: one reviewer's attempt was cut short |
| M-4 | **Fixed** | The locked versions are at or past the asked ones. CI runs `cargo deny`; it isn't installed here, so I didn't rerun it |
| F-a | Partly | The key is written only after They Match. The account is still not named: J-1 |
| R-1 | Open, wider | P-1 |
| W-3 | Partly | A rollback is refused while the browser keeps its storage |
| W-4 | Fixed on the web | Missing in the app: A-1 |
| L-1 | **Fixed** | Absolute tool paths, and a signed expiry. A stale manifest can be replayed for up to 60 days |
| L-2 and the batch | 2 of 4 | Open: `push.json` handling, and the web headers |

The native review's N-1 to N-4 and N-6 to N-10 (ov-2026) are fixed in code, and ov-2022 met its seven conditions. No
device run of the page lock is recorded in the repository. N-5, blind signing, is fixed for what the owner is shown;
U-1 is what's left of it.

---

### C-1 (Critical): release secrets are still one agent away

**What was done.** Every job that reads a secret names an environment (ov-1942), and `ci-secrets-lint.py` passes. The
owner made the environments, limited to main and `v*` tags. Agents no longer get a GitHub token in their environment
(ov-1943).

**What's left.**
- **The repository-level copies.** The manager looked on Dec 24, names only: all 21 are still there, and `release` and
  `deploy` hold none (ov-2141). I didn't look myself: this agent rightly holds no login. ov-2141 is held until Jan 5,
  because most values are on the owner's Mac. **Until then ov-2140 is the only thing that closes the path.**
- **The login is still in reach.** ov-1943's report says an agent that tries can read `~/.config/gh/hosts.yml`. From this
  session that file is readable by the agent's user. I checked its permissions and didn't read it. The Dec 17 note calls
  the main path closed, which is true only of an agent that doesn't look.
- **`main` has no recorded protection**, and by the owner's choice `release` has no reviewer. So even with the copies
  gone, whoever can push to `main` reaches every secret in `release` and `deploy`.

**Exploit path:** an injected agent unsets `GH_TOKEN` and `GH_CONFIG_DIR`, pushes a branch whose workflow reads the
secrets with no `environment:`, and GitHub runs it. That yields the runner signing key, the Cloudflare token and the App
Store key.

**New since last week:** `testflight.yml` says the environment is what keeps a changed copy on a branch from the
secrets. That isn't true while repository-level copies exist. Its `github.actor` conditions don't stop the owner's login
either.

### W-1 (High): a copied browser profile

Last week's Chrome proof still applies: the key is stored the same way. An infostealer copies the profile, takes the key
and the relay cookie, and signs in until the key expires. `sign-out.ts` clears only local state and never calls
`revokeSessionKey`, whose one caller is `live-runners.ts:38`. The daemon records last use but refuses nothing for being idle.

### E-1 (High): the reviewer can be shown a different change

An honest reviewer passes a harmless change, and the engine lands another. It needs only git, in the builder's own worktree.

**Exploit path:**
1. The injected builder commits the bad change, and makes a second, harmless commit with the same message.
2. `git replace BAD GOOD` makes git show GOOD wherever BAD is asked for. Worktree config turns that on for this ticket's
   tree only, and off everywhere else.
3. The branch points at BAD, with GOOD's files on disk.
4. `verify_candidate` (`coding/adapters.rs:305`) sees HEAD at the candidate and a clean status. Neither read turns
   replacement off, though the routing reads beside it do (`coding_verbs.rs:259`, `:270`).
5. The reviewer's `git diff`, `git log -p` and files all show GOOD.
6. The fold makes a new worktree, where replacement is off, and cherry-picks BAD (`coding_verbs.rs:732`, `:797`).

**Proof** ([script](evidence/reviewer-view/replace.sh), [output](evidence/reviewer-view/output.txt)): the engine's git
commands, copied by hand, in a throwaway repository. The reviewer's diff says `/* tidy */`; the folded file says
`evil()`, and it passes the check before the push. **The engine itself wasn't run.**

A second way needs no replace ref: a `textconv` filter in the repository's config, and `assume-unchanged` on the file.
Status is clean and `git diff` looks harmless, but `git show SHA:path` tells the truth. I didn't fold that one.

**Limits:** the landing check does build and test BAD, so it must pass both. Security routing still sees the real paths,
but the security reviewer it picks is shown GOOD. I didn't check what the owner's approval card shows.

**Related, not proved:** `landing/pass_carry.rs:128-147` decides whether an approval still holds after a rebase, also
with replacement on. The same trick might carry the owner's approval to code they didn't see.

### E-2 (Medium): checks run the candidate's scripts as the owner

`run_coding` removes GitHub access only for Build and Review (`coding/coding_execute.rs:502`). The landing check runs the
candidate's `scripts/landing-gate`, and ov-2087's quick check would run its `scripts/lane-gate.py` before any review,
unsandboxed. **Path:** an injected builder edits the script, and `gh` in it is the owner's. It's Medium, not High, because
a build step can already read the login file (C-1). ov-2087's step starts only when the manager publishes its draft;
**publish it after ov-2140 lands**, whose first item covers checks.

### U-1 (Medium, fix before the owner makes the key on Jan 6): the export can reach the signer

`local/sign.mjs` is much better than what ov-2026 saw: it exports a named commit itself, shows it, and needs an encrypted
key. But the export runs Expo, Metro and Babel **as the same user, on the same machine**, minutes before the passphrase is
typed. The README warns about other programs running as you. This one is started by the signer itself.

**Exploit path:** one build-only package in the lockfile is compromised. During the export it starts a process with
`setsid`, or edits the checkout's `sign.mjs` for next time. Either can get the passphrase, and the key file is at the
README's fixed path. The attacker can then sign updates for every installed build. There is no revocation: old builds
trust the key until they're replaced. A bad bundle alone would be one visible release; this is lasting.

**Proof** ([output](evidence/sign-proof/output.txt); ov-2145 made its scripts the test `services/native/test/sign-proof.test.mjs`): the real `release()` and terminal prompts, a throwaway key, and
a stand-in export.

| Checked, 3 runs | Result |
|---|---|
| A process the export left was alive after the export ended | 3 of 3. `runExport` kills only its process group, though its comment says nothing is left |
| It opened the owner's terminal | 3 of 3 |
| It could write to `sign.mjs` | 3 of 3 |
| It read the whole passphrase from the terminal | **0 of 3**. It competes with the prompt, and got 0, 6 and 6 characters |

So taking the passphrase live is not proved. Editing `sign.mjs` for the next release needs no race, but I didn't act it out.

### U-2 (Medium): the iPhone app's native code isn't all pinned

`testflight.yml` says what ships is built from the lockfiles. For npm that holds: every entry carries a hash. For native
code it doesn't. `ios/` is generated on each build and no `Podfile.lock` is committed. expo-updates' podspec asks for
`ReachabilitySwift` with no version (`EXUpdates.podspec:51`), so CocoaPods may take the newest. React Native's prebuilt
core is checked against a SHA-1 fetched from the same server (`cocoapods/utils.rb:923-941`), which catches damage, not a
swap. The Android build has no dependency hashes either.

**Exploit path:** someone publishes a bad ReachabilitySwift. The next upload compiles it into the app, and our sign job
signs it. It runs with the app's keychain and session keys: a shell on the owner's runners.

### J-1 (Medium): `farcooler join` and the wrong account

The prompt shows a browser name and passkey, both the sender's own choice, and never the account
(`crates/cli/src/join.rs`, `join`), though `offer.account` is at hand. If the owner is talked into running someone's command:
- **On an unpaired runner**, it joins the attacker's account, their browser gets Control, and the "device added" notice
  goes to them. `Pairing.save_in` runs before `let_in`, and `tell_owner` reads the pairing from disk.
- **On a paired runner**, `--relay https://attacker` overwrites the pairing, so notices and the relay link move to the
  attacker and the owner hears nothing.

### S-1a (Medium): the sign-in signature isn't tied to the key

Since ov-1968, a verified passkey sign-in can enroll a session key. That signature covers the SSH login, not the key, as
the comment on `admit_passkey_login` says (`crates/daemon/src/step_up.rs`). **Path:** a malicious deploy of the web client
waits for one ordinary Connect and enrolls its own key for seven days. The owner's push is the remaining check, and it
goes through the relay, which may be the same attacker's.

### M-1a (Medium): the release builds' compiled cache

`canary-mac.yml:71` and `linux-binaries.yml:74` restore `Swatinem/rust-cache` into the build whose output is then signed.
Cargo doesn't check a restored library against its source. GitHub scopes a cache by branch, not by workflow. **Path:** a
compromised development-only npm package runs its install script in a job on `main`, saves a poisoned cache under a
matching key, and the next Canary compiles against it. A dependency that never ships then reaches every runner. The lint
bars caches from jobs that hold a key, not from the job that builds what gets signed. Not proved: I didn't test GitHub's cache.

### Low

- **P-1:** an anonymous `/v1/auth/logout` with a push token deletes that phone's row whoever owns it, and another account
  can move it with `/v1/account/apns/add`. The old account isn't told, and the app doesn't register again until it
  restarts. [Proof](evidence/relay-proof/output.txt), on the real relay code over in-memory SQLite.
- **P-2:** `crash.report` accepts sentences in its OS, version and binary fields, then writes them as the runner on the
  board the orchestrator reads (`crash_reports.rs:146-157`, `crash_signatures.rs:337-338`). Task notes refuse that voice
  to any caller. [Proof of the validators](evidence/crash-proof/output.txt).
- **P-3:** `client.rekey` swaps a device's key and never calls `tell_owner` (`rpc.rs:1024`). `rpc/enroll.rs`'s header says
  every such route does. Ed25519 lines only, and no wider scope.
- **A-1:** `thread-parts.tsx:138-148` draws a link's words and opens its address. The web's host note isn't there.
- **A-2:** the app's sign-in returns to `farcooler-canary://auth`, which any app can claim. PKCE protects a sign-in we
  started, not one another app starts with our public client ID. It gets the account's directory and signaling, not a
  shell. Whether WorkOS would answer without a fresh login is unverified.
- **W-3:** Sign Out's `Clear-Site-Data` removes the floor in localStorage, so the next sign-in accepts an old statement.
- **D-1:** `ci.yml` audits relay, site and web only. Today the app has 3 moderate advisories (minimatch, in build
  tooling) and the update server none ([npm-audit.txt](evidence/npm-audit.txt)).
- **R-2, R-3, R-4, F-c:** as ov-1927 described.

- **E-3:** the security route sends 31 path patterns to a security review and skips the rest. Skipped today:
  `git_guard.rs`, `git_sandbox.rs`, `review_shell.rs`, `agent_github.rs`, `step_up.rs`, `workflow_drafts.rs`,
  `scripts/landing-gate`, both runner installers and their public keys, `services/updates`, and all of the app's signing
  and TestFlight code. gate-0 still reviews them. [Full list](evidence/reviewer-view/routing.txt).

## In depth: the update server and signing

**It holds.** I found no way for someone who controls the server or its bucket to run code in the app.
- The Worker has no key, no write route and no list route. Bucket keys can't climb.
- The app's rules refuse an update that is unsigned, signed by a stranger, changed after signing, or meant for another
  build. `metadata` stays empty, so an unsigned header can't force a downgrade.
- `upload.mjs` checks every file against the signed hash and puts the manifest up last. The access key goes to curl on
  its standard input.
- Signing refuses plaintext keys, keys inside a checkout, future dates and commits without the certificate.
- I ran the update server's tests (10 passed) and the signing, TestFlight and update tests (43 passed).

**Worth knowing for Jan 6:**
- The server's Cloudflare token has its own name, but it asks for Workers Scripts Edit on the account. As I understand
  Cloudflare's permissions, that covers every Worker, the web client included. I didn't check their docs. Treat it as
  equal to the main token: the required reviewer in ov-2106's step B2 matters.
- Each manifest request lists the bucket and isn't cached, so a flood costs R2 operations. Info only.
- Withheld or old updates remain possible; the app warns after 14 days without a successful check.

## Also covered

| Area the manager named | Result |
|---|---|
| TestFlight signing and the App Store key | Sound inside the workflow: built without secrets, signed by a job that installs nothing, entitlements checked. Its outer wall is C-1; its inputs are U-2 |
| Push and sealed notices (ov-2075, 2105, 2130) | The sealing holds. A seal doesn't prove who wrote it, which ov-2075 accepted. P-1, P-3 |
| `/app` and embedded pages (ov-2046) | No way found out of a page or to another page's calls |
| Fault reports (ov-2103) | Messages are never sent. P-2 |
| Attachments (ov-2112) | Names, paths, sizes and scope all held |
| Key renewal (ov-2115) | A session key can't renew itself, and a signature works once |
| npm cache on Mac jobs (ov-2131) | Holds: npm checks each package against the lockfile's hash |
| Quick checks as the owner (ov-2087) | E-2. Not live until its draft is published |

## Not covered

- GitHub's and Cloudflare's live settings, for want of a login. C-1's status rests on the manager's check, and nothing I found says whether `main` is protected now.
- Any real phone, emulator or Simulator, and WorkOS's behaviour.
- `cargo deny`, the Rust test suites and the relay's own tests.
- The workflow engine running end to end, the macOS review sandbox, and what the owner's approval card shows.
- M-3 against a live daemon, and Firefox or Safari key storage.
- Firebase push, which isn't built.
