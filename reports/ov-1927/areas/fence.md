# ov-1927 area review: the fence, forced commands, scope checks and pairing

No escape from the fence's quoting, and no `read`-scope method that writes or runs anything. Findings F-a (Medium),
M-3 (Medium; this review rated it Low, and the agents review Medium, because of the label forgery), F-c (Low), and F-d and
F-e (Info) are written up in [../report.md](../report.md).

The proof is a scratch crate that calls `farcooler_fence::render` and `parse` with hostile input:
[../evidence/fence-proof/](../evidence/fence-proof/) (`cargo run --locked` from that directory; output in `output.txt`). No
daemon, sshd or relay was started.

## Proof output, in short

| Input | Result |
|---|---|
| newline in received key | refused (MultiLine) |
| options prefix on received key | refused (Unparseable) |
| quote or space in client id | refused (ClientId) |
| newline, quote or `$()` in label | accepted, sanitised to `farcooler-a----id--x--rm-…`, reparses as 1 line, scope Read |
| comment with quote or `command=` in key | accepted, comment replaced, 1 line |
| client id `--scope` | **accepted**: `--client --scope --scope read`, which the daemon reparses as Unspecified and refuses (F-c) |
| shell line at control, unspecified scope, RSA key, tab-separated options | refused |
| argv `--scope read --scope host_admin` | first wins → Read (fails safe) |

## Checked and held

- **The fenced line can't be escaped.** `render` rebuilds every line from decoded key material. It refuses multi-line
  input, a client id with `"`, a space or a bare `-`, an unspecified scope, a shell line below `host_admin`, and any key
  that isn't ed25519 or this channel's passkey (`crates/fence/src/lib.rs` `render`, `passkey.rs` `admits_on`). The label
  and comment pass through `readable`, which keeps `[A-Za-z0-9_]` only.
- **Who controls those strings:** never the relay. The join offer travels inside the code the person carries
  (`crates/ceremony/src/join.rs:1-10`), and the browser's client id is derived from its key. `runner connect` adds no key.
- **Writes to `authorized_keys`:** an `O_NOFOLLOW` path resolved from a held directory fd. Owner and mode are checked by
  `fstat`, refusing group- or world-writable files. An advisory lock is held over every read-modify-write. `O_EXCL` temp
  file, file and directory fsynced, 0600 backup. FIFOs and non-UTF-8 files are refused (`write_locked`, `open_dir`,
  `verify`, `read_at_most`, `hold_lock`).
- **The forced command:** identity and scope come only from sshd's argv. An unknown scope word refuses the session
  (`crates/daemon/src/main.rs:579-649`, `sessions.rs:37-44`). `restrict` is always written.
- **Scope checks:** an exhaustive method → scope match with no wildcard (`crates/daemon/src/rpc.rs:389-660`), checked
  centrally before dispatch (`rpc.rs:688`), and recomputed per request from member access and the device's cap
  (`rpc.rs:298` `live_peer`, `person_access.rs:70-90`).
  - Open to `read`: host get and health, version, theme/repo/worktree/terminal/branch/layout lists, the changes inbox,
    stack, Needs You (redacted), report, usage, task and plan reads, landings, workspace list and charter,
    `client.list`, `member.list`, member events, `claude.sign_in*`, `client.rekey`.
  - None of them types into a pane, spawns a process the caller chooses, approves, or changes the board or policy.
  - `claude.sign_in*` is the caller's own member login, outside any pane, fed to `claude auth login` on stdin
    (`people.rs:169-183`, `claude_sign_in.rs:500-510`).
  - `client.rekey` moves only the caller's own line, keeps its scope, and needs a signature by the new key
    (`enrollment/rekey.rs`).
  - Not traced exhaustively: server-pushed events to `read` connections. The subscriptions that carry them
    (`terminal.attach`, `agent.rows_follow`) require control.
- **Revocation:** the device is marked under the fence lock and its sessions closed after the write. Marks survive a
  restart. A request already running checks `revoked_since_open` (`enrollment.rs:454-540`, `sessions.rs:118-200`).
  Re-enrolling an id that still has store rows is refused (`enrollment.rs:270-285`).
- **Enrollment:** the same key or id in the same line shape gives "already enrolled", with no change to its scope.
  `may_grant` limits a Control caller to read or control lines for the owner's or its own member's devices. A remote
  device can never write a shell or `host_admin` line (`enrollment.rs:240-300`, `grant.rs:45-60`, `person_access.rs:237`).
- **Codes and secrets:**
  - Join ticket: 256-bit hex; the relay origin must be https except on localhost (`join_relay.rs:13-21`).
  - First-key code: 125 bits, compared in constant time, spent by rename; only its hash is kept (`first_key.rs`).
  - Phone approvals and step-ups: signatures over the exact action bytes, with a single-use nonce and a 120 s life
    (`approvals.rs:1-35`, `step_up.rs:379-430`).
- **Accepted by the design's own documentation, so not raised:** anyone running as the runner's Unix user can claim the
  runner (`docs/runners.md:762-774`) or replace the first-key hash before a code is kept (`:560-565`). Control is
  equivalent to a shell, and team roles are not a boundary (`services/site/public/docs/teams.html`).
