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

Drop this copy and the patch once upstream releases the fix.
