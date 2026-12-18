# ov-1951: dependency advisories (ov-1927 finding M-4)

Every advisory ov-1927 listed as reachable is patched. The ones left in a lockfile are recorded below as unreachable,
with the reason, and the same reasons are in `deny.toml` as `ignore` entries. CI now runs `cargo deny` and `npm audit`.

## Patched

| Advisory | Crate | Was | Now | Notes |
|---|---|---|---|---|
| RUSTSEC-2026-0492, 0495 | russh | 0.62.4 (CLI), 0.62.7 (browser) | 0.65.1 | 0492 needs >=0.63.1, 0495 needs >=0.65.0. `check_server_key` now takes a `PublicKeyOrCertificate`: both callers (`crates/client/src/ssh.rs`, `crates/web/src/ssh.rs`) pin a plain key's fingerprint, so a host *certificate* is refused. The test servers moved to `PublicKeyOffer` / `VerifiedPublicKey`. |
| 0285, 0346, 0348, 0349 | rustls | 0.23.43 | 0.23.49 | rustls deprecated its `ring` provider (no post-quantum key exchange) in 0.23.48. TURN keeps classical TLS on `ring` with `#[allow(deprecated)]` and a comment at both sites; a PQ provider is a separate change. |
| 0382, 0381 | rustls-webpki, webpki-roots | 0.103.13, 1.0.9 | 0.103.17, 1.0.12 | |
| 0650, 0659, 0649 | serde_json | 1.0.151 (browser: 1.0.154) | 1.0.157 | |
| 0459 | libsqlite3-sys (bundled SQLite) | 0.30.1 | 0.39.1 | Needs rusqlite 0.32 to 0.41. rusqlite dropped `u64` `ToSql`/`FromSql` unless the `fallible_uint` feature is on, which restores the old behaviour for the store's `u64` columns. |
| 0009, 0592 | time, url | 0.3.45, 2.5.8 | 0.3.55, 2.5.9 | |
| 0620, 0662, 0387, 0385 | curve25519-dalek, p521, crypto-bigint, ctutils | | 5.1.0, 0.14.1, 0.7.12, 0.4.9 | Not reachable as used (ov-1927), but a lockfile bump was free. |
| 0338-0342, 0523, 0524, 0538 (0.5.x) | quinn-proto, quinn-udp | 0.11.16, 0.5.15 | 0.11.19, 0.5.16 | quinn-proto: not compiled for any target. quinn-udp 0.5.x: patched. |
| 0538 (0.6.x) | quinn-udp | 0.6.1 | 0.6.3 | Reachable: the vendored webrtc reads every ICE/WebRTC UDP datagram through `quinn_udp::UdpSocketState::recv` (farcooler-rtc, daemon, cli). Its requirement is raised to 0.6.3. |
| 0391, 0395-0406, 0410 | zstd, zstd-safe, zstd-sys | 0.14.0, 8.0.0, 2.1.0 | 0.14.5, 8.4.0, 2.2.0 | |
| 0486, 0386 | rustix, tokio | 1.1.4/1.1.5, 1.53.1 | 1.1.6, 1.54.2 | tokio deprecated `AsyncFd::new`; the one test caller uses `AsyncFd::register`, with a SAFETY note. |
| yanked | serde, serde_core, serde_derive, pin-project-lite, chacha20, wnaf, ecdsa, p521 | | current | |
| react-router (web client, the one production npm advisory) | react-router | 7.18.0 | 7.18.8 (pinned) | `npm audit --omit=dev` is 0 in relay, site and web. |

`rust-version` stays 1.85. The patched crates need Rust 1.89 at most, and the toolchain is pinned at 1.100.1. Raising the
declared version would switch on newer clippy lints across the whole tree (`collapsible_if`, `is_multiple_of`), which is a
separate change.

## Recorded as unreachable (`deny.toml` `ignore`)

- **RUSTSEC-2023-0071** (`rsa` 0.10.0-rc.18, Marvin): a timing attack on RSA private-key operations. russh's `ssh-key` pins
  the rc, with no patched release to move to. We never sign or decrypt with RSA (ed25519 and passkey P-256), so there is no private-key
  operation to time.

## Not changed: npm dev-only advisories

`npm audit` over the whole tree still reports vitest/tinypool, vite, wrangler's ws, zod, sharp, busboy and esbuild (relay 17,
site 14, web 13). All are dev tooling that does not ship; ov-1927's Dependencies section has the reasoning. CI audits what ships
(`--omit=dev`) so the check is red only for something a user could receive.

## CI

`ci.yml` has a `Dependency advisories` job (`dependency-audit`):

- `cargo deny` with `deny.toml`, on `Cargo.toml` and `crates/web/Cargo.toml` (two lockfiles). It checks advisories, yanked
  crates, wildcards, licenses and sources. cargo-deny has no severity threshold, so any new advisory fails it, which is
  stricter than "high".
- `npm audit --omit=dev --audit-level=high` in `services/{relay,site,web}`. It reads the lockfile and installs nothing.
- cargo-deny is pinned to 0.22.3. `--config` goes before `check` in that version; the draft's header had it after.
- All our crates are now `publish = false`, which clears the 13 wildcard errors ov-1927 called a policy artefact.
- Both workspaces pass locally: `advisories ok, bans ok, licenses ok, sources ok`.
- The job reads live advisory databases, so main can go red when a new advisory lands, with no change of ours. That is
  intended. `lane-gate.py` lists it as CI-only, so a landing on this machine is not held by a database it cannot read.
