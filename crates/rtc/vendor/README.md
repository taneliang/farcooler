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

Drop this copy and the patch once upstream releases the fix.

## rtc-sctp 0.21.1

`rtc-sctp-0.21.1/` is rtc-sctp 0.21.1 exactly as crates.io ships it, minus
its examples and dev-dependencies (its in-source `*_test.rs` modules are kept;
they build only under `cfg(test)`), used through `[patch.crates-io]`. The
pristine copy is its own commit; the fix (ov-1653) is in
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
