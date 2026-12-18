# ov-1927 area review: the web client, passkeys and session keys

**Scope:** `services/web` (the Worker and the client), `crates/web` (wasm), `services/common`, and the passkey and
host-key paths into `crates/ceremony`, `crates/client` and `crates/protocol`.

**ov-1899's session keys are not on main.** They are only on branch `ov-1899-session-keys` (b0def898a), which was
reviewed directly.

The findings, W-1 (High), W-3 and W-4 (Low), and W-2, W-5 and W-6 (Info), are in [../report.md](../report.md). The W-1
proof is in [../evidence/web-proof/](../evidence/web-proof/). To re-run it:
`node proof.mjs <repo>/services/web/node_modules`. It needs `/usr/bin/google-chrome`, uses a throwaway profile and a
page on 127.0.0.1, and deletes the profile afterwards.

## CSP actually served

`services/web/src/headers.ts:85-104`:

```
default-src 'none'; script-src <origin>/a/app.<hash>.js 'wasm-unsafe-eval'; style-src <origin>/a/app.<hash>.css;
img-src <origin>/a/ blob:; connect-src 'self'; worker-src <origin>/web-push-worker.js <origin>/a/shared-worker.<hash>.js;
manifest-src …; object-src 'none'; form-action 'self' https://api.workos.com; frame-ancestors 'none'; base-uri 'none';
require-trusted-types-for 'script'; trusted-types fc; report-to csp; report-uri /csp
```

## Checked and held

- **CSP:**
  - No `unsafe-inline`, no `unsafe-eval`; `wasm-unsafe-eval` only.
  - `X-Frame-Options: DENY` (`index.ts:102`).
  - The Worker's own pages run no script.
  - The push worker gets `default-src 'none'; connect-src 'self'` (`index.ts:63`).
  - `index.html` has no inline script or style, and its one script carries SRI (`client/index.html:15`).
- **Trusted Types:** one policy, `fc`, with `createScriptURL` only, against a fixed allowlist
  (`client/script-url.ts:13-22`). There is no `createHTML`, so any `innerHTML` throws.
- **DOM sinks:**
  - No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `document.write`, `eval` or
    `new Function` in `services/web/src`.
  - markdown-it only parses, and raw HTML tokens render as text (`chat-text.ts:106-116`).
  - Runner and relay names render through `textContent`.
  - Blob MIME types are allowlisted to images.
  - xterm has `allowProposedApi: false` and no link handler.
  - `need.link` goes into a React `href`; React 19 and Trusted Types both block `javascript:`.
- **Host-key pinning:**
  - The pin is checked before authentication, and an empty pin is refused (`crates/web/src/ssh.rs:51-100`).
  - A substituted runner hits `host_key_changed` and is never re-pinned automatically (`runner-dial.ts:203-246`).
  - A forged enrollment reply shows a different HPKE-exporter code, and only the earliest reply is opened
    (`crates/ceremony/src/seal.rs:21-35, 232-268`).
  - Pin statements are checked for rpIdHash, UP, type, challenge and origin (`pins.ts:161-289`).
- **Passkey signatures are domain-separated:**
  - SSH: the raw userauth blob.
  - Step-up: `farcooler-step-up-v1`, length-prefixed (`crates/protocol/src/lib.rs:1293-1300`).
  - Pins: `farcooler-pin-v1`.
  - Restore: 32 random bytes.
- **PRF:** the output goes straight to HKDF and becomes a non-extractable AES-GCM key held in memory only. The AAD binds
  account and credential (`vault.ts:69-98`). PRF output is never logged.
- **ov-1903's fallback** (`passkey-ask.ts:23-27`) drops PRF, then moves to `preferred`. It never lowers the UV that
  approvals and removals require (`device.ts:291, 329-345`).
- **Storage and logs:**
  - localStorage holds no key material.
  - The enrollment reply secret is kept in sessionStorage and memory only.
  - The runner log takes only `passkey-<ErrorName>` (`passkey-errors.ts:58-65`), so ov-1623's claim holds.
  - CSP reports log only the directive and host.
  - `invocation_logs = false`.
- **Cookies and API:**
  - `__Host-` cookies, `HttpOnly; Secure; SameSite=Lax`.
  - The API requires `x-fc: 1` and an exact `Origin`, and forwards only an allowlist of routes (`api.ts:95, 110-113`).
  - Sign-out checks `Sec-Fetch-Site` and `Origin`, and sends `Clear-Site-Data`.
  - `returnPath` is an allowlist.
- **Push:**
  - The payload is ignored, and notices are fetched from `/api/relay/account/notices`.
  - A click opens only `/` or `/?view=needs` (`web-push-worker.ts:59-66`).
  - There is no fetch handler.
- **Local bridge (`farcooler web`):** a `Host` check against DNS rebinding, an exact `Origin` on POST and WebSocket, and
  a fragment token traded for a session (`crates/cli/src/local_web.rs:17-29, 369-386`).
- **Unit tests run:** `npx vitest run` over headers, config, api, web-push-worker, passkey-ask, pins and vault: 7 files,
  102 tests, all passed.

## Not verified

- How Firefox and Safari store non-extractable keys.
- Trusted Types enforcement outside Chromium.
- The local bridge's own test file (`local.test.ts`): it was not picked up by the default config, so it did not run.
