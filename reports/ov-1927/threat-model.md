# ov-1927: threat model

Written for the first weekly security review (Dec 17 2026). It describes the product as built on
`ov-1927-security-review` (main at 51f3083fb), not as the design doc hopes it is. The findings are in
[report.md](report.md).

## Assets, most valuable first

| # | Asset | Where it lives | Why it matters |
|---|---|---|---|
| A1 | **A shell as each runner's Unix user** | Every runner host | Terminal input is a shell. Everything below is a way to reach this one |
| A2 | Source code, worktrees, and the credentials on the runner host (git push tokens, cloud keys, the agents' API keys, `~/.ssh`) | Runner host, readable by A1 | The runner user's whole home directory is in reach of every agent and every `control` device |
| A3 | Device keys: each browser's passkey (and its ov-1899 session key), each CLI/phone's SSH key | Browser profile / OS keystore / `~/.ssh` | Any one of them, plus a path to sshd, is A1 |
| A4 | The fenced block of `~/.ssh/authorized_keys` | Runner host | Who is let in, and at what scope. Write access to it is A1 for anyone |
| A5 | The release signing keys (`CANARY_`/`PREVIEW_`/`STABLE_SPARKLE_KEY`, Ed25519), the Apple, iOS and Android signing identities and App Store/Play keys | GitHub Actions secrets (all repository-level: see C-1) | Signs the runner manifest that `runner install` / `runner update` trust. Its holder can put code on every runner that updates |
| A6 | The Cloudflare API token | GitHub Actions secrets | Deploys the relay, **the web client at app.farcooler.com**, the site, and the R2 bucket the runner updates come from |
| A7 | The relay's data: accounts, the runner directory, teams and roles, runner tokens, push subscriptions, sealed vaults and pins | Cloudflare D1 / Durable Objects | Who owns which runner, who is notified, what a browser restores |
| A8 | The runner's own secrets: directory key, relay token, push pairing, first-key code hash | Runner's runtime dir | Claim a runner, post notices as it, push to its account |
| A9 | The orchestrator's authority: the board, landings, reviewers, policy and definition pins | Runner SQLite + repo | Controls what code lands on `main` and is then shipped (via A5/A6) to everyone |
| A10 | Availability: runners, the relay, the notification path | — | Lower priority than the above |

## Attackers

| | Attacker | Starts with | Wants |
|---|---|---|---|
| T1 | **Network attacker** | Any position on the path between browser, relay, TURN and runner; anyone on the internet | A1, A3, A7 |
| T2 | **Stolen phone or browser** | An unlocked device or a copied browser profile with an enrolled key | A1 now and later; to survive revocation |
| T3 | **Malicious relay operator** (or anyone holding A6) | Full control of the relay Worker, its D1 and TURN credentials — and, because the same Cloudflare account serves it, the web client's JavaScript | A1 on users' runners |
| T4 | **Compromised dependency** | Code in one of 507 crates (75 build scripts, 32 proc-macros) or ~290 npm packages (7 with install scripts), or a GitHub Action, at build or run time | A5, A6 (then everyone's A1); A1 on developer and CI machines |
| T5 | **Prompt-injected agent** | Code execution as the runner's Unix user, inside a worktree, steered by text it read | By design it already has A1 and A2. Of interest: what it can reach *beyond* that — A9, other people's devices, other runners, the owner's trust |
| T6 | **Teammate with member access** | A member role on a shared runner or team: their own rep, their own devices | Owner powers, other members' conversations, A1 beyond what was granted |

Out of scope: an attacker with root on the runner host, and the runner's own Unix user acting by hand (the design's
stated boundary, `docs/runners.md` "Security posture").

## Trust boundaries

```mermaid
flowchart LR
  subgraph Browser["Browser (app.farcooler.com origin)"]
    UI["Web client JS + wasm<br/>CSP, Trusted Types"]
    PK["Passkey / session key<br/>(A3)"]
  end
  subgraph CF["Cloudflare account (A6)"]
    WEB["Web Worker<br/>serves the client"]
    RELAY["Relay Worker + D1<br/>accounts, directory, push (A7)"]
    TURN["TURN"]
    R2["R2: signed runner manifest"]
  end
  subgraph GH["GitHub Actions"]
    CI["CI + deploy jobs<br/>CF token (A6), signing key (A5)"]
  end
  subgraph Host["Runner host"]
    SSHD["sshd<br/>authorized_keys fence (A4)"]
    D["farcoolerd --stdio<br/>scope checks"]
    DAEMON["Daemon, SQLite, secrets (A8)"]
    AG["Agents in tmux (T5)<br/>worktrees, home dir (A1, A2)"]
  end
  DEPS["crates.io / npm / Actions (T4)"] -->|B7 build| CI
  CI -->|B8 deploy| WEB
  CI -->|B8 deploy| RELAY
  CI -->|B8 publish| R2
  R2 -->|B9 runner install/update<br/>sig pinned| DAEMON
  WEB -->|B1 page + JS| UI
  UI <-->|B2 HTTPS, cookies| RELAY
  UI <-->|B3 WebRTC DTLS via TURN<br/>SSH inside| SSHD
  RELAY <-->|B4 signalling| DAEMON
  PK -.signs.-> UI
  SSHD -->|B5 forced command| D
  D --> DAEMON
  DAEMON -->|B6 hooks, sockets, env| AG
  AG -. same Unix user .-> DAEMON
```

| Boundary | What crosses it | What is supposed to hold it |
|---|---|---|
| B1 web origin → browser | All of the client's code | That only CI can deploy app.farcooler.com; CSP and Trusted Types against injection |
| B2 browser ↔ relay | Session cookie, account and directory calls, push subscriptions, sealed blobs | Cookie flags, CSRF tokens, per-route authorization in the relay |
| B3 browser ↔ sshd | SSH over a WebRTC data channel, through TURN | SSH: the host key the browser pinned, and the device key on the fence. The relay and TURN see only ciphertext |
| B4 relay ↔ runner | Signalling (offers naming key fingerprints), notices, push | The runner answers only offers whose fingerprint is on its own `authorized_keys`, read fresh each time |
| B5 sshd → daemon | An authenticated device, as `--client ID --scope SCOPE` in a forced command | `restrict` + the forced command on the fenced line; the daemon re-checking scope and revocation on every request |
| B6 daemon ↔ agents | Hook reports, messages, env, the board | None by design for exec (same Unix user). The orchestrator's *authority* — who said what — is what must not be forgeable |
| B7 dependencies → CI | Build scripts, install scripts, actions | Lockfiles with integrity hashes; pins on actions; where secrets sit relative to untrusted code |
| B8 CI → Cloudflare | The relay, the web client, R2 objects | Whoever holds the Cloudflare API token |
| B9 R2 → runners | A runner build | `ssh-keygen -Y verify` against the key pinned in the installer and `scripts/mac-runner-public-keys.txt` |

### Where the design's claims meet the boundaries

- "The relay can't let anyone into your runners, even if someone gets into your account" (`docs/runners.md`)
  holds at B4/B5 for the **relay Worker**: a browser gets in only through a `farcooler join` typed on the runner.
  It does not hold for whoever controls **B1**: the web client's JavaScript is served by a Worker on the same
  Cloudflare account, and that JavaScript holds the passkey prompt. Whoever can deploy app.farcooler.com (T3 via A6,
  or T4 via CI) can make every signed-in browser open its runners for them. This is the single largest concentration
  of trust in the system; see finding S-1 in the report.
- "`read` is a genuine security boundary" holds only if every daemon method checks scope; the fence review enumerates them.
- "Same Unix user = control" makes T5 equal to the owner at the shell. What T5 must still not do is use the
  product's own channels to act *as someone else*: forge the owner's approval, a teammate's words, or the
  orchestrator's landing decision. The agents review covers that.
