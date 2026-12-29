# Vendored crates

## webrtc 0.21.1

`webrtc-0.21.1/` is webrtc-rs 0.21.1 exactly as crates.io ships it, minus
its examples, tests and dev-dependencies (their sources are not copied), and
used through `[patch.crates-io]` in the workspace `Cargo.toml`.

It carries one fix, in `src/peer_connection/driver.rs`, kept out of the
pristine copy's commit so `git log -p` on this folder shows it alone. Upstream,
a relayed packet waited for the driver's next wake, about 200 ms on an idle
connection, in both directions:

- **Out.** `poll_writes` drains the TURN relayer first (step 1.b) and only
  then hands it the core's packets (step 1.c). The fix drains it again after
  1.c.
- **In.** `handle_read` unwrapped a packet from the TURN server but left it
  for `poll_reads`, which runs after `poll_writes`, so the reply waited for
  the next wake. The fix hands it to the core at once, as a direct UDP read is.

Measured through a loopback TURN server: a keystroke's echo took 202 ms on
every relayed path before the fix, and 0.2 ms after.

Two more, in the same file (ov-1543), for the steps of opening a relayed
session rather than for keystrokes:

- **In, again.** The ov-1535 inbound fix read the relayer's queue straight
  after `handle_read`, but a relayed packet reaches that queue only when
  `poll_event` turns the TURN client's `DataIndicationOrChannelData` event
  into a read, so the queue was always empty there. It now drains the
  events first. Every relayed handshake step (an ICE check's reply, each
  DTLS flight) had waited for the next wake.
- **Writes made by events and reads.** DTLS connected starts SCTP's INIT; a
  DCEP OPEN is answered with an ACK. Those are made in `poll_events` and
  `poll_reads`, after `poll_writes`, so they too waited for the next wake.
  The loop now writes once more after reading.

Measured through Cloudflare TURN over UDP, medians over 20 sessions. With a
stand-in browser on webrtc-rs's defaults, which waits 2 s before it will
nominate a relayed pair: 3.65 s before, 2.45 s with the first fix. With one
that nominates at once, as the measurements now use: 0.82 s with the first
fix alone, 0.50 s with both. Relayed ICE round trips read 200 to 400 ms
before, 15 ms after. reports/ov-1543 has the runs.

One more, in the same file and in `peer_connection/mod.rs` and `Cargo.toml`
(ov-2199): each UDP socket asks for a 4 MB receive buffer
(`bind_udp_socket`, on `socket2`). Upstream takes the OS default, and a burst
of SCTP DATA on a fast path overflows it. Measured on Linux over loopback, 50
runs each of `the_next_page_goes_on_with_every_byte_in_place` (a few megabytes
each way), with and without it in turn, at a load of about 17 on 12 cores: a
median 328 datagrams lost a run with the default 208 KB and none with 4 MB; the
median run took 3.7 s and 1.2 s, the longest 7.3 s and 3.2 s. Linux grants no
more than `net.core.rmem_max`, which is often the default itself. None of this
has run on a Mac: what macOS drops by default, and whether it grants 4 MB, are
not measured.
`tests/it/a_burst_waits_to_be_read.rs` holds it. Moving to 0.21.4 drops this
too, unless upstream sizes the buffer by then; we have not checked.

Upstream has since released the fix: webrtc 0.21.4 (2026-12-14) drains the
relayer again after the core's writes, hands relayed data to the core before
the loop sleeps, and writes again after reading. That is from reading its
source; we have not measured it. Drop this copy by moving to 0.21.4 or later.

## rtc-sctp 0.21.1

`rtc-sctp-0.21.1/` is rtc-sctp 0.21.1 exactly as crates.io ships it, minus
its examples, dev-dependencies and `*_test.rs` files, used through
`[patch.crates-io]`. The test files are the one exception to the copy being
pristine (ov-2001): our builds never compiled them, so they and the five
`mod` lines naming them are deleted. The `cfg(test)` blocks inside other files
stay as upstream has them. The copy as shipped is its own commit; the fix
(ov-1653) is in
`src/association/mod.rs` and `src/association/timer.rs`, each part marked
"Patched (farcooler ov-1653)".

The runner holds a web session whose ICE failed, so a phone that slept, or
changed network in a pocket, can move it with an ICE restart rather than sign
in again (crates/rtc's door, `GRACE`). While it is held the runner's SCTP has
DATA in flight to nobody (terminal output, sshd's keepalives) and backs its
retransmission timer (T3-rtx) off: 1, 2, 4, 8, 16, 32 s and on, up to a
minute. Upstream, two things then kept a path that came back from carrying
anything:

- **T3 stopped for good.** `max_t3_rtx_retrans` defaulted to 5, against the
  field's own comment ("Defaults to unlimited"). The sixth expiry, about a
  minute in, took the failure branch, which logs and does not re-arm the
  timer, and the lost DATA, with everything ordered behind it, was never sent
  again. The default is now unlimited.
- **The backoff outlived the outage.** With the path back, the next
  retransmission still waited out the backed-off RTO. The page gives a moved
  connection 8 s to carry something (`HEARD_WAIT_MS`) before it makes a fresh
  session, which on Safari needs a click for the passkey. Now, when a packet
  arrives from the peer while DATA is in flight and T3 has expired twice or
  more in a row with nothing acknowledged, the backoff is dropped (the RTO
  goes back to the one the measured RTT gives) and T3 fires at once. Asked
  before the packet's chunks are handled, since its SACK may acknowledge DATA
  sent since the path came back and so reset the count.

Measured in `crates/rtc/tests/it/a_network_change_restarts_ice.rs`, a session
writing every 200 ms, held with no path, then moved: after 8 s held, a
keystroke's echo took 5.1 s upstream and 0 ms patched; after 68 s, 25 s
upstream (53 s with only the first fix) and 1.0 s patched.

Drop this copy once upstream re-arms T3 and resets its backoff on a path
that came back.

## Text to file upstream

Checked against the 0.21.4 crates and the default branches on 2026-12-19.

### TURN flush: nothing to file

webrtc 0.21.4 has the fix (above), so a report now would be about a fixed bug.
If a measurement on 0.21.4 still shows the delay, file this at
<https://github.com/webrtc-rs/webrtc/issues>:

> **Relayed (TURN) packets wait for the driver's next wake**
>
> On a relayed candidate pair, packets can sit in the TURN relayer until the
> peer connection driver next wakes, about 200 ms on an idle connection, in
> both directions. Outbound: `poll_writes` drains the relayer before the
> core's writes queue packets into it. Inbound: a packet unwrapped by the
> relayer must reach the core, and the core's reply be written, before the
> driver sleeps. Writes made while handling events and reads (SCTP INIT, DCEP
> ACK) need a further write pass. In 0.21.1, over a loopback TURN server, an
> echo took 202 ms; with all three fixed, 0.2 ms.

### T3-rtx: file this

At <https://github.com/webrtc-rs/rtc/issues>:

> **rtc-sctp: a data channel does not recover after a path outage (T3-rtx stops, and backoff outlives the outage)**
>
> While a path is down (ICE restart, network change, sleeping device) with
> DATA in flight, two things keep the association from carrying anything once
> the path is back. Both are in 0.21.4.
>
> 1. `TimerConfig::default()` sets `max_t3_rtx_retrans` to
>    `PATH_MAX_RETRANS` (5), though the field's doc says "Defaults to
>    unlimited". The sixth expiry, about a minute in, reaches
>    `on_retransmission_failure`, which only logs for T3-rtx, and
>    `handle_timeout` does not re-arm the timer. The lost DATA, and everything
>    ordered behind it, is not retransmitted by T3 again. Suggested fix:
>    default to `NO_MAX_RETRANS`.
> 2. When the path returns, the next retransmission still waits out the
>    backed-off RTO, up to 60 s. Suggested fix: when a packet arrives from the
>    peer while DATA is in flight and T3-rtx has expired at least twice with
>    nothing acknowledged, set the RTO back to the one the measured RTT gives
>    and fire T3-rtx at once. Check this before handling the packet's chunks,
>    since its SACK may reset the count.
>
> Measured on 0.21.1 with a session writing every 200 ms, held with no path
> and then moved: after 8 s, an echo took 5.1 s before and 0 ms after; after
> 68 s, 25 s before (53 s with only fix 1) and 1.0 s after. We have the two
> fixes as a small patch and can open a pull request. We have not run these
> measurements on 0.21.4, whose RACK/probe timers are newer than what we ran.
