# ov-1543: WebRTC proven on Cloudflare, and capped

## Answer

| Acceptance item | Result |
|---|---|
| Relayed through real Cloudflare TURN over UDP, TCP and TLS 443: echo median under 40 ms over 100, and 20 of 20 allocations, each wire | **Met.** Two recorded runs, every wire 20 of 20. Echo median 15.2 to 15.8 ms. It took four fixes, below. |
| A relayed session opens in under 2 s median over 20 | **Met: 0.33 to 0.52 s median** per wire. It was 3.65 s. Where the time went, step by step, is below. |
| A real session between two networks connects direct by STUN; the direct rate over 20 real sessions | **Not met: no second network is reachable from this lane, and ov-1536 is not on main.** Shown instead: the runner learns its public address from Cloudflare's STUN from behind this network's NAT. |
| Idle limit, hard lifetime, per-device cap, TURN host allowlist, each shown by a test that fails with the check removed | **Met.** Four tests; each went red with its check removed. |
| CI's signed, notarized `farcoolerd` admitted by the firewall for incoming UDP, 20 of 20 | **Met: 20 of 20, recorded three times.** CI build 6288, taken from the update feed and not installed. |

Recorded output, committed here:

- `cloudflare-run-1.txt` and `cloudflare-run-2.txt`: the three wires and the STUN check.
- `firewall-ci-farcoolerd.txt`: CI's build, with its signature and notarization checks.
- `local-turn-paths.txt` and `direct-lan.txt`: the ov-1535 local suites, re-run on this change.
- `probes/`: the two probes that found Cloudflare's lost ports.

No credential is in any of them (checked by searching each file for the username and credential), and neither is this network's public address.

## Cloudflare, by wire

Two runs, 20 fresh allocations per wire each. The runner is relay-only and has one TURN URL; for TCP and TLS its only way out is the loopback shim's stream. The stand-in browser is relayed over UDP, so the echo crosses two relay legs.

| Wire | Allocations opened | Echo p50 / p90, ms | Open median, ms |
|---|---|---|---|
| UDP | 20/20, 20/20 | 15.2 / 20.9, 15.8 / 19.5 | 495, 489 |
| TCP | 20/20, 20/20 | 15.3 / 16.7, 15.7 / 22.4 | 519, 521 |
| TLS, 443 | 20/20, 20/20 | 15.5 / 16.4, 15.8 / 17.6 | 329, 333 |

The ICE round trip on the relayed pair reads 13.5 to 18.9 ms. Through ov-1535's code it read 200 to 405 ms.

Echo at about 15 ms is two relay legs through Cloudflare's nearest site. ov-1502 measured 190 ms on stock webrtc-rs; ov-1535's driver fix had already removed that before this ticket. The first run here only confirms it.

### What it took

**1. The test could never have passed.** ov-1535's test gathered on 127.0.0.1 (`Network::Loopback`), and a socket on loopback cannot send to Cloudflare: "Can't assign requested address", 0 of 20. Both peers now gather on the real interfaces. Its local-server check passed only because that server was on loopback too.

**2. Cloudflare never answers some source ports.** With that fixed, UDP opened 18 or 19 of 20. The failing allocation's Allocate went unanswered through all 7 retransmits (7.8 s). Signing the binary changed nothing, so it was not the firewall. Two probes (`probes/`) sent a bare Allocate or Binding from 100 fresh source ports each:

| To | Never answered, of 100 |
|---|---|
| `turn.cloudflare.com` (141.101.90.1) UDP :443, Allocate | 3 |
| same, UDP :3478, Allocate | 14 |
| same, Binding, :443 / :3478 | 7 / 17 |
| `stun.cloudflare.com` (162.159.207.0) :3478, Binding | 0 |
| `stun.l.google.com` :19302, Binding | 0 |
| `turn.cloudflare.com` over TCP :80, TCP :3478, TLS :443 (60 each) | 0, 0, 0 |

A port was either answered the first time, in about 8 ms, or never. So this network and its NAT are fine. Cloudflare's TURN address drops some five-tuples outright; Binding and Allocate are dropped alike. The likely mechanism is a load balancer hashing those flows to a dead backend, but the cause is Cloudflare's, and I can only show its shape.

The library has one socket per interface, so one dead port cost the whole allocation. **Fix:** UDP TURN now goes through the loopback shim too (`turn_tcp.rs`, `Wire::Udp`).

- The shim sends from a port of its own.
- If the server has not answered within 400 ms, it also sends from a fresh port, and so on up to 4 ports.
- The first port answered carries the flow, and the others close.
- Nothing is allocated before that first answer (an Allocate without credentials is refused with 401), so no allocation is left behind on a closed port.

In the debug runs it rescued 1 to 3 allocations per 20 sessions. Unit tests cover it with a server that ignores the first two ports. A third test checks the shim gives up after 4. With the race removed, two of the three fail.

TCP and TLS never lost a port. Their two misses in the first run were the stand-in browser's own single UDP allocation. The stand-in now gets every UDP URL Cloudflare offers, as a real browser gets all of them.

**3. Our own allocations were never released.** After the race, about 1 door allocation in 300 was refused with **437, Allocation Mismatch**: Cloudflare already held an allocation on that five-tuple.

Cause, ours since ov-1535: when a session ended, the door spawned `pc.close()` and dropped the shims in the same instant. The TURN client's Refresh with lifetime 0 had no way out, so every shimmed allocation (TCP and TLS too) stayed on Cloudflare for its full 10 minutes. A new port whose five-tuple met one of them got 437.

Two fixes:

- The close task now owns the shims and drops them 250 ms after `pc.close()`, so the releases go out (`door.rs`, `RELEASE_GRACE`).
- RFC 8656 section 7.2 says to answer a 437 by trying another five-tuple. Until an allocation is granted, the UDP flow drops a 437, opens a fresh port and resends the Allocate. The client never sees the 437. A unit test covers it with a server that holds an allocation on the first port.

**4. The open time.** See the next section.

## Where the 3.4 to 5 s went

Timings from the debug log of one UDP session through Cloudflare, from the offer:

| Step | ov-1535 | Fix 1 alone | Now |
|---|---|---|---|
| TURN allocation granted | +19 ms | +18 ms | +20 ms |
| ICE connected | +2.06 s | +2.03 s | +0.23 s |
| DTLS done (4 flights) | +3.07 s (0.82 s for DTLS) | +2.26 s (0.23 s) | +0.50 s (0.25 s) |
| SCTP INIT answered | about 175 ms later | 173 ms later | 27 ms later |
| Channel open, median of 20 | 3.65 s | 2.45 s | 0.49 s |

Three causes, two of them in the vendored driver (`crates/rtc/vendor/README.md`):

1. **Relayed packets read late.** A relayed packet reaches the relayer's read queue only when `poll_event` turns the TURN client's data event into a read, and the loop ran that after `poll_writes`. So every reply to a relayed packet (each ICE check's response, each DTLS flight) waited for the next driver wake, about 200 ms. ov-1535's inbound fix read that queue before it was filled, so it never fired. **Fix:** drain the relayer's events first. Relayed ICE round trips went from 200–400 ms to 15 ms, and DTLS from 0.82 s to 0.23 s.
2. **Writes made by events and reads went out late.** DTLS connected starts SCTP's INIT, and a DCEP OPEN is answered with an ACK. Both are made after `poll_writes`, so they waited for the next wake, about 175 ms each. **Fix:** write once more after reading. Measured alone, without this fix the median is 824 ms; with it, 502 ms.
3. **The browser's own 2 s.** webrtc-rs, as the controlling side, will not nominate a relayed pair until 2 s after checks start (`relay_acceptance_min_wait`, after pion). That was the 2 s before "ICE connected".
   - The runner answers, so it is controlled and never nominates: this wait is the browser's policy, not the runner's.
   - The stand-in browser in these measurements now nominates at once. Chrome has no per-type wait like this one, but the real number for a browser waits on ov-1536.
   - The local-server suite still uses webrtc-rs's defaults, and opens in 2.23 s there.

What is left, about 0.5 s on UDP, is:

- one 200 ms ICE check interval, because the first check reaches the peer's relay before its permission exists;
- DTLS's two round trips and its P-256 work in a debug build;
- SCTP and DCEP.

TLS opens fastest (0.33 s) because the shim's stream is up before the first check.

The direct LAN path got faster too: 20 of 20, median 407 ms, against 628 ms in ov-1535 (`direct-lan.txt`).

## Direct through NAT by STUN

**Not met.** It needs a peer on another network, and this lane has none. `carl` does not answer SSH (it timed out). `calypso` is an armv6 Linux board on the same tailnet; building webrtc-rs for it, and showing it sits behind a different NAT, is a project of its own. Both peers on this Mac share one NAT, and ICE rightly prefers their host pair.

**The direct rate over 20 real sessions is not measured either.** It needs ov-1536 (the web client on WebRTC) on main, and it is not. Once it is, count `path=` over the first 20 `web session connected` lines in a runner's log.

**Shown instead**, by `the_runner_learns_its_public_address_by_stun` against Cloudflare's real STUN server:

- the runner trickles a server-reflexive candidate;
- its address is none of the machine's own, and not a private, loopback, link-local or CGNAT address;
- so the runner learned its public mapping through this network's NAT.

That is the runner's half of a direct path between networks. The other half, a remote peer reaching that mapping, depends on the remote NAT. The test prints no address.

## Limits on a session (`door.rs`, `ice.rs`)

| Limit | Default | Ends with | Test (`tests/session_limits.rs`) |
|---|---|---|---|
| No byte either way | 1 h (`IDLE`) | `end idle` | `a_quiet_session_ends_idle_and_a_busy_one_does_not` |
| From the offer, however busy | 24 h (`LIFETIME`) | `end lifetime` | `a_session_ends_at_its_lifetime_however_busy` |
| Sessions per device at once | 4 (`MAX_PER_DEVICE`) | `end device_busy` | `one_device_holds_at_most_its_cap_and_another_still_gets_in` |
| STUN and TURN hosts | `stun.cloudflare.com`, `turn.cloudflare.com` | server skipped and logged | `the_runner_dials_no_turn_server_off_its_allowlist`, and `ice::only_hosts_on_the_allowlist_are_used` |

- **Idle.** Every byte in either direction restamps the clock, so a terminal whose program writes stays up while nobody types. The test keeps a session busy for three idle limits, then checks it ends about one limit after the last byte.
- **Lifetime.** The test sends a keystroke every 100 ms and checks the session still ends at 1.5 s. Past 24 h, a new offer re-runs every check the first one passed.
- **Per device.** It is counted by the `client_id` the enrollment check returns. `max_sessions` (16) still caps the runner. The test fills one device's cap, is refused, lets another device in, frees a slot, and takes it.
- **Allowlist.**
  - It applies to every URL in `ice_servers` before anything is bound or dialed. Names compare without case and without a trailing dot; an IP address is used only if it is listed as written.
  - The door-level test names a TURN server on 127.0.0.1 and checks that no connection arrives. As a control, the same offer with `127.0.0.1` allowed does connect.
  - The unit test also refuses `10.0.0.1:22`, `169.254.169.254`, `[::1]`, `internal.example.com` and `turn.cloudflare.com.evil.example`.
  - "Unless configured otherwise": `FARCOOLER_RTC_ICE_HOSTS` in the daemon's environment, a comma-separated list or `*` (`web_door.rs`). Only a relay that hands out its own servers needs it. The local-server tests set it to `127.0.0.1,localhost`. The untrusted-certificate test does too, so the only thing refusing it there is the certificate.

**Each check removed, its test goes red** (run by hand, then restored byte for byte):

| Check removed | Result |
|---|---|
| idle: never break `IDLE` | `a_quiet_session…` FAILED |
| lifetime: arm disabled | `a_session_ends_at_its_lifetime…` FAILED |
| per device: cap `usize::MAX` | `one_device_holds…` FAILED |
| allowlist: check skipped | `the_runner_dials_no_turn_server…` FAILED |
| UDP race: never open another port | `a_udp_server_that_never_answers…` and `…answers_no_port…` FAILED |

## The firewall and CI's `farcoolerd`

`tests/a_signed_runner_binary.rs`, run by `scripts/rtc-runner-firewall.sh --sign "<id>" <farcoolerd>`:

- It runs the given `farcoolerd` as a runner would, with a scratch `HOME` and `FARCOOLER_HOME`. With `FARCOOLER_HOME` set, the daemon enrolls into `<FARCOOLER_HOME>/ssh/authorized_keys`, so nothing of the owner's is read or written.
- It enrolls a throwaway key through the real fence writer.
- It stands in for the relay on `ws://127.0.0.1`, and for the browser on the real interfaces with no STUN or TURN. So the only path is direct UDP between two host candidates.
- The browser side is the test binary, which the script signs, so it is the runner's half under test.

The binary is CI's own, build 6288 at commit 0c75eea, the first canary with ov-1535:

- taken from the update feed's DMG and not installed;
- `Developer ID Application (H6A2TRW47J)`, with the hardened runtime;
- `spctl` says `accepted, source=Notarized Developer ID`, and the stapled ticket validates.

Result, three runs: **20 of 20 opened within 2 s**, median 405 to 607 ms. In the recorded run the runner itself logged `path=host` for all 20. ov-1535's unsigned test binary got 1 of 5 in the same arrangement, so the firewall does hold an unsigned one; a Developer ID signature is what admits it.

No CI step is missing for the app bundle. The note from ov-1535 still stands: a standalone `farcoolerd` outside the bundle has no signing step. Nothing changed the firewall's settings.

## What listens, changed

- **UDP TURN now uses a shim**, like TCP and TLS. That is one more UDP port on 127.0.0.1 per UDP TURN server per session (at most 6 shims, up from 4), closed 250 ms after the session.
- **Each UDP flow** opens up to 4 outbound ports on `0.0.0.0` while it races, then keeps one. Each is connected to the server's address, so the kernel drops datagrams from anywhere else.
- Everything else in ov-1535's list is unchanged, and `what_the_runner_listens_on` passes.

## ov-1535's "known, not fixed", now

- Relayed sessions taking 3.4 to 5 s: fixed (above).
- `rtt_ms` reading 200 to 400 ms with both sides relayed: fixed. It reads 0.23 ms on the local server and 14 to 19 ms through Cloudflare.

## Not done here

- **The landing check's quarantine.** The landing gate failed on two entries in `.config/quarantine.txt` that expired on 2026-11-29 (ov-1220 and ov-1248). This branch first removed them (ov-1248 is done, its cause fixed in ov-1250; ov-1220 was cancelled; both tests passed 5 of 5 together at load about 14). Main meanwhile renewed both to 2026-12-06 in ov-1544, so on rebase this branch takes main's file and no longer touches the quarantine. Whether to drop the two entries early is left to ov-1544's owner; the evidence above says they can go.
- **`scripts/landing-policy-test.py`** fails 3 of 26 in this lane, and all 26 pass with the engine's `FARCOOLER_*` variables removed. So the failures come from the lane's environment, not this change.

## Commands

```sh
export CARGO_BUILD_JOBS=6 CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target"
cargo test -p farcooler-rtc                               # unit, limits, listening, real-sshd login, link
FARCOOLER_RTC_TURN_CREDENTIALS=<file> scripts/rtc-cloudflare.sh --sign "<id>"   # Cloudflare, 3 wires + STUN
scripts/rtc-runner-firewall.sh --sign "<id>" <farcoolerd>  # a given farcoolerd through the firewall
scripts/rtc-paths.sh                                      # local TURN server (needs Go)
scripts/rtc-direct.sh --sign "<id>"                       # direct LAN
python3 reports/ov-1543/probes/udp_probe.py turn.cloudflare.com 443 100 <LAN address> 3   # Allocate probe; 1 for Binding
```

`cargo clippy -p farcooler-rtc -p farcooler-daemon --all-targets -- -D warnings` is clean. All of this ran on macOS only.
