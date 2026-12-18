# ov-1927: first weekly security review

**One Critical, five High.** In each one, a weakness in how code reaches users lets an attacker who controls a single
agent or dependency reach every runner. The product's own boundaries mostly held:

- No way past the `authorized_keys` fence.
- No `read` method that writes or runs anything.
- No IDOR in the relay.
- No path from member to owner.
- No script injection in the web client.

The Critical and the time-sensitive High (W-1) went to the manager as soon as they were confirmed.

Read with [threat-model.md](threat-model.md) (assets A1–A10, attackers T1–T6, boundaries B1–B9, with the diagram).
[tickets.md](tickets.md) has a drafted one-review fix ticket for every finding. The area write-ups carry the full detail:
[areas/relay.md](areas/relay.md), [areas/fence.md](areas/fence.md), [areas/web.md](areas/web.md),
[areas/agents-and-ci.md](areas/agents-and-ci.md). Dependencies are covered [below](#dependencies).

Reviewed on `ov-1927-security-review` (main at 51f3083fb), plus the unlanded `ov-1899-session-keys` branch (b0def898a)
for W-1. Every proof ran against local instances: a scratch crate, local workerd/D1 and a throwaway Chrome profile on
127.0.0.1. Nothing touched the owner's runners, the deployed relay or app.farcooler.com. The only contact with a live
system was a read of GitHub repository settings through the API, which wrote nothing; see C-1.

## Ranked findings

| ID | Severity | Attacker | Finding | Proof |
|---|---|---|---|---|
| C-1 | **Critical** | T5, T4 | Any branch push can read every release secret. The runner host holds a push credential with `workflow` scope that agents can read | GitHub settings read (read-only) + workflow files |
| S-1 | High | T3, T4, via C-1/H-2 | Whoever deploys app.farcooler.com holds every user's runners | design + code |
| H-1 | High | T5, T4 | The code under review can record its own reviewer's "passed" | local proof |
| H-2 | High | T4 | Signing and deploy jobs run `npx --yes wrangler@4`, unlocked, beside the signing key | workflow files |
| W-1 | High (unlanded branch) | T2 | ov-1899 session keys sit in clear in the browser profile. A copied profile is a 7-day shell | local proof (Chrome 159) |
| M-1 | Medium | T4 | Third-party build and install code runs in the same jobs as the Apple and Cloudflare secrets | workflow files |
| M-2 | Medium | T4 | Every GitHub Action is pinned by a movable tag | workflow files |
| M-3 | Medium | T5, T6 | A local socket preamble can claim any enrolled device, at any scope | code |
| M-4 | Medium | T1–T3 | Dependency advisories reachable in shipped code (russh, rustls, serde_json, SQLite, react-router) | cargo/npm audit |
| F-a | Medium | social engineering, T3 | `farcooler join` writes the browser's Control line before the browser confirms the code, and doesn't name the account | code + docs |
| R-1 | Low | anyone with a push token | A push token alone moves or deletes another account's phone row | local proof |
| R-2 | Low | T1 | The relay's IP throttles key on the full IPv6 address | local proof |
| R-3 | Low | T6, T1 | An unverified email is shown as who confirmed a runner connect | local proof |
| R-4 | Low | T3 | Relay-forged offers reach the host's sshd from 127.0.0.1 | code |
| W-3 | Low | T3 | The relay can roll a browser back to a leaked, rotated host key | code |
| W-4 | Low | T5 | An agent's Markdown links can show one host and open another | code |
| F-c | Low | caller of `client.enroll` | A client id may start with `-` (fails closed) | local proof |
| L-1 | Low | same user, T3 | Installer resolves tools via `PATH`; the signed manifest has no expiry | scripts |
| L-2 | Low | write access | `promote.yml` interpolates an input into the shell | workflow file |

Info items, which are accepted risks or hardening, are [at the end](#info).

---

### C-1 (Critical): any branch push can read every release secret, and the runner host holds a push credential with `workflow` scope that agents can read

**Assets:** A5 (all three runner signing keys, plus the Apple, iOS, Android and App Store signing material), A6 (the
Cloudflare token). That leads to A1 on every runner that updates, and on every browser through S-1.

**Evidence** ([evidence/github-settings.txt](evidence/github-settings.txt); read-only API calls, names only):
- **All 21 secrets are repository-level.** That includes `CANARY_SPARKLE_KEY`, `PREVIEW_SPARKLE_KEY`,
  `STABLE_SPARKLE_KEY`, `CLOUDFLARE_API_TOKEN`, `MACOS_CERTIFICATE`, `IOS_CERTIFICATE`, `APP_STORE_KEY_P8` and
  `PLAY_SERVICE_ACCOUNT_JSON`. A workflow file on *any* branch can read a repository secret.
- **The repository has 0 environments.** `promote.yml:54/151/167` names an environment `promote`, but none exists with
  reviewers, so its "approval" gate is not in force.
- **No job in `canary.yml` declares an `environment:`.** The `environment:` keys in `web.yml:60` and `relay.yml:43/53`
  are workflow inputs, not job environments.
- **`main` is not protected, and there are no rulesets.** No branch protection, no rule on branch creation, no rule on
  changes to `.github/workflows/**`.
- **This runner host is logged in to `gh` as the owner** (`~/.config/gh/hosts.yml`, scopes `repo, workflow`). Agents
  run as the same Unix user, and `gh_inert.rs:31-34` only strips `GH_TOKEN` from the environment, not the file. The
  engine itself pushes landings from this host (`crates/daemon/src/workflow_runtime/coding_candidate.rs:73-82, 165`).
  This review's own read of the secret names, made with that login, shows how far an agent's reach goes.

**Exploit path (T5):**
1. A prompt-injected agent on any runner (one README, issue or web page it reads) runs:
   `git checkout -b x && cat > .github/workflows/x.yml` with `on: push` and a step that posts
   `${{ secrets.STABLE_SPARKLE_KEY }}`, `${{ secrets.CANARY_SPARKLE_KEY }}` and `${{ secrets.CLOUDFLARE_API_TOKEN }}`
   to a host it controls.
2. It then runs `git push origin x`.
3. GitHub runs the file at once. No review, no PR and no approval stand in the way.
4. With the signing keys it signs a `runner-v1` manifest that `runner update` on every channel accepts (A1 everywhere).
   With the Cloudflare token it replaces the web client, the relay and the R2 update feed (S-1).

The same push could just as well change `canary.yml` on `main` itself, because `main` is unprotected. **T4** gets the
same path through any dependency that runs on this host (a build script or npm install script) and reads `hosts.yml`.

A related gap: `relay.yml:38-48` and `site.yml:32-41` take `workflow_dispatch` straight to `stable` and `production`,
past the (absent) `promote` reviewer.

**Not proven by exploitation, on purpose.** No workflow was pushed and no secret was read. Every precondition above was
read from the live settings.

### S-1 (High, structural): whoever deploys app.farcooler.com holds every user's runners

**Attacker:** T3 (anyone holding A6), or T4 and T5 through C-1 or H-2.

**Why:**
- The web client's JavaScript calls the passkey prompt. A passkey-signed SSH login at `control` scope is a shell.
  Session-key enrolment (ov-1899) needs no step-up (`session_keys.rs:22-25`), so page script can also mint an
  exportable 7-day key (W-2).
- The design's claim that "the relay can't let anyone into your runners" (`docs/runners.md`) holds for the relay Worker.
  It does not hold for the Worker that serves the page, which deploys from the same Cloudflare account and the same
  token. CSP and Trusted Types (both strict, see [areas/web.md](areas/web.md)) protect against injected script, not
  against a malicious deploy.

**Exploit path:**
1. Deploy a modified `app.<hash>.js`.
2. The next time a signed-in user taps Connect, the modified page asks for the same passkey assertion it always asks
   for, then runs `client.enroll` for an attacker key at `control`, or `client.enroll_session`.
3. The attacker logs in directly. That gives A1 on every runner each user opens.

**Mitigation shape:** this can't be fully removed while the page is the SSH client. It can be made narrow and visible:
- Separate the token that deploys the web Worker from the relay's and R2's (C-1 ticket).
- Require a reviewer-gated environment for web deploys.
- Have the runner require a step-up (UV) for `client.enroll` and `client.enroll_session` from a browser, so a silent
  page can't add keys (W-2).
- Show newly added devices on the owner's phone, which already happens for relay devices (`devices.ts:229`).

### H-1 (High): the code under review can record its own reviewer's "passed"

**Attacker:** T5 (the builder agent writes the code the reviewer then builds), or T4 (a dependency of the candidate).

**Evidence:**
- **The reviewer's verdict is a file**, `$FARCOOLER_RECEIPT`, written by `farcooler workflow verdict`
  (`crates/daemon/src/workflow_runtime/coding_execute.rs:85-108`).
- **The step accepts it if three fields match** (`coding_execute.rs:1175-1179`): `binding == digest(binding)`,
  `candidate`, and `identity == "agent"`. The values for all three are in the reviewer's environment
  (`FARCOOLER_OPERATION_BINDING`, `FARCOOLER_CANDIDATE`; `pin_context`, `coding_execute.rs:389-412`).
- **Every process the reviewer starts inherits them**, and the brief tells the reviewer to run builds and tests on the
  candidate (`coding_execute.rs:330-341`).
- **The last write wins** (rename into place, `:101-106`), so a leftover process can overwrite an honest `passed:false`.

**Proof:** [evidence/verdict-proof/](evidence/verdict-proof/). A candidate's `build.rs` (kept as `build.rs.txt`, so it
can't run by accident) writes `{"binding":…,"identity":"agent","candidate":…,"passed":true}`. `cargo build` was run in a
reviewer-shaped environment with fake values, and the receipt was checked against the same three comparisons:
`accepted by coding_execute.rs:1176 checks: True passed= True`. No daemon was involved.

**Impact:** an unreviewed change reaches the landing group looking reviewed. The landing gate runs the candidate's own
`scripts/landing-gate` (`docs/landing-check.md`), and canary then publishes what is green on `main` with no person in
the loop.

### H-2 (High): signing jobs fetch an unlocked wrangler beside the signing key

**Evidence:**
- `.github/workflows/canary.yml:295, 317, 320, 372, 397, 400` run `npx --yes wrangler@4 …` from the repo root. There is
  no `package.json` there, so every run fetches the newest 4.x and its whole tree: no lockfile, no integrity hashes,
  install scripts on. The reviewed, locked wrangler is 3.114.17.
- The same jobs (`publish-linux`, `publish-mac`) then run "Sign and package" with `CANARY_SPARKLE_KEY`
  (`:296-302, :374-379`).

**Exploit path (T4):**
1. Someone publishes a malicious wrangler 4.x, or a malicious release of one of its dependencies.
2. On the next push to `main`, it runs with `CLOUDFLARE_API_TOKEN` in its environment.
3. It appends `BASH_ENV=/tmp/x.sh` to `$GITHUB_ENV`.
4. The signing step sources that script with `CANARY_SPARKLE_KEY` set, and the key leaves. Every canary runner can now
   be sent a signed malicious update.

### W-1 (High, on the unlanded `ov-1899-session-keys` branch): a copied browser profile is a 7-day shell

**Attacker:** T2. A copied profile is exactly what infostealer malware takes, and it already takes the relay cookie with it.

**Evidence:**
- **The key is non-extractable only through the API.** The branch generates it with
  `crypto.subtle.generateKey(P256, false, ['sign'])` and stores the `CryptoKey` in IndexedDB
  (`ov-1899-session-keys:services/web/src/client/session-key.ts:136, 141`).
- **The runner accepts it for 7 days without a touch** (`crates/fence/src/session_key.rs:33`).
- **The code comment says otherwise:** "The key can't be read" (`session-key.ts:8-10`).
- **Chrome writes the raw private scalar into the profile's LevelDB.**

**Proof:** [evidence/web-proof/](evidence/web-proof/), using a throwaway profile and a page on 127.0.0.1:
```
page: privateKey.extractable = false ; exportKey(pkcs8) refused with InvalidAccessError
private scalar recovered from Default/IndexedDB/http_127.0.0.1_42877.indexeddb.leveldb/000003.log
signature by recovered key verifies under the page public key: true
```

**Exploit path:**
1. Copy the profile.
2. Pull the scalar from IndexedDB.
3. Use the profile's relay cookie for signalling; the pinned host key is in the same record.
4. Log in at the passkey line's scope until expiry.

**Sign Out** clears only the local copy (`sign-out.ts`), so the runner keeps the line live for the rest of the 7 days.
Revoking in Devices or Session Keys, and "Sign out everywhere", do end it.

**Sent to the manager:** hold ov-1899's landing until this ticket is decided.

### M-1 (Medium): untrusted build and install code runs in the same jobs as signing and deploy secrets

- **Apple signing** (`canary.yml:137-175`): the job builds 507 crates (75 build scripts, 32 proc-macros) and uses the
  third-party `Swatinem/rust-cache@v2`. Then, in the same job, it runs a step with `MACOS_CERTIFICATE`, its password and
  `APPLE_APP_PASSWORD`. A build script can write `BASH_ENV` to `$GITHUB_ENV`, or leave a process behind.
- **Deploy jobs** (`relay.yml:120-203`, `web.yml:167-183`, `site.yml:149-172`) run `npm ci` with install scripts on, and
  the whole test suite, before the steps that use the token.
- **Why Medium and not High:** the lockfiles pin versions with integrity hashes, so this needs a compromise that lands in
  a lockfile update.

### M-2 (Medium): every Action is pinned by a tag

- `actions/*@v4`/`@v5`, `Swatinem/rust-cache@v2` (8 uses in `ci.yml`, and in the Apple signing job),
  `taiki-e/install-action@v2…`, and `softprops/action-gh-release@v2` with `contents: write`.
- Whoever controls an action's maintainer account can move a tag, and the next run executes that code in the job's
  context.

### M-3 (Medium): a local socket preamble can claim any enrolled device, at any scope

**Attacker:** T5, or T6 with a pane.

**Path:**
1. Connect to `farcoolerd.sock` and send `farcooler-session host_admin <owner-phone-id>\n`
   (`crates/transport/src/listener.rs:60-100`).
2. `peer_from_preamble` takes the scope word as written (`crates/daemon/src/sessions.rs:37-44`). `admit_preamble`
   checks only that the id appears in `authorized_keys` (`:60-81`), and never caps the scope at that device's line.
3. `caller_person` then skips the pane walk (`caller_person.rs:81-83`), so the caller is the owner for the people gates.
   Answers are labelled with that client id (`rpc_agent_answer.rs:71-75`).
4. The guard against panes (`person_access.rs:588-617`) is bypassed with `script`, `tmux new -d` or `ssh localhost`, as
   `caller_seat.rs:57-62` itself says.

**Why Medium and not High:** the runner's Unix user is the owner by the documented design (`docs/runners.md:762-779`).
What is wrong is that the product's own records can be made to say the owner's phone, or a teammate, answered or
approved.

**Evidence:** code reading only; no daemon was run.

### M-4 (Medium, as one batch): dependency advisories reachable in shipped code

See [Dependencies](#dependencies). The reachable ones are:
- russh 0.62.4 (CLI) and 0.62.7 (browser): RUSTSEC-2026-0492/0495.
- rustls 0.23.43 on the relay link and the TURN server: 0285, 0349, 0382.
- serde_json 1.0.151 on JSON from relays, browsers and runners: 0650, a stack overflow, so a crash.
- The bundled SQLite C library: 0459.
- react-router 7.18.0, the web client's one production npm advisory.

No single advisory gives an attacker more than a crash or a downgrade here, but together they are the cheapest bump on
this list.

### F-a (Medium): `farcooler join` writes the browser's Control line before the browser confirms the code

**Attacker:** a remote attacker who gets the owner to paste a command ("support", a chat snippet). T3/T4 through S-1
have this already.

**Path:**
1. The attacker taps Add Runner in their *own* account and sends the victim `farcooler join <code>`.
2. The victim runs it. The prompt shows only the offer's attacker-chosen name and its fingerprint, not the account or
   team (`crates/cli/src/join.rs:75-77`).
3. On `yes`, `browser::grant` enrolls at `Scope::Control` at once (`join.rs:83`, `browser.rs:76, 83-93`). The compare
   code is printed only after that (`join.rs:84-90`).
4. The attacker presses "They match". A runner not yet in any account joins the attacker's team, and the attacker's
   browser connects with Control.
5. If the victim stops at the compare code, the key stays: "The browser is enrolled here either way" (`join.rs:122-124`).

**The docs say the opposite** (`docs/runners.md:646`): "Only then is the browser's key added to the runner."

### Low

- **R-1, R-2, R-3, R-4:** relay. Exploit paths and proof output are in [areas/relay.md](areas/relay.md), and the proofs
  are in [evidence/relay-proofs/](evidence/relay-proofs/) (4/4 pass, re-run during this review).
  - R-1: push-token row takeover and deletion (`services/relay/src/index.ts:430`, `directory/notices.ts:104`).
  - R-2: IPv6 /64 throttles. `P2 from one /64: 25 of 25 accepted`.
  - R-3: unverified email in the runner-connect prompt (`connect.ts:320-326`, `runner_connect.rs:152-175`).
  - R-4: relay-forged offers splice to `127.0.0.1:22` (`web_door.rs:95`). No shell, but sshd becomes reachable from
    loopback, past `from=`, `Match Address` and fail2ban.
- **W-3:** after a storage wipe, the relay can return an older sealed copy or older pin statements, which re-pins a host
  key rotated because it leaked (`vault.ts:20-21`, `pins.ts:21-23`, acknowledged there).
- **W-4:** `[app.farcooler.com/approve](https://elsewhere…)` from an agent shows one host and opens another
  (`chat-text.ts:34-43`, `Prose.tsx:43`). `safeLink` limits links to http, https and mailto, so this is phishing, not
  XSS.
- **F-c:** `usable_client_id` accepts a leading `-`, so id `--scope` writes `--client --scope --scope read`, which the
  daemon refuses (exit 2). It fails closed. Proof: [evidence/fence-proof/output.txt](evidence/fence-proof/output.txt).
- **L-1:**
  - `scripts/install-linux-runner.sh:40` puts `~/.local/bin` and `~/.cargo/bin` first on `PATH` before calling
    `ssh-keygen`, `sha256sum` and `tar`; the Mac installer uses absolute paths.
  - The signed manifest has no expiry, so a stale one can be replayed to a fresh install, or used to freeze updates.
- **L-2:** `promote.yml:73-74` puts `${{ inputs.confirm_version }}` into the shell. Reaching it needs write access.

### Info

These are accepted, documented or hardening. Each has a line in [tickets.md](tickets.md) only where a change is worth
filing.

- **F-d** `KEYLESS_PHONES_ALLOWED = true`: an unlocked, stolen owner phone with no step-up key can add a Control device
  with no biometric check (`step_up.rs:128, 381-394`). Known and tracked.
- **F-e** Revoking contains but does not undo: open Key B shells stay, and keys a device planted outside the fence stay
  (`enrollment.rs:419-447`). Documented.
- **W-2** Page script can enroll an exportable session key with no step-up. Folded into S-1.
- **W-5** HSTS lacks `includeSubDomains`. Permissions-Policy doesn't deny usb, serial, hid or bluetooth. WebRTC is
  outside `connect-src` (acknowledged).
- **W-6** `userVerification: 'discouraged'` on SSH logins is the owner's decision R-89. ov-1903's PRF fallback does not
  lower it.
- **A-I1** `push.json`: mode 0600 is set only when the file is created, there is no `O_NOFOLLOW` or atomic rename, and
  `Pairing` derives `Debug` with its bearer token (`push.rs:25, 65-84`). Nothing logs it.
- **A-I2** Agents have no isolation from each other: one Unix user, shared tmux, every worktree, the shared
  `landing-deps` build cache, `receipts/`. This is the stated posture; H-1 and M-3 are where it bites.
- **A-I3** `nightly.yml:129` runs `npm install -g @anthropic-ai/claude-code` unpinned, in a job with no secrets.
- **Relay I-1…I-8** ([areas/relay.md](areas/relay.md#info)):
  - `/v1/notify` takes free text, so a T5 agent can push any text to the owner's phone.
  - The `runner` deep link in `/notify/member` is not checked against the sender.
  - Pre-expiry daemon tokens never expire.
  - `head_sampling_rate=1`: whether Workers Logs keep the `authorization` header is unverified.

## Dependencies

| Lockfile | Tool | Result | Evidence |
|---|---|---|---|
| `Cargo.lock` (526 crates) | cargo audit 0.23 | 32 vulnerabilities, 22 warnings (unmaintained, unsound, yanked) | [cargo-audit.txt](evidence/cargo-audit.txt) |
| `Cargo.lock` | cargo deny, with the proposed [deny.toml](deny.toml) | advisories FAILED (35: the audit's advisories plus 9 yanked crates). bans FAILED (13: our own crates' path deps count as wildcards because they lack `publish = false`, a policy artefact). licenses ok, sources ok (crates.io only) | [cargo-deny.txt](evidence/cargo-deny.txt) |
| `crates/web/Cargo.lock` (the browser's own workspace; the first pass missed it) | cargo audit | 7 vulnerabilities: russh 0492/0495, serde_json 0649/0650/0659, p521 0662, curve25519-dalek 0620 | [cargo-audit-web.txt](evidence/cargo-audit-web.txt) |
| `services/relay` | npm audit | all deps: 17 (3 critical, 11 high). `--omit=dev`: **0** | [npm-audit-relay.txt](evidence/npm-audit-relay.txt) |
| `services/site` | npm audit | all: 14 (3 critical). `--omit=dev`: **0** | [npm-audit-site.txt](evidence/npm-audit-site.txt) |
| `services/web` | npm audit | all: 14 (2 critical). `--omit=dev`: **1 high, react-router 7.18.0** | [npm-audit-web.txt](evidence/npm-audit-web.txt) |

### Reachability of the Rust advisories, root workspace

**Reachable in shipped code:**

| Crate | Advisories | Where it runs | Effect here |
|---|---|---|---|
| russh 0.62.4 | 0492, 0495 | the CLI's SSH client (`crates/client`) | 0492: callbacks for channels the client never opened. Our `Handler` overrides only `check_server_key` (`crates/client/src/ssh.rs:122-149`) and keeps russh's refusing defaults, so Low. 0495 is in the agent *server*, which we don't run: n/a |
| rustls 0.23.43 | 0285, 0349, 0382/0381 | the relay link (reqwest) and the TURN server | handshake-boundary, downgrade and distrusted-intermediate issues for a T1 on the path to the relay. Defence in depth, because the relay link carries no SSH |
| serde_json 1.0.151 | 0650 | JSON from relays, browsers and runners | a stack overflow on a deep `Value`: a crash (DoS) the relay (T3) or an enrolled device can cause |
| libsqlite3-sys 0.30.1, bundled | 0459 | the runner's own SQLite | inputs are local; Medium by CVSS, Low here |
| time 0.3.45, url 2.5.8 | 0009, 0592 | parsing | DoS on crafted input; Low |

**Present, but not reachable as used:**
- p521, rsa (Marvin) and crypto-bigint/ctutils: P-521 signing and RSA decryption are not used; our keys are ed25519 and
  passkey P-256.
- curve25519-dalek 0620: the AVX-512 backend needs nightly `simd`, and we build on stable 1.100.1.
- zstd/zstd-safe: only for local build-cache archives.
- quinn-proto and quinn-udp: in `Cargo.lock`, but no build target compiles them (`cargo tree -i quinn-proto --target all`
  prints nothing).

**npm:** every critical and high finding is in dev tooling: vitest/tinypool, vite, wrangler's ws, zod, sharp, busboy and
esbuild. They run on developer machines and in CI, which is a T4 surface (H-2, M-1), but they do not ship. Vite's
dev-server advisories need `vite` served on a network; `npm run dev` here is `wrangler dev`. The only production one is
**react-router 7.18.0** in the web client. Its advisories concern SSR, RSC and the `redirect()` helper. The client is an
SPA with no server rendering, and the Worker's own `redirect` takes only allowlisted paths (`returnPath`,
`common/session.ts:58-60`). Low exposure, but a patch bump.

### Which dependencies run install scripts

From each `package-lock.json` (`hasInstallScript: true`). All are dev dependencies, from registry.npmjs.org, with
integrity hashes.

| Service | Packages with install scripts |
|---|---|
| relay | esbuild@0.25.12, esbuild@0.25.4 (vitest-pool-workers), esbuild@0.17.19 (wrangler), workerd@1.20250906.0, workerd@1.20250718.0 (wrangler), sharp@0.33.5, fsevents@2.3.3 (optional) |
| site | the same, with top-level esbuild@0.28.2 |
| web | the same as site |

- **CI fetches one more set, unlocked:** `npx --yes wrangler@4` in `canary.yml` brings a wrangler 4 tree with its own
  workerd, esbuild and sharp install scripts (H-2).
- **Cargo:** 507 third-party packages, 75 with `build.rs`, and 32 proc-macros. Every one runs at build time on
  developer machines, runners and CI (M-1).
- **Pinning:** all three npm lockfiles are complete with integrity hashes, and both Cargo lockfiles are registry-only.
  The gaps are the unlocked `npx`, tag-pinned Actions (M-2), and the unpinned `npm install -g` in nightly.

## What was covered and held

Each area file has its own "Checked and held" list with file:line references. In brief:

- **Fence:** every line is rebuilt from decoded key material. Newlines, options prefixes, quotes, `$()`, tabs, RSA keys
  and an unspecified scope are all refused (proof). `restrict` is always written. Writes go through `O_NOFOLLOW`, a held
  directory fd, `fstat` mode checks, a lock, an `O_EXCL` temp file and fsync.
- **Scope checks:** an exhaustive method→scope match with no wildcard (`rpc.rs:389-660`), checked centrally and
  recomputed per request. No `read` method types into a pane, spawns, approves, or changes the board or policy.
  Revocation closes open sessions and is re-checked on in-flight requests.
- **Relay:** bearer-only, with no CORS. Every account route is `WHERE account_id = ?`. Runner tokens are 256-bit and
  stored as sha256. No member→admin or member→owner path. Web Push endpoints are allowlisted with manual redirects and
  no payload. Join and connect secrets are 256-bit, hashed and single-use.
- **Web:** the CSP allows no `unsafe-inline` and no `unsafe-eval` (only `wasm-unsafe-eval`), and sets `frame-ancestors`,
  `base-uri` and `object-src 'none'`. Trusted Types are required, with one `createScriptURL`-only allowlist policy. No
  HTML sinks anywhere. The host key is pinned before authentication, and no automatic re-pin happens on change. Every
  passkey challenge is domain-separated. PRF output stays in memory as a non-extractable key. The runner log takes only
  `passkey-<ErrorName>` (ov-1623 confirmed).
- **Release:** `ssh-keygen -Y verify -n runner@farcooler.com` against a pinned key, with build and sha bound, rollback
  refused and symlinks refused. `runner update` runs an installer compiled into the signed binary.
- **Secrets on disk:** the runner key, first-key hash, mailbox, daemon log and workflow locks are all 0600 in 0700
  directories, with `O_NOFOLLOW`. No secret was found in any log line.
- **Agent environment:** `gh` runs without `GH_TOKEN`, Claude logins strip the owner's API keys, and effect runners
  `env_clear()`. The native hook socket checks the peer uid and grants nothing.

## Not covered this week

- Firefox and Safari storage of non-extractable keys (W-1 was proven on Chrome only).
- A live-daemon proof of M-3.
- Whether Cloudflare Workers Logs keep the `authorization` header.
- The iOS, Android and Mac apps' own code.
- GitHub org-level settings beyond this repository.
