# ov-1607 · Canary sends Web Push to a real phone

4 December 2026. Follows [ov-1545](../ov-1545/README.md) and ov-1556.

## The short version

- **Canary's keys are set.** `wrangler secret list --env canary` shows both `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_JWK`, and I read names only. Someone set them after ov-1545's check on 29 November. I didn't create, read or print either value.
- **An iPhone opted in, and Apple refused its push.** Canary's database holds 1 Web Push subscription, at `web.push.apple.com`, and I read only the count and the host. The refusal record from ov-1556 has one row: `web.push.apple.com`, **400**, `{"reason":"BadWebPushTopic"}`, at 18:26 UTC on 3 December. So the phone got nothing.
- **Fixed on this branch:** the relay sends Apple no `Topic` header. Google and Mozilla still get `topic: needs-you`.
- **Not shown yet:** a push reaching the phone. That needs this branch deployed and one more try by you, as described [below](#what-you-need-to-do).

## Why Apple refused it

- Each push carried `topic: needs-you`. [RFC 8030 §5.4](https://www.rfc-editor.org/rfc/rfc8030#section-5.4) allows it: at most 32 characters, all from the base64url alphabet.
- [Apple's page](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) defines `BadWebPushTopic` only as "The `Topic` header is present but doesn't conform to the specification".
- Other projects that got the same refusal report two things. One says the refused lengths were one more than a multiple of four, which base64url can't decode. `needs-you` has 9 characters, and 9 = 4×2 + 1. Several others say that leaving the header out was delivered. These are developers' pull requests, not statements from Apple.
- I couldn't test against Apple myself. That would take the private key, which I may not read, and Apple checks the device token before the topic (see ov-1545).

**Why I dropped the topic for Apple instead of changing the value.** More reports confirm the omission works. The topic only lets a newer push replace an older one still waiting at Apple, for a phone that's offline. On the phone, the worker shows every generic wake under one tag (`needs-you`), so several waiting pushes still end up as one notice. Account notices have their own tag for each notice, and that's how they already work.

The subscription is still there: the relay removes one only on 404 or 410, so you don't need to opt in again.

## What you need to do

1. **Land this branch.** A push to main that touches `services/relay/` deploys the canary relay. Check that the **Relay** run is green.
2. **On the iPhone,** open Far Cooler from the Home Screen icon and check that **Web Push** shows as on. Then swipe the app away and lock the phone.
3. **Make an agent on your runner ask for a decision**, so a Needs You item appears.
4. **Expect** **Far Cooler** / "Something needs your attention." Tapping it opens Needs You.

If nothing arrives, the reason will be in the refusal record. Ask an agent to read it, or run this from `services/relay` (it shows host, status and Apple's reason, with no address or key):

```sh
npx wrangler d1 execute farcooler-canary --remote --env canary \
  --command "select host, status, count, reason, datetime(last_at/1000,'unixepoch') as last from web_push_refusals"
```

The 3 December row stays there. A new failure shows a later `last` or a higher `count`. If you see `BadWebPushTopic` again, Apple refused a push with no `Topic` header at all, which would mean the cause is something else.

## Changes in this branch

| File | Change |
| --- | --- |
| `services/relay/src/web-push.ts` | No `topic` header for `web.push.apple.com`. |
| `services/relay/test/relay.test.ts` | One push goes to an Apple subscription and one to a Google one: Apple's has no `topic` but keeps the 24-hour `ttl` and the empty body, and Google's keeps `needs-you`. |

The new test failed before the fix (`expected … to not have property "topic"`, received `"needs-you"`). After the fix, the relay suite passed 880 tests and the typecheck passed. Pushes still carry no body, so no task content leaves.
