# ov-1927: fix tickets for the manager to file

Each ticket is sized for one review, in severity order. Finding IDs refer to [report.md](report.md). "Owner" marks the
steps only the owner can do, because they are GitHub or Cloudflare settings that no agent should hold.

---

## 1. (C-1) Release secrets live only in protected environments, out of reach of any branch push — **Critical**

**Intent:** a push to any branch, by any agent or dependency on a runner host, must never reach a signing key or the
Cloudflare token.

**Acceptance:**
1. Owner: create environments `release-canary`, `release-stable` and `deploy`, each limited to `main` (and release
   tags), with the owner as required reviewer for stable. Move all 21 repository secrets into them, then delete the
   repository-level copies.
2. Every job that uses a secret declares that environment. A check in `scripts/` (run by `ci.yml`) fails any workflow
   job that references `secrets.` without an `environment:`.
3. `relay.yml` and `site.yml` dispatches to `stable` and `production` use the reviewer-gated environment, as
   `promote.yml` already intends to.
4. Owner: add a ruleset that protects `main` (no force-push, no deletion) and limits changes to `.github/workflows/**`
   to the owner. Record the settings in `docs/`.

**Follow-ups** (separate tickets, also Critical):
- **1b.** The runner hosts push with a fine-grained token or deploy key that has no `workflow` scope, and the owner's
  `gh` login (`repo, workflow`) is removed from runner hosts. Agents keep the `gh` they need through a scoped token.
- **1c.** Split `CLOUDFLARE_API_TOKEN` by purpose: R2 runner feed, web Worker, relay Worker, analytics. Each gets least
  privilege, and the web Worker's token sits in the reviewer-gated environment (S-1).

## 2. (H-1) A reviewer's verdict reaches the daemon over a channel the reviewed code can't write — High

**Intent:** a build script, test or dependency in the candidate cannot record "passed" for its own review.

**Acceptance:**
1. `farcooler workflow verdict` submits the verdict over the native hook socket (or another per-step channel the daemon
   authenticates). The authority it presents is not in the environment of the reviewer's child processes: the binding
   and receipt path are removed from the env that builds and tests run under.
2. The step takes the first verdict only, and records the submitting pid and its ancestry.
3. A test: a candidate whose `build.rs` writes a passing receipt (as in
   `reports/ov-1927/evidence/verdict-proof/build.rs.txt`) leaves the review unrecorded, or failed.

## 3. (H-2) Pin the publish jobs' wrangler, and sign in a job that runs no npm code — High

**Intent:** an npm release can't reach `CANARY_SPARKLE_KEY`.

**Acceptance:**
1. The R2 get and put in `canary.yml` use a lockfile-pinned wrangler (`tools/package.json` + `npm ci --ignore-scripts`),
   or plain `curl` against R2's S3 API.
2. Signing runs in its own job that installs nothing and receives only artifacts. The upload is a later job with the
   token and no key.
3. The workflow check from ticket 1 also refuses `npx --yes <pkg>@<range>`.

## 4. (W-1) Session keys: a copied browser profile must not be a 7-day shell — High, before ov-1899 lands

**Intent:** ov-1899's non-extractable key is stored in clear in the profile. Make the exposure as small as the docs claim,
or correct the claim.

**Acceptance:**
1. `docs/runners.md`, `session-key.ts` and `device.ts` say that anyone with a copy of the browser's files holds a working
   key until it expires or is revoked.
2. Sign Out revokes this browser's session keys on each runner it can reach (`client.revoke_session` for its own
   fingerprints) before it clears storage, and names any runner it couldn't reach.
3. The daemon refuses a session key unused for N hours (owner picks N; tracked in daemon state, no line rewrite).
4. Devices shows each session key's last use.

## 5. (S-1, W-2) A page can't add keys without the person's verification — High

**Intent:** a malicious deploy of app.farcooler.com should have to show a visible, verified prompt for every key it
adds, not ride a routine Connect.

**Acceptance:**
1. `client.enroll` and `client.enroll_session` from a browser connection require a step-up with user verification over
   the exact request. A test shows a passkey-login connection without one is refused.
2. Every key added to a runner by a browser produces a notice on the owner's other devices (phone push or Devices badge).
3. `docs/runners.md`'s security posture says the web origin is trusted as much as the relay is not, and names what
   protects it (ticket 1c and the reviewer-gated deploy).

## 6. (M-1) Keep secrets out of jobs that build or install third-party code — Medium

**Acceptance:**
1. Mac signing and notarisation move to a job fed by artifacts, with no Cargo, no npm and no third-party actions.
2. The relay, web and site deploy jobs run `npm ci --ignore-scripts` and no tests. Tests stay in the existing secretless
   jobs.
3. The workflow check refuses a job with `secrets.` that also runs `cargo build`, `npm ci` without `--ignore-scripts`,
   or a third-party action.

## 7. (M-2) Pin every Action by commit SHA — Medium

**Acceptance:**
1. Every `uses:` is a 40-hex SHA with a `# vX.Y.Z` comment.
2. Dependabot (`github-actions` ecosystem) proposes updates.
3. The workflow check fails a tag pin.

## 8. (M-3) daemon: a session preamble gets no more than its device's line — Medium

**Acceptance:**
1. `admit_preamble` caps the scope at the named device's line, read in the same `authorized_keys` read. A test shows
   `host_admin <read-phone-id>` served at `read`.
2. A preamble is admitted only from a caller whose ancestry runs through root's sshd and `farcoolerd --stdio`, checked
   once at admission. A test shows a pane's (or `tmux new -d`'s) preamble refused.
3. The docs say plainly that this is still not a boundary against the Unix user.

## 9. (M-4) Dependency bump: the reachable advisories — Medium

**Acceptance:**
1. Both `Cargo.lock` files are updated: russh ≥ 0.65 (client and `crates/web`), rustls ≥ 0.23.46 with rustls-webpki ≥
   0.103.16 and webpki-roots ≥ 1.0.10, serde_json ≥ 1.0.157, rusqlite with libsqlite3-sys ≥ 0.39, time ≥ 0.3.47,
   url ≥ 2.5.9. The yanked crates (serde 1.0.229 and kin) are replaced.
2. `services/web`'s react-router goes to ≥ 7.18.8. The dev tooling (vitest, wrangler, vite) gets its own ticket if a
   major version is needed.
3. `cargo audit` on both lockfiles and `npm audit --omit=dev` in all three services are clean, except entries
   `deny.toml` ignores with a written reason.

## 10. Dependency gate in CI — Medium (follow-up to 9)

**Acceptance:**
1. `deny.toml` is adopted at the repo root (from `reports/ov-1927/deny.toml`), with `publish = false` on our own crates
   so path dependencies aren't wildcards.
2. A CI job runs `cargo deny check` on both workspaces and `npm audit --omit=dev --audit-level=high` in each service,
   weekly and on lockfile changes.
3. The job runs with no secrets.

## 11. (F-a) join: write the browser's line only after the browser confirms, and name the account — Medium

**Acceptance:**
1. `farcooler join` enrolls only after the relay reports the browser's "They match". On a timeout, a mismatch or an
   interrupt, nothing is left in `authorized_keys`. A test covers the abandoned join.
2. The prompt names the account (verified email) and team the ticket belongs to (relay `/v1/join/check` returns it).
3. `docs/runners.md` "Add a browser" matches the code's order.

## 12. (R-1) Relay: a push token stops being proof of owning a device row — Low

**Acceptance:**
1. A `/v1/devices` registration whose `(platform, push_token)` belongs to another account moves the row only with that
   row's pulse token; otherwise it is refused. Test: account B cannot take A's row.
2. `/v1/auth/logout` deletes a push row only for the presented refresh token's account, or with the pulse token. Test:
   an anonymous logout leaves A's row.
3. A row moving between accounts sends the old account a device notice first.

## 13. (R-2) Relay: key its own IP limits on the IPv6 /64 — Low

**Acceptance:**
1. `withinRate`, join and connect `throttled`, and connect `start`'s waiting count key on `prefix64(ip) ?? ip`, shared
   from `services/common/relay.ts`.
2. A test shows 11 starts from one /64 get a 429.
3. IPv4 behaviour is unchanged.

## 14. (R-3) Relay: show only a verified email as who someone is — Low

**Acceptance:**
1. `connect/poll`, `teams/members`, `teams/runners` and `me` return `verified_email`, or the account id plus
   `emailVerified: false`.
2. The `runner connect` prompt names an unverified account by id.
3. Tests cover both cases.

## 15. (R-4) Runner: an offer proves its device key before sshd is dialled — Low

**Acceptance:**
1. Before splicing to sshd, the page sends an SSHSIG by its device key over (runner grant key, session id, the offer's
   DTLS fingerprint). The door verifies it against the matched `authorized_keys` line and closes on failure.
2. A test shows a forged-fingerprint offer gets no TCP connection to sshd.
3. `docs/runners.md` says connections arrive from 127.0.0.1, and recommends `PasswordAuthentication no`.

## 16. (W-3) Web: a rotated host key isn't re-pinned from an old copy — Low

**Acceptance:**
1. A host key seen changing in a live connection is kept as "retired: <fp>" in the device record, and goes into the
   sealed copy and the pin statements.
2. On restore, a runner whose pin names a retired fingerprint is shown as needing re-enrollment, and is not dialled.
3. A test covers it.

## 17. (W-4) Agent links show where they go — Low

**Acceptance:**
1. A prose link whose text isn't its own URL shows the destination's host beside it.
2. Links to this app's own host are marked as such.
3. Tests in `chat-text` and `Prose`.

## 18. (F-c) fence: a client id starts with a letter or digit — Low

**Acceptance:**
1. `usable_client_id` refuses a leading `-` or `.`, with a unit test.
2. `requested_session` reads `--client` and `--scope` by position from the line `key_a_options` writes, and refuses
   repeated flags.

## 19. (L-1) Installer: absolute tool paths and a manifest that expires — Low

**Acceptance:**
1. `install-linux-runner.sh` calls `/usr/bin/ssh-keygen`, `sha256sum` and `tar` by absolute path, and no longer puts
   user directories first on `PATH` before verifying.
2. The signed manifest line carries `published-at`. The installer refuses one older than N days unless `--allow-stale`
   is given. A test uses a stale fixture.

## 20. (L-2, A-I1, A-I3) Small hardening batch — Low

**Acceptance:**
1. `promote.yml:73-74` passes `inputs.confirm_version` through `env:`.
2. `push.json` is written temp-file-then-rename with `O_NOFOLLOW` and 0600, `Pairing` gets a `Debug` that hides the
   token, and the runtime directory's mode is checked rather than set with `let _ =`.
3. `nightly.yml`'s `npm install -g @anthropic-ai/claude-code` is pinned to a version.
4. Web headers: HSTS `includeSubDomains`, and Permissions-Policy denies usb, serial, hid, bluetooth, display-capture
   and payment, with assertions in `headers.test.ts` (W-5).

## Not filed (accepted or already tracked)

- **F-d** keyless phones: already tracked by `KEYLESS_PHONES_ALLOWED`. Suggest adding "flag owner devices with no
  step-up key in Devices" to the existing ticket.
- **F-e** revoking doesn't undo, **W-6** `userVerification: 'discouraged'`, **A-I2** no isolation between agents:
  documented posture. If the owner wants agents separated, that is a design ticket (per-agent Unix users or sandboxes),
  not a fix.
- **Relay I-1…I-8:** see [areas/relay.md](areas/relay.md#info). I-2 (an unchecked `runner` deep link in
  `/notify/member`) is worth a look when the apps are next reviewed.
