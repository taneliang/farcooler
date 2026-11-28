# ov-1535: the runner relayed through Cloudflare TURN

The test behind the ticket's last acceptance item: with the runner relayed through Cloudflare TURN over UDP, and over TCP or TLS on 443, keystroke echo is under 40 ms median over 100 echoes, and 20 of 20 allocations succeed.

The test is `crates/rtc/tests/cloudflare_turn.rs`. It is `#[ignore]`d because it needs credentials. The builder holds no TURN key, so the orchestrator runs it.

## What it does

It runs once per way the runner can reach Cloudflare: `udp`, `tcp` and `tls`.

1. It picks the one TURN URL Cloudflare offered for that wire, preferring port 443. For `tls` it fails unless the URL is on 443.
2. It runs 20 sessions. Each one is a fresh peer connection, so a fresh TURN allocation.
   - The door is relay-only and gets only that one URL. For `tcp` and `tls`, the only way it can reach Cloudflare is the loopback shim's stream, so nothing the runner sends to Cloudflare is UDP.
   - The stand-in browser is relay-only too, through Cloudflare over UDP. Neither side then needs this Mac's firewall to admit incoming UDP. The echo crosses two relay legs, so it is a conservative number.
   - A session counts only if its channel opens and the door reports `path = relay` on the expected wire.
3. On the first session, it sends 10 warm-up keystrokes, then 100 one-byte keystrokes. Each waits for its echo from a TCP echo server standing in for sshd. It prints min, p50, p90 and max.
4. It asserts all 20 sessions opened and the echo median is under 40 ms.

It prints neither the username nor the credential.

## Running it

1. Mint short-lived credentials into a file. The endpoint and body are the same ones the relay uses (`services/relay/src/turn.ts`, ov-1534). The orchestrator does this step, with the key it holds:

   ```sh
   umask 077
   curl -sf -X POST \
     -H "Authorization: Bearer $TURN_KEY_API_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"ttl": 3600}' \
     "https://rtc.live.cloudflare.com/v1/turn/keys/$TURN_KEY_ID/credentials/generate" \
     > "$FARCOOLER_SCRATCH/cf-turn.json"
   ```

   The test also accepts the relay's own `ice_servers` message, or `{iceServers: [...]}`.

2. Run all three wires, with this repository's cargo settings:

   ```sh
   FARCOOLER_RTC_TURN_CREDENTIALS="$FARCOOLER_SCRATCH/cf-turn.json" \
   CARGO_BUILD_JOBS=6 CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target" \
     cargo test -p farcooler-rtc --test cloudflare_turn -- --ignored --nocapture --test-threads=1
   ```

   One wire only: add `over_udp`, `over_tcp` or `over_tls_443` after `--nocapture`.

3. Delete the credentials file.

## What to record

For each wire, record the `echoes` line and the `allocations` line it prints, in `reports/ov-1535/report.md`.

A failure names the session and why: the channel never opened, or the path was not relayed over that wire. If Cloudflare offers no URL for a wire, the test fails and names the URLs it did offer.

## Checked against a local server

Run against the repository's local TURN server (`crates/rtc/tests/turnsrv`, offering UDP and TCP) with a file in the same shape, the test passed:

| Wire | Allocations opened | Echo over 100 | Open time |
|---|---|---|---|
| UDP | 20 of 20 | p50 0.2 ms, max 0.3 ms | 4.6 to 5.1 s |
| TCP | 20 of 20 | p50 0.3 ms, max 0.4 ms | 4.6 to 5.1 s |

Those numbers are loopback only and say nothing about Cloudflare. They show the test can pass. Given a file with no URL for the wire, it fails with "Cloudflare offered no tcp TURN URL".
