# ov-2159: app updates signed in GitHub until Jan 6

You start a run, GitHub builds the update and says what it is, you approve, and your iPhone gets it. No Mac.
**Do nothing here until ov-2140 has landed and reached Carson.** Until then an agent can use your GitHub login, and that login can
approve a run.

Nothing here has run on GitHub, Cloudflare or a phone yet. It ran on Carson with a throwaway key ("What was checked").

## Set it up once (about 30 minutes, then a TestFlight build)

1. **The bucket and the server:** parts A and B of `reports/ov-2106/README.md`, if you haven't.
2. **A terminal with no agents in it.** In Safari: the repository, **Code**, **Codespaces**, create one on `main`. Not Carson.
   Then type `cd services/native`. The first command below has you sign in to GitHub with a code.
3. **The environment.** It lets in `main` alone, and waits for you:

       node local/temporary-key.mjs environment

4. **The key.** It goes to that environment and nowhere else:

       node local/temporary-key.mjs key

   It shows a certificate, which is public. Send the orchestrator those lines, to land as `services/native/certs/certificate.pem`.
   Keep the last line it shows, with the SHA-256.
5. **The bucket's token.** Cloudflare, R2, Manage API tokens, Create: **Object Read & Write**, only `farcooler-native-updates`, ending
   Jan 31. Then this asks for the account ID and the token's two parts. It refuses a token that also reaches the runner feed:

       node local/temporary-key.mjs bucket

6. Delete the codespace. It holds your GitHub sign-in.
7. **One TestFlight build**, once the certificate is on `main`: Actions, TestFlight, `upload`. Before you install it, compare the
   certificate line under **Record the build** on the run's page with the one you kept. If they differ, don't install it.

## Send an update

1. Actions, **App update**, Run workflow, `main`. Leave the commit empty for the newest that CI passed. (Or `gh workflow run native-update.yml --ref main`.)
2. In about 15 minutes, open the run. Read **What would be signed**: the commit, the checks it passed, platform, runtime, and what
   changed since the last update. Only that section counts: text under "Export the update" could be written by any package the app uses.
3. **Review deployments**, `update-signing`, Approve.
4. Open the app, wait 30 seconds, close it fully and open it again. More, **This device** says "Running a downloaded update".

A run that must not be signed ends red before it asks you. The red job, or its error, says why: CI isn't green, the app's own
checks failed, the commit isn't on `main`, no uploaded build has that runtime (it needs a TestFlight build), it is older than the last update, or the signing scripts on `main` changed and CI hasn't passed them yet. A new run replaces one still waiting.

**What has to pass.** CI and the Mac lane hold landings, but neither tests the phone app or the signing scripts. So each run does that
itself, in **The app's own checks**: the app's type check, its tests and the update server's tests, once for the commit you send and once for
`main`, whose scripts sign it. If the commit's are red, name another. If `main`'s are red, nothing is sent until `main` is fixed.
The page lists what passed.

## Stop at once

**Settings, Environments, `update-signing`, delete `APP_UPDATE_KEY`.** That is the fastest from a phone. Or, which also cancels any run that already
has the key:

    node local/temporary-key.mjs stop

What phones then do: each keeps running the update it has, or the version in its build, and takes nothing new. Nothing breaks when the app
opens. After 14 days without a successful check, This device warns; a server that answers "nothing new" counts as a success. The
certificate ends 30 days after you make it, and from then no phone takes anything signed for it.

**If the key may be stolen,** deleting it isn't enough, because a copy still signs:

1. Cloudflare, the Worker `farcooler-native-updates`, Domains & Routes: delete the route. Phones then can't be offered anything.
2. Have the orchestrator remove `certs/certificate.pem` from `main`, upload a TestFlight build and install it. That build takes no updates. The installed
   one trusts the old key until you replace it.

A bad update is different: send a newer good one. A phone that took the bad one keeps it until then.

## Jan 6: your own key

1. On your own computer, make the key and certificate: `services/native/README.md`, "The owner's one-time setup". The certificate replaces
   `certs/certificate.pem`. Its name must not have "temporary" in it.
2. Get it onto `main`, and check that it is yours: `reports/ov-2106/README.md`, part 1, step 5. From then on **App update** refuses every run.
3. Upload one TestFlight build, compare its certificate line, and install it. **This is what ends the phone's trust in the temporary key.** The new
   build has a new certificate and so a new runtime: it neither takes nor starts anything the old key signed.
4. Run `stop` above. Delete the environment `update-signing`, and the R2 token in Cloudflare.
5. Sign from then on with `local/sign.mjs`, once ov-2145 has landed.
6. Have the orchestrator remove `native-update.yml`, `local/github-update.mjs`, `local/temporary-key.mjs` and their tests. The `record` job
   can go too.

## How the key is kept from the export (ov-1953, U-1)

- The export runs hundreds of packages' code, in a job with no secret. Its machine is gone before the key is on any other.
- It hands over one file of names and bytes. The next job, which has no key and installs nothing, refuses links, climbing paths and anything
  missing. The date, not the export, names the update's folder.
- The signing job installs nothing. It signs only if the file's SHA-256 is the one the check read. The key is in one step, and the
  bucket's token in another.
- What is left: a bad package can still change the update itself. You would be approving one bad update, not giving away the key.

## What was checked

| Check | Result |
|---|---|
| The whole path on Linux, throwaway key: each command the workflow runs, a real repository, the server as wrangler builds it, R2's API. GitHub's API is a stand-in | works |
| This branch's real iPhone app through the same path: export, check, sign, upload, read back | works: 33 files, each as signed, the core's wasm among them. The export took under a minute once the wasm was built (7 minutes on a busy Carson) |
| A build with the owner's own certificate, offered what the temporary key signed | refuses it, and has another runtime, so it wouldn't start one already on the phone |
| Main with the owner's own certificate: a new run, and one already waiting | both refused |
| The key deleted | nothing is signed; the phone's update stays |
| The temporary certificate after its 30 days | refused |
| The app's own checks red, cancelled, skipped or with no result | refused before the approval |
| CI red or running, not on main, no uploaded build, a forged build record, an older date | each refused before the approval |
| An export changed after the check, a wrong key, an approval older than the last update | nothing signed |
| The owner's commands, with real keys and a stand-in for `gh` | the key isn't shown, on disk or in an argument; none is made for an unguarded environment |
| A security review by a separate agent | passes, after fixes. It found that a new certificate kept the old runtime, so a phone could still have started an update the old key signed. It also found that the page didn't show changes to the signing scripts themselves, that a very long commit subject could drop the page, and that a run already waiting on Jan 6 could still sign |

**Not shown, because only you can:** the workflow on GitHub, the commands in a codespace, and a phone taking an update. The runtime was only
compared on Linux. If a Mac computes another, the first run is refused with "no uploaded TestFlight build has the runtime", and nothing is signed.

    cd services/updates && npm ci && npm test
    cd services/native && npm ci && npm test
