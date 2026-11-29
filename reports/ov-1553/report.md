# ov-1553: WebKit's walk on Linux never reached WebRTC

**The cause was the CI browser, not the page, and not WebRTC.** Playwright's Linux WebKit is built without WebAuthn. The page checks for passkey support before it shows anything else (`canUsePasskeys()`, `src/client/device.ts:135`). It stopped at "This browser can’t use passkeys", so the walk's first wait ("Make a passkey", 30 s) ran out in every case. No connection was ever tried.

Safari users are not affected. Safari and Playwright's macOS WebKit both have WebAuthn, and on this Mac all four WebKit walks connect, before this change and after it.

## Evidence

The same Playwright (1.64.1) and the same WebKit version (27.2), on a routed `https://` page like the walk's:

| | macOS WebKit | Linux WebKit |
|---|---|---|
| `typeof PublicKeyCredential` | `function` | `object` |
| `typeof navigator.credentials` | `object` | `undefined` |
| `typeof CredentialsContainer` | `function` | `undefined` |
| `isSecureContext` | `true` | `true` |

The walk's software passkey replaced `navigator.credentials`, but not `PublicKeyCredential`, so the check still failed.

To reproduce CI's failure, I ran the walk in an Ubuntu 26.04 aarch64 Lima VM, with Playwright's Linux WebKit, a Linux `fake_daemon` and `turnsrv`, and this branch's canary bundle. CI's four lines came back exactly, each after 30 s. At the stall:

- **Screen:** "This browser can’t use passkeys" (`linux-webkit-stall.png`).
- **Browser console:** nothing from the page. Every request had succeeded, through `/api/relay/directory/me`.
- **ICE state:** none. The stub relay had received **0 offers**, so no `RTCPeerConnection` was ever made.

A separate probe in the same VM showed that Linux WebKit can open a data channel between two `RTCPeerConnection`s on one page. So WebRTC itself was never the limit.

## Fix

`softPasskey` (`test/browser/walk-parts.mjs`) already stands in for the authenticator in every engine. Now, when the engine has no `PublicKeyCredential` constructor, it supplies one too and sets `__noWebAuthn`. `rtc-walk.mjs` then prints:

> rtc-walk: webkit: this build has no WebAuthn, so the software passkey also stands in for PublicKeyCredential

Chromium, Firefox and macOS WebKit have a real constructor, so for them nothing changes and nothing prints. The page is unchanged. `sleep-check.mjs` uses the same stand-in, so its WebKit leg gets the same fix, though CI runs that check in Chromium only.

## Runs

| Run | Result |
|---|---|
| Linux VM, WebKit only, before the fix | 4 of 4 time out at 30 s, as in CI; 0 offers |
| Linux VM, WebKit only, after the fix | 4 of 4 connect, no CSP violations |
| Linux VM, all three engines plus UDP blocked, as CI runs it | every case passed (`linux-webkit-aarch64-three-engines.log`) |
| This Mac, WebKit only, before the fix | 4 of 4 connect |
| This Mac, all three engines plus UDP blocked, after the fix | every case passed (`macos-three-engines.log`) |

WebKit after the fix, Connect click to live pane:

| | Linux VM | This Mac |
|---|---|---|
| Direct, five connects | 371, 339, 325, 322, 339 ms | 357, 315, 314, 316, 318 ms |
| Relay over TURN/UDP | 329 ms | 319 ms |
| Relay over TURN/TCP | 848 ms | 819 ms |
| Network change: the page noticed | 8,857 ms | 9,313 ms |

The VM is aarch64. CI is x86_64 `ubuntu-latest`, so the walk step on this branch's CI run is the proof for CI.

## Not done

- **Real Safari was not driven.** `safaridriver` needs Allow Remote Automation turned on, and it would take over a Safari window on the owner's desktop. Safari also can't be pointed at the walk's routed `app.canary.farcooler.com`, which needs Playwright's request routing. Playwright's macOS WebKit uses the same engine with WebAuthn and WebRTC available, and it passes.
- No WebKit walk moved to a macOS CI job. None is needed: with the fix, Linux WebKit connects in all four walks.
