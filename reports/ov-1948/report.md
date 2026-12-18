# ov-1948: a page can't add a key without the person, and the owner hears of every key

From ov-1927's first security review, finding **S-1** (with W-2 folded in): whoever deploys app.farcooler.com holds
every user's runners, because the page is the SSH client. This can't be removed while that's so. This ticket makes it
narrow and visible. Three of the review's four mitigations are code and land here. The fourth, how the web page is
deployed, is the owner's to set up; the steps are in [Owner's steps](#owners-steps).

## What changed

### 1. A browser adds a key only with a person-verified passkey prompt made for that request

- **`client.enroll` from a browser** already needed this (ov-1490). With no signature a browser gets
  `defensive_only`. Signed with the passkey on its own line (`webauthn-line-es256`), the assertion must carry the
  user-verified flag, name this app's origin, and sign a statement over the exact request bytes and a challenge this
  connection asked for, spent once. Existing tests hold every part of that
  (`crates/daemon/src/browser_approval_tests.rs`, `an_approval_needs_the_person_the_apps_origin_and_this_browsers_own_passkey`).
- **`client.enroll_session`** (ov-1899's 7-day session key) needed only a connection the passkey had logged in. That
  login uses `userVerification: 'discouraged'` (the owner's R-89), so page script riding a routine Connect could mint an
  exportable key with no prompt beyond the login's touch. Now the runner takes it only signed the same way as above
  (`step_up::SIGNED_BY_LINE`). The checks are in `step_up::admit`, and again in `enrollment::session_keys` before
  anything is written:
  - Unsigned: `step_up_needed`.
  - A touch with nobody verified, another origin, another key or request swapped under the signature, or a registered
    key's route instead of the passkey on the line: `step_up_failed`.
  - A challenge this connection didn't ask for, or a replay: `challenge_expired`.
  - It is not an admin action: a Member's or a Viewer's browser still keeps a key for its own line, at that line's scope.
    So `auth.challenge` is now `read` scope, where it was `control`: a Viewer's browser needs a challenge to sign its
    own key. A challenge grants nothing on its own. Every method that spends one still holds its own rank
    (`step_up::may_admin`, or the line's own device for a session key).
- **The web page** signs the enrolment with `verifyWith` (`userVerification: 'required'`). So getting a session key
  costs a second prompt, once a week per runner, right after the passkey login. If the person declines, or Safari
  won't prompt outside a click, nothing is kept and the browser simply asks for the passkey on its next login, as
  before ov-1899.

**Proof** (`crates/daemon/src/enrollment/session_keys_tests.rs`):
- `a_silent_page_adds_no_session_key` sends every variant above from a passkey-logged-in connection and checks that
  nothing is written. Then the person's own signed request is written once, and its replay is refused.
- `a_members_browser_signs_for_its_own_key`.
- Every ov-1899 test now signs its enrolments. A session key's connection is still refused (`passkey_needed`) even
  when signed.
- Web: `services/web/test/session-key.test.ts` checks that the enrolment asks the person-verifying prompt once per key,
  and keeps nothing when the person declines.

### 2. Each new device or session key is pushed to the owner's phones

- The runner (`push::key_notice`) posts `POST /v1/notify/key` `{kind: "device" | "session_key", event, label, runner}`
  when:
  - a device's line is written (`client.enroll`, the one route every enrolment takes; an `already_enrolled` answer
    sends nothing);
  - or a session key is enrolled.

  Both are sent from `rpc`, so the access layer gains no dependency on `push` (`scripts/daemon-layers.py`).

  One device's keys of one kind within a minute are one notice, so a Mac's two keys are one push.
- The relay (`services/relay/src/key-notice.ts`) sends it to **every install on the account that paired the runner,
  whatever its notification settings**, the same way `directory/notices.ts` announces a new device on the account.
  - The words are the relay's own: "A device was added to *runner*" or "A browser can now connect to *runner* without a
    passkey", then "If “*label*” isn't yours, remove it from Devices in Far Cooler".
  - The label is quoted through `shownLabel`, and the runner's name comes from the relay's records. No device id or
    key crosses.
  - It has no throttle of its own: a stolen daemon token can already put free text on the owner's phone through
    `/v1/notify` (relay I-1), and this route only gives it fixed words.
- **Proof:**
  - `crates/daemon/src/push/key_notice_tests.rs`: a device enrolled on a paired runner, and a session key, each reach
    a local fake relay.
  - `services/relay/test/key-notice.test.ts`, against workerd's D1: owner only, quiet installs included, fixed words,
    malformed requests refused before any push.
- **Not covered:** an unpaired runner tells nobody. The record is still the runner's own device list, which every app
  shows. A runner newer than its relay gets a 404, logs it and moves on.

## Owner's steps

These are settings only the owner can change, in Cloudflare and in GitHub. Nothing here was changed or read on the
live accounts.

### A. Separate deploy credentials for the web page

Today one `CLOUDFLARE_API_TOKEN`, in the `deploy` environment (ov-1942), deploys the web Worker (`web.yml`), the relay
(`relay.yml`), the site (`site.yml`), and is used by `canary.yml` for the update feed on R2. Anyone who gets it can
replace the page, and so the page's keys.

1. **In Cloudflare, make one API token per job, each with only what that job uses:**
   - **Web:** Account › Workers Scripts › Edit, and Zone › Workers Routes › Edit on `farcooler.com`.
   - **Relay:** Workers Scripts › Edit and D1 › Edit.
   - **Site:** what `site.yml` deploys.
   - **Update feed:** Account › Workers R2 Storage › Edit only, so a leak of it can't replace any Worker.

   Give each a short TTL and an IP filter if the CI provider's ranges allow it.
2. **In GitHub, put each token in its own environment** (next section) as `CLOUDFLARE_API_TOKEN`, and delete the shared
   one from `deploy`.
3. **Know the limit.** Cloudflare's Workers Scripts permission covers every Worker in the account; it can't be scoped
   to one script. So the relay's token can still deploy the web Worker. Full separation means serving app.farcooler.com
   from a second Cloudflare account that holds only the web Worker. Check with Cloudflare how its custom domain is
   served from there before moving it. Until then, step 1 still takes the R2 feed out of the web and relay tokens'
   reach, and step B gates their use.
4. **Revoke the old shared token** once every workflow deploys with its own.

### B. A web deploy waits for a person's approval

1. **Create the environment.** In GitHub › Settings › Environments, create `deploy-web`:
   - **Deployment branches and tags:** `main` only.
   - **Required reviewers:** yourself. Tick **Prevent self-review** only if someone else will approve: every run here
     is triggered by your own login.
   - **Secrets:** the web token from A.1, as `CLOUDFLARE_API_TOKEN`, with `CLOUDFLARE_ACCOUNT_ID`.
2. **Make sure an agent can't approve.** A review is approved over the REST API by any token with `repo` scope. Today
   this runner host is logged in to `gh` as you, with `repo, workflow` (C-1). Remove that login, or replace it with a
   fine-grained token that has no Actions, Deployments or Environments write access, before step 3. Otherwise an agent
   can approve its own deploy.
3. **Tell an agent once 1 and 2 are done.** It switches `.github/workflows/web.yml`'s `deploy` job from
   `environment: deploy` to `environment: deploy-web`, and teaches `scripts/ci-secrets-lint.py` the new environment.
   That isn't done here: GitHub creates a missing environment on first use, with no reviewer and no secrets, so the
   switch before step 1 would break every deploy and protect nothing.
4. **The cost:** every web landing then waits for your tap before canary serves it. `web-deploy-gate.py` already
   deploys only the newest green commit, so a burst of landings is one approval. Approve on GitHub's mobile app, or
   choose a wait timer instead if a delay you can cancel is enough.
5. **The same for relay and site.** The relay's and the site's `stable` and `production` dispatches should take the
   reviewer-gated environment too (C-1, item 3 of `reports/ov-1927/tickets.md`).

## What this leaves

- **A malicious page can still word the prompt as it likes.** The person sees their browser's own passkey sheet,
  which names the site and not the request. What stops a silent key is the verified prompt plus the push to the
  phone. What stops the page being malicious at all is step B.
- **`client.revoke` and other defensive actions** are unchanged.
- **The phone apps** draw the push as they draw a device notice (`kind: "device"`, the `account.devices` channel on
  Android). A tap opens the app; it doesn't yet open that runner's Devices.
