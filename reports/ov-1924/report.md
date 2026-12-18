# ov-1924: architecture review, Dec 18

**For the owner.** This is the first weekly architecture review, so it sets the baseline the later ones compare against. I changed no product code. Every number below comes from [`measure.sh`](measure.sh) (git, `cargo metadata` and the repo's own checks, no build or load run), at `349c68267`. The window is the month since Nov 17: 489 tickets, 1,869 commits, 79 of them rebase commits.

**In short.** The engine more than doubled in a month, from 21k to 47k lines, and all of it still lives inside the 224k-line daemon crate. ov-1219's plan to split the daemon finished its first two steps and then stopped: the count of layer violations went from 648 to 639 while the daemon grew by 43.5k lines. Five of the six files that most tickets touched are hubs that every change has to edit: the engine's module file, CI, the landing policy, `app.ts` and the lane gate. About 12k lines of C ABI have had no caller since the phone apps were deleted on Dec 6, and 12 commits have changed them since then. I'd start with tickets T1 to T4 below. They are cheap, and each one removes a hub that a ticket fights every day.

## 1. Map

### Crates (normal dependencies; dev-only in brackets)

```
                 ┌──────────────────────────── cli (43k) ─────────────────────────────┐
                 │  agent-core agent-hooks ceremony client core daemon(!) daemon-contracts
                 │  fence protocol store transport
                 ▼
 daemon (224k src + 26k tests)  ── agent-core agent-hooks ceremony core daemon-contracts fence
   │  ffi-guard protocol review rtc store tmux transport workflow   [client store transport vt]
   │
   ├─ workflow_runtime/  47k   the engine (half of it tests), 132 files in one flat directory
   ├─ watch/ + watch.rs  39k   the watcher: marks, Needs you, delivery
   ├─ service.rs         11k   Service: 36 fields, 213 fns
   ├─ rpc.rs + rpc_*     ~6k   dispatch
   └─ ~190 more top-level modules, in 8 layers plus composition (scripts/daemon-layers.json)

 client (37k)  ── ceremony core fence ffi-guard protocol transport workflow   [daemon store tmux]
   ├─ session/ 7k, plan_view/ 3k, glacier_*.rs 2.4k   the shared core: view models and copy
   └─ ffi.rs + ffi/  7.4k     the C ABI for Swift and Kotlin, with no caller since ov-1547
 web (9k, its own workspace and lockfile, wasm32) ── client ceremony protocol transport
 store (44k) ── core protocol workflow      engine_cutover/ 4.7k, tasks.rs 3k, migrate.rs 1.8k
 core (33k)  ── ffi-guard protocol          session_log/ 17k, feed, activity, composer, redact
 daemon-contracts ── core protocol workflow
 tmux, transport ── core protocol      fence, ceremony ── protocol      vt ── ffi-guard
 protocol (2.7k + proto/farcooler.proto, 7,042 lines, 369 messages) ── workflow
 workflow (17k): state, reducer, definitions; it depends on no other crate here
 leaves: agent-core, ffi-guard, review, turnsrv, rtc (relay-side WebRTC)
```

### TypeScript

```
 services/web/src/client  26k (9k on Nov 17)
   ├─ glacier/            React: route, components, screens, shell, app.tsx (ov-1754's layers)
   ├─ ~80 imperative DOM modules from the old client: app.ts (1,500), ticket-book, engine-view, chat*, …
   ├─ wasm.d.ts           hand-written types for crates/web's js.rs (80 #[wasm_bindgen] items)
   └─ generated/wire-types.ts   typeshare output for plan_view, workflow_presentation, needs_you_view
 services/glacier-core    3k: protocol, store, sync, select; shared by web and native
 services/native          Expo app on glacier-core; its native module is device-only (fc-device)
 services/relay           29k, index.ts 3,341 lines
```

### How a change travels

- **An engine change** edits `workflow_runtime.rs` (the 100 `mod` lines and `Exec`). It often edits `crates/workflow` (state, reducer) as well, and so it rebuilds the 224k-line daemon crate and the cli on top of it.
- **A Glacier screen change** edits a projection in `crates/client/src/glacier_*.rs`, then its export in `crates/web/src/js.rs`, then its signature in `wasm.d.ts`, then its entity type in `glacier-core/src/protocol/messages.ts`, then the screen, and nearly always `app.ts`.
- **Any change** touches the gate as well: `landing_policy.py` routes every path. The script itself says a path it doesn't know "stays full at runtime and fails the coverage test until reviewed".

## 2. The ten biggest structural problems

Ranked by what each one costs per week now. "Tickets" counts distinct tickets that touched the file since Nov 17.

### 1. The engine grows inside the daemon, around one hub file

- **Evidence.**
  - `crates/daemon/src/workflow_runtime/` grew from 21,482 to 46,760 lines in a month. It is one flat directory of 132 files.
  - Every submodule is declared in `workflow_runtime.rs`: 100 `mod` lines, and the `Exec` and `Runtime` structs, with 36 and 29 fields. 72 tickets touched that file, more than any other file in the repo.
  - ov-1881 split it from 1,486 lines to 827 only to fit the budget, and ov-1879 moved `Exec`'s clock methods out for the same reason.
  - The engine's layer reaches into others 123 times (`engine -> *` in `daemon-layers-counts.txt`), 61 of those unresolved. Its edges into `service` alone number 18.
- **Cost.** Every engine ticket recompiles the daemon crate (16.8 s cold for the library alone, ov-1219 §1), and test selection picks daemon, client and cli. Two engine tickets in flight both add a `mod` line and an `Exec` field in the same place, which produces the fold conflicts that ov-1542 had to teach the engine to forgive. The engine is now the codebase's largest domain, and it has no boundary of its own.

### 2. The daemon split stalled after step 2 of 46

- **Evidence.**
  - ov-1219 (Nov 15) planned 46 PRs. Step 1, the layer check (ov-1272/1290), and step 2, `daemon-contracts` (ov-1414), landed. Step 3, a context of narrow handles, did not start.
  - Layer violations went from 648 to 639 (unresolved 239 to 235), while `crates/daemon/src` grew from 180k to 224k lines.
  - `cli` still takes the whole daemon as a normal dependency. It uses 26 of the daemon's modules, `first_key`, `push` and `landing_update` most.
- **Cost.** The check stops the mess from growing, but nothing reduces it. Each month of growth at this rate adds about 40k lines to the move that ov-1219 scoped at about 5k lines a PR. A one-line daemon edit still rebuilds and selects cli and client tests.

### 3. Four grandfathered files have run out of headroom

- **Evidence.** These figures are lines / ceiling, with the tickets that touched each file this month:

  | File | Lines / ceiling | Headroom | Tickets |
  |---|---|---|---|
  | `daemon/src/rpc.rs` | 2,435 / 2,437 | 2 lines | 32 |
  | `daemon/src/hook_install.rs` | 1,631 / 1,634 | 3 | |
  | `relay/src/index.ts` | 3,341 / 3,346 | 5 | 12 |
  | `cli/src/main.rs` | 3,636 / 3,657 | 21 | 23 |
  | `watch.rs` | 8,696 / 8,719 | 23 | 10 |
  | `service.rs` | 11,442 / 11,505 | 63 | 18 |

  - `Service` has 36 fields and 213 functions.
  - Under the 1,500 limit, `app.ts` sits at exactly 1,500. `needs_you.rs`, `hook_asks.rs` and `fs_watch.rs` are within 40 lines of it, and `workflow/src/reducer.rs` is within 56.
- **Cost.**
  - The next product ticket that needs a line in `rpc.rs` or `index.ts` has to do an unplanned split first, inside a product review.
  - It has happened three times to `app.ts`: ov-1742, ov-1894 and ov-1930. ov-1930 split twice, once for the budget and again after its rebase.
  - Splits done under deadline go wherever there is room, not along a seam.

### 4. About 12k lines of C ABI with no caller

- **Evidence.**
  - `crates/client/src/ffi.rs` and `ffi/` come to 7,413 lines. The file's header says it is "The C ABI, for Swift and later Kotlin". `include/farcooler_client.h` goes with it.
  - `crates/vt` (4,564 lines) is "behind a Far Cooler-owned C ABI, consumed by the Mac, iOS and Android clients". `crates/ffi-guard` guards both ABIs.
  - The Swift and Kotlin apps went with ov-1547 (Dec 6). Nothing in the tree calls `farcooler_call` now: `services/native` uses glacier-core over its own transport, and its native module is device keys only. No CI job builds the staticlib for a phone.
  - The daemon uses vt only in tests. `fanout.rs` even keeps a copy of `size_marker`, "written out rather than called".
  - Since Dec 6, 12 commits have still added or changed FFI arms: ov-1764, ov-1765, ov-1766, ov-1758, ov-1801, ov-1884, ov-1891 and ov-1899.
- **Cost.** Product tickets keep paying for an ABI that no one ships. The FFI tests run on every client change, and `ffi.rs` holds one of the 14 grandfathered ceilings.

### 5. One field crosses four hand-kept boundaries on its way to a Glacier screen

- **Evidence.**
  - A Glacier view model is built in `crates/client/src/glacier_*.rs` (6 files, with no `#[typeshare]`) and exported by hand in `crates/web/src/js.rs` (80 `#[wasm_bindgen]` items, 33 tickets).
  - Its signature is typed by hand in `services/web/src/client/wasm.d.ts` (38 tickets), where most functions return `string` (JSON). Its entity is typed by hand again in `glacier-core/src/protocol/messages.ts`.
  - The plan, workflow and Needs-you views already get generated types (`scripts/gen-wire-types.sh`, ov-1035). Glacier's don't.
- **Cost.**
  - Four edits per field, and three of them can drift without a type error, because the JSON is parsed on the TypeScript side.
  - It is also why `js.rs` and `wasm.d.ts` sit among the top 13 files by ticket count. ov-1781's send-back was a conflict in `glacier_shell.rs`.

### 6. The web client runs two architectures, and `app.ts` is the seam between them

- **Evidence.**
  - The client grew from 9k to 26k lines. Glacier's layers are linted (ov-1754), but about 80 old imperative modules remain.
  - `ticket-book.ts` and `engine-view.ts` are still in the tree, although ARCHITECTURE.md's migration table lists them as replaced.
  - `app.ts` is touched by 57 tickets, sits at 1,500 lines, and carries the largest shared-core ratchet (36 entries in `scripts/shared-core-baseline.json`).
  - ov-1961 had to resolve conflicts in `TabBar.tsx` and a test when glacier-core moved under it. ov-1782 was "sent back because the workflow changed; nothing to fix", which cost a full rebuild and walk rerun.
- **Cost.** Every Glacier screen ticket also edits the old boot path, and the walks (`csp-check.mjs`, 34 tickets before ov-1890 split it) exercise both. That is most of the web rebases in the list of 79 rebase commits.

### 7. The gate is a hub, and the size budget doesn't cover it

- **Evidence.**
  - `.github/workflows/ci.yml` (1,539 lines) was touched by 72 tickets, `scripts/landing_policy.py` (1,961) by 70, `scripts/lane-gate.py` (2,867) by 57, and `landing-policy-test.py` (2,433) by 37.
  - Those files took 187 commits in the month.
  - `file-size-budget.py` counts only `.rs` and `.ts`. That leaves `lane-gate.py` at almost twice the limit, with no ceiling.
  - `landing_policy.py` holds the path-to-job routing table, which has to name every new path.
- **Cost.** It is the third-busiest conflict surface, and it is shared by product and CI tickets alike. Each CI-speed ticket (ov-1966, ov-1887, ov-1925) edits the same three files as each product ticket that adds a directory.

### 8. The protocol is one 7,042-line file, and it depends on the engine's types

- **Evidence.**
  - `proto/farcooler.proto` holds 369 messages and was touched by 31 tickets.
  - `farcooler-protocol` depends on `farcooler-workflow`: `workflow_commands.rs` re-exports `Definition`, `Evidence` and `CloseResolution`, and `workflow_config.rs` uses its digest.
  - So `workflow` has 12 transitive consumers (ov-1219 §4), and `crates/workflow/src/state.rs` and `reducer.rs` were touched by 34 and 35 tickets.
- **Cost.**
  - Any engine-state edit is a full test fallback, because protocol is under everything.
  - The proto file conflicts whenever two features add messages. Most do, and most append them near the same places.

### 9. `core` is a grab bag at the bottom of the graph

- **Evidence.** `crates/core` is 33k lines, of which 16.6k are `session_log/` (parsing and projecting agent logs). Those are used by 32 daemon files and 5 client files, and the crates beneath client and daemon never read them. `feed.rs` (1,835) and `activity.rs` (1,741) are both grandfathered. Seven crates depend on `core` directly: cli, client, daemon, daemon-contracts, store, tmux and transport.
- **Cost.** A change to log parsing rebuilds tmux, transport, store, client, daemon and cli. ov-1219 §4 already said to "stop growing core as a shared implementation bucket", and core has stayed flat (34.4k to 33.2k), but nothing has moved out of it.

### 10. Test seams live as `#[cfg(test)]` fields on the engine's production context

- **Evidence.**
  - `Exec`, which is cloned for every effect, carries 14 `#[cfg(test)]` stand-ins: user home, free bytes, target cap, process headroom, seed clone, seed load, scratch and build bases, boot, pane runner, cleanup probes and more.
  - `Runtime` adds 3 more. Each came with its own ticket (ov-1026, ov-1501, ov-1524, ov-1620, ov-1768, ov-1776, ov-1843, ov-1858).
- **Cost.** Each new seam edits the hub struct from problem 1, which accounts for many of that file's 72 tickets. Production and test builds also differ in layout, so a seam that a test forgets to set falls back to the real machine silently: the real home, the real load.

### Watched, not ranked

- **Engine cutover scaffolding.** `store/src/engine_cutover/` (4.7k) and `daemon/src/cutover_*`, `*_migration*` (2.6k) still hold the code that moves legacy tables over; its own header says "Original legacy tables remain inert". If the cutover is finished, roughly 7k lines can go. This needs the owner to say whether it is finished.
- **`crates/web`'s own workspace.** This is deliberate and documented (the ring backend for russh, kept off the native build). Its lockfile drifts a little (russh 0.62.4 vs 0.62.7, tokio 1.53 vs 1.54), so it is harmless for now.
- **Duplication** is low elsewhere. The shared-core lint (R-112) keeps copy in Rust, and only 26 `allow(dead_code)` remain, most of them in test support.

## 3. Proposed refactors, one review each, ranked by what they unblock

| # | Ticket | Size | Unblocks | Problem |
|---|---|---|---|---|
| T1 | **Delete the C ABI**: `client/src/ffi*`, `include/`, `crates/vt`'s C surface (keep `size_marker` as a plain function the daemon calls) and `crates/ffi-guard`. Drop `staticlib`. | S, about −12k lines | Removes a grandfathered file and the FFI step from every client feature (T5 gets cheaper). It also frees `vt`'s test-only edge. | 4 |
| T2 | **Give the engine's modules a tree.** Group `workflow_runtime/` into `coding/`, `native/`, `build/`, `landing/`, `wire/` and `recovery/`, each with its own `mod.rs`, so `workflow_runtime.rs` declares 6 modules instead of 100. Behavior unchanged. | M (moves only) | Ends the hub conflict. It is also the precondition for T6. | 1 |
| T3 | **Move `Exec`'s test stand-ins into one `ExecSeams` struct** (one `#[cfg(test)]` field plus a builder in `test_support`). | S | New seams stop editing the hub. Half of what T2 doesn't fix. | 10, 1 |
| T4 | **Split `rpc.rs`, `relay/src/index.ts` and `hook_install.rs` along their dispatch tables** (by RPC family, by route group, and by agent kind), and lower their ceilings. | M, three commits | The three files with 2 to 5 lines of headroom stop forcing splits into product tickets. | 3 |
| T5 | **Generate the Glacier boundary.** `#[typeshare]` on the `glacier_*` view models, emitted into `wire-types.ts` and imported by `messages.ts`. Check `wasm.d.ts` against `js.rs` in `gen-wire-types.sh --check`, or generate it. | M | One edit per field instead of four, and TypeScript fails to compile when the two sides drift. | 5 |
| T6 | **Extract `farcooler-engine`** (ov-1219 step 7): the workflow inbox, the capability contract and the runtime owner behind a trait the daemon implements, with no `crate::service` edge. After T2, follow ov-1219 steps 8 to 10, at 5k lines each. | L (first slice M) | Engine tickets stop recompiling and selecting the daemon, and the 123 engine edges start falling. This is ov-1219's first measured checkpoint. | 1, 2 |
| T7 | **Retire the old client's boot path** (finish ov-1760). Delete `ticket-book.ts` and `engine-view.ts`, and move what `app.ts` still draws for old pages into `LegacyPage`, until `app.ts` is boot only. | M | `app.ts` stops being in 57 tickets, and the walks stop exercising both clients. | 6 |
| T8 | **Put the gate under the budget, and split the routing table.** Add `.py` to `file-size-budget.py` and grandfather `lane-gate.py` and `landing_policy.py`. Move `landing_policy.py`'s path table into a data file with per-directory entries, so a new file under a known directory needs no edit. | M | Product tickets stop touching the gate, and CI-speed tickets stop conflicting with them. | 7 |
| T9 | **Cut protocol's dependency on workflow.** Move `Definition`, `Evidence` and `CloseResolution` into a small `workflow-schema` module or crate, or keep them as protobuf messages. Split `farcooler.proto` into per-domain files (board, engine, terminal, access) under one package. | M | An edit to engine state stops being a full fallback, and fewer proto conflicts. | 8 |
| T10 | **Move `session_log` out of core** into `farcooler-agent-logs`, which only client and daemon depend on. | M (moves only) | Log-parsing tickets stop rebuilding tmux, transport and store. | 9 |
| T11 | **Owner ruling, then delete the cutover scaffolding** if the engine cutover is complete. | S ruling, then M | About −7k lines in store and daemon. | watched |
| T12 | **Pull `cli`'s daemon uses into `daemon-contracts`.** `first_key`, `push`, `landing_update`, `runner_key` and `refusal` cover 37 of 70 references. | M | cli stops taking the daemon as a normal dependency, and the daemon split can then move code without breaking cli. | 2 |

**Order.** T1, T3 and T4 are independent and small, so they can run side by side this week. T2 comes before T6, and T6 is worth starting only after T2 lands and the next review sees the engine's edge counts. T5 and T7 belong to the web theme and can run in parallel with the engine work. T8 conflicts with every CI ticket, so it should land in a quiet window. T9 and T10 are slower wins. T11 waits on the owner, and T12 is ov-1219's own next step after the contracts.

## 4. For the next review

Rerun `reports/ov-1924/measure.sh 2026-12-18` and compare it with this one:

- `workflow_runtime.rs`'s ticket count and the engine edge count;
- the layer total (639);
- the headroom table;
- `app.ts`;
- the C ABI commit count, which should be 0 after T1.

The review should also ask, for each refactor ticket that landed, whether the conflicts it targeted actually stopped.
