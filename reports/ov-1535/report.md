# ov-1535: the runner answers WebRTC and hands it to sshd

## Answer

- The runner keeps an outbound WebSocket to the relay (ov-1534's `/v1/rtc/runner`).
- It answers an enrolled device's offer with a WebRTC data channel, trickles candidates both ways, and splices the channel labelled `ssh` to its own sshd on `127.0.0.1:<ssh_port>`. That is where the Tailcat tunnel delivers today.
- It uses webrtc-rs 0.21.1 with two additions:
  - a fix to its driver, vendored (TURN packets waited about 200 ms each);
  - a small loopback shim that gives it TURN over TCP and TLS, which it lacks.

Met here, each by a test:

- a real SSH login through the channel, with the host key pinned;
- what listens, and when;
- the runner relayed over UDP, TCP and TLS, with no UDP to the TURN server;
- path and round-trip logging;
- direct on the LAN in under 2 s, 20 of 20, with a Developer ID signature.

Not met here, and why:

- **Direct through NAT by STUN.** It needs two networks.
- **The direct rate over 20 real sessions.** It needs ov-1534 deployed and ov-1536.
- **The firewall check on CI's notarized build.** It needs this change in a canary.
- **The Cloudflare numbers.** They need the TURN key. The test is ready: `cloudflare-turn-test.md`.

## Where the code is

| | |
|---|---|
| `crates/rtc/src/link.rs` | The WebSocket to the relay. It is outbound only, uses wss (or ws only to localhost), and carries the daemon token as a bearer. It answers `ping`, redials with backoff, and waits 10 min after a 401 or 403. |
| `crates/rtc/src/signal.rs` | The contract's messages, with every field bounded before use. |
| `crates/rtc/src/door.rs` | The enrollment check, one peer connection per session, trickle, the splice, and the path log. |
| `crates/rtc/src/ice.rs` | Turns `ice_servers` URLs into what webrtc-rs takes. TCP and TLS TURN go through a shim. |
| `crates/rtc/src/turn_tcp.rs` | The shim. |
| `crates/daemon/src/web_door.rs` | The daemon's part: enrollment is our `authorized_keys`, read fresh each time; the destination is sshd on loopback; the pairing comes from `push.json`. |
| `crates/rtc/vendor/` | webrtc-rs 0.21.1, pristine in one commit, with the driver fix in this one. |

## TURN over TCP and TLS: a shim, not a patch or libdatachannel

webrtc-rs skips every `turns:` and `?transport=tcp` server (`turn_relayer.rs:272-279`). Its sans-IO TURN client is fed only by the driver's UDP sockets.

**What the shim does.** For each TCP or TLS TURN server in a session's `ice_servers`, the runner binds a UDP socket on 127.0.0.1. It hands webrtc-rs `turn:127.0.0.1:<port>?transport=udp`, with the real server's credentials. The shim carries each datagram to the real server over TCP or TLS, framed as RFC 8656 section 12.5 asks (ChannelData padded to 4 bytes), and back. TLS uses rustls on `ring` with the web's public roots, the crypto the workspace already builds. The library's TURN client runs unchanged.

**Why not patch webrtc-rs.** TCP would need stream sockets, framing, reconnects and TLS inside the driver's poll loop, which is built around UDP. That would be a large patch to carry in a vendored copy until upstream took it. The shim is 344 lines including tests, sits outside the library, and is deleted when upstream adds TCP. An upstream issue is worth filing, but nothing here waits for it.

**Why not libdatachannel.** It supports TURN over TCP and TLS. But it brings C++ (libjuice, usrsctp, and OpenSSL or Mbed TLS), a cross-compile per target, and an FFI boundary, all at the runner's network entry. It would also add a second native toolchain just as the cutover removes Go.

**What the shim costs.**

- One extra loopback hop: echo through TCP and TLS measured 0.16 to 0.26 ms here, the same as UDP.
- One UDP port on 127.0.0.1 per TCP or TLS server per session, at most 4, closed with the session.
- Only this machine can reach that port. A local process that sends to it would still need the session's TURN credentials, and the shim opens at most 8 connections, all to the one server it was made for.

## What listens, and for whom (shown by `tests/what_the_runner_listens_on.rs`)

- **Before an offer, nothing.** The relay link is outbound. Counted with `lsof` on the test process.
- **An offer from a device not enrolled here** is answered `end not_enrolled`. It opens no UDP port and no TCP listener (also counted with `lsof`).
- **An enrolled device's offer** gets one UDP socket on `0.0.0.0` with an ephemeral port. mDNS is off, so there is no multicast socket, and there is no ICE-TCP listener.
- **The port answers only that session's credentials.** The test sends hand-built ICE checks to it:
  - a check with the session's ufrag and password is answered (the control);
  - a wrong ufrag is not;
  - the right ufrag signed with the wrong password is not;
  - a second live session's credentials are not.
- **The port closes with the session.** Shown after the browser's `end`, after the device's line is revoked (re-checked every 10 s), and when no channel opens within the open timeout. After `end`, the old credentials are no longer answered.
- **Offers past `max_sessions` (16)** are answered `end busy`.

Mutation check: when the door admits every offer, `nothing_listens_before_an_offer_or_for_a_device_not_enrolled` goes red.

## A real SSH login (shown by `tests/a_browser_logs_in_through_the_channel.rs`)

- The test starts a real unprivileged `/usr/sbin/sshd` on loopback, with a throwaway host key and user key.
- The browser is a second webrtc-rs peer offering a channel labelled `ssh`. A real OpenSSH `ssh` client dials it through a loopback port spliced to that channel. Every byte of the login crosses ICE, DTLS and SCTP to the door, then the door's splice to sshd.
- The host key is pinned with `StrictHostKeyChecking=yes` and a one-line known_hosts. The login runs `echo`, and sshd logs `Accepted publickey`.
- A second test pins a different host key, and the login fails with "Host key verification failed".
- CI installs sshd for the workspace run, so both tests run there.
- Not Chromium: the web client's own data channel is ov-1536.

## Paths

| Path | How shown | Result |
|---|---|---|
| Host, loopback | `a_browser_logs_in…`, every listening test | passes |
| **Direct on the LAN**, both sides on real interfaces | `tests/direct_paths.rs`, run by `scripts/rtc-direct.sh` | see the firewall section: **20 of 20 under 2 s** signed, 1 of 5 unsigned |
| **Relayed by TURN over UDP**, runner relay-only | `tests/relayed_paths.rs`, run by `scripts/rtc-paths.sh` against pion/turn | passes; echo median 0.20 ms |
| **Relayed by TURN over TCP**; the server has **no UDP listener** | same | passes; `wire=tcp`; echo median 0.26 ms |
| **Relayed by TURN over TLS**; no UDP listener; checked against the test's CA | same | passes; `wire=tls`; echo median 0.18 ms |
| TLS to a server whose certificate is not trusted | same | no path, as it should be |
| Both sides relayed over UDP | same | passes; echo median 0.20 ms |
| TCP and TLS with the door on `0.0.0.0`, as in production (one manual run) | same tests with `Network::Interfaces` | pass; 0.25 and 0.16 ms |
| **Direct through NAT by STUN** | **not shown** | needs a second network (see below) |

**"All UDP blocked on the runner side", precisely.** In the TCP and TLS runs, the TURN server has no UDP socket, the runner is relay-only, and its only TURN server is the shim. So the runner's one way out is the stream. The machine's UDP was not blocked by a packet filter; on this Mac that would also cut the live app's traffic. The Cloudflare test repeats the same arrangement against `turns:turn.cloudflare.com:443`.

**STUN through NAT is not shown.** STUN URLs go to webrtc-rs unchanged, and the URL tests cover their parsing. Showing a server-reflexive pair needs the browser on a different network from the runner, or a NAT that hairpins. Both peers here share one NAT, and ICE rightly prefers the host pair. It will show up in the path log of the first real sessions (below).

## The macOS firewall and a signed `farcoolerd`

This Mac's Application Firewall is on, with "automatically allow downloaded signed software" enabled. `tests/direct_paths.rs` runs 20 sessions with the door and the stand-in browser both on real interfaces. Each must open its channel on a `host` pair within 2 s.

| Test binary | Result |
|---|---|
| Unsigned (as cargo builds it) | **1 of 5**; the other 4 timed out at 30 s |
| Signed locally with `Developer ID Application (H6A2TRW47J)`, hardened runtime, **not notarized** | **20 of 20**, opened in 424 to 807 ms (median 628 ms); echo median 0.11 to 0.29 ms per run |

`scripts/rtc-direct.sh --sign "<identity>"` reproduces the signed run.

So a Developer ID signature is enough for the firewall here, and notarization is not needed for it. This item still needs one more run after this lands: CI's notarized build. CI already signs `farcoolerd` with Developer ID and the hardened runtime inside the app bundle (`canary.yml`; the installed Canary's `farcoolerd` shows `Authority=Developer ID Application`). Once a canary carries this change, run 20 sessions against that binary.

**If the runner ships outside the app bundle.** No workflow signs a standalone macOS `farcoolerd` today; only the bundle is signed. That needs a step in `release.yml` and `canary.yml`: `codesign --options runtime` plus `notarytool` on a zip of the bare binary. It belongs with the ticket that removes the native apps. It is not done here.

## Path and round-trip log

On connect, the door logs one line:

```
web session connected session=… device=<client_id> path=host|srflx|prflx|relay wire=udp|tcp|tls rtt_ms=… connect_ms=…
```

On end, another:

```
web session ended … reason=… path=… wire=… rtt_ms=… held_s=…
```

- `path` is `relay` when either end of the selected pair is relayed.
- `wire` says how the runner reaches its own TURN server, so the shim's `127.0.0.1` never shows as the server.
- `rtt_ms` is the ICE round trip on the selected pair, refreshed every re-check.

**The direct rate over 20 real sessions is not measured.** Real sessions need the relay's signaling deployed (ov-1534) and the web client on WebRTC (ov-1536). Once both are live, count `path=` over the first 20 `web session connected` lines in the runner logs.

## Found and fixed during review

1. **A stalled peer made the runner buffer sshd's output without limit.**
   - webrtc-rs's `send` never blocks unless a send-buffer limit is set, and none was.
   - Measured with the TURN server frozen by SIGSTOP mid-session: the runner accepted **13.9 GB in 3 s** from a fast sshd and held it in memory. A frozen tab or a dead network would run the runner out of memory.
   - Fix: a 1 MiB limit (`door.rs`, `SEND_BUFFER`). Past it, the splice stops reading sshd, and TCP pushes back on sshd. In the same run, sshd wrote 0 bytes after the stall.
   - Test: `a_stalled_peer_does_not_make_the_runner_buffer_sshds_output`. It goes red with the limit removed.
2. **The relay link could wedge.**
   - The link's loop is the only reader of the door's outbound queue, and it calls `Door::handle`. Refusing an unenrolled offer awaited a send on that same queue, so with the queue full the link would wait on itself forever.
   - It now uses `try_send`, as the `busy` refusal already did. No test: it needs 256 queued messages at the same instant.
3. **The splice noticed sshd closing up to 200 ms late,** because it polled. It now awaits the task.

Also in this change: `engine_stuck.rs` needs an explicit `sum::<Duration>()`, because the new dependencies add a second `Sum` impl that makes the inferred type ambiguous. Clippy fixes in the new tests: none changes behavior.

## Known, not fixed

- **Relayed sessions take 3.4 to 5 s to open**, against 0.4 to 0.8 s direct.
  - The debug log shows why. The first ICE checks go out before the TURN permission exists, and the server drops them. ICE retransmits about 1.6 s later. Then each DTLS and SCTP handshake step takes about 200 ms on a relayed path.
  - The 200 ms is the same driver-wake delay as the vendored fix, on a path that fix does not reach. Keystrokes are unaffected: echo is 0.2 ms once open.
  - Worth a follow-up in the vendored driver. Not needed for any acceptance item.
- **The logged `rtt_ms` reads about 200 or 400 ms when the stand-in browser is also relayed through webrtc-rs.** With only the runner relayed it reads 0.35 to 0.8 ms, and data echo is 0.2 ms either way. It is the stand-in's own delay answering checks. A real browser's TURN does not have it, but read relayed `rtt_ms` with that in mind until real sessions confirm it.
- **Remote candidates.** A device's trickled candidates make the runner send ICE checks to whatever addresses they name, at most 64 per session. That is inherent to ICE. Only an enrolled device's session gets this far, and the checks carry nothing but STUN.
- **The relay names the device.** The runner trusts the relay's `device.fingerprints` and checks them against its own `authorized_keys`. A compromised relay could name an enrolled key, but it still cannot complete SSH without that key's private half, and it cannot pass the browser's host-key pin. This is the threat model in ov-1502 section 4.

## Commands

```sh
export CARGO_BUILD_JOBS=6 CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target"
cargo test -p farcooler-rtc                        # unit, listening, real-sshd login, link
scripts/rtc-paths.sh                               # relayed UDP/TCP/TLS, untrusted TLS, both relayed, stalled peer (needs Go)
scripts/rtc-direct.sh --sign "Developer ID Application: …"   # 20 direct LAN sessions, signed
cargo test -p farcooler-daemon --lib web_door      # enrollment from real authorized_keys lines
```

`cargo clippy -p farcooler-rtc -p farcooler-daemon --all-targets -- -D warnings` is clean. These tests were run on macOS only. CI's Linux run is the first on Linux; the listening tests use `lsof`, which GitHub's Ubuntu image ships.
