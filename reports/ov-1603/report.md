# ov-1603: does an expired TURN credential still work?

## Answer

**Yes, for new allocations too, for a while. Cloudflare says so. We haven't measured how long.** The relay needs no change to how it mints.

This takes the ticket's second route ("Cloudflare accepts expired credentials"). The evidence is Cloudflare's documentation and the ov-1558 run. No credential was minted for this ticket: builders don't hold the TURN key, and none was on this machine.

## What Cloudflare documents

From the [TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/), read 2026-12-27:

> Cloudflare Realtime TURN validates credential expiration asynchronously to keep connection setup fast and maintain high availability. As a result, an active allocation can relay data briefly after the credential expires. A new Allocate request with an expired credential can also succeed briefly before Cloudflare closes the allocation.

> Cloudflare does not bill for traffic relayed after credential expiration. Refresh requests with an expired credential fail.

It gives no figure for "briefly". The [credentials page](https://developers.cloudflare.com/realtime/turn/generate-credentials/) allows a `ttl` from 60 s to 48 h.

## What we saw

ov-1558 connected with `turn-ice-1h.json` 88 hours after the file was written, and a terminal and a chat worked (`reports/ov-1558/cloudflare-tls-443.log`). That fits the FAQ: a late check, then a close. It doesn't prove it, because the file's `ttl` is known only from its name.

## What the relay does about it

**Nothing new.** It already mints one credential per session, for an hour (`services/relay/src/turn.ts`).

- **Cost.** A lifted credential can't run up our bill after it expires: Cloudflare stops billing then.
- **Lifetime.** It can't keep an allocation: Refresh fails, and Cloudflare closes it.
- **What is left.** Someone holding an old credential can open short-lived allocations that we don't pay for.
- **Revoking.** Cloudflare has a revoke call, but doesn't say that it ends an allocation or is checked any sooner. The relay would have to keep usernames to use it. Not worth it on this evidence.

`turn.ts` said a credential is good for an hour "and for nothing after". The comment now says what Cloudflare does.

## Measuring it (optional, needs the TURN key)

`services/relay/scripts/turn-expiry.mjs` mints a `ttl: 60` credential, checks that it works, waits 5 minutes, and tries two new allocations with it. If they open, it relays a datagram a second between them and reports when that stops.

```sh
umask 077
# Write {"id": "<TURN_KEY_ID>", "token": "<TURN_KEY_API_TOKEN>"} to this file with an editor.
$EDITOR "$FARCOOLER_SCRATCH/turn-key.json"
node services/relay/scripts/turn-expiry.mjs --key "$FARCOOLER_SCRATCH/turn-key.json"
rm "$FARCOOLER_SCRATCH/turn-key.json"
```

It takes about 9 minutes and prints no secret. Exit 0 means the expired credential was refused, 1 that it was given an allocation, 2 that the run shows neither.

The walk the ticket names is now `services/web/test/browser/paths-part.mjs --cloudflare FILE`. It finishes in seconds, so it can pass inside Cloudflare's grace and can't say how long that is.

## How the probe was checked

| Against | Credential | Result |
| --- | --- | --- |
| `crates/turnsrv` (local) | good | allocated, data relayed, exit 1 |
| `crates/turnsrv` (local) | wrong password | refused (401), exit 0 |
| Cloudflare, TLS 443 | made up | refused (400), exit 0 |
| Cloudflare mint endpoint | made-up key | "minting was refused (401)", exit 2 |

Chromium gets the same 400 from Cloudflare for a made-up credential. The `--key` path past minting has not run.
