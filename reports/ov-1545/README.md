# ov-1545 · Web Push reaches a phone that was offline

29 November 2026. Follows P6 and D2 of [the app removal plan](../ov-1489/README.md).

## The short version

- **Web Push could never have delivered from a deployed relay.** `deliverWebPush` passed `redirect: 'error'` to `fetch`. Workers throws on that value: `TypeError: Invalid redirect value, must be one of "follow" or "manual"`. Each send runs inside `Promise.allSettled`, so nothing reported it. The test's fake `fetch` accepted it. I saw the throw in the repo's local Workers runtime (`workerd`, which fell back to compatibility date 2025-09-06), not on a deployed relay. The value has been there since the file's only earlier commit, `71b0ba9a2`. It's `'manual'` now, and the relay tests build a real `Request` for every stubbed `fetch`.
- **A push now waits 24 hours** for a browser that can't be reached (it was 5 minutes).
- **The token now names its sender** (`sub: https://farcooler.com`). See [Apple](#apple-not-yet-shown).
- **A real push reached desktop Chrome with the tab closed.**
- **Canary has neither Web Push key.** Only you can set them: [two steps](#what-you-need-to-do-for-canary).
- **Not shown:** delivery through Apple, and anything on an iPhone.

## What's configured

Read on 29 November with `wrangler secret list`, which returns names and no values.

| Relay | `WEB_PUSH_PUBLIC_KEY` | `WEB_PUSH_PRIVATE_JWK` |
| --- | --- | --- |
| canary | **Missing** | **Missing** |
| preview | Set, as a secret | Set, as a secret |
| stable | Set, as a secret | Set, as a secret |

- **Why the keys weren't in the repo:** on preview and stable, the public key is a secret too, so it isn't in `wrangler.toml`. No workflow sets either key. This corrects the doubt in P6 for those two relays. I couldn't check that either pair is valid or matched, or what code those relays run.
- **What canary does today:** without both keys, `account/web-push/key` returns no key, so the web app keeps the **Web Push** button hidden, and the relay sends nothing.
- **Canary's database is ready:** the `web_push` table exists. It held 0 subscriptions (I read only the count).
- **Web client:** the service worker and the manifest (`display: standalone`) are in the code. Neither needs a setting.

**Read again later on 29 November,** before handing off: the key names in the table matched on all three relays, and canary still held 0 subscriptions.

## What you need to do for canary

1. **Land this branch.** A push to main that touches `services/relay/` deploys the canary relay. Check that the **Relay** run is green. Without this fix, keys change nothing.
2. **Set the two keys.** From `services/relay`, with Node 24 and a `wrangler` login that can write to the account:

```sh
node --input-type=module -e '
import { spawnSync } from "node:child_process"
const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
const put = (name, value) => {
  const r = spawnSync("npx", ["wrangler", "secret", "put", name, "--env", "canary"], { input: value, stdio: ["pipe", "inherit", "inherit"] })
  if (r.status !== 0) process.exit(1)
}
put("WEB_PUSH_PRIVATE_JWK", JSON.stringify(await crypto.subtle.exportKey("jwk", k.privateKey)))
put("WEB_PUSH_PUBLIC_KEY", Buffer.from(await crypto.subtle.exportKey("raw", k.publicKey)).toString("base64url"))
'
```

- It makes a new pair and pipes each half to `wrangler`. It prints neither and writes no file. I ran it against a stand-in `npx`: it printed nothing, and the two values were a matching pair. I didn't run it against Cloudflare.
- If the second `put` fails, run the whole command again. Both halves must come from one run.
- `wrangler secret put` applies at once, with no deploy of your own.
- Don't replace the pair later without a reason. Each browser's subscription is tied to the public key, so every browser would have to turn Web Push off and on.

To check the names afterward: `npx wrangler secret list --env canary`.

On the shell here, the first `node` on `PATH` is an Intel build that fails with `Bad CPU type in executable`. I used `export PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"`.

A push also needs a runner paired with your account (`farcooler join`), because the runner's notice is what starts it.

## Real delivery, tab closed

**Setup.** This didn't use the canary relay, because it has no keys and I may not set them or deploy.

| Part | What ran |
| --- | --- |
| Sender | This branch's `deliverWebPush`, in local `workerd` under `wrangler dev`. The database was a stand-in that returned the one subscription. |
| Keys | A temporary pair made for this check, in the step's scratch directory. |
| Push service | Google's real `fcm.googleapis.com`. |
| Browser | Google Chrome 158.0.8127.89 on this Mac, headless, with a new empty profile. Notification permission was set in that profile. |
| Service worker | The shipped `pushWorker`, plus one added listener that reported each arrival to localhost. |

**Tab closed** (before the `sub` change; times are UTC). My first try got a 201 but nothing arrived: my script had granted notification permission over the debugging connection, and Chrome removed the permission and the subscription when the script disconnected. With the permission saved in the profile:

| Event | Result |
| --- | --- |
| Sent 00:20:37.823 | FCM answered **201**. TTL sent: 86400. No body. |
| Received 00:20:39.395 | **1.6 s later.** 0 bytes of data, **0 open pages**. The worker's notification list held `Far Cooler` / `Something needs your attention.`, tag `needs-you`. |

The arrival report and the notification list show that the worker ran and created the notification. Headless Chrome draws no banner, so I didn't see one on screen.

**Browser off for longer than the old expiry:**

| Event (also before the `sub` change) | Result |
| --- | --- |
| Quit Chrome | 0 processes left for that profile. |
| Sent 00:20:54.714 | FCM answered **201**. |
| Waited | Nothing arrived while Chrome was off. |
| Relaunched 00:27:24, 6 min 30 s after the send | Received 00:27:29.010, **about 5 s after launch**, with no open pages. |

The wait was longer than the old 300-second expiry. I didn't run the old value through the same wait.

**Final code, with `sub`:** after `wrangler dev` reloaded the edited source, a push sent at 00:27:49.785 got **201** and arrived at 00:27:50.828 with 0 bytes and no open pages.

I then stopped the harness and deleted the temporary keys and the browser profile.

**Not covered:** the deployed canary relay, the canary web app's opt-in button, headed Chrome, and Safari. Safari asks for permission only after a real click, which I didn't automate. After the steps above, one pass on `app.canary.farcooler.com` covers the first two.

**How long "24 hours" is shown.** The relay test checks that each push carries `ttl: 86400`. Holding the message is the push service's job. I didn't wait 24 hours. A push service may also hold it for less time than asked.

## Apple, not yet shown

- The old token had only `aud` and `exp`. [RFC 8292 §2.1](https://www.rfc-editor.org/rfc/rfc8292#section-2.1) says a sender SHOULD add `sub`. [Apple's page](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) lists "The JWT subject claim isn't a URL or `mailto:`" as a cause of `BadJwtToken`. It doesn't say whether a missing one counts.
- I asked `web.push.apple.com` with a throwaway key and a made-up device token, with and without `sub`. Both got `400 BadWebPushToken`: Apple checked the device token first, so this showed nothing about `sub`.
- Apple's page also says not to refresh the token more than once an hour. The relay makes a new one for each send. I haven't seen whether Apple enforces that for Web Push.
- **A refused push is silent.** The relay removes a subscription on 404 or 410 and logs nothing for any other answer. If the iPhone gets nothing, the relay can't say why. This is worth a ticket: log the push service's host and status, never the endpoint.
- The relay accepts subscriptions only from Google, Mozilla and Apple, so I expect opt-in to fail in Edge, which uses Microsoft's service.

## iPhone steps to try

Do these after the two canary steps. **I haven't run any of this on an iPhone.** What to expect comes from [WebKit's description](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) and from this repo's code. You need iOS 16.4 or later.

| # | Do this | Expect |
| --- | --- | --- |
| 1 | In Safari, open `https://app.canary.farcooler.com` and sign in. | **No Web Push button.** Safari tabs on iPhone don't offer push. |
| 2 | Tap **Share**, then **Add to Home Screen**. If there's an **Open as Web App** switch, leave it on. Tap **Add**. | A **Far Cooler** icon. |
| 3 | Open Far Cooler **from the icon**. Sign in if asked. | It opens without Safari's bars. Expect to sign in again. If sign-in leaves you in a browser sheet, or you return signed out, note it: that would block everything after. |
| 4 | Set up this app as a new browser. | **I expect it needs its own enrollment.** The device key is kept in site storage, which a Home Screen app doesn't share with Safari. If your account has saved copies, one passkey touch should restore your runners. If not, create or use a passkey, then use **Add Runner** or **Approve From Another Device**. |
| 5 | Scroll to the account area at the bottom. Tap **Web Push**, then **Allow**. | The button shows as on. If you instead see "Couldn’t change browser notifications", note it. If there's no button, check the canary keys. |
| 6 | Swipe the app away and lock the phone. Make an agent ask for a decision. | **Far Cooler** / "Something needs your attention." iOS may add the app's name again as the source. |
| 7 | Tap the notification. | The app opens on Needs You, not on the item. It may ask for your passkey first. Note it if it opens somewhere else. |
| 8 | Turn on Airplane Mode. Raise two items. Wait at least 10 minutes, then turn it off. | The notice arrives after reconnecting, within the 24 hours. Expect one, because the relay sends both under one topic. |

Signing in to the app (step 3) and keeping its own enrollment (step 4) are the two things to report back, even if push works.

## Options: open the item, and keep notices apart

Nothing here is built. This ticket keeps pushes empty.

**What a push service sees today:** the subscription's address, the relay's public key, the token (`aud`, `exp`, `sub`), the `ttl` and `topic` headers (`needs-you` for everyone), when each push is sent, and the sender's network address. It sees no body, account name or item.

Two separate things make notices replace each other. The `topic` header replaces a push **still waiting** at the push service. The notification `tag` replaces one **already on the device**. Also, a replacement with the same tag doesn't ask to alert again (`renotify` isn't set), so expect a second item to arrive quietly in some browsers.

Web Push encrypts any body to the browser's own keys ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)). A push service can't read it, but can see that it exists and roughly how long it is. The relay stores only the subscription address today, so any body needs two more browser keys stored, a database column, and each browser to opt in again.

### Tap opens the item

| Option | How | What the push service learns that's new | Cost and limits |
| --- | --- | --- | --- |
| **T1. Ask after waking** | The push stays empty. On a push or tap, the service worker asks the relay for the newest item's ID, using the signed-in session. | **Nothing.** | The relay must keep that ID (it receives it in the runner's notice now). Needs a new signed-in route. Signed out or offline at tap time, it falls back to Needs You. With several items it opens the newest, which may not be the one the notice was for. |
| **T2. Encrypted ID** | The body holds only a runner ID and an item ID, padded to one fixed length. | That each push has a body of that fixed length. **Not the IDs.** | Exact item, no extra request. Needs the key storage above and encryption in the relay. It also changes the rule "pushes are empty" to "pushes carry no task content", which is your call. The relay already receives these IDs. |
| **T3. Better landing page** | Needs You puts the newest item first and marks it. | **Nothing.** | Smallest. Doesn't open the item. |

An unencrypted ID isn't an option: the protocol requires a body to be encrypted.

### Notices don't replace each other

| Option | How | What the push service learns that's new | Cost and limits |
| --- | --- | --- | --- |
| **N1. Alert again** | Keep one notice and set `renotify`. | **Nothing.** | Still one notice, but a new item can alert again. Check Safari's behavior on a device. |
| **N2. One notice per push** | The worker uses a new tag each time, and the relay drops `topic`. | **No new data.** Without `topic`, it's no longer told that a new push replaces the old one, and it may keep several. | Identical generic lines pile up, including a burst after being offline. Repeat notices for one item show twice. Dropping only one of tag or topic fixes only half. |
| **N3. One notice per item, grouped at the service** | `topic` is a keyed hash of the item ID, different for each subscription. The device tag comes from T1 or T2. | **Which pushes are about the same item**, and so how many different items you get and how long each stays active. Not what they are. | Only the newest waiting push per item survives. Needs T1 or T2. |
| **N4. One notice per item, grouped on the device** | Drop `topic`. The worker sets the tag from the ID it got through T1 or T2. | **No new data** beyond T1 or T2. | While offline, several pushes for one item may all be delivered, then collapse on the device. With T1, each wake-up sees only "newest", so distinct items can be missed. It works properly with T2. |

**My recommendation:** N1 now, because it's small and reveals nothing. If you want the exact item, take **T2 with N4**: the service learns only that a fixed-length body exists. Take T1 with N1 if pushes must stay empty.

## Changes in this branch

| File | Change |
| --- | --- |
| `services/relay/src/web-push.ts` | `redirect: 'manual'`. TTL 300 → 86,400. Adds `sub` to the token. |
| `services/relay/test/relay.test.ts` | Every stubbed `fetch` builds a real `Request`. Checks the TTL and the token's exact claims. |

Each new check failed before its fix: the redirect one with no push sent, the TTL one with `expected '300' to be '86400'`, and the claims one with `sub` missing. The relay suite then passed 849 tests, plus 38 signaling tests, and the typecheck passed.

A second pass on the same commit ran the suite and typecheck again with the same results. It also undid each fix in turn (`'error'`, a TTL of 300, a TTL of 23 hours, no `sub`): the Web Push test failed each time and passed once restored. The key command above, run against a stand-in `npx`, again printed nothing and made a matching pair. The real delivery wasn't run again.
