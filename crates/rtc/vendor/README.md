# Vendored crates

## webrtc 0.21.1

`webrtc-0.21.1/` is webrtc-rs 0.21.1 exactly as crates.io ships it, minus
its examples, tests and dev-dependencies (their sources are not copied), and
used through `[patch.crates-io]` in the workspace `Cargo.toml`.

It carries one change, in its own commit so `git log -p` on this folder shows
it alone: `PeerConnectionDriver::poll_writes` drains the TURN relayer again
after the core's packets are handed to it. Upstream drains the relayer first
(step 1.b) and only then passes the core's writes to it (step 1.c), so a packet
bound for a relayed candidate sat in the TURN client until the driver next
woke. Measured through a loopback TURN server: a keystroke's echo took 202 ms
on every relayed path before the change.

Drop this copy and the patch once upstream releases the fix.
