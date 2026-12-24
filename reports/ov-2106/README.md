# ov-2106: your Jan 6 session

**Using the temporary key in GitHub (ov-2159)?** Then start with `reports/ov-2159/README.md`. It uses parts A and B here, and says what changes on Jan 6.

Do the parts in order. At the end, a change to the app's JavaScript reaches your iPhone without a TestFlight build.
**Nothing here has been done to the live domain.** The server, the upload and the app's checks ran on this computer with a
throwaway key.

You need the computer you'll sign on (**Linux, not Carson, and no agents running on it**), your iPhone, the Pixel with a USB cable,
and your password manager.

## Approve first: what touches the live domain

You can do A and B from the iPhone before Jan 6. That takes about 25 minutes off the day.

| | What | Why | To undo |
|---|---|---|---|
| **A** | Create the R2 bucket `farcooler-native-updates`. Leave public access off and add no custom domain | Holds the signed updates, apart from the runner feed | Delete it |
| **B** | Make a GitHub environment and a Cloudflare token for the server, then run the **Update server** workflow. It deploys a Worker, `farcooler-native-updates`, on the route `updates.farcooler.com/native/*` | Answers the app. Today that path is a 404 | Cloudflare, that Worker, Settings, Domains & Routes: delete the route. The path is a 404 again |
| **C** | Make an R2 token for that one bucket | Lets you upload an update | Delete the token |
| **D** | Upload one signed update (part 3) | The first real one | Delete its folder in the bucket. A phone that has it keeps it |
| **E** | For the Pixel, list your Android certificate for `app.canary.farcooler.com` (part 5) | Google checks it there | Remove the line and land it |

**The one risk in B:** `updates.farcooler.com` also serves the feed your runners update from. The route takes `/native/*` and nothing
else, and no DNS record changes. Cloudflare's docs don't say outright that a route works on a host an R2 bucket already
uses; people report that it does. So the workflow ends by asking both, and fails unless the server answers 400 (right, since no app
asked) and the feed answers 200. If it fails, delete the route and tell the orchestrator.

**To do A** (2 minutes): dash.cloudflare.com, R2, Create bucket, that name.

**To do B, after A** (15 minutes, then 5 waiting):

1. Cloudflare, Manage Account, Account API Tokens, Create, Custom. Account permissions: Workers Scripts Edit, Account Settings Read, Workers R2
   Storage Read. Zone permission, for `farcooler.com` only: Workers Routes Edit and Zone Read. I couldn't try this list: if the deploy says
   `Authentication error`, its log names the call that was refused.
2. GitHub, Settings, Environments, New environment, `updates`. Tick **Required reviewers** and add yourself. Leave **Prevent self-review** off. Limit
   deployment branches to `main`. Turn off "Allow administrators to bypass".
3. In that environment, add the secrets `UPDATES_CLOUDFLARE_API_TOKEN` (the token) and `UPDATES_CLOUDFLARE_ACCOUNT_ID` (on Cloudflare's R2 page).
4. GitHub, Actions, **Update server**, Run workflow, branch `main`. It tests, then waits for you: open the run, **Review deployments**, approve.

Without step 2's reviewer, anything that holds your GitHub login could deploy this server. Until the environment has its secrets, a
run deploys nothing.

## 1. Make the key (15 minutes, no waiting)

1. On the signing computer, clone the repository, or pull a clean `main`. You need bubblewrap, Node, OpenSSL 3, Rust, clang and
   binaryen's `wasm-opt` (`services/native/README.md`, "How a release signs"). Installing those isn't in the 15 minutes.
   **It must be Linux** (ov-2145): on a Mac, `sign.mjs` refuses, because it can't keep the export from your key there. A Linux
   virtual machine on the Mac will do, with the key made and kept inside it. That README says what it needs.
2. In `services/native`, run the commands under **The owner's one-time setup** in that README. They make the key, encrypted with
   your passphrase, and its certificate.
3. Copy `~/.config/farcooler/update-signing/private-key.pem` somewhere offline, away from the passphrase.
4. Commit `services/native/certs/certificate.pem`, and nothing else, and get it onto `main`. Push it yourself, or give the orchestrator
   the file's text: a certificate is public. **Wait:** if it lands through the engine, allow about an hour.
5. **Check that the certificate on `main` is yours.** Whoever holds its key can change the app. This must print nothing:

       git fetch && git show origin/main:services/native/certs/certificate.pem | diff certs/certificate.pem -

   Compare against the file you made, so do it before you pull.

## 2. Build with its certificate (5 minutes, then wait 45 to 75)

1. GitHub, Actions, **TestFlight**, Run workflow, `main`, `upload`. **Wait:** 30 to 60 minutes, more if no Mac is free. The first
   upload took almost four hours, mostly waiting for a Mac. Uploads have had a queue of their own since.
2. From the run's page, note the **commit** and the **Runtime** in its summary. Part 3 needs both.
3. **Wait:** about 15 minutes for Apple. Install the build from TestFlight and open it.
4. More, **This device** should say "Running the version built into the app". If it says "This build takes no updates", the
   certificate wasn't on `main` when it was built: go back to part 1, step 4.

Do part 5's first steps while you wait.

## 3. Publish one update (10 minutes, plus 5 to 15 waiting)

Publish **the same commit as the build**. It changes nothing you can see, but it is sure to fit the build, and the phone says that it
took it.

1. Do A and B if you haven't.
2. Cloudflare, R2, Manage API tokens, Create: **Object Read & Write**, only the bucket `farcooler-native-updates`, ending after today or
   when you like. Put its Access Key ID and Secret Access Key in your password manager. Note your account ID on the R2 page.
   Never give either key to an agent: they can't sign an update, but they could delete one or hold it back.
3. In `services/native`, on a clean `main` you have just pulled:

       node local/sign.mjs <the build's commit> --platform ios \
         --key ~/.config/farcooler/update-signing/private-key.pem --origin https://updates.farcooler.com

   **Wait:** 5 to 15 minutes while it builds. It took under 5 on Carson, on four cores. Then check the commit, the date, and that **the runtime is the one from
   part 2**. If the runtime differs, stop: no phone would take the update. Otherwise type `sign`, then your passphrase.
4. It prints a folder. Upload it:

       node local/upload.mjs <that folder> --account <account ID>

   It takes a minute or two. It ends with "https://updates.farcooler.com now serves this update to ios builds".

## 4. See it on the iPhone (2 minutes)

1. Close the app fully and open it. It downloads the update behind the screen you see. **Wait** about 30 seconds.
2. Close it fully and open it again.
3. More, **This device**: "Running a downloaded update", with today's date.

**If it still says "built into the app"**, close and open it once more. Then compare the runtimes again. "No update check has succeeded
yet" means that the phone couldn't reach the server, or refused the signature.

From now on, a change needs a TestFlight build only when its runtime changes. The Native workflow says which on each push
("Native build needed?"). For the rest, do part 3 again with the new commit.

## 5. The Pixel (ov-2024; about 1 hour, half of it waiting)

I couldn't read ov-2024 itself from here. These are the checks that `reports/ov-2043/README.md` says only the Pixel can do. Compare them with the
ticket first.

You need USB debugging on, a Google account and a screen lock on the Pixel, and the Android SDK on the computer. The full commands are in
`reports/ov-1965/README.md`, "On a phone". Use them with these changes, because the checks are now only in a test build:

1. **Make an Android key for the test build** (5 minutes): step 1 there, with a new keystore. It isn't part 1's key.
2. **List it** (approval **E**) under `app.canary.farcooler.com` in `proto/android-apps.json`, with the package `dev.farcooler.spike.test`.
   **Wait:** about an hour to land and deploy, then a few minutes for Google. Start this during part 2.
3. **Build:** `export FC_TEST_BUILD=1`, and prebuild with `--clean`. **Wait:** 15 minutes or more. It took 14 and a half on Carson.
4. **Run** `scripts/signin-walk.sh <signed APK> out --play` and accept both sheets with your finger (10 minutes).
5. **It passes if** the phone says "signed in", and the session key is `tee` or `strongbox`. Send the orchestrator the `out/` folder.
6. **Take the test build off again:** remove the line from step 2, land it, and delete the app.

## What was checked here

| Check | Result |
|---|---|
| The server, as wrangler builds it, in Cloudflare's own runtime on this computer | serves the signed bytes unchanged |
| No signature, a stranger's signature, or one changed after signing | the app's rules refuse each |
| The owner's own update, offered to another build | refused |
| The upload, over a local copy of R2's API that checks the access key | works; a wrong key uploads nothing |
| The whole of part 3 on this branch's real app for iPhone, with a throwaway key: export, sign, upload 30 files, read it back | works, 4 min 37 s to sign; the local server stood in for the live one |
| A security review by a separate agent | no way found to run code you didn't sign. Its three findings are fixed: the deploy now waits for your approval, has its own token, and the upload ignores `~/.curlrc` |
| The runtime computed in two folders, with and without package scripts, before and after prebuild | the same. It changes when the certificate is added, so the build must come after it |

"The app's rules" are expo-updates' own, written out in Node (`local/signing.mjs`), and tests compare them with the source of the
installed package. **No phone has taken a signed update from this server yet:** parts 2 to 4 are that test. The runtime was compared on
Linux only, which is why part 3 has you compare it with the Mac's.

    cd services/updates && npm ci && npm test
    cd services/native && npm ci && npm test
